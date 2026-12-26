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
  [maps]: JSON.stringify([{ id: 'chat:' + id, title, excludedIds: ['3'], nodes: [{ id: '1', points: title }] }]),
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
  b[maps] = JSON.stringify([{ id: 'pdf:d', title: '研究', nodes: [{ id: '1', points: '另一个版本' }] }])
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
