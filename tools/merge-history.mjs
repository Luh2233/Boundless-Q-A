import { isDeepStrictEqual as equal } from 'node:util'
import { createHash } from 'node:crypto'
import { checkMaps, combineLegacy, legacyMaps, missingLegacy } from '../client/src/knowledge/legacy.ts'

const prefix = 'wujie-wenda:'
const canvas = prefix + 'question-canvas'
const index = prefix + 'conversations'
const active = prefix + 'active-conversation'
const mapsKey = prefix + 'knowledge-maps'
const legacy = prefix + 'knowledge'
const marker = prefix + 'merged-5173'
const legacyMarker = prefix + 'merged-legacy-v2'
const key = id => id === 'original' ? canvas : canvas + ':' + id

function read(raw) {
  const parse = name => {
    try { return JSON.parse(raw[name]) }
    catch { throw Error('记录格式损坏，已停止合并。') }
  }
  const list = name => {
    const items = name in raw ? parse(name) : []
    if (!Array.isArray(items) || items.some(item => !item?.id || typeof item.id !== 'string') ||
        new Set(items.map(item => item.id)).size !== items.length) throw Error('记录列表或编号异常，已停止合并。')
    return items
  }
  const chats = new Map(list(index).map(c => [c.id, c]))
  const maps = checkMaps(list(mapsKey))
  const snapshots = legacyMaps(list(legacy))
  let cards = 0, marks = 0, followups = 0
  for (const name of Object.keys(raw)) {
    if (name !== canvas && !name.startsWith(canvas + ':')) continue
    const id = name === canvas ? 'original' : name.slice(canvas.length + 1)
    const saved = parse(name)
    if (!Array.isArray(saved?.cards) || !Array.isArray(saved?.marks) || key(id) !== name)
      throw Error('画布格式异常，已停止合并。')
    cards += saved.cards.length
    marks += saved.marks.length
    followups += saved.cards.reduce((n, c) => n + (c.followups?.length ?? 0), 0)
    // An old canvas can predate the conversation index. Don't surface empty scratch canvases.
    if (!chats.has(id) && (saved.cards.length || saved.marks.length)) {
      const first = saved.cards[0]
      chats.set(id, { id, title: first?.question || first?.sourceText || first?.title || '恢复的对话' })
    }
  }
  return { chats, maps, snapshots, stats: { chats: chats.size, cards, marks, followups, maps: maps.length,
    nodes: maps.reduce((n, m) => n + m.nodes.length, 0) } }
}

export function mergeHistory(source, target) {
  const from = read(source), into = read(target)
  const digest = createHash('sha256').update(JSON.stringify(Object.entries(source).sort())).digest('hex')
  const result = (writes, conflicts = 0) => ({ writes, conflicts, source: from.stats, target: into.stats,
    merged: read({ ...target, ...writes }).stats })
  const legacyDigest = createHash('sha256').update(JSON.stringify([target[legacy], source[legacy]])).digest('hex')
  const finish = (writes, maps, conflicts) => {
    const old = combineLegacy(into.snapshots, from.snapshots)
    if (old.length && target[legacyMarker] !== legacyDigest) {
      const added = missingLegacy(maps, old)
      maps = maps.concat(added)
      writes[legacyMarker] = legacyDigest
    }
    if (!equal(maps, into.maps)) writes[mapsKey] = JSON.stringify(checkMaps(maps))
    const plan = result(writes, conflicts)
    return { ...plan, legacyCount: old.length, recovered: maps.length - byId.size }
  }
  const byId = new Map(into.maps.map(m => [m.id, m]))
  // A v1 receipt covers the current maps and chats only. Repair the omitted collections
  // without replaying chats that the reader may have edited or removed since migration.
  if (target[marker] === digest || (!from.chats.size && !from.maps.length)) return finish({}, into.maps, 0)
  const writes = {}
  const ids = new Map()
  const reserved = new Set([...into.chats.keys(), ...from.chats.keys(), target[active],
    ...[...into.maps, ...from.maps].filter(m => m.id.startsWith('chat:')).map(m => m.id.slice(5))])
  const fromMaps = new Map(from.maps.map(m => [m.id, m]))
  const unique = (id, exists) => {
    let next = '5173-' + id
    for (let n = 2; exists(next); n++) next = '5173-' + id + '-' + n
    return next
  }
  let conflicts = 0
  for (const [id, chat] of from.chats) {
    const other = into.chats.get(id)
    const a = fromMaps.get('chat:' + id), b = byId.get('chat:' + id)
    const same = other && equal(chat, other) && source[key(id)] === target[key(id)] && (!a || !b || equal(a, b))
    if (same) continue
    const clash = other || key(id) in target || b || target[active] === id
    const dest = clash ? unique(id, name => reserved.has(name) || key(name) in target) : id
    if (clash) conflicts++
    ids.set(id, dest)
    reserved.add(dest)
    into.chats.set(dest, clash ? { ...chat, id: dest, title: chat.title + '（5173）' } : chat)
    if (key(id) in source) writes[key(dest)] = source[key(id)]
  }
  for (const map of from.maps) {
    const chat = map.id.startsWith('chat:') ? map.id.slice(5) : null
    const dest = ids.get(chat)
    let next = dest && dest !== chat ? { ...map, id: 'chat:' + dest, title: map.title + '（5173）' } : map
    if (equal(byId.get(next.id), next)) continue
    // Conflicting PDF snapshots and orphan maps must not attach to an unrelated live canvas.
    if (byId.has(next.id) || (chat && !from.chats.has(chat) && (into.chats.has(chat) || key(chat) in target))) {
      const id = unique(next.id, name => byId.has(name) || fromMaps.has(name))
      next = { ...next, id, sourceMapId: map.id, title: map.title + '（5173 快照）' }
      conflicts++
    }
    byId.set(next.id, next)
  }
  if (into.chats.size) writes[index] = JSON.stringify([...into.chats.values()])
  if (!target[active] && source[active] && from.chats.has(source[active])) writes[active] = ids.get(source[active]) ?? source[active]
  writes[marker] = digest
  return finish(writes, [...byId.values()], conflicts)
}
