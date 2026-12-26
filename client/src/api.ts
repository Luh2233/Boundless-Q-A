import { modelEvents } from '../../shared/events.mjs'
import type { BranchContext } from './context/assemble.ts'
import type { DocMeta, SavedState, CardMemo, FollowUp } from './types'

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...init,
  })
  if (!res.ok) {
    const t = await res.text().catch(() => '')
    let message = ''
    try { message = JSON.parse(t).error || '' } catch { /* 非 JSON 响应 */ }
    throw Object.assign(new Error(message || t.slice(0, 200) || `请求失败 ${res.status}`), { status: res.status })
  }
  return res.json()
}

export const uploadPdf = (file: File) =>
  fetch('/api/upload', { method: 'POST', body: file }).then(async r => {
    if (!r.ok) throw new Error('上传失败')
    return (await r.json()) as { id: string; duplicate: boolean }
  })

function transfer(value: unknown): RequestInit | Promise<RequestInit> {
  const body = JSON.stringify(value)
  if (body.length < 3_000_000) return { method:'POST', headers:{'Content-Type':'application/json'}, body }
  return framed(body)
}
async function framed(body:string):Promise<RequestInit>{
  const bytes = new TextEncoder().encode(body)
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))
  const digest = Array.from(hash, b=>b.toString(16).padStart(2,'0')).join('')
  const chunks:BlobPart[]=[]
  for(let start=0;start<bytes.length;start+=1048576){
    const frame = bytes.subarray(start,start+1048576)
    const header = new DataView(new ArrayBuffer(8))
    header.setUint32(0,chunks.length/2)
    header.setUint32(4,frame.length)
    chunks.push(header,frame)
  }
  return {method:'POST',headers:{'Content-Type':'application/x-wujie-frames','X-Content-Digest':digest},body:new Blob(chunks)}
}
export const saveDocMeta = async (doc: DocMeta) => json<{version:string}>('/api/documents', await transfer(doc))
export const listDocs = (history = false) => json<{ id: string; title: string; numPages: number; version: string; updatedAt: number }[]>(history ? '/api/documents?history=1' : '/api/documents')
export const getDoc = (id: string) => json<DocMeta>(`/api/documents/${id}`)
export const deleteDoc = (id: string) => json(`/api/documents/${id}`, { method: 'DELETE' })
export const getDocFileUrl = (id: string) => `/api/documents/${id}/file`

export const getDocState = (id: string) => json<{ state: SavedState | null }>(`/api/documents/${id}/state`)
// keepalive：卸载期（pagehide/visibilitychange）触发的保存不会被导航取消
export const putDocState = (id: string, state: unknown, keepalive = false) =>
  json(`/api/documents/${id}/state`, { method: 'PUT', body: JSON.stringify(state), keepalive })

export type ModelMode = 'api' | 'chatgpt'
interface ModelSettings {
  mode: ModelMode
  baseUrl: string
  model: string
  chatgptModel: string
  chatgptEffort: string
}
type ConfigPatch = Partial<ModelSettings> & { apiKey?: string; clearKey?: boolean }
type Config = ModelSettings & { hasKey: boolean; demo: boolean }
export interface ChatGPTModel { id: string; name: string; efforts: string[] }
export interface ChatGPTAccount { connected: boolean; account?: string; needsConsent: boolean; registered: boolean }

export const getConfig = () => json<Config>('/api/config')
export const saveConfig = (cfg: ConfigPatch) =>
  json<Config>('/api/config', { method: 'PUT', body: JSON.stringify(cfg) })
export const testConfig = (overrides?: ConfigPatch) =>
  json<{ ok: boolean; message: string }>('/api/config/test', { method: 'POST', body: JSON.stringify(overrides || {}) })
export const getChatGPTAccount = () => json<ChatGPTAccount>('/api/chatgpt/status')
export const listChatGPTModels = (refresh = false) => json<ChatGPTModel[]>(`/api/chatgpt/models${refresh ? '?refresh=1' : ''}`)
export const startChatGPTLogin = (consent: boolean, newAccount: boolean) =>
  json<{ id: string }>('/api/chatgpt/login', { method: 'POST', body: JSON.stringify({ consent, newAccount }) })
export const getChatGPTLogin = (id: string, signal: AbortSignal) =>
  json<{ status: 'pending' | 'exchanging' | 'connected' | 'failed'; message?: string }>(`/api/chatgpt/login/${id}`, { signal })
export const disconnectChatGPT = () =>
  json<{ revoked: boolean }>('/api/chatgpt/disconnect', { method: 'POST' })

/* ---------- SSE 流式 ---------- */

import { confirmReading } from './context/confirm.ts'
import type { ReadingPlan } from './context/confirm.ts'
interface StreamCbs {
  onContext?: (report: import('./types').ContextReport) => void
  onProgress?: (text: string) => void
  onDelta: (t: string) => void
  onDone?: () => void
  onError?: (msg: string) => void
}

