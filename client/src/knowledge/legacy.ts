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

export function legacyMaps(topics: LegacyTopic[]): KnowledgeMap[] {
  const groups = new Map<string, { title: string; nodes: Map<string, KnowledgeNode> }>()
  for (const topic of topics) {
    if (!topic.nodes?.length) continue
    const id = mapId(topic.docId, topic.conversationId || 'legacy:' + topic.id)
    const title = topic.docId ? topic.nodes.find(node => node.source?.includes(' · 第 '))?.source?.split(' · 第 ')[0] : undefined
    const group = groups.get(id) ?? { title: title || topic.title, nodes: new Map() }
    for (const node of topic.nodes) {
      const newer = group.nodes.get(node.id)
      const points = newer?.points || node.points
      group.nodes.set(node.id, {
        ...node, ...newer, points, editedPoints: !!points,
        parentTitle: newer?.parentTitle || node.parentTitle || node.source?.match(/^卡片「(.+)」$/)?.[1],
        parentId: newer?.parentId ?? node.parentId ?? node.ownerCardId ?? null,
        reviewQuestion: newer?.reviewQuestion || node.reviewQuestion,
      })
    }
    groups.set(id, group)
  }
  return Array.from(groups, ([id, value]) => ({ id, title: value.title, nodes: [...value.nodes.values()] }))
}
