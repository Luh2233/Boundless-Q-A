import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluate } from '../fixtures/evaluate.mjs';
import { verifySelection } from '../src/retrieval/source.js';
import { searchQuery, retrieve } from '../src/retrieval/search.js';
import { buildIndex } from '../src/retrieval/index.js';
import { buildFollowupMessages } from '../src/agent.js';
import { paper, request } from '../fixtures/paper.mjs';
import { measure } from '../src/context.js';
test('以最终发送的材料核验关键词检索与未知来源', async () => {
  const { counts } = await evaluate();
  assert.equal(counts.local + counts.branch, 13);
  assert.ok(counts.exact >= 9 && counts.cross >= 8);
  assert.equal(counts.missing, 12);
});
test('已过期文档、原文歧义和错误偏移不得伪造准确来源', () => {
  const doc = { version: 'v2', pages: [{ text: '甲 乙甲乙' }] };
  const body = { context: { quote: '甲乙', pages: [{ page: 1 }] } };
  assert.deepEqual(verifySelection(doc, body), []);
  body.context.pages[0].offset = 2;
  assert.equal(verifySelection(doc, body)[0].start, 3);
  assert.throws(() => verifySelection(doc, { ...body, docVersion: 'v1' }), /更新/);
});
test('回答语言不影响检索；原文去重后仍绑定页码，历史编号不能串轮', async () => {
  const question = 'Who paid for this investigation? 用中文回答。 限70字并附证据编号，证据不足直说。';
  assert.equal(searchQuery(question), 'Who paid for this investigation?');
  const doc = paper(300),
    index = await buildIndex(doc);
  const body = request({ source: 38, question: '第38页规定的有效夜晚标准是什么？', history: '上一轮' });
  body.docId = doc.id;
  body.context.items[0].a = '之前的回答[E93]';
  const report = {},
    retrieval = retrieve(doc, index, body);
  const messages = buildFollowupMessages(doc, body, { report, retrieval });
  assert.match(messages[1].content, /经核对的论文原文，第38页.*连续佩戴设备六小时/);
  assert.match(messages[1].content, /E1 · 第38页.*包含上方/);
  assert.doesNotMatch(messages[1].content, /E93/);
  assert.equal(report.sources[0].page, 38);
  assert.equal(
    Object.values(report.groups).reduce((a, b) => a + b),
    measure(messages),
  );
});
test('分栏之外的断页定义可以从下一页续读，缺失页不能被别的页代替', async () => {
  const doc = {
    id: 'sample',
    pages: [{ text: 'Definition: a blinded study is a' }, { text: 'study with masked assignment.' }, { text: '' }],
  };
  const index = await buildIndex(doc);
  const body = { question: 'What is blinded?', context: { version: 1, items: [] } };
  assert.deepEqual(
    retrieve(doc, index, body).entries.map((e) => e.source.page),
    [1, 2],
  );
  body.question = '第3页讲的是什么？';
  assert.match(retrieve(doc, index, body).notice, /没有可读取/);
});
test('长选段边界、实际容量与上下文统计相互一致', async () => {
  const doc = paper(100);
  const index = await buildIndex(doc);
  for (const n of [3999, 4000, 4001, 4101, 10000]) {
    const selectionText = '头' + '甲'.repeat(n / 2 - 2) + '中' + '乙'.repeat(Math.ceil(n / 2) - 1) + '尾';
    assert.equal(selectionText.length, n);
    const body = { selectionText, question: '解释这句话', context: { version: 1, items: [] } };
    const report = {};
    const retrieval = retrieve(doc, index, body);
    const messages = buildFollowupMessages(doc, body, { report, retrieval });
    assert.ok(messages[1].content.includes(selectionText));
    assert.equal(report.total, measure(messages));
    for (const delta of [0, 1])
      assert.deepEqual(buildFollowupMessages(doc, body, { retrieval, input: report.total + delta }), messages);
    assert.throws(() => buildFollowupMessages(doc, body, { retrieval, input: report.total - 1 }), {
      code: 'CAPACITY',
    });
  }
});
