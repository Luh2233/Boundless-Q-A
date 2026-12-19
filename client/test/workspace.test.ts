import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import { useStore, completedFollowups } from '../src/store.ts'
import { startKnowledgeSync, useLibrary, knowledgeQuestion, summarizeMap, useMapGeneration } from '../src/knowledge/library.ts'
import { zoomAround } from '../src/geom.ts'
import type { Card, Mark } from '../src/types.ts'

// Node's test runner isolates each file. Keep all storage, HTTP and frame callbacks in memory.
const saved = new Map<string, string>()
let frame: (() => void) | undefined
const paint = () => { const next = frame; frame = undefined; next?.() }
const store = useStore.getState
const card = (id: string, parentId: string | null = null): Card => ({
  id, parentId, status: 'done', title: id, content: '正文', sourceText: id, sourceMarkId: null,
  x: 10, y: 20, width: 420, height: 200, depth: 1, createdAt: 1, fontScale: 1, memo: null, followups: [],
})
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
  getItem: (key: string) => saved.get(key) ?? null,
  setItem: (key: string, value: string) => saved.set(key, value),
  removeItem: (key: string) => saved.delete(key),
} })
Object.assign(globalThis, {
  document: {
    getSelection: () => null, querySelectorAll: () => [], querySelector: () => null,
    getElementById: () => ({ getBoundingClientRect: () => ({ width: 1200, height: 900, left: 0, top: 0 }) }),
  },
  window: { matchMedia: () => ({ matches: true }) },
  requestAnimationFrame: (fn: () => void) => { frame = fn; return 1 },
})
test.beforeEach(() => {
  saved.clear()
  useStore.setState(useStore.getInitialState(), true)
  useLibrary.setState(useLibrary.getInitialState(), true)
})

test('穷举 1–6 张卡片的每种有序父子关系及每个删除点，标注和后代同步清理', () => {
  function visit(parents: (string | null)[]) {
    const cards = Object.fromEntries(parents.map((parent, i) => [String(i + 1), card(String(i + 1), parent)]))
    const marks = Object.fromEntries(Object.values(cards).map(({ id, parentId }) => [id, {
      id, kind: parentId ? 'card' : 'pdf', ownerCardId: parentId ?? undefined, targetCardId: id,
      depth: 1, createdAt: 1, text: '标注',
    } as Mark]))
    for (const root of Object.keys(cards)) {
      useStore.setState({ cards, marks })
      // Independent oracle: walk upwards from every candidate instead of expanding children.
      const kept = Object.keys(cards).filter(id => {
        for (let p: string | null = id; p; p = cards[p].parentId) if (p === root) return false
        return true
      })
      store().deleteCard(root)
      assert.deepEqual(Object.keys(store().cards), kept)
      assert.deepEqual(Object.keys(store().marks), kept)
    }
    if (parents.length < 6) for (const parent of [null, ...Object.keys(cards)]) visit([...parents, parent])
  }
  visit([])
})

test('两个画布的缩放中心不漂移，八个拖动方向保持对侧边界，字号与 PDF 高度独立', () => {
  for (const delta of [-5000, -90, 0, 110, 6000]) {
    for (const [min, max] of [[0.15, 4], [0.25, 2.5]]) {
      for (const scale of [min, 1, max]) {
        const view = { x: -42, y: 201, scale }
        const next = zoomAround(view, Math.exp(delta / 100), 36, 73, min, max)
        assert.ok(next.scale >= min && next.scale <= max)
        for (const [axis, pivot] of [['x', 36], ['y', 73]] as const) {
          assert.ok(Math.abs((pivot - view[axis]) / scale - (pivot - next[axis]) / next.scale) < 1e-9)
        }
      }
    }
    for (const h of [-1, 0, 1]) for (const v of [-1, 0, 1]) {
      useStore.setState({ cards: { '1': card('1') } })
      store().resizeCard('1', {
        width: h ? 420 + h * delta : undefined, height: v ? 200 + v * delta : undefined,
        fixedRight: h < 0 ? 430 : undefined, fixedBottom: v < 0 ? 220 : undefined,
      })
      const { viewport, pdfNode } = store()
      store().setCardFontScale('1', delta)
      store().resizePdfHeight(500 + delta, 700)
      const c = store().cards['1']
      assert.equal(h < 0 ? c.x + c.width : c.x, h < 0 ? 430 : 10)
      assert.equal(v < 0 ? c.y + c.height! : c.y, v < 0 ? 220 : 20)
      assert.ok(c.width >= 300 && c.width <= 1000 && c.height! >= 160 && c.height! <= 1200)
      assert.equal(store().pdfNode.width, pdfNode.width)
      assert.equal(store().pdfNode.y + store().pdfNode.height!, 700)
      assert.equal(store().viewport, viewport)
    }
  }
})

