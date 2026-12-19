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

import { assemble } from '../src/context/assemble.ts'
test('100 轮后取回第 13 轮，额外 200 个分支不影响请求，明确比较才跨分支',()=>{
  const one=card(1,100)
  one.followups[12]={q:'用抛硬币举例',a:'正面为蓝色'}
  const ws={cards:{1:one} as Record<string,Card>,marks:{}}
  const ask=(q:string)=>assemble(ws,'1',q)
  const base=ask('之前那个硬币为什么用蓝色？')
  assert.equal(base.context.items.find(t=>t.kind==='hit')?.n,13)
  assert.match(JSON.stringify(ask('回顾第13轮')), /正面为蓝色/)
  for(let i=2;i<=201;i++) ws.cards[i]={...card(i),parentId:'1',content:'无关硬币'+i}
  assert.deepEqual(ask('之前那个硬币为什么用蓝色？'),base)
  assert.match(JSON.stringify(ask('跟卡片#201比较')), /无关硬币201/)
  assert.doesNotMatch(JSON.stringify(ask('跟卡片#201比较')), /无关硬币200/)
  delete ws.cards['201']
  assert.match(JSON.stringify(ask('跟卡片#201比较')), /找不到/)
})
test('12 层后保留根条件、源页和每条边的划线，分叉后内容不会自动跟入',()=>{
  const ws={cards:{} as Record<string,Card>,marks:{} as Record<string,Mark>}
  for(let i=1;i<=12;i++){
    const c=card(i)
    ws.cards[i]=c
    ws.marks['m'+i]=edge(c,ws.cards[i-1])
    if(i>1) ws.marks['m'+i].text='独立选段'+i
  }
  ws.cards[1].followups.push({q:'后来那个特例',a:'特例答案'})
  const ask=(q:string)=>JSON.stringify(assemble(ws,'12',q))
  const normal=ask('最初讲解了什么？')
  assert.match(normal,/讲解1"/)
  assert.match(normal,/独立选段6/)
  assert.match(normal,/"page":53/)
  assert.doesNotMatch(normal,/特例答案/)
  assert.match(ask('对比卡片#1后来那个特例'),/特例答案/)
})
