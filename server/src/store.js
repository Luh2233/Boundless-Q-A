// 简单的文件持久化：配置 / 文档元数据（含全文）/ 画布状态 / 上传的 PDF。
//
// 安全约定：
// - 所有对外可见的 ID 先过 ids.js 的白名单再拼路径（防目录穿越）；
// - apiKey 以 AES-256-GCM 加密后落盘（见 keyvault.js），旧版明文配置在读取时自动迁移。
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isValidId, safePath, InvalidIdError } from './ids.js';
import { loadOrCreateSecret, encryptSecret, decryptSecret } from './keyvault.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// 测试用临时目录覆盖，避免污染真实数据
const DATA = process.env.WUJIE_DATA_DIR
  ? path.resolve(process.env.WUJIE_DATA_DIR)
  : path.resolve(__dirname, '../data');
const DOCS = path.join(DATA, 'docs');
const UPLOADS = path.join(DATA, 'uploads');
const CONFIG = path.join(DATA, 'config.json');
const SECRET = path.join(DATA, '.secret');
const CHATGPT_SESSION = path.join(DATA, 'chatgpt.session');
const CHATGPT_LOGIN = path.join(DATA, 'chatgpt.login');
const configWrites = new Map();

const DEFAULT_CONFIG = {
  baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
  apiKey: '',
  model: 'glm-4.6',
};

async function ensure() {
  await Promise.all([DOCS, UPLOADS].map(dir => fsp.mkdir(dir, { recursive: true })));
}

