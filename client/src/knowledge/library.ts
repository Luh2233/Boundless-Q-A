import { checkMaps, legacyMaps, mapId, missingLegacy } from './legacy.ts'
import { create } from 'zustand'
import { branchDepths } from '../branches.ts'
import { completedFollowups, readConversationSnapshot, useStore } from '../store.ts'
import { getConfig, summarizeKnowledge } from '../api.ts'
import { reviewMaterial } from './review.ts'
import { snapshotOrigin, type Origin } from './origin.ts'
import type { Card, DocMeta, FollowUp, Mark } from '../types'

export interface KnowledgeNode {
  report?: Card['report']
  id: string
  parentId: string | null
  question: string
  originalQuestion?: string
  origin?: Origin
  editedQuestion?: boolean
  parentTitle?: string
  parentContent?: string
  reviewQuestion?: string
  excerpt: string
  content: string
  followups: FollowUp[]
  turnNumbers?: number[]
  evidence?: number[][]
  needsReview?: boolean
  points: string
  editedPoints?: boolean
}

export interface KnowledgeMap {
  id: string
  title: string
  /** A detached migration snapshot may still point to the original PDF for citations. */
  sourceMapId?: string
  nodes: KnowledgeNode[]
  focusId?: string
  /** Only IDs are kept so canvas sync can't recreate a deleted branch. */
  excludedIds?: string[]
}

const storageKey = 'wujie-wenda:knowledge-maps'
const legacyKey = 'wujie-wenda:knowledge'
function readMaps(stored: string | null): KnowledgeMap[] {
  if (stored !== null) return checkMaps(JSON.parse(stored))
  return legacyMaps(JSON.parse(localStorage.getItem(legacyKey) ?? '[]'))
}

const invalidLibrary = '知识库读取失败，已停止写入以保护原记录。请检查备份或刷新页面。'
function initialLibrary() {
  try {
    if (typeof localStorage === 'undefined') return { maps: [], saveError: '' }
    const revision = localStorage.getItem(storageKey)
    return { maps: readMaps(revision), revision, saveError: '' }
  } catch { return { maps: [], saveError: invalidLibrary } }
}

export function restoreCollections(snapshots: KnowledgeMap[]) {
  const { maps, saveError } = useLibrary.getState()
  if (saveError === invalidLibrary) throw Error(invalidLibrary)
  const additions = missingLegacy(maps, snapshots)
  if (additions.length && !save([...maps, ...additions])) throw Error(useLibrary.getState().saveError)
  if (!maps.length && additions.length) useLibrary.getState().select(additions[0].id)
  return additions
}

interface Library {
  maps: KnowledgeMap[]
  revision?: string | null
  open: boolean
  current: string | null
  saveError: string
  setOpen: (open: boolean) => void
  openLibrary: () => void
  select: (id: string) => void
  importConversation: (focusId: string) => void
  update: (id: string, change: (map: KnowledgeMap) => KnowledgeMap) => boolean
  remove: (id: string) => boolean
  removeBranch: (id: string, root: string) => boolean
}

function save(maps: KnowledgeMap[]) {
  try {
    if (useLibrary.getState().saveError === invalidLibrary) return false
    checkMaps(maps)
  } catch {
    useLibrary.setState({ saveError: '导图结构异常，未覆盖原记录。' })
    return false
  }
  try {
    const { revision } = useLibrary.getState()
    if (revision !== undefined && localStorage.getItem(storageKey) !== revision) {
      useLibrary.setState({ saveError: '其他页面已修改知识库，未覆盖记录。请刷新后重试。' })
      return false
    }
    const serialized = JSON.stringify(maps)
    localStorage.setItem(storageKey, serialized)
    if (localStorage.getItem(storageKey) !== serialized) throw Error('写入未生效')
    useLibrary.setState({ maps, revision: serialized, saveError: '' })
    return true
  } catch {
    const message = '导图保存失败，请检查浏览器存储空间。'
    useLibrary.setState({ saveError: message })
    if (!useLibrary.getState().open) useStore.getState().setToast(message, 'error')
    return false
  }
}

function sameMaterial(previous: KnowledgeNode, current: KnowledgeNode) {
  return previous.question === current.question && previous.excerpt === current.excerpt &&
    previous.content === current.content && previous.followups.length === current.followups.length &&
    previous.followups.every(({ q, a }, index) => q === current.followups[index].q && a === current.followups[index].a)
}

