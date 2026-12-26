export interface Viewport {
  x: number
  y: number
  scale: number
}

export interface RectN {
  x: number
  y: number
  w: number
  h: number
}

export interface PdfMarkPage {
  page: number // 1-based
  offset?: number // text layer offset ignoring whitespace
  length?: number
  rects: RectN[] // 相对页面的归一化矩形
}

export interface Mark {
  id: string
  kind: 'pdf' | 'card'
  /** pdf 标注：各页的归一化矩形；card 标注：无 */
  pages?: PdfMarkPage[]
  /** card 标注：标注所在的卡片 */
  ownerCardId?: string
  version?: string
  context?: { before: string; after: string }
  /** 轮次只追加，首答为 0，后续以原始序号标识（失败也占位）。 */
  fork?: { start: number; end: number; offset: number; cutoff: number; excluded: number[] }
  text: string
  depth: number
  targetCardId: string | null
  createdAt: number
  applied?: boolean // card 标注是否已写入 DOM
  dangling?: boolean // 重新载入后未能重新定位
  v2?: boolean // pdf 标注：是否已按字形墨迹带收紧（旧数据加载时迁移）
}

export interface Source {
  docId: string
  version: string
  id: string
  page: number
  offset: number
  length: number
  snippet: string
  before: string
  after: string
}
export interface ContextReport {
  retrievalInfo?: string
  selectionChars?: number
  sources: Source[]
  total: number
  requests: number
  limit: number | null
  groups?: Record<string,number>
  sizes?: number[]
  covered?: number
  usages?: {input?:number;output?:number;reasoning?:number}[]
  mode?: string
  conservative?: boolean
  omitted?: number
  notice?: string
}
export interface FollowUp {
  report?: ContextReport
  digest?: { from: number; picks: number[] }
  q: string
  a: string
  pending?: boolean
  failed?: boolean
}

export interface CardMemo {
  summary: string
  concepts: string[]
  related: number[]
}

export interface Card {
  report?: ContextReport
  id: string
  x: number
  y: number
  width: number
  height?: number
  question?: string
  fontScale: number
  depth: number
  sourceMarkId: string | null
  sourceText: string
  content: string
  title: string
  status: 'loading' | 'streaming' | 'done' | 'error'
  error?: string
  memo: CardMemo | null
  followups: FollowUp[]
  parentId: string | null
  createdAt: number
}

export interface DocMeta {
  version?: string
  id: string
  title: string
  pages: { index: number; text: string }[]
}

export interface SavedState {
  viewport: Viewport
  pdfNode: { x: number; y: number; width: number; height?: number; scrollTop?: number; resized?: boolean }
  cards: Card[]
  marks: Mark[]
  cardSeq: number
}