async function writeAtomically(file, content, options) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await fsp.writeFile(temporary, content, options);
    await fsp.rename(temporary, file);
    invalidate(file);
  } catch (error) {
    await fsp.rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

const docFile = id => safePath(DOCS, id, '.json');
const stateFile = id => safePath(DOCS, id, '.state.json');
const pdfFile = id => safePath(UPLOADS, id, '.pdf');
const indexFile = (id, vectors) => safePath(DOCS, id, vectors ? '.vectors' : '.index');

export async function readIndex(id, vectors = false) {
  const data = await fsp.readFile(indexFile(id, vectors), 'utf8').catch(() => '');
  if (!data || createHash('sha256').update(data.slice(64)).digest('hex') !== data.slice(0,64)) return null;
  return JSON.parse(data.slice(64));
}

export function saveIndex(doc, index, vectors = false) {
  return queueWrite(stateWrites, doc.id, async () => {
    const current = await getDoc(doc.id);
    if (!current || current.updatedAt !== doc.updatedAt || current.version !== doc.version) return false;
    const body = JSON.stringify(index);
    await writeAtomically(indexFile(doc.id, vectors), createHash('sha256').update(body).digest('hex') + body, 'utf8');
    return true;
  });
}

/* ---------------- 配置 ---------------- */

let secretPromise = null;
function secret() {
  if (!secretPromise) secretPromise = loadOrCreateSecret(SECRET);
  return secretPromise;
}

async function writeConfig({ baseUrl, model, apiKeyEnc, mode, chatgptModel, chatgptEffort }) {
  await ensure();
  const body = { baseUrl, model, apiKeyEnc: apiKeyEnc || '', mode, chatgptModel, chatgptEffort };
  await writeAtomically(CONFIG, JSON.stringify(body, null, 2), { encoding: 'utf8', mode: 0o600 });
}

async function readConfig() {
  await ensure();
  let raw = {};
  try {
    raw = JSON.parse(await fsp.readFile(CONFIG, 'utf8')) || {};
  } catch { /* 无配置或损坏，用默认值 */ }

  const baseUrl = typeof raw.baseUrl === 'string' && raw.baseUrl ? raw.baseUrl : DEFAULT_CONFIG.baseUrl;
  const model = typeof raw.model === 'string' && raw.model ? raw.model : DEFAULT_CONFIG.model;
  const prefs = {
    mode: raw.mode === 'chatgpt' ? 'chatgpt' : 'api',
    chatgptModel: raw.chatgptModel || '',
    chatgptEffort: raw.chatgptEffort || '',
  };

  const s = await secret();
  let apiKey = decryptSecret(raw.apiKeyEnc, s);

  // 旧版明文 apiKey：读到就迁移为密文，并抹掉明文
  if (!apiKey && typeof raw.apiKey === 'string' && raw.apiKey) {
    apiKey = raw.apiKey;
    await writeConfig({ baseUrl, model, ...prefs, apiKeyEnc: encryptSecret(apiKey, s) });
  }

  return { baseUrl, model, apiKey, ...prefs };
}

export const getConfig = () => queueWrite(configWrites, CONFIG, readConfig);

/** 对外响应用的投影：永不回传密钥本体。 */
export function redactConfig(cfg) {
  return {
    baseUrl: cfg.baseUrl, model: cfg.model, hasKey: !!cfg.apiKey, demo: cfg.mode === 'api' && !cfg.apiKey,
    mode: cfg.mode, chatgptModel: cfg.chatgptModel, chatgptEffort: cfg.chatgptEffort,
  };
}

export async function saveConfig(patch = {}) {
  return queueWrite(configWrites, CONFIG, async () => {
    const cur = await readConfig();
    const baseUrl = typeof patch.baseUrl === 'string' && patch.baseUrl ? patch.baseUrl : cur.baseUrl;
    const model = typeof patch.model === 'string' && patch.model ? patch.model : cur.model;
    const apiKey = patch.clearKey ? '' : (typeof patch.apiKey === 'string' && patch.apiKey.trim()) || cur.apiKey;
    const next = {
      baseUrl, model, apiKey,
      mode: patch.mode ?? cur.mode,
      chatgptModel: patch.chatgptModel ?? cur.chatgptModel,
      chatgptEffort: patch.chatgptEffort ?? cur.chatgptEffort,
    };
    await writeConfig({ ...next, apiKeyEnc: encryptSecret(apiKey, await secret()) });
    return next;
  });
}

async function readProtectedJson(file) {
  try {
    const stored = await fsp.readFile(file, 'utf8');
    return JSON.parse(decryptSecret(stored, await secret()));
  } catch {
    return null;
  }
}

async function writeProtectedJson(file, value) {
  await ensure();
  await writeAtomically(file, encryptSecret(JSON.stringify(value), await secret()), { mode: 0o600 });
}

export const readChatGPTSession = () => readProtectedJson(CHATGPT_SESSION);
export const writeChatGPTSession = session => writeProtectedJson(CHATGPT_SESSION, session);
export const readChatGPTLogin = () => readProtectedJson(CHATGPT_LOGIN);
export const writeChatGPTLogin = login => writeProtectedJson(CHATGPT_LOGIN, login);

/* ---------------- 文档 ---------------- */

export async function saveUpload(id, buf) {
  await ensure();
  await writeAtomically(pdfFile(id), buf);
}

export function uploadPath(id) {
  return pdfFile(id);
}

export async function saveDocMeta(doc, { requireUpload = false } = {}) {
  const file = docFile(doc?.id); // 非法 ID 直接抛，不写入任何位置
  return queueWrite(stateWrites, doc.id, async () => {
    await ensure();
    if (requireUpload && !await uploadStat(doc.id)) return false;
    const version = createHash('sha256').update(JSON.stringify(doc.pages)).digest('hex');
    await writeAtomically(file, JSON.stringify({ ...doc, version, updatedAt: Date.now() }), 'utf8');
    for (const v of [false,true]) await fsp.rm(indexFile(doc.id,v), {force:true}).catch(() => {});
    return true;
  });
}

// Reuse only the most recent paper across follow-ups. The HTTP layer only reads it.
let lastPaper;
const listingCache = new Map();
function invalidate(file) {
  listingCache.delete(file);
  if (lastPaper?.file === file) lastPaper = undefined;
}

function stampOf(stat) {
  return [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}

export async function getDoc(id) {
  const file = docFile(id); // 非法 ID 抛 InvalidIdError，交由路由转 400
  try {
    const stat = await fsp.stat(file, { bigint: true });
    const stamp = stampOf(stat);
    if (lastPaper?.file === file && lastPaper.stamp === stamp) return lastPaper.doc;
    const doc = JSON.parse(await fsp.readFile(file, 'utf8'));
    if (stat.size <= 16 * 1024 * 1024 && Array.isArray(doc?.pages)) {
      doc.pages.forEach(Object.freeze);
      Object.freeze(doc.pages);
      lastPaper = { file, stamp, doc: Object.freeze(doc) };
    }
    return doc;
  } catch {
    return null;
  }
}

const digestId = /^[a-f0-9]{64}$/;
const legacyMatches = new Map();
const uploadWrites = new Map();

async function findLegacyUpload(buffer, digest) {
  for (const file of await fsp.readdir(UPLOADS)) {
    if (!file.endsWith('.pdf')) continue;
    const id = file.slice(0, -4);
    if (!isValidId(id) || digestId.test(id)) continue;
    const before = await uploadStat(id);
    if (before?.size !== BigInt(buffer.length)) continue;
    let offset = 0;
    try {
      for await (const chunk of fs.createReadStream(pdfFile(id))) {
        if (!chunk.equals(buffer.subarray(offset, offset + chunk.length))) break;
        offset += chunk.length;
      }
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    if (offset !== buffer.length) continue;
    const after = await uploadStat(id);
    if (after && stampOf(before) === stampOf(after)) {
      legacyMatches.set(digest, { id, stamp: stampOf(after) });
      return id;
    }
  }
  return null;
}

async function uploadStat(id) {
  try {
    const stat = await fsp.stat(pdfFile(id), { bigint: true });
    return stat.isFile() ? stat : null;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export async function importUpload(buffer) {
  const digest = createHash('sha256').update(buffer).digest('hex');
  return queueWrite(uploadWrites, digest, async () => {
    if (await uploadStat(digest)) return { id: digest, duplicate: true };
    const cached = legacyMatches.get(digest);
    if (cached) {
      const stat = await uploadStat(cached.id);
      if (stat && stampOf(stat) === cached.stamp) return { id: cached.id, duplicate: true };
      legacyMatches.delete(digest);
    }
    await ensure();
    const legacyId = await findLegacyUpload(buffer, digest);
    if (legacyId) return { id: legacyId, duplicate: true };
    await writeAtomically(pdfFile(digest), buffer);
    return { id: digest, duplicate: false };
  });
}

// Keep only the fields used by the menus. A state save must not invalidate the paper.
async function listingFields(file, project) {
  const stamp = stampOf(await fsp.stat(file, { bigint: true }));
  const cached = listingCache.get(file);
  if (cached?.stamp === stamp) return cached.value;
  const value = project(JSON.parse(await fsp.readFile(file, 'utf8')));
  listingCache.set(file, { stamp, value });
  return value;
}

async function listEntry(id, withHistory) {
  await stateWrites.get(id);
  try {
    const state = withHistory && await listingFields(stateFile(id), s => ({
      hasCards: !!s?.cards?.length, savedAt: s?.savedAt,
    }));
    if (withHistory && !state.hasCards) return;
    const doc = await listingFields(docFile(id), d => ({
      id: d.id, title: d.title, version: d.version || String(d.updatedAt ?? 'draft'), numPages: d.pages?.length || 0, updatedAt: d.updatedAt || 0,
    }));
    return { ...doc, updatedAt: state?.savedAt || doc.updatedAt };
  } catch { /* 文件已删除、无历史或损坏，跳过这一项 */ }
}

export async function listDocs({ withHistory = false } = {}) {
  const files = await fsp.readdir(DOCS).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const names = new Set(files);
  const ids = files.filter(f => f.endsWith('.json')).map(f => f.slice(0, -5)).filter(id =>
    isValidId(id) && (!withHistory || names.has(id + '.state.json') || stateWrites.has(id)));
  const docs = [];
  // Bound simultaneous full-text reads on a cold start. Preserve directory order on ties.
  let cursor = 0;
  async function worker() {
    while (cursor < ids.length) {
      const index = cursor++;
      docs[index] = await listEntry(ids[index], withHistory);
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, ids.length) }, worker));
  return docs.filter(Boolean).sort((a, b) => b.updatedAt - a.updatedAt);
}

const stateWrites = new Map();

async function queueWrite(queue, id, action) {
  const write = (queue.get(id) ?? Promise.resolve()).then(action);
  const tail = write.then(() => {}, () => {});
  queue.set(id, tail);
  try {
    return await write;
  } finally {
    if (queue.get(id) === tail) queue.delete(id);
  }
}

export async function deleteDoc(id) {
  const targets = [docFile(id), stateFile(id), pdfFile(id), indexFile(id,false), indexFile(id,true)];
  await queueWrite(stateWrites, id, async () => {
    for (const file of targets) {
      await fsp.rm(file, { force: true });
      invalidate(file);
    }
  });
}

export async function saveState(id, state) {
  const file = stateFile(id);
  return queueWrite(stateWrites, id, async () => {
    try {
      await fsp.access(docFile(id));
    } catch (error) {
      if (error.code === 'ENOENT') return false;
      throw error;
    }
    await writeAtomically(file, JSON.stringify({ ...state, savedAt: Date.now() }), 'utf8');
    return true;
  });
}

export async function getState(id) {
  const file = stateFile(id);
  await stateWrites.get(id);
  try {
    return JSON.parse(await fsp.readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

/* ---------------- 静态托管 ---------------- */

export function staticDir() {
  return path.resolve(__dirname, '../../client/dist');
}

export function distExists() {
  return fs.existsSync(staticDir());
}

export { isValidId, InvalidIdError };
