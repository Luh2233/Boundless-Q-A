import { changeKind, condition } from '../context/memory.ts'
import { rank } from '../context/search.ts'
import type { KnowledgeMap, KnowledgeNode } from './library.ts'

const keyLine = /结论|结果|限制|前提|边界|除外|并非|不得|不能|必要|更准确|应改|有误|为准|\bmust\b|\bexcept\b|\bnot\b|因此|所以|最终|仅当|条件|更正|修正|应为|不成立|实际上|例外|除非|公式|答案|conclusion|correction|only if|\\(?:frac|sum)|[=≤≥≠]/i

// Keep whole short answers. For long answers select paragraphs across the text,
// including the end, instead of slicing off everything past a character count.
function passages(text: string, query: string, highlights: string[]) {
  if (text.length <= 3000) return text
  const parts = text.split(/(?<=\n\n)|(?<=[。！？])|(?<=\. )/u)
  const chunks: string[] = []
  let block = ''
  for (const part of parts) {
    if (block && block.length + part.length > 700) {
      chunks.push(block)
      block = ''
    }
    block += part
  }
  if (block) chunks.push(block)
  if (chunks.length < 4) return text
  const hits = rank(chunks.map((a, n) => ({ id: '', n, q: '', a })), query)
  const keep = new Set([0, chunks.length - 1, ...hits.slice(0, Math.ceil(Math.sqrt(chunks.length))).map(h => h.t.n)])
  return [...new Set(chunks.filter((p, i) => keep.has(i) || keyLine.test(p) ||
    highlights.some(h => p.includes(h))))].join('\n[…]\n')
}

function background(map: KnowledgeMap, node: KnowledgeNode, query: string) {
  const byId = new Map(map.nodes.map(n => [n.id, n]))
  const path: string[] = []
  const seen = new Set([node.id])
  let child = node
  while (child.parentId && !seen.has(child.parentId)) {
    const parent = byId.get(child.parentId)
    if (!parent) break
    seen.add(parent.id)
    path.push(parent.question)
    child = parent
  }
  const parent = node.parentId ? byId.get(node.parentId) : undefined
  if (!parent && node.parentTitle) path.push(node.parentTitle)
  const origin = node.origin
  const context = origin?.context
  const source: { n: number; q: string; a: string; selected: boolean }[] = []
  if (parent && origin?.kind === 'card' && origin.owner === parent.id &&
      Number.isSafeInteger(origin.cutoff) && Array.isArray(origin.excluded)) {
    const excluded = new Set(origin.excluded)
    parent.followups.forEach(({ q, a }, i) => {
      // Archived arrays omit failed turns. Never guess an original number.
      const n = parent.turnNumbers?.[i]
      if (!n || n > origin.cutoff! || excluded.has(n)) return
      const selected = n >= (origin.start ?? Infinity) && n <= (origin.end ?? -1)
      if (selected || changeKind(q) === 'correction' || condition.test(q)) {
        source.push({ n, q, selected, a: passages(a, query, [node.excerpt].filter(Boolean)) })
      }
    })
  }
  return { topics: path.reverse(), context, source,
    first: passages(parent?.content || node.parentContent || '', query, [node.excerpt].filter(Boolean)) }
}

// Only the source's literal highlight is a relevance signal. Never import
// child answers, sibling discussions, or generated summaries as evidence.
export function reviewMaterial(map: KnowledgeMap, node: KnowledgeNode, question: string) {
  const query = question + ' ' + (node.excerpt ?? '')
  const highlights = map.nodes.filter(m => m.parentId === node.id && m.origin?.kind === 'card' &&
    m.origin.owner === node.id && m.excerpt?.length > 1).map(m => m.excerpt)
  const turns = node.followups.map(({ q, a }, i) => ({ id: node.id, n: node.turnNumbers?.[i] ?? i + 1, q, a }))
  const ranked = rank(turns, query, node.parentTitle ?? '')
  const relevant = new Set(ranked.slice(0, Math.ceil(Math.sqrt(turns.length))).map(h => h.t.n))
  // Preserve the reply that prompted a correction and its immediate clarification.
  turns.forEach((turn, i) => {
    if (changeKind(turn.q) !== 'correction') return
    for (const adjacent of turns.slice(Math.max(i - 1, 0), i + 2)) relevant.add(adjacent.n)
  })
  const seen = new Set<string>()
  const followups = turns.flatMap(({ n, q, a }, i) => {
    const kind = changeKind(q)
    const essential = !!kind || condition.test(q) || keyLine.test(q) || /更正|纠正|说错|应为|correction/i.test(a)
    const hit = highlights.some(h => a.includes(h))
    const recent = i >= turns.length - 2
    if (turns.length > 12 && !essential && !recent && !hit && !relevant.has(n) && !keyLine.test(a)) return []
    const key = JSON.stringify([q, a])
    if (!essential && seen.has(key) && !recent) return []
    seen.add(key)
    return [{ n, q, a: passages(a, query + ' ' + q, highlights), kind,
      priority: essential ? 3 : relevant.has(n) || hit ? 2 : recent ? 1 : 0 }]
  })
  return { question, originalQuestion: node.originalQuestion || node.question, excerpt: node.excerpt,
    content: passages(node.content, query, highlights), background: background(map, node, query),
    followups, reviewVersion: 1 as const }
}
