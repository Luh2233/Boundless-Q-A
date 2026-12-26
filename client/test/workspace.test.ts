import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import { useStore, completedFollowups } from '../src/store.ts'
import { legacyFromBackup } from '../src/knowledge/legacy.ts'
import { restoreCollections, startKnowledgeSync, useLibrary, knowledgeQuestion, summarizeMap, useMapGeneration } from '../src/knowledge/library.ts'
import { matchesCitation } from '../src/pdf/citation.ts'
import { snapshotOrigin } from '../src/knowledge/origin.ts'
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
  useMapGeneration.setState({ jobs: {} })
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

test('按原始轮次保留真实选段，重复语句、旧数据和错位文档不补猜上下文', () => {
  const parent = card('1')
  parent.content = '首答中有原句。'
  parent.followups = Array.from({ length: 13 }, (_, i) => ({ q: '问', a: '追问' + (i + 1) + '有原句。', failed: i === 1 }))
  const mark: Mark = { id: 'm', kind: 'card', ownerCardId: '1', text: '原句', depth: 2, targetCardId: '2', createdAt: 0 }
  assert.equal(snapshotOrigin(mark, parent)?.context, undefined)
  for (const n of [0, 13]) {
    mark.fork = { start: n, end: n, offset: 4, cutoff: 13, excluded: [2] }
    assert.deepEqual(snapshotOrigin(mark, parent)?.context, { before: n ? '追问13有' : '首答中有', after: '。' })
  }
  parent.followups[12].a += '这里也有原句。'
  assert.equal(snapshotOrigin(mark, parent)?.context, undefined)
  mark.context = { before: '这里也有', after: '。' }
  assert.deepEqual(snapshotOrigin(mark, parent)?.context, mark.context)
  assert.equal(snapshotOrigin(mark, card('2')), undefined)
  const pdf: Mark = { ...mark, kind: 'pdf', context: undefined, version: 'v', text: '跨 页', pages: [
    { page: 1, offset: 2, length: 1, rects: [] }, { page: 2, offset: 0, length: 1, rects: [] },
  ] }
  const doc = { id: 'a', version: 'v', title: '论文', pages: [{ index: 0, text: '发生 跨' }, { index: 1, text: '页了。' }] }
  assert.deepEqual(snapshotOrigin(pdf, undefined, doc)?.context, { before: '发生 ', after: '了。' })
  assert.equal(snapshotOrigin(pdf, undefined, { ...doc, version: 'old' })?.context, undefined)
  assert.equal(snapshotOrigin({ ...pdf, text: '错误' }, undefined, doc)?.context, undefined)
})

test('重复导入、刷新和切换零新增提炼，新增两级和追问按变更提炼，关窗后手写分支仍保留', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const requests: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/config') return Response.json({ mode: 'api', hasKey: true })
    const { question } = JSON.parse(String(init.body))
    requests.push(question)
    return Response.json({ points: ['摘要' + question] })
  })
  const id = 'chat:demo'
  const lib = useLibrary.getState
  const nodes = () => lib().maps[0].nodes
  const root = card('1')
  useStore.setState({ conversationId: 'demo', cards: { '1': root }, cardSeq: 3 })
  lib().importConversation('1')
  lib().importConversation('1')
  await tick()
  lib().importConversation('1')
  lib().setOpen(false)
  lib().setOpen(true)
  lib().select(id)
  const stop = startKnowledgeSync()
  t.after(stop)
  await tick()
  assert.deepEqual(requests, ['1'])
  const child = { ...card('2', '1'), question: '多久？' }
  const leaf = { ...card('3', '2'), question: '为什么？' }
  const sync = (cards: Record<string, Card>) => useStore.setState(s => ({ cards, answerVersion: s.answerVersion + 1 }))
  sync({ '1': root, '2': child, '3': leaf, '4': { ...card('4'), status: 'error' } })
  await tick()
  assert.deepEqual(requests, ['1', '多久？', '为什么？'])
  lib().update(id, map => ({ ...map, nodes: map.nodes.map(n => n.id === '2'
    ? { ...n, editedPoints: true, editedQuestion: true, points: '手写摘要', reviewQuestion: '手写问题' } : n) }))
  const followups = [{ q: '追问', a: '补充' }, { q: '失败', a: '错误', failed: true }]
  sync({ '1': root, '2': { ...child, followups }, '3': { ...leaf, followups } })
  await tick()
  t.mock.timers.tick(1000)
  sync({ '1': root })
  lib().importConversation('1')
  await tick()
  assert.deepEqual(requests, ['1', '多久？', '为什么？', '为什么？'])
  assert.equal(lib().maps.length, 1)
  assert.deepEqual(nodes().map(n => n.parentId), [null, '1', '2'])
  assert.equal(nodes()[1].points, '手写摘要')
  assert.equal(nodes()[1].originalQuestion, '多久？')
  assert.equal(nodes()[1].reviewQuestion, '手写问题')
  assert.deepEqual(nodes()[1].followups, [followups[0]])
  assert.deepEqual(JSON.parse(saved.get('wujie-wenda:knowledge-maps')!), JSON.parse(JSON.stringify(lib().maps)))
})

