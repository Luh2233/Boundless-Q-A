import test from 'node:test'
import assert from 'node:assert/strict'
import type { Card, Mark } from '../src/types.ts'
import { branchPath, snapshotFork } from '../src/context/path.ts'

function card(id: number, turns = 0): Card {
  return {
    id: String(id),
    parentId: id > 1 ? String(id - 1) : null,
    sourceMarkId: 'm' + id,
    status: 'done',
    question: '提问' + id,
    title: '提问' + id,
    content: '讲解' + id,
    sourceText: '原文' + id,
    x: 0,
    y: 0,
    width: 420,
    depth: id,
    createdAt: id,
    fontScale: 1,
    memo: null,
    followups: Array.from({ length: turns }, (_, i) => ({ q: '问' + (i + 1), a: '答' + (i + 1) })),
  }
}
function edge(c: Card, parent?: Card): Mark {
  return {
    id: 'm' + c.id,
    kind: parent ? 'card' : 'pdf',
    text: parent?.content ?? '原文',
    createdAt: 1,
    depth: c.depth,
    targetCardId: c.id,
    ownerCardId: parent?.id,
    pages: parent ? undefined : [{ page: 53, rects: [] }],
    fork: parent && snapshotFork(parent, 0, 0, 0),
  }
}
test('每条父边独立封存轮次，分叉时未完成或失败的轮次不因后来完成而泄漏', () => {
  const a = card(1, 8),
    b = card(2, 3),
    c = card(3)
  a.followups[4].pending = true
  a.followups[5].failed = true
  const m2 = edge(b, a)
  m2.fork = snapshotFork(a, 2, 3, 15)
  const ws = { cards: { 1: a, 2: b, 3: c }, marks: { m1: edge(a), m2, m3: edge(c, b) } }
  a.followups[4].pending = false
  a.followups.push({ q: '另问', a: '新特例' })
  b.followups.push({ q: '另问', a: '新假设' })
  const path = branchPath(ws, '3')
  assert.deepEqual(
    path.map((p) => p.turns.map((t) => t.n)),
    [[0, 1, 2, 3, 4, 7, 8], [0, 1, 2, 3], [0]],
  )
  assert.deepEqual(path[0].selected, [2, 3])
  assert.equal(path[0].source?.pages?.[0].page, 53)
})
test('旧存档只继承唯一命中的追问，重复、孤儿或循环不猜测', () => {
  const a = card(1, 3),
    b = card(2)
  const m = edge(b, a)
  delete m.fork
  m.text = '答2'
  const ws = { cards: { 1: a, 2: b }, marks: { m2: m } }
  assert.deepEqual(
    branchPath(ws, '2')[0].turns.map((t) => t.n),
    [0, 2],
  )
  a.followups[0].a = '答2'
  assert.deepEqual(
    branchPath(ws, '2')[0].turns.map((t) => t.n),
    [0],
  )
  a.parentId = '2'
  assert.equal(branchPath(ws, '2').length, 2)
  b.parentId = '99'
  assert.equal(branchPath(ws, '2').length, 1)
})

