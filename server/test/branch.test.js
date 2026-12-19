import test from 'node:test';
import assert from 'node:assert/strict';
import { buildExplainMessages, buildFollowupMessages } from '../src/agent.js';
import { budgetFor, measure } from '../src/context.js';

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
  const question = '长问题。'.repeat(900) + '最后一个条件';
  assert.ok(buildFollowupMessages(null, { ...opt, question }).at(-1).content.endsWith(question));
  assert.throws(() => buildFollowupMessages(null, { ...opt, question }, { input: 500 }), /上限/);
});

test('没有默认总量封顶，仅按模型能力和显式配置保留空间', () => {
  const cfg = { mode: 'chatgpt' };
  const large = { contextWindow: 128000 };
  assert.equal(budgetFor(cfg, {}, {}).input, Infinity);
  assert.equal(budgetFor(cfg, large, {}).input, 122880);
  assert.equal(budgetFor(cfg, { ...large, maxInputTokens: 99000 }, {}).input, 99000);
  assert.equal(budgetFor(cfg, large, { WUJIE_INPUT_TOKENS: '7000' }).input, 7000);
  assert.equal(budgetFor(cfg, large, { WUJIE_CONTEXT_WINDOW: '26000', WUJIE_OUTPUT_RESERVE: '6000' }).input, 20000);
  assert.equal(budgetFor(cfg, { contextWindow: 8192 }, { WUJIE_CONTEXT_WINDOW: '128000' }).input, 3072);
  assert.equal(budgetFor({ mode: 'api', model: 'local' }, {}, {}).conservative, true);
});

test('超出旧 12K、32K、64K 的当前选段完整保留，实际窗口不足时拒绝静默裁剪', () => {
  const text = '甲。'.repeat(17000) + '[仅中部出现的条件]' + '乙。'.repeat(17000);
  const req = { question: '中间的条件是什么？', selectionText: text, context: { version: 1, items: [] } };
  const messages = buildExplainMessages(null, req, budgetFor({ mode: 'chatgpt' }, {}, {}));
  const size = measure(messages);
  assert.ok(size > 64000);
  assert.ok(messages[1].content.includes(text));
  assert.deepEqual(buildExplainMessages(null, req, { input: size }), messages);
  assert.throws(() => buildExplainMessages(null, req, { input: size - 1 }), /上限/);
  assert.throws(() => buildExplainMessages(null, req, { input: 0 }), /上限/);
});

test('短论文附全文时去重选段，其他页及页码不丢失', () => {
  const quote = '中段原文'.repeat(1500);
  const doc = { pages: [{ text: '前文' + quote + '后文' }, { text: '独立结论' }] };
  const context = { version: 1, items: [], pages: [{ page: 1 }] };
  const messages = buildExplainMessages(doc, { page: 1, selectionText: quote, context });
  const body = messages[1].content;
  assert.equal(body.split(quote).length, 2);
  assert.match(body, /【第2页】独立结论/);
});

test('跨 33 页首答和追问保留原句、末页定位与分支更正，不重复整段划线', () => {
  const texts = Array.from({ length: 33 }, (_, i) => '第' + (i + 1) + '段' + '原文。'.repeat(150));
  const doc = { pages: texts.map((text, i) => ({ text: text + '后文标记' + (i + 1) })) };
  const quote = texts.join('\n');
  const context = {
    version: 1,
    pages: texts.map((text, i) => ({ page: i + 1, offset: 0, length: text.length })),
    items: [{ kind: 'constraint', id: '1', n: 3, q: '更正为样本数七十' }],
  };
  for (const messages of [
    buildExplainMessages(doc, { page: 1, selectionText: quote, context }),
    buildFollowupMessages(doc, { question: '继续', context: { ...context, quote } }),
  ]) {
    const body = messages.at(-1).content;
    assert.equal(body.split(quote).length, 2);
    assert.match(body, /后文标记33/);
    assert.match(body, /更正为样本数七十/);
  }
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