test('打开知识库默认跟随当前对话，引用返回保留正在浏览的另一张导图', () => {
  const lib = useLibrary.getState
  const node = { id: '1', parentId: null, question: '问题', content: '正文', excerpt: '', followups: [], points: '摘要' }
  const older = { id: 'chat:older', title: '旧对话的完整导图', nodes: [node, { ...node, id: '2', parentId: '1' }] }
  const newer = { id: 'chat:current', title: '当前对话的局部导图', nodes: [node] }
  // 与合并后的实际存储同形：较早合并进来的另一张导图排在第一位，当前对话的导图排在后面。
  useLibrary.setState({ maps: [older, newer], current: null, open: false })
  useStore.setState({ conversationId: 'current' })
  lib().openLibrary()
  assert.equal(lib().open, true)
  assert.equal(lib().current, newer.id)

  // 用户可在顶部选择器主动浏览另一张图；引用跳转恢复窗口时不能把选择改回当前对话。
  lib().select(older.id)
  lib().setOpen(false)
  assert.equal(lib().current, older.id)
  useStore.setState({ conversationId: 'another' })
  lib().setOpen(true)
  assert.equal(lib().current, older.id)
  lib().setOpen(false)

  // 再次从顶部显式打开，应回到当前对话的导图；当前对话没有导图时可继续浏览已有的图。
  useStore.setState({ conversationId: 'current' })
  lib().openLibrary()
  assert.equal(lib().current, newer.id)
  lib().setOpen(false)
  useStore.setState({ conversationId: 'without-map' })
  lib().openLibrary()
  assert.equal(lib().open, true)
  assert.equal(lib().current, newer.id)
})

test('同编号跨文档隔离，单条重试不会重跑其它节点，删除再导入后拒收旧响应', async t => {
  const lib = useLibrary.getState
  const node = { id: '1', parentId: null, question: '问题', content: '正文', excerpt: '', followups: [], points: '' }
  const a = { id: 'pdf:a', title: '甲', nodes: [node, { ...node, id: '2' }] }
  const b = { id: 'pdf:b', title: '乙', nodes: [{ ...node, content: '其它' }] }
  useLibrary.setState({ maps: [a, b] })
  const pending: ((res: Response) => void)[] = []
  t.mock.method(globalThis, 'fetch', async (url: string) => url === '/api/config' ? Response.json({ mode: 'api' })
    : new Promise<Response>(resolve => pending.push(resolve)))
  const run = summarizeMap(a.id, { ids: ['1'] })
  lib().select(b.id)
  await tick()
  pending[0](Response.json({ points: ['甲摘要'] }))
  await run
  assert.deepEqual(lib().maps[0].nodes.map(n => n.points), ['甲摘要', ''])
  assert.equal(lib().maps[1], b)
  const late = summarizeMap(a.id)
  await tick()
  lib().remove(a.id)
  useLibrary.setState({ maps: [b, a] })
  pending[1](Response.json({ points: ['旧响应'] }))
  await late
  assert.deepEqual(lib().maps, [b, a])
})

