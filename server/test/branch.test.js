import test from 'node:test';
import assert from 'node:assert/strict';
import { buildExplainMessages, buildFollowupMessages } from '../src/agent.js';
import { measure } from '../src/context.js';

const paper = {
  title: '模拟论文',
  pages: Array.from({ length: 100 }, (_, i) => ({
    text: 'x'.repeat(9500) + '[中段' + (i + 1) + ']划选原文' + '尾'.repeat(100),
  })),
};
const request = {
  question: '继续解释',
  cardId: '4',
  context: {
    version: 1,
    pages: [{ page: 53 }],
    quote: '划选原文',
    items: [{ kind: 'source', id: '3', n: 2, q: '上一层的提问', a: '原始回答' }],
  },
};
for (const build of [buildExplainMessages, buildFollowupMessages]) {
  test(build.name + ' 保留第 53 页深处的选段和父轮原问，避免无关页', () => {
    const body = build(paper, request).at(-1).content;
    assert.match(body, /中段53/);
    assert.match(body, /上一层的提问/);
    assert.doesNotMatch(body, /中段1\]/);
  });
}
test('重复原文按实际偏移，无法判断时不冒充页首', () => {
  const doc = { pages: [{ text: '错误示例选段' + '甲'.repeat(8000) + '正确示例选段' + '乙'.repeat(20000) }] };
  const context = { ...request.context, pages: [{ page: 1, offset: 8010, length: 2 }], quote: '选段' };
  const ask = () => buildFollowupMessages(doc, { ...request, context }).at(-1).content;
  assert.match(ask(), /正确示例/);
  assert.doesNotMatch(ask(), /错误示例/);
  context.pages[0].offset = 10;
  assert.match(ask(), /无法唯一定位/);
  assert.doesNotMatch(ask(), /错误示例/);
});
test('预算包含系统和包装，输入超限不得静默截掉问题', () => {
  const items = Array.from({ length: 70 }, (_, i) => ({
    kind: 'recent',
    id: '1',
    n: i,
    q: '问',
    a: '🤔'.repeat(4000),
  }));
  const opt = { ...request, context: { ...request.context, items } };
  const messages = buildFollowupMessages(paper, opt, { input: 3000 });
  assert.ok(measure(messages) <= 3000);
  assert.ok(messages.at(-1).content.endsWith(opt.question));
  assert.throws(() => buildFollowupMessages(null, { ...opt, question: '问'.repeat(2001) }), /缩短/);
});

test('有限预算仍能同时看到根页、当前问题与最新追问，中文、公式和长回答不突破总限', () => {
  const items = ['source', 'current', 'root', 'hit', 'hit', 'hit', 'parent'].map((kind, i) => ({
    kind,
    id: String(i + 1),
    n: 0,
    q: '问题' + i,
    a: '中文长材料。'.repeat(900),
  }));
  const req = {
    ...request,
    cardId: '7',
    followups: [{ q: '必须保留上一轮', a: '$x=3$' }],
    context: { ...request.context, items, recent: [9] },
  };
  for (const conservative of [false, true])
    for (const input of [3000, 6000, 12000]) {
      const messages = buildFollowupMessages(paper, req, { input, conservative });
      assert.ok(measure(messages, conservative) <= input);
      assert.ok(messages.at(-1).content.includes('必须保留上一轮'));
      assert.ok(messages.at(-1).content.includes('第53页'));
    }
});
test('跨页划选分别定位两端，明确要求的第三页也提供，非法页码说明缺口', () => {
  const doc = {
    pages: [{ text: '第一段的前文甲' }, { text: '乙第二段的后文' }, { text: '第三页独有材料' }, ...paper.pages],
  };
  const context = {
    ...request.context,
    pages: [
      { page: 1, length: 1 },
      { page: 2, length: 1 },
    ],
    quote: '甲 乙',
  };
  const out = buildFollowupMessages(doc, { ...request, context, question: '比较第3页和第999页' }).at(-1).content;
  for (const s of ['第一段的前文', '第二段的后文', '第三页独有材料', '第999页超出']) assert.ok(out.includes(s), s);
});
