import type { KnowledgeMap, KnowledgeNode } from './library'

interface LegacyTopic {
  id: string
  title: string
  docId?: string | null
  conversationId?: string
  nodes: (KnowledgeNode & { ownerCardId?: string | null; source?: string })[]
}

export const mapId = (docId: string | null | undefined, conversationId: string) =>
  docId ? 'pdf:' + docId : 'chat:' + conversationId

const optionalText = (value: unknown) => value == null || typeof value === 'string'

// An invalid snapshot must never be treated as an empty, writable library.
export function checkMaps(maps: KnowledgeMap[]) {
  if (!Array.isArray(maps)) throw Error('导图列表格式异常。')
  const ids = new Set<string>()
  for (const map of maps) {
    if (!map?.id || typeof map.id !== 'string' || ids.has(map.id) || !Array.isArray(map.nodes) ||
        typeof map.title !== 'string' || !optionalText(map.sourceMapId) || !optionalText(map.focusId) ||
        (map.excludedIds != null && (!Array.isArray(map.excludedIds) || map.excludedIds.some(id => typeof id !== 'string'))))
      throw Error('导图编号重复或格式异常。')
    ids.add(map.id)
    const parents = new Map<string, string | null>()
    for (const node of map.nodes) {
      if (!node?.id || typeof node.id !== 'string' || parents.has(node.id) ||
          ![node.parentId, node.excerpt, node.originalQuestion, node.reviewQuestion, node.parentContent,
            node.parentTitle, node.origin?.context?.before, node.origin?.context?.after].every(optionalText) ||
          (node.origin?.kind === 'pdf' && (!Array.isArray(node.origin.pages) || node.origin.pages.some(p => !Number.isInteger(p?.page)))) ||
          typeof node.points !== 'string' || typeof node.question !== 'string' ||
          typeof node.content !== 'string' || !Array.isArray(node.followups) ||
          node.followups.some(f => typeof f?.q !== 'string' || typeof f.a !== 'string'))
        throw Error('节点编号重复或问答格式异常。')
      if (node.turnNumbers != null && (!Array.isArray(node.turnNumbers) ||
          node.turnNumbers.length !== node.followups.length ||
          node.turnNumbers.some((n, i, all) => !Number.isSafeInteger(n) || n <= (all[i - 1] ?? 0)))) {
        throw Error('追问轮次异常。')
      }
      parents.set(node.id, node.parentId)
    }
    const checked = new Set<string>()
    for (const id of parents.keys()) {
      const path = new Set<string>()
      let current: string | null | undefined = id
      while (current && !checked.has(current)) {
        if (path.has(current)) throw Error('导图的父子关系存在循环。')
        path.add(current)
        current = parents.get(current)
      }
      for (const item of path) checked.add(item)
    }
  }
  return maps
}

// Each old collection is a snapshot. Card numbers can repeat across collections,
// including two different edits of the same PDF passage.
export function legacyMaps(topics: LegacyTopic[]): KnowledgeMap[] {
  if (!Array.isArray(topics)) throw Error('旧版收藏格式异常。')
  const counts = new Map<string, number>()
  const snapshots = topics.map(topic => {
    if (!topic?.id || typeof topic.id !== 'string' || !Array.isArray(topic.nodes) || !topic.nodes.length ||
        ![topic.title, topic.docId, topic.conversationId].every(optionalText))
      throw Error('旧版收藏缺少编号或节点。')
    const name = topic.title || '未命名收藏'
    const n = (counts.get(name) ?? 0) + 1
    counts.set(name, n)
    return {
      id: 'legacy:' + topic.id,
      sourceMapId: mapId(topic.docId, topic.conversationId || topic.id),
      title: name + (n === 1 ? '（旧藏）' : '（旧藏 ' + n + '）'),
      nodes: topic.nodes.map(node => ({
        ...node, parentId: node.parentId ?? node.ownerCardId ?? null,
        question: node.question ?? '', excerpt: node.excerpt ?? '', content: node.content ?? '',
        points: node.points ?? '', followups: node.followups ?? [],
        editedPoints: node.editedPoints ?? !!node.points?.trim(), editedQuestion: node.editedQuestion ?? !!node.reviewQuestion,
        parentTitle: node.parentTitle || node.source?.match(/^卡片「(.+)」$/)?.[1],
      })),
    }
  })
  return checkMaps(snapshots)
}

export function missingLegacy(maps: KnowledgeMap[], legacy: KnowledgeMap[]) {
  const ids = new Set(maps.map(map => map.id))
  return legacy.filter(map => {
    if (ids.has(map.id)) return false
    ids.add(map.id)
    return true
  })
}

// The same collection may have been edited independently on both ports.
export function combineLegacy(current: KnowledgeMap[], old: KnowledgeMap[]) {
  const saved = new Map(current.map(m => [m.id, m]))
  const combined = [...current]
  for (const map of old) {
    const other = saved.get(map.id)
    if (!other) combined.push(map)
    else if (other.sourceMapId !== map.sourceMapId || JSON.stringify(other.nodes) !== JSON.stringify(map.nodes)) {
      combined.push({ ...map, id: 'legacy-5173:' + map.id, title: map.title + ' · 5173' })
    }
  }
  return checkMaps(combined)
}

export function legacyFromBackup(json: string) {
  const backup = JSON.parse(json)
  const key = 'wujie-wenda:knowledge'
  const read = (port: string) => {
    const value = backup?.[port]?.[key]
    return value == null ? [] : legacyMaps(JSON.parse(value))
  }
  const snapshots = combineLegacy(read('8787'), read('5173'))
  if (!snapshots.length) throw Error('这份备份没有旧版收藏。')
  return snapshots
}