async function readSSE(url: string, body: object, cbs: StreamCbs, onMemo?: (m: CardMemo) => void, signal?: AbortSignal): Promise<void> {
  let res: Response
  try {
    const request = transfer(body)
    res = await fetch(url, {
      ...(request instanceof Promise ? await request : request),
      signal,
    })
  } catch (e) {
    cbs.onError?.(String((e as Error).message || e))
    return
  }
  if (!res.ok || !res.body) {
    const t = await res.text().catch(() => '')
    let message = t.slice(0,200)
    try { message=JSON.parse(t).error || message } catch { /* plain response */ }
    cbs.onError?.(message || `请求失败 ${res.status}`)
    return
  }
  try {
    for await (const ev of modelEvents(res.body)) {
      if (ev === '[DONE]') break
      if (ev.type==='confirm') {
        const plan = ev.plan as ReadingPlan
        if ('readingToken' in body) return cbs.onError?.('阅读范围已变化，请重新提问。')
        const choice = await confirmReading(plan,signal)
        if (choice !== 'read') return cbs.onError?.(choice==='reduce'?'请重新划选较小的范围。':'已取消分批阅读，未发送给模型。')
        return readSSE(url,{...body,readingToken:plan.token},cbs,onMemo,signal)
      }
      if (ev.type === 'context') cbs.onContext?.(ev.report as import('./types').ContextReport)
      else if (ev.type === 'progress') cbs.onProgress?.(`分批阅读中 · ${ev.done} / ${ev.count}`)
      else if (ev.type === 'delta' && typeof ev.text === 'string') cbs.onDelta(ev.text)
      else if (ev.type === 'memo') onMemo?.(ev.memo as CardMemo)
      else if (ev.type === 'done') return cbs.onDone?.()
      else if (ev.type === 'error') return cbs.onError?.(String(ev.message || '生成失败'))
    }
    cbs.onError?.('连接中断，请重试。')
  } catch (e) {
    cbs.onError?.(`连接中断：${String((e as Error).message || e)}`)
  }
}

export interface ExplainPayload {
  context?: BranchContext
  docId?: string
  selectionText?: string
  sourceDesc: string
  page?: number
  contextText?: string
  sourceCardId?: string
  question?: string
  cards: { id: number; depth: number; summary: string; concepts: string[] }[]
  ancestors: { id: string; content: string; sourceText: string }[]
}

export const streamExplain = (payload: ExplainPayload, cbs: StreamCbs, onMemo?: (m: CardMemo) => void, signal?: AbortSignal) =>
  readSSE('/api/explain', payload, cbs, onMemo, signal)

export interface FollowupPayload {
  context?: BranchContext
  docId?: string
  cardId: string
  question: string
  content: string
  sourceText: string
  memo?: string
  followups: { q: string; a: string }[]
  cards: { id: number; depth: number; summary: string; concepts: string[] }[]
}

export const streamFollowup = (payload: FollowupPayload, cbs: StreamCbs, signal?: AbortSignal) =>
  readSSE('/api/followup', payload, cbs, undefined, signal)

export async function summarizeKnowledge(node: { question: string; excerpt: string; content: string; followups: FollowUp[]; parentTitle?: string; parentContent?: string; rewriteQuestion: boolean; questionOnly: boolean; automatic?: boolean; expectedMode?: ModelMode; purpose?: 'mindmap' }, signal?: AbortSignal) {
  const res = await fetch('/api/knowledge/summarize', {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      question: node.question.slice(0, 2000),
      excerpt: node.excerpt.slice(0, 4000),
      parentTitle: node.parentTitle?.slice(0, 500),
      parentContent: node.parentContent?.slice(0, 4500),
      rewriteQuestion: node.rewriteQuestion,
      questionOnly: node.questionOnly,
      automatic: node.automatic,
      expectedMode: node.expectedMode,
      purpose: node.purpose,
      content: node.content.slice(0, 14000),
      followups: node.followups.slice(-8).map(({ q, a }) => ({ q: q.slice(0, 500), a: a.slice(0, 1500) })),
    }),
  }).catch(() => {
    throw Object.assign(new Error('与无界问答后端的连接已断开，请稍后重新提炼。'), { status: 503 })
  })
  const result: { error?: string; points?: string[]; reviewQuestion?: string } | null = await res.json().catch(() => null)
  if (!result || !res.ok) {
    throw Object.assign(new Error(result?.error || '提炼服务没有正常响应，请稍后重试。'), { status: res.ok ? 503 : res.status })
  }
  const points = Array.isArray(result.points) ? result.points.filter(p => typeof p === 'string' && p.trim()) : []
  if (!node.questionOnly && !points.length) throw new Error('未收到复习要点，请重试。')
  return { points, reviewQuestion: typeof result.reviewQuestion === 'string' ? result.reviewQuestion : undefined }
}
