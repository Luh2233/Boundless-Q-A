import { create } from 'zustand'
import { completedFollowups, readConversationSnapshot, useStore } from '../store.ts'
import { getConfig, summarizeKnowledge } from '../api.ts'
import type { Card, FollowUp, Mark } from '../types'

export interface KnowledgeNode {
  report?: Card['report']
  id: string
  parentId: string | null
  question: string
  originalQuestion?: string
  parentTitle?: string
  parentContent?: string
  reviewQuestion?: string
  excerpt: string
  content: string
  followups: FollowUp[]
  points: string
  editedPoints?: boolean
}

export interface KnowledgeMap {
  id: string
  title: string
  nodes: KnowledgeNode[]
  focusId?: string
}

interface LegacyTopic {
  id: string
  title: string
  docId?: string | null
  conversationId?: string
  nodes: (KnowledgeNode & { ownerCardId?: string | null; source?: string })[]
}

const storageKey = 'wujie-wenda:knowledge-maps'
const legacyKey = 'wujie-wenda:knowledge'
const mapId = (docId: string | null | undefined, conversationId: string) =>
  docId ? 'pdf:' + docId : 'chat:' + conversationId

function readMaps(): KnowledgeMap[] {
  try {
    const stored = localStorage.getItem(storageKey)
    if (stored) return JSON.parse(stored)
    const topics: LegacyTopic[] = JSON.parse(localStorage.getItem(legacyKey) || '[]')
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
  } catch { return [] }
}

interface Library {
  maps: KnowledgeMap[]
  open: boolean
  current: string | null
  saveError: string
  setOpen: (open: boolean) => void
  select: (id: string) => void
  importConversation: (focusId: string) => void
  update: (id: string, change: (map: KnowledgeMap) => KnowledgeMap) => boolean
  remove: (id: string) => void
}

function save(maps: KnowledgeMap[]) {
  try {
    localStorage.setItem(storageKey, JSON.stringify(maps))
    useLibrary.setState({ maps, saveError: '' })
    return true
  } catch {
    const message = '导图保存失败，请检查浏览器存储空间。'
    if (useLibrary.getState().open) useLibrary.setState({ saveError: message })
    else useStore.getState().setToast(message, 'error')
    return false
  }
}

function sameMaterial(previous: KnowledgeNode, current: KnowledgeNode) {
  return previous.question === current.question && previous.excerpt === current.excerpt &&
    previous.content === current.content && previous.followups.length === current.followups.length &&
    previous.followups.every(({ q, a }, index) => q === current.followups[index].q && a === current.followups[index].a)
}

function readNodes(cards: Card[], marks: Record<string, Mark>, previous: KnowledgeNode[]) {
  const existing = new Map(previous.map(node => [node.id, node]))
  const byId = new Map(cards.map(card => [card.id, card]))
  return cards.filter(card => card.status === 'done').map(card => {
    const old = existing.get(card.id)
    const mark = card.sourceMarkId ? marks[card.sourceMarkId] : undefined
    const parent = card.parentId ? byId.get(card.parentId) : undefined
    const sameParent = old?.parentId === card.parentId
    const node: KnowledgeNode = {
      id: card.id, parentId: card.parentId,
      question: card.question || (card.sourceMarkId ? '这段文字是什么意思？' : card.sourceText) || card.title,
      originalQuestion: card.question ?? (card.sourceMarkId ? '' : card.sourceText),
      excerpt: mark?.text ?? (card.sourceMarkId ? card.sourceText : ''),
      parentTitle: parent?.title ?? (sameParent ? old?.parentTitle : undefined),
      parentContent: parent?.content.slice(0, 4500) ?? (sameParent ? old?.parentContent : undefined),
      content: card.content,
      report: card.report,
      followups: completedFollowups(card),
      points: '',
    }
    if (old) {
      const unchanged = sameMaterial(old, node)
      if (unchanged && sameParent && old.originalQuestion === node.originalQuestion &&
          old.parentTitle === node.parentTitle && old.parentContent === node.parentContent) return old
      if (unchanged || old.editedPoints) {
        node.points = old.points
        node.editedPoints = old.editedPoints
      }
      if (old.question === node.question && old.excerpt === node.excerpt) node.reviewQuestion = old.reviewQuestion
    }
    return node
  })
}

