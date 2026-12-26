import { create } from 'zustand'
import type { Card, Mark, Viewport, DocMeta, SavedState } from './types'
import * as api from './api.ts'
import { clamp, screenToWorld, zoomAround } from './geom.ts'
import { unwrapMark, wrapRangeWithMark } from './marks/wrapRange.ts'
import { buildPdfMarkFromRange } from './marks/pdfSelection.ts'
import { extractPage } from './pdf/extract.ts'
import type { AnchorRect } from './marks/pdfSelection.ts'
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from 'pdfjs-dist'
import { assemble, excerpt } from './context/assemble.ts'
import { captureFork } from './context/path.ts'
import { captureSentence } from './marks/wrapRange.ts'
import { cancelCompression, compress } from './context/memory.ts'

/* pdf.js 的文档代理放在模块级（不可序列化，不入 store） */
export const pdfRef: { pdf: PDFDocumentProxy | null } = { pdf: null }
let documentVersion = 0
let loadingPdf: PDFDocumentLoadingTask | undefined

function cancelDocumentLoad() {
  documentVersion++
  void loadingPdf?.destroy().catch(() => {})
  loadingPdf = undefined
}

function replacePdf(pdf: PDFDocumentProxy | null) {
  const previous = pdfRef.pdf
  pdfRef.pdf = pdf
  if (previous && previous !== pdf) void previous.destroy().catch(() => {})
}

export const DOC_WORLD_WIDTH = 820
const PDF_TOOLBAR_HEIGHT = 54
export const PDF_MIN_HEIGHT = 240
export const PDF_MAX_HEIGHT = 4000
export const pdfViewerHeight = (node: SavedState['pdfNode'], ratio: number, gutter = 24) =>
  node.height ?? PDF_TOOLBAR_HEIGHT + (node.width - gutter) * ratio + 24
const PDF_VIEWER_WIDTH = DOC_WORLD_WIDTH + 24
const CARD_DEFAULT_WIDTH = 420

let uidCounter = 0
const nid = () => `m${Date.now().toString(36)}${(uidCounter++).toString(36)}`

export type SelectionOwner =
  | { type: 'pdf'; page: number }
  | { type: 'card'; cardId: string }

export interface SelectionPayload {
  text: string
  owner: SelectionOwner
  range: Range
  screen: { x: number; y: number }
}

interface Store {
  loading: boolean
  loadMsg: string
  doc: DocMeta | null
  viewport: Viewport
  pdfNode: SavedState['pdfNode']
  pdfPageRatio: number
  conversationId: string
  conversations: Conversation[]
  cards: Record<string, Card>
  marks: Record<string, Mark>
  cardSeq: number
  answerVersion: number
  edgesVersion: number
  hover: { cardId?: string; markId?: string } | null
  selectionToolbar: SelectionPayload | null
  toast: { msg: string; kind: 'info' | 'error' } | null
  settingsOpen: boolean
  helpOpen: boolean
  cardMenuFor: string | null
  activeCardId: string | null

  setLoading: (v: boolean, msg?: string) => void
  setToast: (msg: string, kind?: 'info' | 'error') => void
  setViewport: (v: Viewport) => void
  zoomAt: (clientX: number, clientY: number, factor: number) => void
  zoomTo: (scale: number) => void
  panBy: (dx: number, dy: number) => void
  fitDoc: () => void
  locateCard: (cardId: string) => void
  locateMark: (markId: string) => void

  importFile: (file: File) => Promise<void>
  openDoc: (id: string, titleOverride?: string) => Promise<void>
  closeDoc: (save?: boolean) => void

  switchConversation: (id?: string) => void
  deleteConversation: (id: string) => void
  resizePdf: (width: number) => void
  resizePdfHeight: (height: number, fixedBottom?: number) => void
  savePdfScroll: (scrollTop: number) => void
  movePdfNode: (x: number, y: number) => void
  moveCard: (id: string, x: number, y: number) => void
  resizeCard: (id: string, size: { width?: number; height?: number; fixedRight?: number; fixedBottom?: number }) => void
  setCardFontScale: (id: string, delta: number) => void
  setHover: (h: { cardId?: string; markId?: string } | null) => void
  setCardMenuFor: (id: string | null) => void
  bumpEdges: () => void

