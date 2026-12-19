import { versionOf } from './index.js';

const compact = (s) => s.replace(/\s/g, '');
export function verifySelection(doc, body) {
  const ctx = body.context;
  if (!doc) return [];
  if (body.docVersion && body.docVersion !== versionOf(doc)) throw new Error('文档内容已更新，请重新打开并划选。');
  if (!Array.isArray(ctx?.pages) || !ctx.pages.length) return [];
  const quote = ctx.quote ?? (body.page ? body.selectionText : '');
  if (!quote || typeof quote !== 'string') return [];
  const needle = compact(quote),
    ranges = [];
  let cursor = 0,
    last = 0;
  for (const span of ctx.pages) {
    const page = span?.page,
      raw = doc.pages[page - 1]?.text;
    if (!Number.isSafeInteger(page) || page <= last || !raw) return [];
    last = page;
    const length = span.length ?? (ctx.pages.length === 1 ? needle.length : 0);
    if (!Number.isSafeInteger(length) || length <= 0 || cursor + length > needle.length) return [];
    const flat = compact(raw),
      target = needle.slice(cursor, cursor + length);
    let offset = span.offset;
    if (!Number.isSafeInteger(offset) || offset < 0 || !flat.startsWith(target, offset)) {
      offset = flat.indexOf(target);
      if (offset < 0 || flat.lastIndexOf(target) !== offset) return [];
    }
    let n = 0,
      start = 0,
      end = 0;
    for (let i = 0; i < raw.length; i++) {
      if (/\s/.test(raw[i])) continue;
      if (n === offset) start = i;
      if (++n === offset + length) {
        end = i + 1;
        break;
      }
    }
    ranges.push({ page, start, end, offset, length, cursor });
    cursor += length;
  }
  return cursor === needle.length ? ranges : [];
}

export function sourceFor(doc, { page, start, end, offset, length }) {
  const text = doc.pages[page - 1].text;
  return {
    docId: doc.id,
    version: versionOf(doc),
    page,
    offset,
    length,
    snippet: text.slice(start, end).trim().replace(/\s+/g, ' ').slice(0, 140),
    before: compact(text.slice(Math.max(0, start - 50), start)).slice(-24),
    after: compact(text.slice(end, end + 50)).slice(0, 24),
  };
}