function syncMap(map: KnowledgeMap, cards: Card[], marks: Record<string, Mark>) {
  const next = new Map(readNodes(cards, marks, map.nodes).map(node => [node.id, node]))
  // Closing a window on the canvas leaves its saved review material in the library.
  const nodes = map.nodes.map(node => {
    const updated = next.get(node.id)
    next.delete(node.id)
    return updated ?? node
  }).concat([...next.values()])
  return nodes.length === map.nodes.length && nodes.every((node, index) => node === map.nodes[index])
    ? map : { ...map, nodes }
}

export function activeKnowledgeMapId() {
  const { doc, conversationId } = useStore.getState()
  return mapId(doc?.id, conversationId)
}

export const useLibrary = create<Library>((set, get) => ({
  maps: readMaps(),
  open: false,
  current: null,
  saveError: '',
  setOpen: open => {
    const { current, maps } = get()
    const selected = open ? current ?? maps[0]?.id ?? null : current
    set({ open, current: selected })
    if (open && selected) void summarizeMap(selected, { automatic: true })
  },
  select: current => {
    set({ current })
    void summarizeMap(current, { automatic: true })
  },
  importConversation: focusId => {
    const state = useStore.getState()
    const card = state.cards[focusId]
    if (card?.status !== 'done') return
    const cards = Object.values(state.cards)
    if (cards.some(item => item.status === 'streaming' || item.status === 'loading' || item.followups.some(entry => entry.pending))) {
      state.setToast('请等当前对话的讲解和追问完成后再更新导图。')
      return
    }
    const id = activeKnowledgeMapId()
    const previous = get().maps.find(map => map.id === id)
    const nodes = readNodes(cards, state.marks, previous?.nodes ?? [])
    const title = state.doc?.title || state.conversations.find(item => item.id === state.conversationId)?.title ||
      nodes.find(node => !node.parentId)?.question || card.title
    if (!save([{ id, title, nodes, focusId }, ...get().maps.filter(map => map.id !== id)])) return
    set({ open: true, current: id })
    void summarizeMap(id, { replace: true })
  },
  update: (id, change) => {
    const maps = get().maps
    return maps.some(map => map.id === id) && save(maps.map(map => map.id === id ? change(map) : map))
  },
  remove: id => {
    const maps = get().maps.filter(map => map.id !== id)
    if (save(maps)) set({ current: maps[0]?.id ?? null })
  },
}))

function reserveNodeIds(map: KnowledgeMap) {
  const { cardSeq } = useStore.getState()
  const next = map.nodes.reduce((max, { id }) => Number.isSafeInteger(+id) ? Math.max(max, +id) : max, cardSeq)
  if (next > cardSeq) useStore.setState({ cardSeq: next })
}

export function startKnowledgeSync() {
  const { maps } = useLibrary.getState()
  const active = maps.find(map => map.id === activeKnowledgeMapId())
  if (active) reserveNodeIds(active)
  const restored = maps.map(map => {
    if (!map.id.startsWith('chat:')) return map
    const snapshot = readConversationSnapshot(map.id.slice('chat:'.length))
    if (!snapshot) return map
    return syncMap(map, snapshot.cards, Object.fromEntries(snapshot.marks.map(mark => [mark.id, mark])))
  })
  if (restored.some((map, index) => map !== maps[index])) save(restored)

  return useStore.subscribe((state, previous) => {
    const switched = state.doc !== previous.doc || state.conversationId !== previous.conversationId
    if (!switched && state.answerVersion === previous.answerVersion) return
    const id = mapId(state.doc?.id, state.conversationId)
    const library = useLibrary.getState()
    const map = library.maps.find(item => item.id === id)
    if (!map) return

    // Re-importing a deleted PDF reuses its digest, but the old map still owns its node IDs.
    if (switched) reserveNodeIds(map)
    const updated = syncMap(map, Object.values(state.cards), state.marks)
    if (updated !== map && library.update(id, () => updated) && library.open && library.current === id) {
      void summarizeMap(id, { automatic: true })
    }
  })
}