import { assemble } from '../src/context/assemble.ts'
test('分叉时仅传实际引用的本轮出处，去掉未引用候选和后来追加的追问', () => {
  const parent = card(1, 1), child = card(2)
  child.status = 'streaming'
  const mark = edge(child, parent)
  mark.fork = snapshotFork(parent, 1, 1, 0)
  const ref = { id: 'E1', docId: 'doc', version: 'v1', page: 18, offset: 2, length: 1, snippet: '字', before: '', after: '' }
  parent.followups[0].a = '引用 [E1]'
  parent.followups[0].report = { total: 100, requests: 1, limit: null, sources: [ref, { ...ref, id: 'E2', page: 19 }] }
  parent.followups.push({ q: '后来的问题', a: '答复 [E1]' })
  const { context } = assemble({ cards: { 1: parent, 2: child }, marks: { m2: mark } }, '2', '它指什么？')
  assert.deepEqual(context.clue, { id: '1', n: 1, refs: [{ docId: 'doc', version: 'v1', page: 18, offset: 2 }] })
})
test('长 PDF 划线保留中部与第 33 页，历史仍按当前分支和相关性筛选', () => {
  const one = card(1, 100)
  const mark = edge(one)
  mark.text = '前文。'.repeat(2000) + '唯一条件' + '后文。'.repeat(2000)
  mark.pages = Array.from({ length: 33 }, (_, i) => ({ page: i + 1, rects: [] }))
  const ws = { cards: { 1: one, 2: card(2) }, marks: { m1: mark } }
  const { context, followups } = assemble(ws, '1', '继续')
  assert.equal(context.quote, mark.text)
  assert.equal(context.pages?.at(-1)?.page, 33)
  assert.equal(followups.length, 4)
  assert.ok(context.items.every(item => item.id === '1'))
})
test('100 轮后取回第 13 轮，额外 200 个分支不影响请求，明确比较才跨分支', () => {
  const one = card(1, 100)
  one.followups[12] = { q: '用抛硬币举例', a: '正面为蓝色' }
  const ws = { cards: { 1: one } as Record<string, Card>, marks: {} }
  const ask = (q: string) => assemble(ws, '1', q)
  const base = ask('之前那个硬币为什么用蓝色？')
  assert.equal(base.context.items.find((t) => t.kind === 'hit')?.n, 13)
  assert.match(JSON.stringify(ask('回顾第13轮')), /正面为蓝色/)
  assert.ok(ask('第十三轮说了什么？').context.items.some((t) => t.kind === 'named' && t.n === 13))
  for (let i = 2; i <= 201; i++) ws.cards[i] = { ...card(i), parentId: '1', content: '无关硬币' + i }
  assert.deepEqual(ask('之前那个硬币为什么用蓝色？'), base)
  assert.match(JSON.stringify(ask('跟卡片#201比较')), /无关硬币201/)
  assert.doesNotMatch(JSON.stringify(ask('跟卡片#201比较')), /无关硬币200/)
  delete ws.cards['201']
  assert.match(JSON.stringify(ask('跟卡片#201比较')), /找不到/)
})
test('12 层后保留根条件、源页和每条边的划线，分叉后内容不会自动跟入', () => {
  const ws = { cards: {} as Record<string, Card>, marks: {} as Record<string, Mark> }
  for (let i = 1; i <= 12; i++) {
    const c = card(i)
    ws.cards[i] = c
    ws.marks['m' + i] = edge(c, ws.cards[i - 1])
    if (i > 1) ws.marks['m' + i].text = '独立选段' + i
  }
  ws.cards[1].followups.push({ q: '后来那个特例', a: '特例答案' })
  const ask = (q: string) => JSON.stringify(assemble(ws, '12', q))
  const normal = ask('最初讲解了什么？')
  assert.match(normal, /讲解1"/)
  assert.match(normal, /独立选段6/)
  assert.match(normal, /"page":53/)
  assert.doesNotMatch(normal, /特例答案/)
  assert.match(ask('对比卡片#1后来那个特例'), /特例答案/)
})

test('长期记忆保留最新条件、纠正和分段摘要，不向分叉前泄漏更正内容', () => {
  const a = card(1, 12),
    b = card(2)
  a.followups[0].q = '设定样本量为 40'
  const ws = { cards: { 1: a, 2: b }, marks: { m2: edge(b, a) } }
  a.followups.push({ q: '更正，样本量改为 70', a: '好的' }, ...card(1, 60).followups)
  const here = assemble(ws, '1', '现在呢？').context
  assert.ok(here.items.some((t) => t.kind === 'constraint' && t.q.includes('70')))
  assert.ok(here.items.some((t) => t.kind === 'note'))
  const then = assemble(ws, '2', '当时呢？').context
  assert.ok(then.items.some((t) => t.q.includes('40')))
  assert.doesNotMatch(JSON.stringify(then), /样本量改为 70/)
  assert.ok(then.items.some((t) => t.kind === 'notice' && t.a.includes('更正')))
})

import { compress, cancelCompression } from '../src/context/memory.ts'

test('分段提炼默认零调用，异常、取消、晚到或越界均不覆盖原文', async (t) => {
  let mode: string | null = null
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => mode } })
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'localStorage')
  })
  let calls = 0,
    saved: Card | undefined
  let send: (s: string) => void = () => {}
  t.mock.method(globalThis, 'fetch', async () => {
    calls++
    return new Promise<Response>((resolve) => {
      send = (s) => resolve(new Response(s))
    })
  })
  let item = card(1, 10)
  const run = () =>
    compress(
      item,
      () => item,
      (c) => {
        saved = c
      },
    )
  await run()
  assert.equal(calls, 0)
  mode = 'chatgpt'
  for (const bad of ['', '{}', '{"picks":[7]}', '{"picks":[2,5,6]}']) {
    const work = run()
    send(bad)
    await work
    assert.equal(saved, undefined)
  }
  const slow = run()
  await run()
  assert.equal(calls, 5)
  cancelCompression(new Map([['1', 0]]))
  send('{"picks":[1]}')
  await slow
  assert.equal(saved, undefined)
  const late = run()
  item = card(1, 10)
  send('{"picks":[2]}')
  await late
  assert.equal(saved, undefined)
  const ok = run()
  send('{"picks":[2]}')
  await ok
  assert.deepEqual((saved as unknown as Card).followups[5].digest, { from: 1, picks: [2] })
})
test('随机树对照从叶到根的每段有效轮次，刷新后不变', () => {
  let seed = 31
  const random = (n: number) => {
    seed = (1664525 * seed + 1013904223) >>> 0
    return seed % n
  }
  for (let r = 0; r < 120; r++) {
    const ws = { cards: {} as Record<string, Card>, marks: {} as Record<string, Mark> }
    const expected = new Map<string, number[]>()
    for (let i = 1; i <= 22; i++) {
      const c = card(i, 1 + random(20))
      const parent = i > 1 ? ws.cards[1 + random(i - 1)] : undefined
      c.parentId = parent?.id ?? null
      const mark = edge(c, parent)
      if (parent) {
        const cut = random(parent.followups.length + 1)
        const skip = random(cut) + 1
        mark.fork = { start: 0, end: 0, offset: 0, cutoff: cut, excluded: [skip] }
        expected.set(
          c.id,
          Array.from({ length: cut + 1 }, (_, j) => j).filter((n) => n !== skip),
        )
      }
      ws.cards[i] = c
      ws.marks[mark.id] = mark
    }
    const path = branchPath(JSON.parse(JSON.stringify(ws)), '22')
    for (let j = 1; j < path.length; j++)
      assert.deepEqual(
        path[j - 1].turns.map((t) => t.n),
        expected.get(path[j].card.id),
      )
  }
})

