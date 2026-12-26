import { knowledgeQuestion, type KnowledgeMap } from './library.ts'

export interface Destination {
  mapId: string
  nodeId?: string
  turn?: number
}

type Field = { text: string; key: string; label: string; weight: number; turn?: number }
type Entry = { mapId: string; nodeId?: string; title: string; path: string; fields: Field[] }

const clean = (value: string) => value.replace(/\s+/gu, ' ').trim()

const keyOf = (value: string) => value.normalize('NFKC').toLowerCase()
const words = (query: string) => [...new Set(clean(keyOf(query)).split(' ').filter(Boolean))]

// Digits next to a unit still need numeric boundaries. 18分钟 must not
// match 118分钟 or 0.18分钟. Treat punctuation in formulas literally.
function literal(word: string) {
  const start = /^\d/.test(word) ? '(?<!\\d|\\d\\.)' : ''
  const end = /\d$/.test(word) ? '(?!\\d|\\.\\d)' : ''
  return start + word.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&') + end
}

export function highlightPattern(query: string) {
  const terms = words(query).sort((a,b) => b.length - a.length)
  return terms.length ? new RegExp('(' + terms.map(literal).join('|') + ')', 'gu') : null
}

export function highlightParts(text: string, pattern: RegExp | null) {
  if (!pattern) return [text]
  const key = keyOf(text)
  // Most compatibility folds (full-width letters, punctuation) preserve
  // offsets. Use the folded text for length-changing ligatures only.
  const display = key.length === text.length ? text : key
  const parts: string[] = []
  let offset = 0
  for (const match of key.matchAll(pattern)) {
    parts.push(display.slice(offset, match.index))
    offset = match.index + match[0].length
    parts.push(display.slice(match.index, offset))
  }
  parts.push(display.slice(offset))
  return parts
}

// Derived only from library snapshots. A map title is a result of its own,
// not a reason to return every node beneath it.
export function indexLibrary(maps: KnowledgeMap[]) {
  const entries: Entry[] = []
  for (const map of maps) {
    const byId = new Map(map.nodes.map(node => [node.id, node]))
    const name = clean(map.title)
    entries.push({ mapId: map.id, title: name, path: '思维导图',
      fields: [{ text: name, key: keyOf(name), label: '导图', weight: 6 }] })
    for (const node of map.nodes) {
      const parent = node.parentId ? byId.get(node.parentId) : undefined
      const title = clean(knowledgeQuestion(node, parent))
      const fields: Field[] = []
      const add = (value: string | undefined, label: string, weight: number, turn?: number) => {
        if (!value) return
        const text = clean(value)
        if (text) fields.push({ text, key: keyOf(text), label, weight, turn })
      }
      add(title, '问题', 7)
      if (node.question !== title) add(node.question, '原问题', 7)
      if (node.originalQuestion !== node.question && node.originalQuestion !== title) add(node.originalQuestion, '原问题', 7)
      add(node.excerpt, '划线', 5)
      add(node.points, '摘要', 4)
      node.followups.forEach((f, turn) => {
        if (f.failed || f.pending) return
        const label = '追问 ' + (node.turnNumbers?.[turn] ?? turn + 1)
        add(f.q, label, 3, turn)
        add(f.a, label + ' · 回答', 1, turn)
      })
      add(node.content, '讲解', 2)
      const path = parent ? name + ' / ' + knowledgeQuestion(parent, parent.parentId ? byId.get(parent.parentId) : undefined) : name
      entries.push({ mapId: map.id, nodeId: node.id, title, path, fields })
    }
  }
  return entries
}

export interface SearchHit extends Destination {
  title: string
  path: string
  label: string
  snippet: string
  score: number
}

export function searchLibrary(index: Entry[], query: string, scope?: string) {
  const phrase = clean(keyOf(query))
  if (!phrase) return []
  const terms = words(phrase).map(word => {
    const numeric = /^\d|\d$/.test(word) ? new RegExp(literal(word), 'u') : null
    return { word, find: (text: string) => numeric ? text.search(numeric) : text.indexOf(word) }
  })
  const results: SearchHit[] = []
  for (const { fields, mapId, nodeId, title, path } of index) {
    if (scope && mapId !== scope) continue
    // Every term must occur within this one node. Never join sibling answers.
    if (!terms.every(term => fields.some(field => term.find(field.key) >= 0))) continue
    let best: Field | undefined
    let score = 0
    for (const field of fields) {
      const count = terms.reduce((n, term) => n + Number(term.find(field.key) >= 0), 0)
      if (!count) continue
      const rank = count * 100 + field.weight * 10 + (field.key === phrase ? 2 : field.key.includes(phrase) ? 1 : 0)
      if (rank > score) { score = rank; best = field }
    }
    if (!best) continue
    const term = terms.find(term => term.find(best.key) >= 0)!
    const position = term.find(best.key)
    const start = Math.max(0, position - 18)
    const end = position + term.word.length + 54
    const text = best.key.length === best.text.length ? best.text : best.key
    const snippet = (start ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : '')
    results.push({ mapId, nodeId, turn: best.turn, title, path, label: best.label, snippet, score })
  }
  return results.sort((a, b) => b.score - a.score)
}