test('引用遇到空页、重复句、错误偏移或损坏的长度时不高亮', () => {
  const ref = { docId: 'a', version: '1', id: 'E1', page: 1, offset: 1, length: 2, snippet: '原 句', before: '', after: '' }
  assert.ok(matchesCitation('甲原句', ref))
  assert.ok(matchesCitation('甲原句乙原句', { ...ref, before: '甲' }))
  for (const text of ['', '原句', '甲原句乙原句', '甲原', '甲乙原句']) assert.equal(matchesCitation(text, ref), false)
  for (const length of [-1, 0, 1, 2.1, 3, NaN]) assert.equal(matchesCitation('甲原句', { ...ref, length }), false)
})

test('API 和订阅提炼遇到超时或断流后，可单独重试并保留原回答，取消不回写', async t => {
  const lib = useLibrary.getState
  const node = { id: '1', parentId: null, question: '问', content: '完整回答', excerpt: '', followups: [], points: '' }
  let mode = 'api'
  let fault = ''
  let signal: AbortSignal | null | undefined
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/config') return Response.json({ mode, hasKey: true })
    signal = init.signal
    assert.equal(JSON.parse(String(init.body)).expectedMode, mode)
    if (fault === 'timeout') return Response.json({ error: '上游超时' }, { status: 504 })
    if (fault === 'disconnect') return new Response('{"points":[')
    if (fault === 'cancel') return new Promise<Response>((_, reject) => signal!.addEventListener('abort', () => reject(Error('cancel'))))
    return Response.json({ points: ['成功'] })
  })
  for (mode of ['api', 'chatgpt']) {
    const id = 'chat:' + mode
    useLibrary.setState({ maps: [{ id, title: mode, nodes: [node, { ...node, id: '2' }] }] })
    for (fault of ['timeout', 'disconnect', '']) {
      await summarizeMap(id, { ids: ['1'] })
      const [first, second] = lib().maps[0].nodes
      assert.equal(first.points, fault ? '' : '成功')
      assert.equal(first.content, node.content)
      assert.equal(second.points, '')
      assert.equal(!!useMapGeneration.getState().jobs[id].error, !!fault)
    }
    fault = 'cancel'
    const task = summarizeMap(id)
    await tick()
    lib().remove(id)
    await task
    assert.ok(signal?.aborted)
    assert.equal(lib().maps.length, 0)
  }
})

test('知识库删除只作用于所选分支，重载、手动导入及原卡片新增子节点均不会恢复它', async t => {
  const id = 'chat:original'
  const lib = useLibrary.getState
  const cards = [card('1'), card('2', '1'), card('3', '2'), card('4')]
  const nodes = cards.map(c => ({ id: c.id, parentId: c.parentId, question: c.id, content: c.content,
    excerpt: '', points: '摘要', followups: [] }))
  const other = { id: 'pdf:other', title: '另一张图', nodes }
  useStore.setState({ conversationId: 'original', cards: Object.fromEntries(cards.map(c => [c.id, c])) })
  useLibrary.setState({ current: id, maps: [{ id, title: '原图', nodes, focusId: '3' }, other] })
  const ids = () => lib().maps[0].nodes.map(n => n.id)
  assert.equal(lib().removeBranch(id, 'missing'), false)
  assert.ok(lib().removeBranch(id, '2'))
  assert.deepEqual(ids(), ['1', '4'])
  assert.equal(lib().maps[0].focusId, undefined)
  assert.equal(lib().maps[1], other)
  assert.deepEqual(Object.values(store().cards), cards)
  saved.set('wujie-wenda:question-canvas', JSON.stringify({ cards, marks: [] }))
  useLibrary.setState({ maps: JSON.parse(saved.get('wujie-wenda:knowledge-maps')!) })
  const stop = startKnowledgeSync()
  t.after(stop)
  assert.deepEqual(ids(), ['1', '4'])
  lib().importConversation('1')
  assert.deepEqual(ids(), ['1', '4'])
  t.mock.method(globalThis, 'fetch', async () => Response.json({ mode: 'chatgpt' }))
  useStore.setState(s => ({ cards: { ...s.cards, '5': card('5', '3'), '6': card('6', '1') },
    answerVersion: s.answerVersion + 1 }))
  await tick()
  assert.deepEqual(ids(), ['1', '4', '6'])
  lib().removeBranch(id, '1')
  lib().removeBranch(id, '4')
  assert.equal(lib().current, other.id)
  assert.deepEqual(lib().maps, [other])
  assert.equal(Object.keys(store().cards).length, 6)
})

