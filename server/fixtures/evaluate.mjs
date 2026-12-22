import { paper, cases, request, sections } from './paper.mjs';
import { buildFollowupMessages } from '../src/agent.js';
import { buildIndex } from '../src/retrieval/index.js';
import { retrieve, searchQuery, searchDocument } from '../src/retrieval/search.js';

export async function evaluate(semantic, mode = 'keyword') {
  const doc = paper(300),
    index = await buildIndex(doc);
  const counts = {},
    failures = [];
  for (const c of cases) {
    const req = request(c);
    const retrieval =
      mode === 'baseline'
        ? undefined
        : mode === 'hybrid'
          ? await searchDocument(doc, index, req, await semantic(doc, index))
          : retrieve(doc, index, req, semantic && (await semantic(doc, index, searchQuery(c.question))));
    const report = {};
    const messages = buildFollowupMessages(doc, req, { report, retrieval });
    const text = messages[1].content;
    const hit = c.pages.length
      ? c.pages.every(
          (p) =>
            text.includes(sections.find(([n]) => p === n)[2]) &&
            (mode === 'baseline' || report.sources.some((s) => s.page === p)),
        )
      : report.sources.length === 0 && /未找到|超出|无法读取/.test(text);
    counts[c.kind] = (counts[c.kind] || 0) + Number(hit);
    if (!hit) failures.push({ question: c.question, pages: report.sources.map((s) => s.page) });
  }
  return { mode, counts, failures };
}
