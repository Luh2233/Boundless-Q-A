import { branchPath, type Turn, type Workspace } from './path.ts'
import { search } from './search.ts'
import { memory } from './memory.ts'

export type Kind =
  | 'source'
  | 'root'
  | 'current'
  | 'parent'
  | 'path'
  | 'hit'
  | 'named'
  | 'compare'
  | 'constraint'
  | 'note'
  | 'notice'
export interface Item {
  kind: Kind
  id: string
  n: number
  q: string
  a: string
  excerpt?: string
}
export interface BranchContext {
  version: 1
  pages?: { page: number; offset?: number; length?: number }[]
  quote?: string
  items: Item[]
  recent: number[]
  clue?: { id: string; n: number; refs: { docId: string; version: string; page: number; offset: number }[] }
}

export function excerpt(text: string, max: number, needle = '') {
  if (text.length <= max) return text
  const at = needle ? text.toLowerCase().indexOf(needle.toLowerCase().slice(0, 80)) : -1
  if (at < 0) return text.slice(0, Math.floor(max * 0.65)) + '…[节选]…' + text.slice(-Math.floor(max * 0.33))
  const start = Math.max(0, Math.min(text.length - max, at - Math.floor(max / 3)))
  return (start ? '[节选]…' : '') + text.slice(start, start + max) + '…'
}

// The current card already exists (possibly streaming) when a selection is submitted.
export function assemble(ws: Workspace, id: string, question: string) {
  const path = branchPath(ws, id)
  const tip = path.at(-1)
  if (!tip) throw new Error('卡片已关闭，无法继续提问。')
  const origin = path[0]?.source
  const pdf = origin?.kind === 'pdf' ? origin : undefined
  const { hits, named, comparisons, notices } = search(ws, path, question)
  const { constraints, notes, laterCorrection, superseded } = memory(path)
  if (laterCorrection) notices.push('祖先卡片分叉后有更正，本分支未采用。涉及该前提时请提示用户回看。')
  const recent = tip.turns
    .filter((t) => t.n && !superseded.has(t) && !named.some((v) => v.id === t.id && v.n === t.n))
    .slice(-4)
  const followups = recent.map((t) => ({
    q: excerpt(t.q, 2000),
    a: excerpt(t.a, 3000, hits.find((h) => h.t === t)?.needle),
  }))
  const context: BranchContext = {
    version: 1,
    items: [],
    recent: recent.map((t) => t.n),
    pages: pdf?.pages?.map(({ page, offset, length }) => ({ page, offset, length })),
    quote: pdf?.text,
  }
  const used = new Set(recent.map((t) => t.id + ':' + t.n))
  // Only carry references actually cited at this fork, never all search candidates.
  const ancestor = path.at(-2)
  const clue = named[0] ?? recent.at(-1) ?? tip.turns[0] ??
    ancestor?.turns.find(t => ancestor.selected.includes(t.n) && !superseded.has(t))
  if (clue && !superseded.has(clue)) {
    const report = clue.n ? clue.original?.report : ws.cards[clue.id]?.report
    const refs = report?.sources.filter(s => clue.a.includes('[' + s.id + ']'))
      .map(({ docId, version, page, offset }) => ({ docId, version, page, offset }))
    if (refs?.length) context.clue = { id: clue.id, n: clue.n, refs }
  }
  const selections = new Map(path.filter((p) => p.source?.kind === 'card').map((p) => [p.card.id, p.source!.text]))
  if (notices.length) context.items.push({ kind: 'notice', id, n: 0, q: '', a: notices.join(' ') })
  let remaining = 36000
  function add(kind: Kind, t: Turn | undefined, max: number, needle = '') {
    if (!t || context.items.length >= 48 || remaining < 120) return
    const key = t.id + ':' + t.n
    if (used.has(key)) return
    const q = excerpt(
      t.q,
      Math.min(kind === 'note' ? 95 : kind === 'constraint' ? 330 : 1300, Math.floor(remaining / 2)),
    )
    const a = excerpt(t.a, Math.min(max, remaining - q.length), needle)
    const selection = !t.n && selections.get(t.id)
    const quote = selection ? excerpt(selection, 320) : undefined
    context.items.push({ kind, id: t.id, n: t.n, q, a, excerpt: quote })
    remaining -= q.length + a.length + (quote?.length || 0)
    used.add(key)
  }
  for (const t of named) add('named', t, 2500)
  for (const t of comparisons) add('compare', t, 1700)
  const parent = path.at(-2)
  if (parent) {
    const selected = parent.turns.filter((t) => parent.selected.includes(t.n))
    add('source', selected[0] ?? parent.turns[0], 3800, tip?.source?.text)
    add('source', selected.at(-1), 2500, tip?.source?.text)
  }
  add('current', tip?.turns[0], 5200, question)
  add('root', path[0]?.turns[0], 1700)
  for (const t of constraints.filter((t) => !used.has(t.id + ':' + t.n)).slice(0, 6)) add('constraint', t, 140)
  for (const hit of hits.filter(({ t }) => !used.has(t.id + ':' + t.n) && !superseded.has(t)).slice(0, 3)) {
    add('hit', hit.t, 2200, hit.needle)
  }
  for (const t of parent?.turns.slice(-2).reverse() ?? []) if (!superseded.has(t)) add('parent', t, 1500)
  for (const step of path.slice(0, -1).reverse()) {
    add('path', step.turns[0], 330)
    add(
      'path',
      step.turns.find((t) => step.selected.includes(t.n)),
      330,
    )
  }
  for (const t of notes.slice(0, 6)) add('note', t, 135)
  return { context, followups }
}
