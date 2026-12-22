import test from 'node:test';
import assert from 'node:assert/strict';
import { buildExplainMessages, buildFollowupMessages } from '../src/agent.js';
import { planReading, runReading } from '../src/reading.js';

const doc = { title: '小样本实验', pages: [{ text: '材料' }] };
const ctx = { version: 1, items: [] };
test('问题措辞不改变系统指令，格式要求和划线原样交给模型', () => {
  const questions = [
    '只给答案，别一步步展开。',
    '我不是问定义，为什么这里能取倒数？',
    '这一步为什么成立？',
    '用两列比较两者的差异',
    '请不要使用表格，详细推导。',
    '我在核对笔记。'.repeat(30) + '只给样本量。',
    'Explain in one sentence.',
  ];
  for (const build of [buildExplainMessages, buildFollowupMessages]) {
    for (const d of [null, doc]) {
      for (const context of [ctx, undefined]) {
        const messages = (question) => build(d, { question, selectionText: '划线原句', context });
        const system = messages('为什么？')[0].content;
        assert.ok(system.includes('$$...$$'));
        assert.equal(system.includes('原文事实'), !!d);
        assert.equal(system.includes('不要输出 ---MEMO---'), build === buildFollowupMessages);
        for (const question of questions) {
          const [instruction, user] = messages(question);
          assert.equal(instruction.content, system);
          assert.ok(user.content.endsWith(question));
          if (context || build === buildExplainMessages) assert.ok(user.content.includes('划线原句'));
        }
      }
    }
  }
});

test('没有附加问题的划线可独立讲解，追问保留更正且不继承旧格式指令', () => {
  const selectionText = '方差缩小到原来的四分之一。';
  const first = buildExplainMessages(null, { selectionText, context: ctx });
  assert.ok(first[1].content.includes(selectionText));
  assert.match(first[0].content, /没有明确问题/);
  const context = {
    ...ctx,
    items: [{ kind: 'constraint', id: '1', n: 2, q: '更正为独立抽样。上题用三列表格。' }],
  };
  const [system, user] = buildFollowupMessages(null, { question: '用一句话解释', context });
  assert.doesNotMatch(system.content, /三列表格|用一句话解释/);
  assert.match(user.content, /更正为独立抽样[\s\S]*用一句话解释$/);
});

test('分批只在最终汇总时使用回答结构，保持默认次数与引文规则', async () => {
  const budget = { input: 1500 };
  const plan = planReading(
    doc,
    { question: '比较两种方案', selectionText: '实验。'.repeat(1200), context: ctx },
    budget,
  );
  const result = await runReading(
    plan,
    budget,
    async (messages) => {
      assert.doesNotMatch(messages[0].content, /中文 Markdown/);
      return '材料摘要';
    },
    () => {},
  );
  assert.match(result.messages[0].content, /中文 Markdown/);
  assert.match(result.messages[0].content, /证据的编号/);
  assert.equal(result.report.requests, plan.summary.requests);
});
