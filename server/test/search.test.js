import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluate} from '../fixtures/evaluate.mjs';
import {verifySelection} from '../src/retrieval/source.js';
test('以最终发送的材料核验关键词检索与未知来源',async()=>{
  const {counts}=await evaluate();
  assert.equal(counts.local+counts.branch,13);
  assert.ok(counts.exact>=9 && counts.cross>=8);
  assert.equal(counts.missing,12);
});
test('已过期文档、原文歧义和错误偏移不得伪造准确来源',()=>{
  const doc={version:'v2',pages:[{text:'甲 乙甲乙'}]};
  const body={context:{quote:'甲乙',pages:[{page:1}]}};
  assert.deepEqual(verifySelection(doc,body),[]);
  body.context.pages[0].offset=2;
  assert.equal(verifySelection(doc,body)[0].start,3);
  assert.throws(()=>verifySelection(doc,{...body,docVersion:'v1'}),/更新/);
});