function readNodes(cards: Card[], marks: Record<string, Mark>, previous: KnowledgeNode[], doc?: DocMeta | null) {
  const existing = new Map(previous.map(node => [node.id, node]))
  const byId = new Map(cards.map(card => [card.id, card]))
  return cards.filter(card => card.status === 'done').map(card => {
    const old = existing.get(card.id)
    const source = card.sourceMarkId ? marks[card.sourceMarkId] : undefined
    const mark = source && (!source.targetCardId || source.targetCardId === card.id) ? source : undefined
    const parent = card.parentId ? byId.get(card.parentId) : undefined
    const sameParent = old?.parentId === card.parentId
    const excerpt = mark?.text ?? (card.sourceMarkId ? old?.excerpt ?? card.sourceText : '')
    const savedOrigin = sameParent && old?.excerpt === excerpt ? old.origin : undefined
    const upgrade = savedOrigin?.kind === 'card' && savedOrigin.cutoff == null && mark?.fork && parent
    const origin = (savedOrigin && !upgrade) ? savedOrigin : mark ? snapshotOrigin(mark, parent, doc) ?? savedOrigin : undefined
    const turnNumbers = card.followups.flatMap((f, i) => f.failed || f.pending ? [] : [i + 1])
    const node: KnowledgeNode = {
      id: card.id, parentId: card.parentId,
      question: card.question || (card.sourceMarkId ? '这段文字是什么意思？' : card.sourceText) || card.title,
      originalQuestion: card.question ?? (card.sourceMarkId ? '' : card.sourceText),
      excerpt,
      origin,
      parentTitle: parent?.title ?? (sameParent ? old?.parentTitle : undefined),
      // A live parent is stored once in the same map. Keep the old fallback
      // only for detached records that have no parent snapshot.
      parentContent: !parent && sameParent ? old?.parentContent : undefined,
      content: card.content,
      report: card.report,
      followups: completedFollowups(card), turnNumbers,
      points: '',
    }
    if (old) {
      const unchanged = sameMaterial(old, node)
      const renumbered = old.turnNumbers && !turnNumbers.every((n, i) => old.turnNumbers?.[i] === n)
      if (unchanged && old.turnNumbers && !renumbered && sameParent && old.origin === node.origin && old.report === node.report &&
          old.followups.every((f, i) => f.report === node.followups[i].report) &&
          old.originalQuestion === node.originalQuestion &&
          old.parentTitle === node.parentTitle && old.parentContent === node.parentContent) return old
      node.points = old.points
      node.editedPoints = old.editedPoints
      if (unchanged && !renumbered) {
        node.evidence = old.evidence
        node.needsReview = old.needsReview
      } else if (old.points.trim() && !old.editedPoints) node.needsReview = true
      if (old.editedQuestion || (old.question === node.question && old.excerpt === node.excerpt)) {
        node.reviewQuestion = old.reviewQuestion
        node.editedQuestion = old.editedQuestion
      }
    }
    return node
  })
}

function syncMap(map: KnowledgeMap, cards: Card[], marks: Record<string, Mark>, doc?: DocMeta | null) {
  if (map.excludedIds?.length) {
    const excluded = branchDepths(cards, map.excludedIds)
    cards = cards.filter(card => !excluded.has(card.id))
  }
  const next = new Map(readNodes(cards, marks, map.nodes, doc).map(node => [node.id, node]))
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
  ...initialLibrary(),
  open: false,
  current: null,
  setOpen: open => {
    const { current, maps } = get()
    const active = activeKnowledgeMapId()
    const selected = open
      ? maps.some(map => map.id === current) ? current : maps.some(map => map.id === active) ? active : maps[0]?.id ?? null
      : current
    set({ open, current: selected })
  },
  // 顶部「知识库」对应当前画布；恢复引用跳转前打开的窗口时仍用 setOpen，保留当时浏览的导图。
  openLibrary: () => {
    const { current, maps } = get()
    const active = activeKnowledgeMapId()
    set({ open: true, current: maps.some(map => map.id === active) ? active : maps.some(map => map.id === current) ? current : maps[0]?.id ?? null })
  },
  select: current => set({ current }),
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
    const synced = syncMap(previous ?? { id, title: '', nodes: [] }, cards, state.marks, state.doc)
    const { nodes } = synced
    const title = state.doc?.title || state.conversations.find(item => item.id === state.conversationId)?.title ||
      nodes.find(node => !node.parentId)?.question || card.title
    const updated = { ...synced, title, focusId: nodes.some(n => n.id === focusId) ? focusId : synced.focusId }
    if (!save([updated, ...get().maps.filter(map => map.id !== id)])) return
    set({ open: true, current: id })
    if (!previous) void summarizeMap(id)
    else summarizeChanges(previous, nodes, false)
  },
  update: (id, change) => {
    const maps = get().maps
    return maps.some(map => map.id === id) && save(maps.map(map => map.id === id ? change(map) : map))
  },
  removeBranch: (id, root) => {
    const map = get().maps.find(item => item.id === id)
    if (!map?.nodes.some(node => node.id === root)) return false
    const branch = branchDepths(map.nodes, [root])
    const nodes = map.nodes.filter(node => !branch.has(node.id))
    if (!nodes.length) return get().remove(id)
    const excludedIds = [...(map.excludedIds ?? []), ...branch.keys()]
    const focusId = map.focusId && branch.has(map.focusId) ? undefined : map.focusId
    if (!get().update(id, current => ({ ...current, nodes, excludedIds, focusId }))) return false
    const job = activeJobs.get(id)
    for (const key of branch.keys()) {
      cancelUpdate(id, key)
      job?.targets.delete(key)
    }
    if (!nodes.some(hasPendingSummary)) clearGeneration(id)
    else if (job && !nodes.some(node => job.targets.has(node.id) && hasPendingSummary(node))) {
      job.controller.abort()
      activeJobs.delete(id)
      useMapGeneration.setState(({ jobs }) => ({
        jobs: { ...jobs, [id]: { ...jobs[id], running: false, nodeId: undefined, error: undefined } },
      }))
    }
    return true
  },
  remove: id => {
    const maps = get().maps.filter(map => map.id !== id)
    if (save(maps)) {
      clearGeneration(id)
      if (get().current === id) set({ current: maps[0]?.id ?? null })
      return true
    }
    return false
  },
}))

