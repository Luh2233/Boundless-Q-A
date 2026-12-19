import test from 'node:test';
import assert from 'node:assert/strict';
import {planReading,runReading} from '../src/reading.js';
import {measure} from '../src/context.js';
const budget={input:1400,conservative:false};
const body={selectionText:'甲乙。'.repeat(2600)+'最后一句。',question:'解释',context:{}};
test('分段预估零请求，区间无缺口，汇总递归且不超确认上限',async()=>{
  const p=planReading(null,body,budget);
  assert.equal(p.parts.map(t=>body.selectionText.slice(t.start,t.end)).join(''),body.selectionText);
  let calls=0;
  const {report,messages}=await runReading(p,budget,async m=>{
    assert.ok(measure(m)<=budget.input);
    calls++;
    return '简短的事实。';
  },()=>{});
  assert.equal(report.covered,body.selectionText.length);
  assert.equal(calls+1,p.summary.requests);
  assert.ok(measure(messages)<=budget.input);
  assert.ok(report.total<=p.summary.estimated);
});
test('断流和笔记过长均停止后续请求，明确报告覆盖',async()=>{
  const p=planReading(null,body,budget);
  await assert.rejects(runReading(p,budget,async()=>{throw new Error('中止')},()=>{}),/已读取前 0/);
  await assert.rejects(runReading(p,budget,async()=>body.selectionText,()=>{}),/汇总超出/);
});