test('提炼中的分支被删除后，迟到响应和失败都不影响其他节点', async t => {
  const lib = useLibrary.getState
  const id = 'chat:running'
  let fail = false
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/config') return Response.json({ mode: 'api', hasKey: true })
    const { question } = JSON.parse(String(init.body))
    if (question === '今天周几') {
      lib().removeBranch(id, '1')
      if (fail) throw Error('断流')
    }
    return Response.json({ points: [question] })
  })
  for (fail of [false, true]) {
    const nodes = ['今天周几', '如何开发 Agent'].map((question, i) => ({
      id: String(i + 1), parentId: null, question, content: '回答', excerpt: '', points: '', followups: [],
    }))
    useLibrary.setState({ current: id, maps: [{ id, title: '原图', nodes }] })
    await summarizeMap(id)
    assert.deepEqual(lib().maps[0].nodes.map(n => n.points), ['如何开发 Agent'])
    assert.equal(useMapGeneration.getState().jobs[id].error, undefined)
  }
})

test('恢复备份只追加缺失收藏，空库可直接查看，不调用模型，其他标签页写入后拒绝覆盖', t => {
  const key = 'wujie-wenda:knowledge-maps'
  const lib = useLibrary.getState
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw Error('不应调用模型') })
  const topics = ['a', 'b'].map(id => ({ id, title: '原收藏', nodes: [
    { id: '3', question: '问题', excerpt: '划线', content: '讲解', points: '旧摘要' },
  ] }))
  const backup = (n: number) => legacyFromBackup(JSON.stringify({ 5173: {
    'wujie-wenda:knowledge': JSON.stringify(topics.slice(0, n)),
  } }))
  assert.throws(() => legacyFromBackup('{}'))
  assert.equal(restoreCollections(backup(1)).length, 1)
  const id = lib().maps[0].id
  assert.equal(lib().current, id)
  assert.ok(lib().update(id, map => ({ ...map, nodes: [{ ...map.nodes[0], points: '手改后' }] })))
  assert.equal(restoreCollections(backup(2)).length, 1)
  assert.equal(restoreCollections(backup(2)).length, 0)
  assert.deepEqual(JSON.parse(saved.get(key)!).map((m: { nodes: { points: string }[] }) => m.nodes[0].points), ['手改后', '旧摘要'])
  saved.set(key, '[]')
  assert.equal(lib().remove(id), false)
  assert.match(lib().saveError, /其他页面/)
  assert.equal(saved.get(key), '[]')
  assert.equal(fetch.mock.callCount(), 0)
})

test('存储损坏时只读保护，容量不足时不把未写入的收藏显示为恢复成功', async t => {
  const key = 'wujie-wenda:knowledge-maps'
  const raw = JSON.stringify({ 5173: { 'wujie-wenda:knowledge': JSON.stringify([
    { id: 'a', title: '原收藏', nodes: [{ id: '1', question: '问题', content: '正文' }] },
  ]) } })
  const snapshots = legacyFromBackup(raw)
  saved.set(key, '[')
  const path = '../src/knowledge/library.ts?invalid-storage'
  const broken = await import(path)
  assert.match(broken.useLibrary.getState().saveError, /读取失败/)
  assert.throws(() => broken.restoreCollections(snapshots), /读取失败/)
  assert.equal(saved.get(key), '[')
  saved.clear()
  useLibrary.setState({ open: true })
  t.mock.method(localStorage, 'setItem', () => { throw Error('quota') })
  assert.throws(() => restoreCollections(snapshots), /存储空间/)
  assert.equal(useLibrary.getState().maps.length, 0)
  assert.equal(saved.has(key), false)
})