function reserveNodeIds(map: KnowledgeMap) {
  const { cardSeq } = useStore.getState()
  const ids = map.nodes.map(node => node.id).concat(map.excludedIds ?? [])
  const next = ids.reduce((max, id) => Number.isSafeInteger(+id) ? Math.max(max, +id) : max, cardSeq)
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

  const unsubscribe = useStore.subscribe((state, previous) => {
    const switched = state.doc !== previous.doc || state.conversationId !== previous.conversationId
    if (!switched && state.answerVersion === previous.answerVersion) return
    const id = mapId(state.doc?.id, state.conversationId)
    const library = useLibrary.getState()
    const map = library.maps.find(item => item.id === id)
    if (!map) return

    // Re-importing a deleted PDF reuses its digest, but the old map still owns its node IDs.
    if (switched) reserveNodeIds(map)
    const updated = syncMap(map, Object.values(state.cards), state.marks, state.doc)
    if (updated !== map && library.update(id, () => updated) && !switched) {
      summarizeChanges(map, updated.nodes, true)
    }
  })
  return () => {
    unsubscribe()
    for (const id of updates.keys()) cancelUpdate(id)
  }
}

interface Job {
  running: boolean
  total: number
  finished: number
  failures: ReadonlyMap<string, string>
  nodeId?: string
  error?: string
}

export const useMapGeneration = create<{ jobs: Record<string, Job> }>(() => ({ jobs: {} }))
const activeJobs = new Map<string, { controller: AbortController; targets: Map<string, boolean> }>()

// Keep the snapshot current immediately, but coalesce successive follow-ups
// independently per node. Manual work supersedes its own timer only.
const updates = new Map<string, Map<string, ReturnType<typeof setTimeout>>>()

function cancelUpdate(id: string, nodeId?: string) {
  const timers = updates.get(id)
  if (!timers) return
  if (nodeId === undefined) {
    for (const timer of timers.values()) clearTimeout(timer)
    updates.delete(id)
  } else {
    clearTimeout(timers.get(nodeId))
    timers.delete(nodeId)
    if (!timers.size) updates.delete(id)
  }
}

function scheduleUpdate(id: string, nodeId: string) {
  activeJobs.get(id)?.targets.delete(nodeId)
  cancelUpdate(id, nodeId)
  const timers = updates.get(id) ?? new Map()
  updates.set(id, timers)
  timers.set(nodeId, setTimeout(() => {
    cancelUpdate(id, nodeId)
    void summarizeMap(id, { automatic: true, ids: [nodeId] })
  }, 1000))
}

function clearGeneration(id: string) {
  cancelUpdate(id)
  activeJobs.get(id)?.controller.abort()
  activeJobs.delete(id)
  useMapGeneration.setState(({ jobs }) => {
    const next = { ...jobs }
    delete next[id]
    return { jobs: next }
  })
}