  ask: (question: string) => Promise<void>
  explainFromSelection: (question: string) => Promise<void>
  followup: (cardId: string, question: string) => Promise<void>
  deleteCard: (id: string, onClose?: (branch: ReadonlyMap<string, number>) => void) => void

  setSelectionToolbar: (p: SelectionPayload | null) => void
  setSettingsOpen: (v: boolean) => void
  setHelpOpen: (v: boolean) => void
}

/* ---------- 流式增量缓冲（rAF 批量写入，避免每 token 一次渲染） ---------- */
interface Reply {
  report?: Card['report']
  cardId: string
  index?: number
  controller: AbortController
  buffer: string
  error?: string
  memo?: Card['memo']
}

const activeRequests = new Set<Reply>()
let flushRaf = 0

function cancelRequests(ids?: ReadonlyMap<string, number>) {
  cancelCompression(ids)
  for (const reply of activeRequests) {
    if (ids && !ids.has(reply.cardId)) continue
    activeRequests.delete(reply)
    reply.controller.abort()
  }
}

function applyReply(card: Card, reply: Reply, final: boolean): Card {
  const { index, buffer, error, memo } = reply
  reply.buffer = ''
  if (index !== undefined) {
    const followups = card.followups.slice()
    const entry = followups[index]
    followups[index] = error
      ? { ...entry, a: `⚠️ ${error}`, pending: false, failed: true }
      : { ...entry, a: entry.a + buffer, pending: !final }
    if(reply.report) followups[index].report=reply.report
    return { ...card, followups }
  }
  const content = card.content + buffer
  if (!final) return { ...card, content, report:reply.report }
  return {
    ...card, content, report:reply.report, memo: memo ?? null, error, status: error ? 'error' : 'done',
    title: card.sourceMarkId && !card.question ? memo?.summary || card.title : card.title,
  }
}

// Only live requests participate in a frame. A late frame cannot reopen a settled
// reply or write into another workspace that happens to reuse the same card ID.
function flushReplies() {
  flushRaf = 0
  const state = useStore.getState()
  let cards: Store['cards'] | undefined
  for (const reply of activeRequests) {
    if (!reply.buffer) continue
    cards ??= { ...state.cards }
    cards[reply.cardId] = applyReply(cards[reply.cardId], reply, false)
  }
  if (cards) useStore.setState({ cards, edgesVersion: state.edgesVersion + 1 })
}

async function generateCard(cardId: string, payload: api.ExplainPayload | api.FollowupPayload, index?: number) {
  const reply: Reply = { cardId, index, buffer: '', controller: new AbortController() }
  activeRequests.add(reply)
  const callbacks = {
    onContext(report: Card['report']) { reply.report=report },
    onProgress(text: string) { if(!signal.aborted) useStore.getState().setToast(text) },
    onDelta(text: string) {
      if (reply.controller.signal.aborted) return
      reply.buffer += text
      if (!flushRaf) flushRaf = requestAnimationFrame(flushReplies)
    },
    onError(message: string) { reply.error = message || '生成失败' },
  }
  const { signal } = reply.controller
  Object.assign(payload,{docVersion:useStore.getState().doc?.version})
  if ('ancestors' in payload) await api.streamExplain(payload, callbacks, memo => { reply.memo = memo }, signal)
  else await api.streamFollowup(payload, callbacks, signal)
  if (!activeRequests.delete(reply)) return
  useStore.setState(s => ({
    cards: { ...s.cards, [cardId]: applyReply(s.cards[cardId], reply, true) },
    answerVersion: s.answerVersion + 1,
    edgesVersion: s.edgesVersion + 1,
  }))
  if (index !== undefined && reply.error) useStore.getState().setToast(`追问失败：${reply.error}`, 'error')
  touchPersist()
  if (index !== undefined && !reply.error) {
    const current = () => useStore.getState().cards[cardId]
    void compress(current(), current, card => {
      useStore.setState(s => ({ cards: { ...s.cards, [cardId]: card } }))
      touchPersist()
    })
  }
}

/* ---------- 持久化（防抖 + 页面隐藏/关闭时立即冲刷） ---------- */
const workspaceKey = 'wujie-wenda:question-canvas'
const conversationsKey = 'wujie-wenda:conversations'
const activeConversationKey = 'wujie-wenda:active-conversation'
interface Conversation { id: string; title: string }
const conversationKey = (id: string) => id === 'original' ? workspaceKey : `${workspaceKey}:${id}`

