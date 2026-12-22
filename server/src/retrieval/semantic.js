import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { readIndex, saveIndex } from '../store.js';

const model = process.env.WUJIE_E5_DIR || fileURLToPath(new URL('../../data/models/e5', import.meta.url));
function stamp() {
  try {
    return ['model.onnx', 'tokenizer.json']
      .map((file) => {
        const s = statSync(join(model, file));
        return s.size + '-' + s.mtimeMs;
      })
      .join('/');
  } catch {
    return null;
  }
}
let failedUntil = 0;
const bge = process.env.WUJIE_BGE_DIR || fileURLToPath(new URL('../../data/models/bge', import.meta.url));
const work = new WeakMap();
const building = new Map();
export function cancelVectors(id) {
  const job = building.get(id);
  if (job) {
    job.cancelled = true;
    building.delete(id);
  }
}
function createWorker(path, mode) {
  let worker, idle;
  function send(texts) {
    if (!worker) {
      const child = spawn(
        process.env.WUJIE_PYTHON || 'python',
        ['-u', fileURLToPath(new URL('./embed.py', import.meta.url)), path, mode],
        { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] },
      );
      const pending = [];
      const stop = () => {
        if (worker?.child === child) worker = null;
        while (pending.length) pending.shift()(null);
        if (child.pid && !child.killed) child.kill();
      };
      child.on('error', stop);
      child.on('exit', stop);
      child.stdin.on('error', stop);
      createInterface({ input: child.stdout }).on('line', (line) => {
        try {
          const v = JSON.parse(line);
          pending.shift()?.(v);
        } catch {
          stop();
        }
      });
      worker = { child, pending, stop };
    }
    clearTimeout(idle);
    const current = worker;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(current.stop, 45000);
      current.pending.push((v) => {
        clearTimeout(timer);
        if (!current.pending.length) idle = setTimeout(current.stop, 90000).unref();
        if (!Array.isArray(v) || v.length !== texts.length) reject(new Error('本地向量模型不可用'));
        else resolve(v);
      });
      current.child.stdin.write(JSON.stringify(texts) + '\n');
    });
  }
  return { send, close: () => worker?.stop() };
}
const encoder = createWorker(model, 'embed');
const reranker = createWorker(bge, 'rerank');
const encode = encoder.send;
export function closeEncoder() {
  encoder.close();
  reranker.close();
}

let retryBge = 0;
export async function rerank(query, candidates) {
  if (Date.now() < retryBge) return null;
  try {
    statSync(join(bge, 'model.onnx'));
    const scores = await reranker.send(candidates.map((text) => [query.slice(0, 600), text]));
    if (scores.every(Number.isFinite)) return scores;
  } catch {
    retryBge = Date.now() + 60000;
  }
  return null;
}
export function vectorsFor(doc, index) {
  const version = stamp();
  if (
    !version ||
    Date.now() < failedUntil ||
    process.env.WUJIE_RETRIEVAL === 'keyword' ||
    !index.chunks.length
  )
    return null;
  if (work.get(index)?.version === version) return work.get(index);
  const state = { version };
  work.set(index, state);
  cancelVectors(doc.id);
  building.set(doc.id, state);
  state.ready = (async () => {
    const key = index.key + '/e5-1/' + version;
    const saved = doc.updatedAt && (await readIndex(doc.id, true));
    if (saved?.key === key && saved.vectors.length === index.chunks.length) return saved.vectors;
    const unique = new Map(),
      labels = index.chunks.map((c) => {
        const t =
          'passage: ' +
          (c.heading ? c.heading + '\n' : '') +
          doc.pages[c.page - 1].text.slice(c.start, c.end);
        if (!unique.has(t)) unique.set(t, unique.size);
        return unique.get(t);
      });
    const texts = [...unique.keys()],
      all = [];
    for (let i = 0; i < texts.length; i += 8) {
      if (state.cancelled) return null;
      all.push(...(await encode(texts.slice(i, i + 8))));
    }
    const vectors = labels.map((k) => all[k]);
    if (doc.updatedAt) await saveIndex(doc, { key, vectors }, true).catch(() => false);
    return vectors;
  })()
    .then((v) => (state.vectors = v))
    .catch(() => {
      failedUntil = Date.now() + 60000;
      work.delete(index);
      return null;
    })
    .finally(() => {
      if (building.get(doc.id) === state) building.delete(doc.id);
    });
  return state;
}
// Subtract the generic similarity to unrelated questions in the same language.
let anchors;
export async function semanticRank(vectors, query) {
  if (!anchors)
    anchors = encode([
      'query: 本文讲的是什么？',
      'query: 这些信息是什么意思？',
      'query: 请提供详细资料。',
      'query: What does the paper discuss?',
      'query: Explain this information.',
      'query: Give me the details.',
    ]).catch((e) => {
      anchors = null;
      throw e;
    });
  const refs = await anchors;
  const [q] = await encode(['query: ' + query.slice(0, 1800)]);
  const start = /[\p{Script=Han}]/u.test(query) ? 0 : 3;
  const delta = q.map((x, i) => x - (refs[start][i] + refs[start + 1][i] + refs[start + 2][i]) / 3);
  const scores = vectors
    .map((v, id) => [id, v.reduce((s, x, i) => s + x * delta[i], 0)])
    .sort((a, b) => b[1] - a[1]);
  const top = scores[0][1],
    median = scores[Math.floor(scores.length / 2)][1];
  const min = Math.max(0.01, top - 0.055, median + 0.01);
  return {
    ids: scores.filter((s) => s[1] >= min).map((s) => s[0]),
    // Weak matches are for independent verification only.
    reserve: scores.slice(0, 8).map(([id]) => id),
    top,
    median,
  };
}
