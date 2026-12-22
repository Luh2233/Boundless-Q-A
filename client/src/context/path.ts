import type { Card, Mark, FollowUp } from '../types'
import { answerText } from '../marks/wrapRange.ts'

export interface Workspace {
  cards: Record<string, Card>
  marks: Record<string, Mark>
}
export interface Turn {
  id: string
  n: number
  q: string
  a: string
  original?: FollowUp
}
export interface Step {
  card: Card
  source?: Mark
  turns: Turn[]
  selected: number[]
}

export function snapshotFork(card: Card, start: number, end: number, offset: number): Mark['fork'] {
  const excluded = card.followups.flatMap((f, i) => (f.pending || f.failed ? [i + 1] : []))
  return { start, end, offset, cutoff: card.followups.length, excluded }
}

export function captureFork(card: Card, range: Range) {
  const element = (node: Node) => (node instanceof Element ? node : node.parentElement)
  const turn = (node: Node) => Number(element(node)?.closest<HTMLElement>('[data-turn]')?.dataset.turn ?? 0)
  const root = element(range.startContainer)?.closest('[data-card-body]')
  if (!root) return
  const prefix = range.cloneRange()
  prefix.selectNodeContents(root)
  prefix.setEnd(range.startContainer, range.startOffset)
  return snapshotFork(
    card,
    turn(range.startContainer),
    turn(range.endContainer),
    answerText(prefix).replace(/\s/g, '').length,
  )
}

export function cardTurns(card: Card): Turn[] {
  if (card.status !== 'done') return []
  const id = card.id
  const q = card.question || (card.sourceMarkId ? card.title : card.sourceText)
  const turns: Turn[] = [{ id, n: 0, q, a: card.content }]
  card.followups.forEach((f, i) => {
    if (!f.pending && !f.failed) turns.push({ id, n: i + 1, q: f.q, a: f.a, original: f })
  })
  return turns
}

// Each edge sees a different prefix. Treat older marks without a cutoff conservatively.
export function branchPath(ws: Workspace, id: string): Step[] {
  const path: Step[] = []
  const seen = new Set<string>()
  let card: Card | undefined = ws.cards[id]
  while (card && !seen.has(card.id)) {
    seen.add(card.id)
    const mark: Mark | undefined = card.sourceMarkId ? ws.marks[card.sourceMarkId] : undefined
    const source =
      mark?.targetCardId === card.id && (mark.kind === 'pdf' ? !card.parentId : mark.ownerCardId === card.parentId)
        ? mark
        : undefined
    let turns = cardTurns(card)
    let selected: number[] = []
    if (path.length) {
      const edge = path.at(-1)?.source
      const fork = edge?.fork
      if (fork && Number.isSafeInteger(fork.cutoff) && Array.isArray(fork.excluded)) {
        const excluded = new Set(fork.excluded)
        turns = turns.filter((t) => t.n <= fork.cutoff && !excluded.has(t.n))
        selected = turns.filter((t) => t.n >= fork.start && t.n <= fork.end).map((t) => t.n)
      } else {
        const text = edge?.text.replace(/\s/g, '')
        const matches = text
          ? turns.filter((t) => [t.q, t.a].some((s) => s.replace(/\s/g, '').includes(text)))
          : []
        if (matches.length === 1) selected = [matches[0].n]
        turns = turns.filter((t) => !t.n || selected.includes(t.n))
      }
    }
    path.push({ card, source, turns, selected })
    card = card.parentId ? ws.cards[card.parentId] : undefined
  }
  return path.reverse()
}
