import type { Card, DocMeta, Mark, PdfMarkPage } from '../types'

type Surroundings = { before: string; after: string }
export type Origin = {
  kind: 'card'
  owner: string
  start?: number
  end?: number
  cutoff?: number
  excluded?: number[]
  offset?: number
  context?: Surroundings
} | {
  kind: 'pdf'
  docId: string
  version?: string
  pages: Omit<PdfMarkPage, 'rects'>[]
  context?: Surroundings
}

export function sentence(before: string, after: string): Surroundings {
  return {
    before: before.split(/[。！？\n]|[.!?]\s+/).at(-1)!.slice(-80).trimStart(),
    after: after.match(/^[^。！？\n]{0,80}[。！？]?/)?.[0].split(/(?<=[.!?])\s+/)[0].trimEnd() ?? '',
  }
}

const compact = (s: string) => s.replace(/\s/g, '')

// Page coordinates count non-whitespace UTF-16 units. Keep the original spaces in the quotation.
function pdfContext(doc: DocMeta, pages: Extract<Origin, { kind: 'pdf' }>['pages'], text: string) {
  let selected = '', before = '', after = ''
  for (const [i, { page, offset, length }] of pages.entries()) {
    const raw = doc.pages[page - 1]?.text
    if (!raw || offset == null || offset < 0 || !length || length < 0 ||
        (i && page !== pages[i - 1].page + 1)) return
    const positions = Array.from(raw.matchAll(/\S/g), match => match.index)
    const start = positions[offset], end = positions[offset + length - 1]
    if (start == null || end == null || (i && offset) ||
        (i < pages.length - 1 && offset + length !== positions.length)) return
    if (!i) before = raw.slice(0, start)
    selected += raw.slice(start, end + 1)
    after = raw.slice(end + 1)
  }
  if (selected && compact(selected) === compact(text)) return sentence(before, after)
}

export function snapshotOrigin(mark: Mark, parent?: Card, doc?: DocMeta | null): Origin | undefined {
  if (mark.kind === 'pdf') {
    if (!doc || parent) return
    const pages = (mark.pages ?? []).map(({ page, offset, length }) => ({ page, offset, length }))
    return { kind: 'pdf', docId: doc.id, version: mark.version, pages,
      context: mark.context ?? (mark.version && mark.version === doc.version ? pdfContext(doc, pages, mark.text) : undefined) }
  }
  if (!parent || parent.id !== mark.ownerCardId) return
  const { start, end, offset, cutoff, excluded } = mark.fork ?? {}
  let context = mark.context
  // Legacy records may lack DOM context. Only trust a unique literal match in the recorded turn.
  if (!context && start != null && start === end && mark.text) {
    const turn = start === 0 ? parent.content : parent.followups[start - 1]?.a
    if (turn && !/[*#\x60_[\]<>$]/.test(turn)) {
      const at = turn.indexOf(mark.text)
      if (at >= 0 && at === turn.lastIndexOf(mark.text)) {
        context = sentence(turn.slice(0, at), turn.slice(at + mark.text.length))
      }
    }
  }
  return { kind: 'card', owner: parent.id, start, end, offset, cutoff, excluded, context }
}