test('待更新时保留可读旧摘要，订阅不在后台请求，失败后只重试本节点并更新依据', async t => {
  const id = 'chat:original'
  const lib = useLibrary.getState
  let count = 0
  const root = card('1')
  const old = { id:'1', parentId:null, question:'1', excerpt:'', content:'正文', followups:[], points:'旧摘要', evidence:[[0]] }
  useLibrary.setState({maps:[{id, title:'提炼', nodes:[old]}]})
  useStore.setState({conversationId:'original', cards:{1:root}})
  t.mock.method(globalThis, 'fetch', async (url:string, init:RequestInit) => {
    if (url === '/api/config') return Response.json({mode:'chatgpt'})
    const body = JSON.parse(String(init.body))
    assert.equal(body.reviewVersion, 1)
    assert.equal(body.followups[0].n, 2)
    assert.doesNotMatch(String(init.body), /失败内容|旧摘要/)
    count++
    return count === 1 ? Response.json({error:'模型暂不可用'},{status:503})
      : Response.json({points:['新摘要'],evidence:[[2]]})
  })
  const stop = startKnowledgeSync()
  t.after(stop)
  useStore.setState(s => ({cards:{1:{...root,followups:[
    {q:'失败',a:'失败内容',failed:true}, {q:'更正条件',a:'新解释'},
  ]}}, answerVersion:s.answerVersion+1}))
  await tick()
  const current = () => lib().maps[0].nodes[0]
  assert.equal(count,0)
  assert.equal(current().needsReview,true)
  assert.equal(current().points,'旧摘要')
  assert.deepEqual(current().turnNumbers,[2])
  useStore.setState({cards:{}})
  useLibrary.setState({maps:JSON.parse(saved.get('wujie-wenda:knowledge-maps')!)})
  await summarizeMap(id)
  assert.equal(current().points,'旧摘要')
  assert.equal(current().needsReview,true)
  await summarizeMap(id,{ids:['1']})
  assert.equal(current().points,'新摘要')
  assert.equal(current().needsReview,false)
  assert.deepEqual(current().evidence,[[2]])
  assert.equal(count,2)
})

test('多条摘要校验失败时继续处理后续节点，单条重试保留其他失败和旧摘要', async t => {
  const id = 'chat:partial'
  const nodes = ['1', '2', '3', '4'].map(question => ({
    id: question, parentId: null, question, content: '正文', excerpt: '', followups: [],
    points: question === '1' ? '旧摘要' : '', needsReview: question === '1',
  }))
  useLibrary.setState({ maps: [{ id, title: '测试', nodes }] })
  const job = () => useMapGeneration.getState().jobs[id]
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/config') return Response.json({ mode: 'chatgpt' })
    const { question } = JSON.parse(String(init.body))
    calls.push(question)
    if (calls.length <= 2) return Response.json({ error: '不可用' }, { status: question === '1' ? 422 : 413 })
    if (calls.length === 3) return Response.json({ points: [] })
    return Response.json({ points: ['新摘要'] })
  })
  await summarizeMap(id)
  assert.deepEqual(calls, ['1', '2', '3', '4'])
  assert.deepEqual(useLibrary.getState().maps[0].nodes.map(n => n.points), ['旧摘要', '', '', '新摘要'])
  assert.deepEqual([...job().failures.keys()], ['1', '2', '3'])
  await summarizeMap(id, { ids: ['1'] })
  assert.deepEqual([...job().failures.keys()], ['2', '3'])
  assert.equal(job().nodeId, '2')
  await summarizeMap(id)
  assert.deepEqual(calls, ['1', '2', '3', '4', '1', '2', '3'])
  assert.equal(job().failures.size, 0)
  assert.equal(job().error, undefined)
})