test('流式完成、失败、断开、删除或切换对话与任意绘制顺序交错都不串卡、不复活', async t => {
  const fetch = t.mock.method(globalThis, 'fetch')
  for (const end of ['done', 'error', 'disconnect', 'delete', 'switch']) for (let mask = 0; mask < 8; mask++) {
    useStore.setState({ cards: {}, cardSeq: 0, conversationId: 'old', doc: null })
    let controller!: ReadableStreamDefaultController
    fetch.mock.mockImplementationOnce(async () => new Response(new ReadableStream({ start(c) { controller = c } })))
    const pending = store().ask('问题')
    const send = (event: object) => controller.enqueue(Buffer.from('data: ' + JSON.stringify(event) + '\r\n'))
    for (const [i, text] of ['一', '二', '三'].entries()) {
      send({ type: 'delta', text })
      await tick()
      if (mask & (1 << i)) paint()
    }
    if (end === 'delete') store().deleteCard('1')
    if (end === 'switch') {
      saved.set('wujie-wenda:question-canvas:new', JSON.stringify({ cards: [card('1')], marks: [], cardSeq: 0 }))
      store().switchConversation('new')
    }
    if (end !== 'disconnect') send({ type: end === 'error' ? 'error' : 'done' })
    controller.close()
    await pending
    paint()
    const result = store().cards['1']
    if (end === 'delete') assert.equal(result, undefined)
    else if (end === 'switch') {
      assert.equal(result.content, '正文')
      assert.equal(store().cardSeq, 1)
    } else {
      assert.equal(result.status, end === 'done' ? 'done' : 'error')
      assert.equal(result.content, '一二三')
    }
  }
})

test('已归档的编号在重导 PDF 后不会重用，成功追问才同步且保留人工摘要', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response('data: {"type":"delta","text":"答案"}\ndata: {"type":"done"}'))
  const stop = startKnowledgeSync()
  t.after(stop)
  for (const seq of [1, 8, 31]) {
    const id = 'doc' + seq
    const old = { id: String(seq), parentId: null, question: '旧问题', content: '原答', excerpt: '', followups: [], points: '手写', editedPoints: true }
    useLibrary.setState({ maps: [{ id: 'pdf:' + id, title: id, nodes: [old] }] })
    useStore.setState({ doc: { id, title: id, pages: [] }, cards: {}, cardSeq: 0 })
    assert.equal(store().cardSeq, seq)
    const key = String(seq + 1)
    const item = card(key)
    item.followups = [{ q: '失败', a: '错误', failed: true }, { q: '未完成', a: '', pending: true }]
    useStore.setState({ cards: { [key]: item }, cardSeq: seq + 1 })
    const nodes = () => useLibrary.getState().maps[0].nodes
    await store().followup(key, '问')
    paint()
    assert.deepEqual(nodes()[0], old)
    assert.deepEqual(nodes()[1].followups, [{ q: '问', a: '答案' }])
    useLibrary.getState().update('pdf:' + id, map => ({ ...map, nodes: [old, { ...nodes()[1], editedPoints: true, points: '新手写' }] }))
    await store().followup(key, '再问')
    paint()
    assert.equal(nodes()[1].points, '新手写')
    assert.deepEqual(nodes()[1].followups, completedFollowups(store().cards[key]))
    store().deleteCard(key)
    assert.equal(nodes().length, 2)
    useStore.setState({ doc: null })
    assert.equal(nodes().length, 2)
  }
})

