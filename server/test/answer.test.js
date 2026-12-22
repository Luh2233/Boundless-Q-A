import test from 'node:test';
import assert from 'node:assert/strict';
import { buildExplainMessages, buildFollowupMessages } from '../src/agent.js';
import { planReading, runReading } from '../src/reading.js';

const doc = { title: '小样本实验', pages: [{ text: '材料' }] };
const ctx = { version: 1, items: [] };
test('首答、派生、追问按当前问题组织内容，保留正文与记忆分隔约定', () => {
  for (const [question, pattern] of [
    ['样本量是什么意思？', /例子/],
    ['如何推导标准误？', /分步推导/],
    ['对比两个研究的差异', /表格/],
    ['一句话解释什么是样本', /省去标题/],
    ['有什么局限？', /隐含条件/],
    ['这一步为什么成立？', /省略的中间步骤/],
    ['请展开介绍样本量的定义', /补足必要前提/],
  ]) {
    for (const build of [buildExplainMessages, buildFollowupMessages]) {
      for (const d of [null, doc]) {
        const messages = build(d, { question, selectionText: '选段', context: ctx });
        const system = messages[0].content;
        assert.match(system, pattern);
        assert.ok(system.includes('$$...$$'));
        assert.equal(system.includes('原文事实'), !!d);
        assert.equal(system.includes('不要输出 ---MEMO---'), build === buildFollowupMessages);
        assert.ok(messages[1].content.endsWith(question));
        assert.doesNotMatch(system, /在论文中的位置/);
      }
    }
  }
});

test('长问题只查一个事实，短问题要求重建推导时分别控制深度', () => {
  const prompt = (question) => buildFollowupMessages(doc, { question, context: ctx })[0].content;
  assert.match(
    prompt('我想核对一下自己读论文时做的笔记。'.repeat(30) + '只给样本量的结果。'),
    /单项事实一两句/,
  );
  assert.match(prompt('怎么来的？'), /中间步骤/);
  assert.doesNotMatch(prompt('一句话说这步为什么成立'), /省略的中间步骤/);
  assert.match(prompt('不要只用一句话，详细说明'), /补足必要前提/);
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
      assert.doesNotMatch(messages[0].content, /Markdown 表格/);
      return '材料摘要';
    },
    () => {},
  );
  assert.match(result.messages[0].content, /Markdown 表格/);
  assert.match(result.messages[0].content, /证据的编号/);
  assert.equal(result.report.requests, plan.summary.requests);
});