test('授权、配额和服务故障停止整批，不继续调用其余节点', async t => {
  let status = 0
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === '/api/config') return Response.json({ mode: 'chatgpt' })
    calls++
    return Response.json({ error: '暂不可用' }, { status })
  })
  for (status of [401, 403, 409, 429, 502, 503, 504]) {
    const id = 'chat:' + status
    const nodes = ['1', '2'].map(question => ({
      id: question, parentId: null, question, content: '正文', excerpt: '', followups: [], points: '',
    }))
    useLibrary.setState({ maps: [{ id, title: '测试', nodes }] })
    calls = 0
    await summarizeMap(id)
    assert.equal(calls, 1)
    assert.equal(useMapGeneration.getState().jobs[id].error, '暂不可用')
  }
})

test('连续追问实时同步，只提炼最终版本，手动重试和删除取消定时请求', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const id = 'chat:batch'
  const root = card('1')
  const lib = useLibrary.getState
  const current = () => lib().maps[0].nodes[0]
  useStore.setState({ conversationId: 'batch', cards: { 1: root } })
  useLibrary.setState({ maps: [{ id, title: '测试', nodes: [
    { id: '1', parentId: null, question: '1', content: '正文', excerpt: '', followups: [], points: '旧摘要' },
  ] }] })
  const calls: number[] = []
  let configs = 0
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/config') { configs++; return Response.json({ mode: 'api', hasKey: true }) }
    calls.push(JSON.parse(String(init.body)).followups.at(-1).n)
    return Response.json({ points: ['新摘要'] })
  })
  t.after(startKnowledgeSync())
  const add = (n: number) => useStore.setState(s => ({
    cards: { 1: { ...root, followups: Array.from({ length: n }, (_, i) => ({ q: '追问' + i, a: '答' + i })) } },
    answerVersion: s.answerVersion + 1,
  }))
  for (const n of [1, 2, 3]) {
    add(n)
    t.mock.timers.tick(700)
    await tick()
    assert.equal(current().followups.length, n)
    assert.equal(current().points, '旧摘要')
    assert.equal(configs, 0)
  }
  t.mock.timers.tick(300)
  await tick()
  assert.deepEqual(calls, [3])
  assert.equal(current().points, '新摘要')
  add(4)
  await summarizeMap(id)
  add(5)
  lib().remove(id)
  t.mock.timers.tick(2000)
  await tick()
  assert.deepEqual(calls, [3, 4])
  assert.equal(configs, 2)
})

test('提炼途中追加追问，拒收旧响应，订阅不沿用授权，额度不足取消排队更新', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const lib = useLibrary.getState
  const root = card('1')
  let mode = 'api'
  let calls = 0
  let reply: (value: Response) => void
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === '/api/config') return Response.json({ mode, hasKey: true })
    if (++calls === 1) return new Promise<Response>(resolve => { reply = resolve })
    return Response.json({ points: ['最新摘要'] })
  })
  for (const scenario of ['api', 'chatgpt', 'quota']) {
    calls = 0
    mode = scenario === 'chatgpt' ? scenario : 'api'
    const id = 'chat:' + scenario
    useStore.setState({ conversationId: scenario, cards: { 1: root } })
    useLibrary.setState({ maps: [{ id, title: '测试', nodes: [
      { id: '1', parentId: null, question: '1', content: '正文', excerpt: '', followups: [], points: '' },
    ] }] })
    const stop = startKnowledgeSync()
    const task = summarizeMap(id)
    await tick()
    useStore.setState(s => ({
      cards: { 1: { ...root, followups: [{ q: '补充', a: '新材料' }] } },
      answerVersion: s.answerVersion + 1,
    }))
    reply!(scenario === 'quota' ? Response.json({ error: '额度不足' }, { status: 429 }) : Response.json({ points: ['过期'] }))
    await task
    assert.equal(lib().maps[0].nodes[0].points, '')
    t.mock.timers.tick(1000)
    await tick()
    assert.equal(calls, scenario === 'api' ? 2 : 1)
    assert.equal(lib().maps[0].nodes[0].points, scenario === 'api' ? '最新摘要' : '')
    if (scenario === 'quota') assert.equal(useMapGeneration.getState().jobs[id].error, '额度不足')
    stop()
  }
})