function loadConversations(): Conversation[] {
  try {
    const saved = localStorage.getItem(conversationsKey)
    if (saved) return JSON.parse(saved)
    const first: Card | undefined = JSON.parse(localStorage.getItem(workspaceKey) || '{}').cards?.[0]
    return first ? [{ id: 'original', title: first.sourceText }] : []
  } catch { return [] }
}

function initialConversationId() {
  try { return localStorage.getItem(activeConversationKey) || 'original' } catch { return 'original' }
}

function restoreCard(card: Card): Card {
  return {
    ...card,
    ...((card.status === 'streaming' || card.status === 'loading' || card.error === '生成已中断，请重新讲解。')
      ? { status: 'error' as const, error: '生成已中断。' }
      : {}),
    followups: card.followups.map(f => f.pending
      ? { ...f, pending: false, failed: true, a: f.a || '生成已中断。' }
      : f),
  }
}

export function readConversationSnapshot(id: string): SavedState | null {
  try {
    const raw = localStorage.getItem(conversationKey(id))
    const saved = raw && JSON.parse(raw)
    return Array.isArray(saved?.cards) && Array.isArray(saved?.marks) ? saved : null
  } catch { return null }
}

function restoreContent(saved: SavedState | null) {
  const cards: Record<string, Card> = {}
  const marks: Record<string, Mark> = {}
  let cardSeq = saved && Number.isSafeInteger(saved.cardSeq) ? saved.cardSeq : 0
  for (const card of saved?.cards ?? []) {
    cards[card.id] = restoreCard(card)
    if (Number.isSafeInteger(+card.id)) cardSeq = Math.max(cardSeq, +card.id)
  }
  for (const mark of saved?.marks ?? []) {
    if (mark.kind === 'card') mark.applied = false
    // Legacy PDF marks covered line boxes. Keep their bottom and shrink to the ink band once.
    if (mark.kind === 'pdf' && !mark.v2 && mark.pages) {
      for (const group of mark.pages) {
        group.rects = group.rects.map(r => ({ ...r, y: r.y + 0.21 * r.h, h: r.h * 0.79 }))
      }
      mark.v2 = true
    }
    marks[mark.id] = mark
  }
  return { cards, marks, cardSeq }
}

function restoreWorkspace(id: string) {
  const saved = readConversationSnapshot(id)
  const viewport = { x: 0, y: 0, scale: 1 }
  try {
    return { ...restoreContent(saved), viewport: saved?.viewport ?? viewport }
  } catch {
    return { ...restoreContent(null), viewport }
  }
}

let persistTimer: ReturnType<typeof setTimeout> | null = null
function persistNow(keepalive = false) {
  if (persistTimer) { clearTimeout(persistTimer); persistTimer = null }
  const s = useStore.getState()
  const state = {
    viewport: s.viewport,
    pdfNode: s.pdfNode,
    cards: Object.values(s.cards),
    marks: Object.values(s.marks),
    cardSeq: s.cardSeq,
  }
  if (s.doc) {
    const id = s.doc.id
    api.putDocState(id, state, keepalive).catch(() => {
      const current = useStore.getState()
      if (!keepalive && current.doc?.id === id) current.setToast('文档讲解保存失败，请检查服务连接。', 'error')
    })
  } else {
    try {
      const key = conversationKey(s.conversationId)
      try {
        localStorage.setItem(key, JSON.stringify(state))
      } catch (error) {
        // Prefer losing optional model picks over losing a user's original answers.
        if (!state.cards.some(c => c.followups.some(f => f.digest))) throw error
        localStorage.setItem(key, JSON.stringify(state, (key, value) => key === 'digest' ? undefined : value))
      }
    } catch {
      if (!keepalive) s.setToast('浏览器存储不可用，当前对话尚未保存。', 'error')
    }
  }
}
function touchPersist() {
  if (persistTimer) clearTimeout(persistTimer)
  persistTimer = setTimeout(() => persistNow(false), 900)
}
// 刷新/关窗瞬间把挂起的持久化立即落盘（否则 <900ms 内的删除等操作会丢失）
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => persistNow(true))
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') persistNow(true)
  })
}

function touch() {
  useStore.setState(s => ({ edgesVersion: s.edgesVersion + 1 }))
  touchPersist()
}

