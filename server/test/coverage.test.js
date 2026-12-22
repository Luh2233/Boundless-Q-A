import test from 'node:test';
import assert from 'node:assert/strict';
import { buildIndex } from '../src/retrieval/index.js';
import { searchDocument, retrieve } from '../src/retrieval/search.js';
import { branchHint, requested } from '../src/retrieval/query.js';
import { buildFollowupMessages } from '../src/agent.js';
import { planReading, runReading } from '../src/reading.js';
import { paper, request } from '../fixtures/paper.mjs';

const doc = paper(100);
const idx = await buildIndex(doc);

test('点名主张页仍可找回反证，明确限制只读该页时尊重范围', () => {
  const pages = (question) => retrieve(doc, idx, request({ question })).entries.map((e) => e.source.page);
  const found = pages('第86页的外推结论可靠吗？');
  for (const page of [86, 17, 23, 89]) assert.ok(found.includes(page));
  assert.deepEqual(pages('只看第86页，外推结论可靠吗？'), [86]);
});

test('短谓语沿用前一个问题，取消后不继续检索', async () => {
  const req = request({ question: '用的是什么？' });
  req.followups = [{ q: '睡眠时长如何测量？', a: '见前文' }];
  req.context.recent = [4];
  const result = await searchDocument(doc, idx, req);
  assert.match(result.info, /第4次追问/);
  assert.ok(result.entries.some((e) => e.source.page === 25));
  await assert.rejects(searchDocument(doc, idx, req, null, AbortSignal.abort()), { name: 'AbortError' });
});

test('中英文页码列表、重复、区间和极端页码，缺口单独报告', () => {
  for (const [q, expected] of [
    ['第17页、第23页、第51页和第89页', [17, 23, 51, 89]],
    ['第1、2、3和9页', [1, 2, 3, 9]],
    ['第1页至第4页和第2页', [1, 2, 3, 4]],
    ['pages 1, 3 and 5-7', [1, 3, 5, 6, 7]],
    ['第1–999999999页', [1, 2, 3, 4, 5, 6, 7, 8, 9]],
  ])
    assert.deepEqual(requested(q, q.includes('999999') ? 9 : 100).pages, expected);
  const result = retrieve(doc, idx, request({ question: '第94、999、0、17页' }));
  assert.deepEqual(
    result.entries.map((e) => e.source.page),
    [17],
  );
  assert.match(result.notice, /没有可读取/);
  assert.match(result.notice, /999.*0.*超出/);
});

test('要求九页以上时，最终消息保留所有明确页与原划线，空白页单独列出', async () => {
  for (let count = 4; count <= 35; count++) {
    const req = request({ question: '比较第1至' + count + '页及第94页', source: 51 });
    const retrieval = await searchDocument(doc, idx, req);
    const report = {};
    const sent = buildFollowupMessages(doc, req, { report, retrieval })[1].content;
    for (let i = 1; i <= count; i++) {
      assert.ok(report.sources.some((s) => s.page === i));
      assert.ok(sent.includes('第' + i + '页】'));
    }
    assert.match(sent, /第94页没有可读取/);
    assert.ok(report.sources.some((s) => s.page === 51));
  }
});

test('指定页超出容量时，未划线也支持确认分批，所有页保留原始出处', async () => {
  const req = request({ question: '完整比较第1至第10页及第94页' });
  const d = { ...doc, pages: doc.pages.map((p) => ({ ...p, text: p.text.repeat(15) })) };
  const retrieval = retrieve(d, await buildIndex(d), req);
  const budget = { input: 1400, retrieval };
  assert.throws(() => buildFollowupMessages(d, req, budget), { code: 'CAPACITY' });
  const plan = planReading(d, req, budget);
  const pages = [...new Set(plan.parts.map((p) => p.source.page))];
  assert.deepEqual(pages, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  const { report } = await runReading(
    plan,
    budget,
    async (m) => [...m[1].content.matchAll(/E\d+/g)].map((x) => '[' + x[0] + ']').join(''),
    () => {},
  );
  assert.match(report.notice, /第94页/);
  assert.deepEqual([...new Set(report.sources.map((s) => s.page))], pages);
  assert.ok(report.sizes.every((n) => n <= budget.input));
});

test('只允许同轮次同版本引用参与指代，切换话题与歧义不套用旧对象', () => {
  const req = request({ question: '它指什么？' });
  req.followups = [{ q: '研究对象', a: '答案 [E1]' }];
  req.context.recent = [3];
  const ref = { docId: doc.id, version: 'draft', page: 11, offset: 0 };
  req.context.clue = {
    id: req.cardId,
    n: 3,
    refs: [ref, { ...ref, version: 'old' }, { ...ref, docId: 'other' }],
  };
  assert.deepEqual(branchHint(doc, req, req.question).links, [ref]);
  assert.deepEqual(branchHint(doc, req, '换个话题，那个数据呢？').links, []);
  req.context.clue.n = 2;
  assert.deepEqual(branchHint(doc, req, req.question).links, []);
  req.followups[0].q = '甲和乙分别是多少？';
  req.question = '它是多少？';
  assert.match(retrieve(doc, idx, req).notice, /澄清/);
});

test('论文双语词条只在索引里扩展，章节标题不能改变引文偏移', async () => {
  const d = {
    id: 'acronyms',
    pages: [{ text: 'Methods\n心率变异性（HRV）表示变化。' }, { text: 'HRV increased markedly.' }],
  };
  const index = await buildIndex(d);
  const r = retrieve(d, index, request({ question: '心率变异性如何变化？' }));
  const s = r.entries.find((e) => e.source.page === 2);
  assert.equal(s.source.snippet, d.pages[1].text);
  assert.equal(s.source.offset, 0);
  assert.equal(index.chunks[1].heading, 'Methods');
  assert.match(r.info, /术语/);
});

test('长页、双语资助及跨段条件保留在生成消息中', async () => {
  for (const [question, expected] of [
    ['第38页规定的有效夜晚标准是什么？', [38]],
    ['Who paid for this investigation? 用中文回答。', [70]],
    ['样本来源和抽样方式是否支持外推？', [17, 23, 89]],
    ['如何申请脱敏资料？', [72]],
  ]) {
    const req = request({ question });
    const report = {};
    buildFollowupMessages(doc, req, { report, retrieval: await searchDocument(doc, idx, req) });
    for (const page of expected)
      assert.ok(
        report.sources.some((s) => s.page === page),
        question,
      );
  }
});
