import test from 'node:test'
import assert from 'node:assert/strict'
import type { Card, Mark } from '../src/types.ts'
import { branchPath, snapshotFork } from '../src/context/path.ts'

function card(id: number, turns = 0): Card {
  return {
    id: String(id), parentId: id > 1 ? String(id-1) : null, sourceMarkId: 'm'+id, status: 'done',
    question: '提问'+id, title: '提问'+id, content: '讲解'+id, sourceText: '原文'+id,
    x:0,y:0,width:420,depth:id,createdAt:id,fontScale:1,memo:null,
    followups: Array.from({ length: turns }, (_, i) => ({ q: '问'+(i+1), a: '答'+(i+1) })),
  }
}
function edge(c: Card, parent?: Card): Mark {
  return { id:'m'+c.id, kind: parent ? 'card':'pdf', text: parent?.content ?? '原文',
    createdAt:1, depth:c.depth, targetCardId:c.id, ownerCardId:parent?.id,
    pages: parent ? undefined : [{ page:53, rects:[] }],
    fork: parent && snapshotFork(parent,0,0,0) }
}
test('每条父边独立封存轮次，分叉时未完成或失败的轮次不因后来完成而泄漏', () => {
  const a=card(1,8), b=card(2,3), c=card(3)
  a.followups[4].pending=true
  a.followups[5].failed=true
  const m2=edge(b,a)
  m2.fork=snapshotFork(a,2,3,15)
  const ws={cards:{1:a,2:b,3:c}, marks:{m1:edge(a), m2, m3:edge(c,b)}}
  a.followups[4].pending=false
  a.followups.push({q:'另问',a:'新特例'})
  b.followups.push({q:'另问',a:'新假设'})
  const path=branchPath(ws,'3')
  assert.deepEqual(path.map(p=>p.turns.map(t=>t.n)),[[0,1,2,3,4,7,8],[0,1,2,3],[0]])
  assert.deepEqual(path[0].selected,[2,3])
  assert.equal(path[0].source?.pages?.[0].page,53)
})
test('旧存档只继承唯一命中的追问，重复、孤儿或循环不猜测',()=>{
  const a=card(1,3), b=card(2)
  const m=edge(b,a)
  delete m.fork
  m.text='答2'
  const ws={cards:{1:a,2:b},marks:{m2:m}}
  assert.deepEqual(branchPath(ws,'2')[0].turns.map(t=>t.n),[0,2])
  a.followups[0].a='答2'
  assert.deepEqual(branchPath(ws,'2')[0].turns.map(t=>t.n),[0])
  a.parentId='2'
  assert.equal(branchPath(ws,'2').length,2)
  b.parentId='99'
  assert.equal(branchPath(ws,'2').length,1)
})