/* ---------- 卡片摆放 ---------- */
function placeCard(st: Store, anchorWorldY: number, x: number): { x: number; y: number } {
  const cards = Object.values(st.cards)
  let y = anchorWorldY
  for (const card of cards.sort((a, b) => a.y - b.y)) {
    if (card.x >= x + CARD_DEFAULT_WIDTH + 24 || card.x + card.width + 24 <= x) continue
    const height = document.querySelector<HTMLElement>(`[data-card-root="${card.id}"]`)?.offsetHeight || 250
    if (y < card.y + height + 24 && y + 450 > card.y) y = card.y + height + 24
  }
  return { x, y }
}

function newCard(st: Store, text: string, place: { x: number; y: number }, parentId: string | null, sourceMarkId: string | null): Card {
  return {
    ...place,
    id: String(st.cardSeq + 1),
    width: CARD_DEFAULT_WIDTH,
    fontScale: 1,
    depth: parentId ? st.cards[parentId].depth + 1 : 1,
    sourceMarkId,
    sourceText: text,
    content: '',
    title: text,
    status: 'streaming',
    memo: null,
    followups: [],
    parentId,
    createdAt: Date.now(),
  }
}

export const completedFollowups = (card: Card) =>
  card.followups.filter(f => !f.pending && !f.failed).map(({ q, a, report }) => report ? { q, a, report } : { q, a })

/* ---------- 视口补间 ---------- */
let tweenRaf = 0
function tweenTo(target: Viewport) {
  if (tweenRaf) cancelAnimationFrame(tweenRaf)
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    useStore.setState({ viewport: target })
    touchPersist()
    return
  }
  const from = { ...useStore.getState().viewport }
  const t0 = performance.now()
  const dur = 280
  const step = () => {
    const k = Math.min(1, (performance.now() - t0) / dur)
    const e = 1 - Math.pow(1 - k, 3)
    useStore.setState({
      viewport: {
        x: from.x + (target.x - from.x) * e,
        y: from.y + (target.y - from.y) * e,
        scale: from.scale + (target.scale - from.scale) * e,
      },
    })
    if (k < 1) tweenRaf = requestAnimationFrame(step)
    else { tweenRaf = 0; touchPersist() }
  }
  tweenRaf = requestAnimationFrame(step)
}

