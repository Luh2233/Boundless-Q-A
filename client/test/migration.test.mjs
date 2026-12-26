import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mergeHistory } from '../../tools/merge-history.mjs'
import { commit } from '../../tools/migration-ui.mjs'

const base = 'wujie-wenda:question-canvas'
const chats = 'wujie-wenda:conversations'
const maps = 'wujie-wenda:knowledge-maps'
const raw = (title, id = 'original') => ({
  [id === 'original' ? base : base + ':' + id]: JSON.stringify({
    cards: [{ id: '1', question: title, followups: [{ q: '问', a: title }] }], marks: [{ id: 'm' }], cardSeq: 5,
  }),
  [chats]: JSON.stringify([{ id, title }]),
  [maps]: JSON.stringify([{ id: 'chat:' + id, title, excludedIds: ['3'], nodes: [{ id: '1', points: title, content: title, question: title, followups: [] }] }]),
})
test('编号相同的独立对话及其导图一起改号，保留双方原始画布和手改内容', () => {
  const a = raw('甲'), b = raw('乙')
  const result = mergeHistory(a, b)
  const merged = { ...b, ...result.writes }
  assert.equal(merged[base], b[base])
  assert.equal(merged[base + ':5173-original'], a[base])
  assert.deepEqual(JSON.parse(merged[maps]).map(m => [m.id, m.nodes[0].points, m.excludedIds]),
    [['chat:original', '乙', ['3']], ['chat:5173-original', '甲', ['3']]])
  assert.deepEqual(result.merged, { chats: 2, cards: 2, marks: 2, followups: 2, maps: 2, nodes: 2 })
  assert.deepEqual(mergeHistory(a, merged).writes, {})
  assert.equal(mergeHistory(a, a).merged.chats, 1)
})
test('没有索引的旧画布可找回，独立导图和同文档的两份手改快照都保留', () => {
  const a = raw('甲', 'old'), b = raw('乙')
  delete a[chats]
  delete a[maps]
  a['wujie-wenda:knowledge'] = JSON.stringify([{ id: 'old-1', docId: 'd', title: '研究', nodes: [{ id: '1', points: '手写' }] }])
  b[maps] = JSON.stringify([{ id: 'pdf:d', title: '研究', nodes: [{ id: '1', points: '另一个版本', content: '正文', question: '问题', followups: [] }] }])
  const { writes } = mergeHistory(a, b)
  assert.equal(JSON.parse(writes[chats]).length, 2)
  const [original, copy] = JSON.parse(writes[maps])
  assert.equal(original.nodes[0].points, '另一个版本')
  assert.equal(copy.nodes[0].points, '手写')
  assert.equal(copy.sourceMapId, 'pdf:d')
  assert.notEqual(copy.id, original.id)
  assert.throws(() => mergeHistory({ [maps]: '[' }, b))
})
test('写入任一项失败时恢复之前的值，合并不覆盖预览后新增的内容', () => {
  const before = raw('乙'), { writes } = mergeHistory(raw('甲'), before)
  for (const fail of Object.keys(writes)) {
    const storage = new Map(Object.entries(before))
    const adapter = { getItem: k => storage.get(k) ?? null, removeItem: k => storage.delete(k),
      setItem(k, v) { if (k === fail) throw Error('quota'); storage.set(k, v) } }
    assert.throws(() => commit(adapter, before, writes), /quota/)
    assert.deepEqual(Object.fromEntries(storage), before)
    storage.set(chats, 'other')
    assert.throws(() => commit(adapter, before, writes))
    assert.equal(storage.get(chats), 'other')
  }
})

const collections = 'wujie-wenda:knowledge'
const oldTopic = (id, points) => ({
  id, docId: 'pdf', title: '同一段划线', nodes: [
    { id: '1', reviewQuestion: '问' + points, content: '原回答', points, followups: [{ q: '再问', a: '追答' }] },
    { id: '2', ownerCardId: '1', question: '追问', content: '正文' },
  ],
})

test('旧版合并标记只覆盖已迁移对话，修复同时存在的旧收藏时不重放对话，也不覆盖后续手改', () => {
  const source = { ...raw('旧对话'), [collections]: JSON.stringify([oldTopic('a', '甲'), oldTopic('b', '乙')]) }
  const first = mergeHistory(source, {})
  assert.equal(first.recovered, 2)
  const target = { ...raw('合并后手改'), ['wujie-wenda:merged-5173']: first.writes['wujie-wenda:merged-5173'] }
  const repair = mergeHistory(source, target)
  assert.equal(repair.recovered, 2)
  assert.deepEqual(Object.keys(repair.writes).sort(), [maps, 'wujie-wenda:merged-legacy-v2'])
  const [live, a, b] = JSON.parse(repair.writes[maps])
  assert.deepEqual(live, JSON.parse(target[maps])[0])
  assert.notEqual(a.id, b.id)
  assert.notEqual(a.title, b.title)
  for (const [map, points] of [[a, '甲'], [b, '乙']]) {
    assert.equal(map.sourceMapId, 'pdf:pdf')
    assert.equal(map.nodes[1].parentId, '1')
    assert.equal(map.nodes[0].points, points)
    assert.equal(map.nodes[0].reviewQuestion, '问' + points)
    assert.equal(map.nodes[0].followups[0].a, '追答')
  }
  const after = { ...target, ...repair.writes }
  assert.deepEqual(mergeHistory(source, after).writes, {})
  after[maps] = JSON.stringify([live, b])
  assert.deepEqual(mergeHistory(source, after).writes, {})
})

test('两端旧收藏同编号同内容只留一次，独立修改保留两个版本', () => {
  const port = points => ({ [collections]: JSON.stringify([oldTopic('same', points)]) })
  assert.equal(mergeHistory(port('甲'), port('甲')).merged.nodes, 2)
  const plan = mergeHistory(port('甲'), port('乙'))
  assert.deepEqual(JSON.parse(plan.writes[maps]).map(m => m.nodes[0].points), ['乙', '甲'])
  assert.equal(plan.merged.nodes, 4)
})

test('拒绝重复节点、父子循环和不可显示字段，禁止写入不可用导图', () => {
  const bad = oldTopic('bad', '保留')
  for (const patch of [{ id: '2' }, { parentId: '2' }, { reviewQuestion: {} }, { followups: [null] }]) {
    const topic = { ...bad, nodes: [{ ...bad.nodes[0], ...patch }, bad.nodes[1]] }
    assert.throws(() => mergeHistory({ [collections]: JSON.stringify([topic]) }, raw('现有')))
  }
})
