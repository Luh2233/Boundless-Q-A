import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareKnowledge, parseKnowledge, readKnowledgeOutput } from '../src/knowledge.js';

test('提炼接受中文紧凑编号、标题式问题，并分开保存问题和要点', () => {
  const text = '### **问题：** 偶数个样本如何计算中位数？\n\n复习要点\n1、先排序。\n（2）取中间两项的平均值。';
  assert.deepEqual(readKnowledgeOutput(text, '怎么算？', true), {
    reviewQuestion: '偶数个样本如何计算中位数？',
    points: ['先排序。', '取中间两项的平均值。'],
  });
});

test('提炼接受围栏内的 JSON，保留手写问句并拒绝不完整的 JSON', () => {
  const payload = '```json\n{"points":["要点一","要点二"],"reviewQuestion":"同一问题?"}\n```';
  assert.deepEqual(readKnowledgeOutput(payload, '同一问题？', true), {
    points: ['要点一', '要点二'], reviewQuestion: undefined,
  });
  assert.deepEqual(readKnowledgeOutput('["未完成', '问题', true).points, []);
  assert.deepEqual(readKnowledgeOutput('无法补全。', '问题', true).points, []);
});

const body = {
  reviewVersion: 1, purpose: 'mindmap', question: '多久？', excerpt: '多久', content: '平均为 20 分钟。',
  followups: [{n: 3, q:'更正', a:'应为 18 分钟', kind:'correction'}, {n:22, q:'假设', a:'不覆盖实际结论',kind:'hypothesis'}],
};

test('逐条依据必须来自当前节点，解析后不在小窗显示轮次，拒绝错引和编造数值', () => {
  const plan = prepareKnowledge(body, {input:Infinity});
  const out = parseKnowledge('- [0, 3] 平均为 18 分钟。\n- [3] 已更正。', plan);
  assert.deepEqual(out.points, ['平均为 18 分钟。', '已更正。']);
  assert.deepEqual(out.evidence, [[0,3],[3]]);
  for (const line of ['- [1] 错引', '- [0] 平均 28 分钟。', '- [0] 平均 20 小时。', '- [0,] 错引', '- 没有依据']) {
    assert.throws(() => parseKnowledge(line,plan), {status:422});
  }
  assert.throws(() => prepareKnowledge({...body,followups:[...body.followups,body.followups[0]]},{input:Infinity}),{status:400});
  const legacy = prepareKnowledge({...body, reviewVersion:undefined},{input:Infinity});
  assert.deepEqual(parseKnowledge('- 旧客户端',legacy).points,['旧客户端']);
});

test('按模型窗口筛选，优先舍弃普通材料，必需材料仍放不下就显式失败', () => {
  const noise = '背景'.repeat(4000);
  const data = {...body, background:{first:noise}, followups:[...body.followups,{n:30,q:'排版',a:noise}]};
  const large = prepareKnowledge(data, {input:Infinity});
  assert.equal(large.input.followups.length,3);
  assert.equal(large.input.background.first,noise);
  const small = prepareKnowledge(data, {input:1500});
  assert.deepEqual(small.input.followups.map(t=>t.n),[3,22]);
  assert.doesNotMatch(small.messages[1].content,/背景/);
  assert.throws(() => prepareKnowledge({...body,excerpt:noise},{input:1500}),{status:413});
});
test('识别可明确核对的反向表述，保留不确定结论', () => {
  const plan = prepareKnowledge({...body, content:'该分析不支持因果推断。'}, {input:Infinity});
  assert.throws(() => parseKnowledge('- [0] 该分析支持因果推断。',plan), /否定关系/);
  assert.equal(parseKnowledge('- [0] 该分析不支持因果推断。',plan).points.length,1);
});
test('同一摄氏温度的符号和中文单位等价，数值变化仍要拦截', () => {
  const plan = prepareKnowledge({...body, content:'记录为 37 摄氏度。'},{input:Infinity});
  assert.deepEqual(parseKnowledge('- [0] 37 ℃',plan).points,['37 ℃']);
  assert.throws(() => parseKnowledge('- [0] 38 °C',plan), /数值或单位/);
});

test('短问答省略空白背景、重复问题和追问规则，保留原始答案和校验要求', () => {
  const plan = prepareKnowledge({...body, excerpt:'', followups:[]}, {input:Infinity});
  assert.deepEqual(JSON.parse(plan.messages[1].content), {question:body.question, content:body.content});
  assert.doesNotMatch(plan.messages[0].content, /追问|上级|background|kind/);
  assert.throws(() => parseKnowledge('- [1] 错引', plan), {status:422});
  assert.throws(() => parseKnowledge('- [0] 平均为 23 分钟。', plan), {status:422});
});

test('精简请求保留不同的原问题、分支来源、追问编号与条件，旧接口仍可补全问句', () => {
  const data = {...body, originalQuestion:'这个呢？', rewriteQuestion:true, background:{
    topics:['调查','时长'], first:'时长', source:[{selected:true,q:'哪一组？',a:'夜班组'}],
  }};
  const plan = prepareKnowledge(data, {input:Infinity});
  const payload = JSON.parse(plan.messages[1].content);
  assert.deepEqual(payload.background, {topics:data.background.topics, source:data.background.source});
  assert.equal(payload.originalQuestion,data.originalQuestion);
  assert.deepEqual(payload.followups,body.followups);
  assert.match(plan.messages[0].content,/selected/);
  const legacy = prepareKnowledge({...data,questionOnly:true},{input:Infinity});
  assert.equal(legacy.review,false);
  assert.match(legacy.messages[0].content,/只返回补全后的问题行/);
});