function summarizeChanges(map: KnowledgeMap, nodes: KnowledgeNode[], automatic: boolean) {
  // syncMap keeps saved nodes in place and appends new branches.
  const ids: string[] = []
  nodes.forEach((node, i) => {
    const previous = map.nodes[i]
    if (!hasPendingSummary(node) || (previous && sameMaterial(previous, node))) return
    if (automatic && previous) scheduleUpdate(map.id, node.id)
    else ids.push(node.id)
  })
  if (ids.length) void summarizeMap(map.id, { automatic, ids })
}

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
  return (!node.points.trim() || !!node.needsReview) && !node.editedPoints && !!node.content.trim()
}

export async function summarizeMap(id: string, { automatic = false, ids }: { automatic?: boolean; ids?: string[] } = {}) {
  const map = useLibrary.getState().maps.find(item => item.id === id)
  if (!map) return
  const active = activeJobs.get(id)
  // A manual batch cannot authorize later automatic additions in subscription mode.
  const targets = active?.targets ?? new Map<string, boolean>()
  for (const target of ids ?? map.nodes.filter(hasPendingSummary).map(node => node.id)) {
    if (!automatic) cancelUpdate(id, target)
    targets.set(target, automatic)
  }
  if (active) return
  const needed = (node: KnowledgeNode) => targets.has(node.id) && hasPendingSummary(node)
  const total = map.nodes.filter(needed).length
  if (!total) return
  const controller = new AbortController()
  activeJobs.set(id, { controller, targets })
  const failures = new Map(useMapGeneration.getState().jobs[id]?.failures)
  const job: Job = { running: true, total, finished: 0, failures }
  const publish = () => useMapGeneration.setState(state => ({ jobs: { ...state.jobs, [id]: { ...job, failures: new Map(failures) } } }))
  try {
    publish()
    const { mode, hasKey } = await getConfig()
    const allowAuto = mode === 'api' && hasKey
    while (!controller.signal.aborted) {
      const current = useLibrary.getState().maps.find(item => item.id === id)
      if (!current) break
      const pending = current.nodes.filter(node => needed(node) && (allowAuto || !targets.get(node.id)))
      const node = pending[0]
      if (!node) break
      job.total = job.finished + pending.length
      job.nodeId = node.id
      failures.delete(node.id)
      publish()
      const parent = current.nodes.find(item => item.id === node.parentId)
      const question = knowledgeQuestion(node, parent)
      const result = await summarizeKnowledge({
        ...reviewMaterial(current, node, question),
        rewriteQuestion: !node.reviewQuestion && question === plainQuestion(node.question),
        questionOnly: false, automatic: targets.get(node.id), expectedMode: mode, purpose: 'mindmap',
      }, controller.signal).catch(error => {
        if (controller.signal.aborted) return null
        const latest = useLibrary.getState().maps.find(m => m.id === id)?.nodes.find(n => n.id === node.id)
        if (!latest) return null
        // A quota or connection failure still stops the batch if follow-ups
        // arrived during the request. Validation errors belong to one snapshot.
        if (error.status !== 413 && error.status !== 422) throw error
        if (latest === node && targets.has(node.id)) {
          failures.set(node.id, error.message)
          targets.delete(node.id)
          job.finished++
        }
        return null
      })
      if (controller.signal.aborted) return
      if (!result || !targets.has(node.id)) continue
      const { points, reviewQuestion, evidence } = result
      const latest = useLibrary.getState().maps.find(item => item.id === id)?.nodes.find(item => item.id === node.id)
      // Replaced snapshots can have new origins or renumbered turns even when
      // visible question text stayed the same. Never apply the old references.
      if (latest !== node || !hasPendingSummary(latest)) continue
      const saved = useLibrary.getState().update(id, item => ({
        ...item, nodes: item.nodes.map(entry => entry.id === node.id ? {
          ...entry, evidence, needsReview: false, points: points.slice(0, 2).join('\n'),
          reviewQuestion: entry.reviewQuestion || reviewQuestion,
        } : entry),
      }))
      if (!saved) break
      job.finished++
    }
  } catch (error) {
    if (!controller.signal.aborted) {
      cancelUpdate(id)
      job.error = (error as Error).message
      if (job.nodeId) failures.set(job.nodeId, job.error)
    }
  } finally {
    if (activeJobs.get(id)?.controller === controller) {
      activeJobs.delete(id)
      job.running = false
      const nodes = useLibrary.getState().maps.find(item => item.id === id)?.nodes ?? []
      const pending = new Set(nodes.filter(hasPendingSummary).map(node => node.id))
      for (const key of failures.keys()) if (!pending.has(key)) failures.delete(key)
      if (!job.error) {
        job.nodeId = failures.keys().next().value
        if (job.nodeId) job.error = failures.get(job.nodeId)
      }
      publish()
    }
  }
}
