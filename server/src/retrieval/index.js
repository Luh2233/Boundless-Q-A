import { setImmediate as yieldLoop } from 'node:timers/promises';
import { countTokens } from 'gpt-tokenizer/encoding/o200k_base';
import { readIndex, saveIndex } from '../store.js';

export const versionOf = (doc) => doc.version || String(doc.updatedAt ?? 'draft');
const revision = 'paragraph-v3/';
const words = (s) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/([a-z])-\s*\n\s*(?=[a-z])/g, '$1')
    .replace(/(?<=\p{Script=Han})\s+(?=\p{Script=Han})/gu, '');
export function terms(s) {
  const tokens = [];
  for (const [word] of words(s).matchAll(/[\p{Script=Han}]+|[\p{L}\d]+(?:[.-]\d+)*/gu)) {
    if (/^\p{Script=Han}/u.test(word) && word.length > 1) {
      for (let i = 1; i < word.length; i++) tokens.push(word.slice(i - 1, i + 1));
    } else tokens.push(word);
  }
  return tokens;
}
const size = (text) => countTokens(text, { disallowedSpecial: new Set() });
const plain = (s) => s.replace(/\s/g, '');
const header =
  /^(?:\d+(?:\.\d+)*[.、]?\s+)?(?:abstract|introduction|methods?|materials|results?|discussion|limitations?|conclusions?|references|appendix|摘要|引言|方法|结果|讨论|局限|结论|参考文献|附录)/i;

// Slice the original string, not a reconstructed token stream. Offset is in
// whitespace-free UTF-16 units, the same unit used by the PDF selection layer.
function* chunks(text) {
  let start = 0,
    offset = 0;
  while (start < text.length) {
    const sample = text.slice(start, start + 2100);
    let n = sample.length;
    while (n > 64 && size(sample.slice(0, n)) > 540) n = Math.floor(n * 0.84);
    if (start + n < text.length) {
      const part = sample.slice(0, n);
      const boundary = Math.max(part.lastIndexOf('\n'), part.lastIndexOf('。'), part.lastIndexOf('. '));
      if (boundary > n * 0.7) n = boundary + 1;
      if (/[\uD800-\uDBFF]/.test(part[n - 1])) n--;
    }
    const raw = text.slice(start, start + n);
    if (raw.trim()) yield { start, end: start + n, offset, length: plain(raw).length };
    if (start + n >= text.length) break;
    let overlap = Math.floor(n * 0.12);
    while (overlap > 1 && size(raw.slice(-overlap)) > 65) overlap = Math.floor(overlap * 0.8);
    if (/[\uDC00-\uDFFF]/.test(raw[n - overlap])) overlap--;
    const step = Math.max(1, n - overlap);
    offset += plain(raw.slice(0, step)).length;
    start += step;
  }
}

export async function buildIndex(doc) {
  const chunksById = [],
    aliases = new Map(),
    postings = Object.create(null),
    margins = new Map();
  let total = 0,
    section = '';
  for (const { text } of doc.pages) {
    const lines = text.trim().split('\n');
    for (const line of new Set([lines[0], lines.at(-1)])) {
      if (lines.length > 2 && line.length < 110) margins.set(line, (margins.get(line) || 0) + 1);
    }
  }
  for (const [i, page] of doc.pages.entries()) {
    if (i % 4 === 0) await yieldLoop();
    const text = page.text;
    const first = text.trim().split('\n', 1)[0];
    for (const [, zh, en] of text.matchAll(
      /([\p{Script=Han}]{2,12})\s*[（(]([A-Za-z][A-Za-z -]{1,60})[）)]/gu,
    ))
      aliases.set(zh, en);
    // A standalone subheading ends the previous section. Don't prefix a new
    // Funding or Methods paragraph with an unrelated heading from an earlier page.
    if (
      first.length < 110 &&
      (header.test(first) ||
        (text.includes('\n') && /^(?:[A-Z][a-z-]*|[\p{Script=Han}]{2,12})$/u.test(first)))
    )
      section = first;
    for (const range of chunks(text)) {
      const raw = text.slice(range.start, range.end);
      const body = raw
        .split('\n')
        .filter((line) => !(margins.get(line) >= Math.max(3, doc.pages.length * 0.35)))
        .join('\n');
      const heading = section && !raw.trimStart().startsWith(section) ? section : '';
      const ids = terms(heading + '\n' + body),
        id = chunksById.length;
      const freq = new Map();
      for (const t of ids) freq.set(t, (freq.get(t) || 0) + 1);
      for (const [term, count] of freq) (postings[term] ??= []).push([id, count]);
      total += ids.length;
      chunksById.push({ ...range, page: i + 1, section, heading, words: ids.length });
    }
  }
  return {
    key: revision + versionOf(doc),
    chunks: chunksById,
    postings,
    aliases: [...aliases],
    avg: total / chunksById.length || 1,
  };
}
// The document store intentionally doesn't retain oversized papers. Keep a
// single in-flight/result entry by revision even if the object was reloaded.
let current;
export function releaseIndex(id) {
  if (current?.id === id) current = undefined;
}
export function indexFor(doc) {
  const key = [doc.id, versionOf(doc), doc.updatedAt].join('/');
  if (current?.key !== key) {
    const result = (async () => {
      const cached = await readIndex(doc.id);
      if (cached?.key === revision + versionOf(doc)) return cached;
      const index = await buildIndex(doc);
      await saveIndex(doc, index).catch(() => false);
      return index;
    })().catch((err) => {
      if (current?.key === key) current = undefined;
      throw err;
    });
    current = { key, id: doc.id, result };
  }
  return current.result;
}