export const useStore = create<Store>((set, get) => ({
  loading: false,
  loadMsg: '',
  doc: null,
  conversationId: initialConversationId(),
  conversations: loadConversations(),
  ...restoreWorkspace(initialConversationId()),
  pdfNode: { x: 0, y: 0, width: PDF_VIEWER_WIDTH },
  pdfPageRatio: 1.3,
  answerVersion: 0,
  edgesVersion: 0,
  hover: null,
  selectionToolbar: null,
  toast: null,
  settingsOpen: false,
  helpOpen: false,
  cardMenuFor: null,
  activeCardId: null,

  setLoading: (v, msg = '') => set({ loading: v, loadMsg: msg }),
  setToast: (msg, kind = 'info') => {
    set({ toast: { msg, kind } })
    setTimeout(() => {
      if (useStore.getState().toast?.msg === msg) set({ toast: null })
    }, 3600)
  },

  setViewport: v => {
    if (tweenRaf) cancelAnimationFrame(tweenRaf)
    set({ viewport: v, selectionToolbar: null })
    touchPersist()
  },

  zoomAt: (clientX, clientY, factor) => {
    const r = document.getElementById('stage')!.getBoundingClientRect()
    get().setViewport(zoomAround(get().viewport, factor, clientX - r.left, clientY - r.top, 0.15, 4))
  },

  zoomTo: scale => {
    const r = document.getElementById('stage')!.getBoundingClientRect()
    const view = get().viewport
    get().setViewport(zoomAround(view, scale / view.scale, r.width / 2, r.height / 2, 0.15, 4))
  },

  panBy: (dx, dy) => {
    const { x, y, scale } = get().viewport
    get().setViewport({ x: x + dx, y: y + dy, scale })
  },

  fitDoc: () => {
    const { pdfNode, pdfPageRatio } = get()
    const viewerHeight = pdfViewerHeight(pdfNode, pdfPageRatio)
    const r = document.getElementById('stage')!.getBoundingClientRect()
    const scale = clamp(Math.min((r.width - 40) / pdfNode.width, (r.height - 100) / viewerHeight), 0.15, 1.2)
    tweenTo({
      scale,
      x: r.width / 2 - (pdfNode.x + pdfNode.width / 2) * scale,
      y: (r.height + 56) / 2 - (pdfNode.y + viewerHeight / 2) * scale,
    })
  },

  locateCard: cardId => {
    const c = get().cards[cardId]
    if (!c) return
    const r = document.getElementById('stage')!.getBoundingClientRect()
    const scale = Math.max(0.15, Math.min(clamp(get().viewport.scale, 0.4, 1.2), (r.width - 32) / c.width))
    const el = document.querySelector(`[data-card-root="${cardId}"]`)
    const h = el ? el.getBoundingClientRect().height / get().viewport.scale : 300
    tweenTo({
      scale,
      x: r.width / 2 - (c.x + c.width / 2) * scale,
      y: Math.max(76, (r.height - Math.min(h * scale, 450)) / 2 - 22) - c.y * scale,
    })
  },

  locateMark: markId => {
    const el = document.querySelector(`[data-mark-anchor="${markId}"]`)
    const vp = get().viewport
    const r = document.getElementById('stage')!.getBoundingClientRect()
    if (!el) return
    const reader = el.closest<HTMLElement>('.pdf-pages')
    if (reader) {
      const anchor = el.getBoundingClientRect()
      const view = reader.getBoundingClientRect()
      reader.scrollTop += (anchor.top + anchor.height / 2 - view.top - view.height / 2) / vp.scale
      get().fitDoc()
      return
    }
    const b = el.getBoundingClientRect()
    const w = screenToWorld(b.left + b.width / 2, b.top + b.height / 2, vp)
    const scale = clamp(vp.scale, 0.4, 1.4)
    tweenTo({ scale, x: r.width / 2 - w.x * scale, y: r.height / 2 - w.y * scale })
  },

  importFile: async file => {
    if (get().loading) return
    if (!/\.pdf$/i.test(file.name)) { get().setToast('请选择 PDF 文件', 'error'); return }
    const { setLoading, setToast, openDoc: _open } = get()
    const version = ++documentVersion
    try {
      setLoading(true, '正在上传 PDF…')
      const { id, duplicate } = await api.uploadPdf(file)
      if (version !== documentVersion) return
      if (duplicate) {
        if (get().doc?.id !== id) await _open(id, file.name.replace(/\.pdf$/i, ''))
        if (get().doc?.id === id) setToast('此 PDF 已导入，正在使用原文档和讲解记录。')
        return
      }
      setLoading(true, '正在解析论文…')
      await _open(id, file.name.replace(/\.pdf$/i, ''))
    } catch (e) {
      if (version === documentVersion) setToast(`导入失败：${(e as Error).message}`, 'error')
    } finally {
      if (version === documentVersion) setLoading(false)
    }
  },

  openDoc: async (id, titleOverride) => {
    cancelDocumentLoad()
    const version = documentVersion
    const { setLoading, setToast } = get()
    let task: PDFDocumentLoadingTask | undefined
    try {
      setLoading(true, '正在加载论文…')
      const engine = await import('./pdf/engine')
      if (version !== documentVersion) return
      task = loadingPdf = engine.getDocument({ url: api.getDocFileUrl(id), isEvalSupported: false })
      const [pdf, metadata, saved] = await Promise.all([
        task.promise,
        api.getDoc(id).catch((error: Error & { status?: number }) => {
          if (error.status === 404) return null
          throw error
        }),
        api.getDocState(id),
      ])
      if (version !== documentVersion) return
      const firstPage = (await pdf.getPage(1)).getViewport({ scale: 1 })
      const pdfPageRatio = firstPage.height / firstPage.width
      let meta = metadata
      if (meta?.pages?.length !== pdf.numPages) {
        const pages: DocMeta['pages'] = []
        for (let index = 0; index < pdf.numPages; index += 8) {
          if (version !== documentVersion) return
          const count = Math.min(8, pdf.numPages - index)
          pages.push(...await Promise.all(Array.from({ length: count }, async (_, offset) => {
            const page = await pdf.getPage(index + offset + 1)
            const content = await page.getTextContent()
            return { index: index + offset, ...extractPage(content.items) }
          })))
        }
        if (version !== documentVersion) return
        meta = { id, title: metadata?.title || titleOverride || `文档 ${id.slice(0, 6)}`, pages }
        meta.version = (await api.saveDocMeta(meta)).version
      }
      if (version !== documentVersion) return

      const { state } = saved
      const { cards, marks, cardSeq } = restoreContent(state)
      const viewport = state?.viewport
      const node = state?.pdfNode
      const pdfNode = { x: 0, y: 0, ...node, width: node?.resized ? clamp(node.width, 360, 1800) : PDF_VIEWER_WIDTH }

      persistNow()
      cancelRequests()
      if (tweenRaf) cancelAnimationFrame(tweenRaf)
      const stage = document.getElementById('stage')
      const width = stage?.clientWidth ?? window.innerWidth
      const height = stage?.clientHeight ?? window.innerHeight
      const viewerHeight = pdfViewerHeight(pdfNode, pdfPageRatio)
      const scale = clamp(Math.min((width - 40) / pdfNode.width, (height - 100) / viewerHeight), 0.15, 1)
      loadingPdf = undefined
      replacePdf(pdf)
      set(s => ({
        doc: meta,
        cards, marks, cardSeq, pdfNode, pdfPageRatio,
        viewport: viewport || {
          x: (width - pdfNode.width * scale) / 2,
          y: (height + 56 - viewerHeight * scale) / 2,
          scale,
        },
        selectionToolbar: null,
        activeCardId: null,
        cardMenuFor: null,
        edgesVersion: s.edgesVersion + 1,
      }))
    } catch (e) {
      if (version === documentVersion) setToast(`打开失败：${(e as Error).message}`, 'error')
    } finally {
      if (task && loadingPdf === task) {
        loadingPdf = undefined
        void task.destroy().catch(() => {})
      }
      if (version === documentVersion) setLoading(false)
    }
  },

  closeDoc: (save = true) => {
    cancelDocumentLoad()
    if (save) persistNow()
    else if (persistTimer) { clearTimeout(persistTimer); persistTimer = null }
    cancelRequests()
    if (tweenRaf) cancelAnimationFrame(tweenRaf)
    replacePdf(null)
    set(s => ({ ...restoreWorkspace(s.conversationId), doc: null, loading: false, selectionToolbar: null, activeCardId: null, cardMenuFor: null, edgesVersion: s.edgesVersion + 1 }))
  },

  switchConversation: (id = crypto.randomUUID()) => {
    const st = get()
    if (!st.doc && st.conversationId === id && !st.loading) return
    cancelDocumentLoad()
    persistNow()
    cancelRequests()
    if (tweenRaf) cancelAnimationFrame(tweenRaf)
    replacePdf(null)
    document.getSelection()?.removeAllRanges()
    try { localStorage.setItem(activeConversationKey, id) } catch { /* 存储不可用 */ }
    set({
      ...restoreWorkspace(id), conversationId: id, doc: null, loading: false,
      selectionToolbar: null, cardMenuFor: null, activeCardId: null, hover: null,
      edgesVersion: st.edgesVersion + 1,
    })
  },

  deleteConversation: id => {
    if (get().conversationId === id) get().switchConversation()
    const conversations = get().conversations.filter(item => item.id !== id)
    try {
      localStorage.removeItem(conversationKey(id))
      localStorage.setItem(conversationsKey, JSON.stringify(conversations))
    } catch { /* 存储不可用 */ }
    set({ conversations })
  },

  resizePdf: width => {
    const { pdfNode } = get()
    const next = clamp(width, 360, 1800)
    if (next === pdfNode.width) return
    const height = pdfNode.height === undefined ? undefined
      : clamp(pdfNode.height * next / pdfNode.width, PDF_MIN_HEIGHT, PDF_MAX_HEIGHT)
    set({ pdfNode: { ...pdfNode, width: next, height, resized: true }, selectionToolbar: null })
    touch()
  },

  resizePdfHeight: (height, fixedBottom) => {
    const { pdfNode } = get()
    const next = clamp(height, PDF_MIN_HEIGHT, PDF_MAX_HEIGHT)
    const y = fixedBottom === undefined ? pdfNode.y : fixedBottom - next
    if (next === pdfNode.height && y === pdfNode.y) return
    set({ pdfNode: { ...pdfNode, y, height: next }, selectionToolbar: null })
    touch()
  },

  savePdfScroll: scrollTop => {
    set(s => ({ pdfNode: { ...s.pdfNode, scrollTop } }))
    touch()
  },

  movePdfNode: (x, y) => {
    set(s => ({ pdfNode: { ...s.pdfNode, x, y } }))
    touch()
  },

  moveCard: (id, x, y) => {
    if (!get().cards[id]) return
    set(s => ({ cards: { ...s.cards, [id]: { ...s.cards[id], x, y } } }))
    touch()
  },

  resizeCard: (id, { width, height, fixedRight, fixedBottom }) => {
    const card = get().cards[id]
    if (!card) return
    const next = {
      ...card,
      width: width === undefined ? card.width : clamp(width, 300, 1000),
      height: height === undefined ? card.height : clamp(height, 160, 1200),
    }
    if (fixedRight !== undefined) next.x = fixedRight - next.width
    if (fixedBottom !== undefined && next.height !== undefined) next.y = fixedBottom - next.height
    if (next.width === card.width && next.height === card.height && next.x === card.x && next.y === card.y) return
    set(s => ({ cards: { ...s.cards, [id]: next } }))
    touch()
  },

  setCardFontScale: (id, delta) => {
    set(s => {
      const c = s.cards[id]
      if (!c) return {}
      const ns = clamp(Math.round((c.fontScale + delta) * 10) / 10, 0.8, 1.6)
      return { cards: { ...s.cards, [id]: { ...c, fontScale: ns } } }
    })
    touch()
  },

  setHover: h => set({ hover: h }),
  setCardMenuFor: id => set({ cardMenuFor: id }),
  bumpEdges: () => useStore.setState(s => ({ edgesVersion: s.edgesVersion + 1 })),

  ask: async raw => {
    const question = raw.trim()
    const st = get()
    if (!question || st.doc) return
    const stage = document.getElementById('stage')
    if (!stage) return
    const r = stage.getBoundingClientRect()
    const point = screenToWorld(Math.max(16, (r.width - CARD_DEFAULT_WIDTH * st.viewport.scale) / 2), Math.max(78, r.height * 0.17), st.viewport)
    const card = newCard(st, question, placeCard(st, point.y, point.x), null, null)
    const conversations = st.conversations.some(item => item.id === st.conversationId)
      ? st.conversations : [{ id: st.conversationId, title: excerpt(question, 200) }, ...st.conversations]
    if (conversations !== st.conversations) {
      try { localStorage.setItem(conversationsKey, JSON.stringify(conversations)) } catch {
        st.setToast('浏览器未能保存对话列表，请检查存储空间。', 'error')
      }
    }
    set({ cards: { ...st.cards, [card.id]: card }, cardSeq: +card.id, conversations })
    touch()
    if (Object.keys(st.cards).length || CARD_DEFAULT_WIDTH * st.viewport.scale > r.width - 32) get().locateCard(card.id)
    await generateCard(card.id, { question, sourceDesc: '用户提问', cards: [], ancestors: [], context: assemble(get(), card.id, question).context })
  },

  explainFromSelection: async raw => {
    const question = raw.trim()
    const st = get()
    const tb = st.selectionToolbar
    if (!tb || !question || !tb.range.commonAncestorContainer.isConnected) return
    const { text, owner, range } = tb
    set({ selectionToolbar: null })
    document.getSelection()?.removeAllRanges()
    if (!text.trim()) return
    if (owner.type === 'pdf' && !st.doc) return
    if (owner.type === 'card' && !st.cards[owner.cardId]) return

    const depth = owner.type === 'pdf' ? 1 : (st.cards[owner.cardId]?.depth || 1) + 1
    const markId = nid()

    // 1) 创建标注
    let anchorScreenRect: AnchorRect
    if (owner.type === 'pdf') {
      const built = buildPdfMarkFromRange(range)
      if (!built) return
      set(s => ({
        marks: {
          ...s.marks,
          [markId]: { id: markId, kind: 'pdf', version: st.doc?.version, pages: built.pages, text, depth, targetCardId: null, createdAt: Date.now(), v2: true },
        },
      }))
      anchorScreenRect = built.anchor
    } else {
      const fork = captureFork(st.cards[owner.cardId], range)
      const context = captureSentence(range, text)
      const wrapped = wrapRangeWithMark(range, markId, depth)
      if (!wrapped) return
      set(s => ({
        marks: { ...s.marks, [markId]: { id: markId, kind: 'card', ownerCardId: owner.cardId, fork, context, text, depth, targetCardId: null, createdAt: Date.now(), applied: true } },
      }))
      anchorScreenRect = wrapped.getBoundingClientRect()
    }

    // 2) 创建卡片（锚点右侧成列）
    const vp = st.viewport
    const anchorWorld = screenToWorld(anchorScreenRect.left + anchorScreenRect.width / 2, anchorScreenRect.top, vp)
    let placeX: number
    if (owner.type === 'pdf') placeX = st.pdfNode.x + st.pdfNode.width + 76
    else placeX = (st.cards[owner.cardId].x + st.cards[owner.cardId].width) + 60
    const place = placeCard(st, anchorWorld.y - 24, placeX)

    const parentId = owner.type === 'card' ? owner.cardId : null
    const card = { ...newCard(st, text.slice(0, 600), place, parentId, markId), question, title: question }
    set(s => ({
      cardSeq: +card.id,
      cards: { ...s.cards, [card.id]: card },
      marks: { ...s.marks, [markId]: { ...s.marks[markId], targetCardId: card.id } },
    }))
    touch()

    const stage = document.getElementById('stage')!.getBoundingClientRect()
    const right = vp.x + (card.x + card.width) * vp.scale
    const top = vp.y + card.y * vp.scale
    if (right > stage.width - 20 || top < 64 || top > stage.height - 130) {
      const parent = parentId ? st.cards[parentId] : null
      const left = parent ? Math.min(parent.x, card.x) : card.x
      const span = Math.max(card.x + card.width, parent ? parent.x + parent.width : 0) - left
      const scale = Math.min(vp.scale, (stage.width - 56) / span)
      if (parent && scale >= 0.72) {
        tweenTo({
          scale,
          x: (stage.width - span * scale) / 2 - left * scale,
          y: Math.min(vp.y + card.y * vp.scale, stage.height * 0.38) - card.y * scale + Math.max(0, 76 - top),
        })
      } else get().locateCard(card.id)
    }

    const { context } = assemble(get(), card.id, question)
    // The initial PDF selection already travels in selectionText.
    if (owner.type === 'pdf') delete context.quote
    await generateCard(card.id, {
      docId: st.doc?.id,
      selectionText: text,
      question,
      sourceDesc: owner.type === 'pdf' ? `论文第${owner.page}页` : `卡片#${owner.cardId} 的讲解内容`,
      page: owner.type === 'pdf' ? owner.page : undefined,
      context,
      sourceCardId: parentId ?? undefined,
      cards: [],
      ancestors: [],
    })
  },

  followup: async (cardId, question) => {
    const st = get()
    const card = st.cards[cardId]
    if (card?.status !== 'done' || !question.trim()) return
    const idx = card.followups.length
    set(s => ({
      cards: {
        ...s.cards,
        [cardId]: { ...s.cards[cardId], followups: [...card.followups, { q: question, a: '', pending: true }] },
      },
    }))
    touch()
    await generateCard(cardId, {
      docId: st.doc?.id,
      cardId,
      question,
      content: excerpt(card.content, 1200),
      sourceText: card.sourceText,
      memo: card.memo?.summary,
      ...assemble(st, cardId, question),
      cards: [],
    }, idx)
  },

  deleteCard: (id, onClose) => {
    const st = get()
    if (!st.cards[id]) return
    const children = new Map<string, string[]>()
    for (const card of Object.values(st.cards)) {
      if (!card.parentId) continue
      const siblings = children.get(card.parentId) ?? []
      siblings.push(card.id)
      children.set(card.parentId, siblings)
    }
    const branch = new Map([[id, 0]])
    for (const [parent, depth] of branch) {
      for (const child of children.get(parent) ?? []) {
        if (!branch.has(child)) branch.set(child, depth + 1)
      }
    }
    onClose?.(branch)
    cancelRequests(branch)
    const cards = { ...st.cards }
    for (const cardId of branch.keys()) delete cards[cardId]
    const marks = { ...st.marks }
    for (const mark of Object.values(marks)) {
      if (!branch.has(mark.targetCardId ?? '') && !branch.has(mark.ownerCardId ?? '')) continue
      if (mark.kind === 'card' && !branch.has(mark.ownerCardId ?? '')) unwrapMark(mark.id)
      delete marks[mark.id]
    }
    document.getSelection()?.removeAllRanges()
    set({ cards, marks, cardMenuFor: null, selectionToolbar: null, hover: null, activeCardId: null })
    touch()
  },

  setSelectionToolbar: p => set({ selectionToolbar: p }),
  setSettingsOpen: v => set({ settingsOpen: v }),
  setHelpOpen: v => set({ helpOpen: v }),
}))