test('并发追问按各自位置拼接，乱序结束或失败不污染下一次请求', async t => {
  const calls: { body: { followups: unknown[] }, send: (event: object) => void }[] = []
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => new Response(new ReadableStream({
    start(c) {
      calls.push({ body: JSON.parse(String(init.body)), send: event => c.enqueue(Buffer.from('data: ' + JSON.stringify(event) + '\n')) })
    },
  })))
  for (const order of [[0, 1], [1, 0]]) for (const bad of [-1, 0, 1]) {
    calls.length = 0
    useStore.setState({ cards: { '1': card('1') }, setToast: () => {} })
    const pending = [store().followup('1', '问0'), store().followup('1', '问1')]
    assert.deepEqual(calls[1].body.followups, [])
    for (const i of order) calls[i].send({ type: 'delta', text: '答' + i })
    await tick()
    paint()
    for (const i of order) {
      calls[i].send({ type: 'delta', text: '尾' })
      calls[i].send({ type: bad === i ? 'error' : 'done' })
      await pending[i]
    }
    const last = store().followup('1', '再问')
    assert.deepEqual(calls[2].body.followups, [0, 1].filter(i => i !== bad).map(i => ({ q: '问' + i, a: '答' + i + '尾' })))
    calls[2].send({ type: 'delta', text: '再答' })
    calls[2].send({ type: 'done' })
    await last
    paint()
    assert.ok(store().cards['1'].followups.every(f => !f.pending))
  }
})

test('提炼失败不无限请求，订阅不自动请求，提炼迟到不覆盖手动修改', async t => {
  const id = 'chat:map'
  const node = { id: '1', parentId: null, question: '问题', content: '正文', excerpt: '', followups: [], points: '' }
  const lib = useLibrary.getState
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('额外请求') })
  for (const output of ['', '{', '{"points":[]}', '{"points":[null,"  "]}']) {
    useLibrary.setState({ maps: [{ id, title: 'title', nodes: [node] }] })
    fetch.mock.resetCalls()
    fetch.mock.mockImplementationOnce(async () => Response.json({ mode: 'chatgpt' }))
    await summarizeMap(id, { automatic: true })
    assert.equal(fetch.mock.callCount(), 1)
    fetch.mock.mockImplementationOnce(async () => Response.json({ mode: 'chatgpt' }))
    fetch.mock.mockImplementationOnce(async () => new Response(output), 2)
    await summarizeMap(id)
    assert.equal(fetch.mock.callCount(), 3)
    assert.ok(useMapGeneration.getState().jobs[id].error)
    assert.equal(lib().maps[0].nodes[0].points, '')
  }
  fetch.mock.mockImplementationOnce(async () => Response.json({ mode: 'api' }))
  fetch.mock.mockImplementationOnce(async () => {
    lib().update(id, map => ({ ...map, nodes: [{ ...node, points: '编辑后', editedPoints: true }] }))
    return Response.json({ points: ['过期内容'] })
  }, fetch.mock.callCount() + 1)
  await summarizeMap(id)
  assert.equal(lib().maps[0].nodes[0].points, '编辑后')
})

test('复习问句根据父问题补全主语，尊重用户改写且不强行套用例子', () => {
  for (const subject of ['日历', '天文历法', 'AI']) for (const topic of ['起源', '由来']) {
    const node = { id: '1', parentId: null, question: '### ' + topic + '是什么', parentTitle: subject + '有几种？',
      content: '正文', excerpt: '阳历', followups: [], points: '' }
    assert.equal(knowledgeQuestion(node), subject + '的' + topic + '是什么？')
    assert.equal(knowledgeQuestion({ ...node, reviewQuestion: '手写' }), '手写')
  }
})

test('存储空间不足时先丢弃可重建的记忆索引，仍无法保存时提示用户',t=>{
  const original=card('1')
  original.followups=[{q:'原问',a:'原答',digest:{from:1,picks:[1]}}]
  const warnings:string[]=[]
  useStore.setState({cards:{1:original},setToast:m=>warnings.push(m)})
  t.mock.method(localStorage,'setItem',(k:string,v:string)=>{
    if(v.includes('digest') || k.endsWith(':other')) throw new Error('quota')
    saved.set(k,v)
  })
  store().switchConversation('other')
  const record=JSON.parse(saved.get('wujie-wenda:question-canvas')!)
  assert.deepEqual(record.cards[0].followups,[{q:'原问',a:'原答'}])
  assert.equal(warnings.length,0)
  useStore.setState({cards:{1:original}})
  store().switchConversation('next')
  assert.ok(warnings.some(w=>w.includes('尚未保存')))
})