interface Job {
  running: boolean
  total: number
  finished: number
  nodeId?: string
  error?: string
}

export const useMapGeneration = create<{ jobs: Record<string, Job> }>(() => ({ jobs: {} }))
const activeJobs = new Map<string, AbortController>()

const plainQuestion = (question: string) => question.trim().replace(/^#{1,6}\s+/, '').trim()

function completeOriginQuestion(node: KnowledgeNode, parent?: KnowledgeNode) {
  const question = plainQuestion(node.question)
  if (!/^(?:起源|由来)是什么[？?。]?$/.test(question)) return
  const subject = plainQuestion(node.parentTitle || parent?.question || '')
    .match(/^([\p{L}\p{N}]{1,24})(?:有几种|有哪些种类|分为哪几类)[？?。]?$/u)?.[1]
  if (subject) return `${subject}的${question.replace(/[？?。]$/, '')}？`
}

export function knowledgeQuestion(node: KnowledgeNode, parent?: KnowledgeNode) {
  return node.reviewQuestion || completeOriginQuestion(node, parent) || plainQuestion(node.question)
}

export function hasPendingSummary(node: KnowledgeNode) {
  return !node.points.trim() && !node.editedPoints && !!node.content.trim()
}

export async function summarizeMap(id: string, { replace = false, automatic = false } = {}) {
  let config: Awaited<ReturnType<typeof getConfig>> | null = null
  if (automatic) {
    const map = useLibrary.getState().maps.find(item => item.id === id)
    if (activeJobs.has(id) || !map?.nodes.some(hasPendingSummary)) return
    config = await getConfig().catch(() => null)
    if (config?.mode !== 'api' || !config.hasKey) return
  }
  const map = useLibrary.getState().maps.find(item => item.id === id)
  if (!map || (!replace && activeJobs.has(id))) return
  activeJobs.get(id)?.abort()
  const total = map.nodes.filter(hasPendingSummary).length
  if (!total && !activeJobs.has(id)) return
  const controller = new AbortController()
  activeJobs.set(id, controller)
  const job: Job = { running: true, total, finished: 0 }
  const publish = () => useMapGeneration.setState(state => ({ jobs: { ...state.jobs, [id]: { ...job } } }))
  try {
    if (!total) return
    publish()
    const { mode } = config ?? await getConfig()
    while (!controller.signal.aborted) {
      const current = useLibrary.getState().maps.find(item => item.id === id)
      if (!current) break
      const pending = current.nodes.filter(hasPendingSummary)
      const node = pending[0]
      if (!node) break
      job.total = job.finished + pending.length
      job.nodeId = node.id
      publish()
      const parent = current.nodes.find(item => item.id === node.parentId)
      const question = knowledgeQuestion(node, parent)
      const { points, reviewQuestion } = await summarizeKnowledge({
        ...node, question, parentTitle: node.parentTitle || parent?.question,
        parentContent: node.parentContent || parent?.content,
        rewriteQuestion: !node.reviewQuestion && question === plainQuestion(node.question),
        questionOnly: false, automatic, expectedMode: mode, purpose: 'mindmap',
      }, controller.signal)
      if (controller.signal.aborted) return
      const latest = useLibrary.getState().maps.find(item => item.id === id)?.nodes.find(item => item.id === node.id)
      if (!latest || !hasPendingSummary(latest) || !sameMaterial(latest, node) ||
          latest.reviewQuestion !== node.reviewQuestion || latest.parentContent !== node.parentContent ||
          latest.parentTitle !== node.parentTitle) continue
      const saved = useLibrary.getState().update(id, item => ({
        ...item, nodes: item.nodes.map(entry => entry.id === node.id ? {
          ...entry, points: points.slice(0, 2).join('\n'),
          reviewQuestion: entry.reviewQuestion || reviewQuestion,
        } : entry),
      }))
      if (!saved) break
      job.finished++
    }
  } catch (error) {
    job.error = (error as Error).message
  } finally {
    if (activeJobs.get(id) === controller) {
      activeJobs.delete(id)
      job.running = false
      publish()
    }
  }
}