test('30 道标注题：24 道问答检索和 6 道证据不足场景', () => {
  const a = card(1, 100)
  const examples: [number, string, string, string][] = [
    [1, '抛硬币', '两次正面朝上', '之前硬币的例子呢？'],
    [3, '蓝球', '从袋里摸球', '蓝球出现几次？'],
    [7, '如何分层抽样', '按年级抽样', '分层调查的依据？'],
    [8, '样本空间', '列出四个结果', '四个结果是从哪里来的？'],
    [9, '图 2.3', '箱线图', '2.3 说明什么？'],
    [12, '置信区间', '重复抽样', '置信水平呢？'],
    [13, '均值', '样本均值是 37', '第13轮怎么回答的？'],
    [15, 'standard error', 'se=2', 'STANDARD ERROR 是多少？'],
    [17, '中心极限定理', '近似正态', '为什么能近似正态？'],
    [20, '回归系数', '斜率为负', '回归里的斜率怎么解释？'],
    [21, '柯西分布', '期望不存在', '柯西的期望呢？'],
    [22, '几何分布', '抛到首次成功', '“首次成功”是什么意思？'],
    [28, '自由度', '少一个参数', '自由度为什么少一？'],
    [30, '卡方检验', '列联表', '列联表怎么算？'],
    [35, '论文样本', '城市居民', '论文里的居民来自哪里？'],
    [39, '作者原话', '松石编号 ZB-47', 'ZB-47 是什么？'],
    [41, '相关系数', '排除离群点', '相关性会受离群点影响吗？'],
    [42, '条件概率', '分母是边缘概率', '分母为什么取边缘概率？'],
    [50, '泊松过程', '单位时间到达率', '泊松的到达率？'],
    [57, '机器学习', '交叉验证', '如何做交叉验证？'],
    [62, '缺失值处理', '采用中位数插补', '缺失数据为什么用中位数？'],
    [71, '大数定律', '频率收敛', '前面的收敛是什么？'],
    [80, '时间序列', '自相关性', '时间序列怎么分析？'],
    [91, '二项分布', '离散随机变量', '第 91 轮的例子？'],
  ]
  for (const [n, q, answer] of examples) a.followups[n - 1] = { q, a: answer }
  const ws = { cards: { 1: a }, marks: {} }
  const missed = examples.filter(
    ([n, , , q]) =>
      !assemble(ws, '1', q)
        .context.items.filter((t) => ['named', 'hit'].includes(t.kind))
        .slice(0, 3)
        .some((t) => t.n === n),
  )
  assert.deepEqual(
    missed.map((row) => row[0]),
    [],
  )
  for (const q of ['第101轮', '第501轮', '卡片#200', '卡片#3', '对比卡片#10', '回顾第777次追问']) {
    const rows = assemble(ws, '1', q).context.items
    assert.ok(rows.some((t) => t.kind === 'notice' && t.a.includes('找不到')))
    assert.ok(!rows.some((t) => t.kind === 'named' || t.kind === 'compare'))
  }
})
