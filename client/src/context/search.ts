import { cardTurns, type Step, type Turn, type Workspace } from './path.ts'

const fold = (s: string) => s.normalize('NFKC').toLowerCase()
const weakWords = new Set(
  '以前 之前 这个 那个 这里 那里 提到 例子 为什么 怎么 解释 问题 可以 什么 上面 如何 为什 还是 不是 刚才'.split(
    ' ',
  ),
)

// Incremental, object-scoped index. A finished turn keeps its identity through
// subsequent appended turns. Switching snapshots or deleting it releases the index.
const index = new WeakMap<object, { q: string; a: string; keys: Set<string> }>()
function terms(text: string) {
  const keys = new Set<string>()
  for (const [word] of fold(text).matchAll(/[\p{Script=Han}]+|[\p{L}\d]+(?:[.-]\d+)*/gu)) {
    if (/^\p{Script=Han}/u.test(word) && word.length > 1) {
      for (let i = 0; i + 1 < word.length; i++) keys.add(word.slice(i, i + 2))
    } else keys.add(word)
  }
  return keys
}
function keys(t: Turn) {
  const old = t.original && index.get(t.original)
  if (old && old.q === t.q && old.a === t.a) return old.keys
  const keys = terms(t.q + '\n' + t.a)
  if (t.original) index.set(t.original, { q: t.q, a: t.a, keys })
  return keys
}

export function rank(turns: Turn[], question: string, hint = '') {
  const direct = [...terms(question)].filter((w) => !weakWords.has(w)).slice(0, 80)
  const refs = /那个|刚才|这里|这[个里步种]|之前|当时|前面|上面|它|最初/.test(question)
    ? [...terms(hint)].filter((w) => !weakWords.has(w)).slice(0, 24)
    : []
  const quoted = question.match(/[“「『"]([^”」』"]{2,100})[”」』"]/)?.[1]
  return turns
    .map((t) => {
      const tokens = keys(t)
      const matches = direct.filter((w) => tokens.has(w))
      const exact = quoted && (t.a.includes(quoted) || t.q.includes(quoted))
      const score =
        (exact ? 500 : 0) +
        matches.reduce((n, w) => n + (/\d/.test(w) ? 6 : 2), 0) +
        Math.min(1.5, refs.filter((w) => tokens.has(w)).length * 0.25)
      return { t, score, needle: exact ? quoted : matches.find((w) => fold(t.a).includes(w)) }
    })
    .filter((row) => row.score > 0)
    .sort((x, y) => y.score - x.score)
}

export function search(ws: Workspace, path: Step[], question: string) {
  const tip = path.at(-1)!
  const turns = path.flatMap((p) => p.turns).reverse()
  const notices: string[] = []
  const explicit = new Set(
    Array.from(question.matchAll(/(?:卡片\s*#?\s*|#)(\d{1,16})(?!\d)/g), (m) => m[1]).slice(0, 3),
  )
  const quote = question.match(/[“「『"]([^”」』"]{2,100})[”」』"]/)?.[1]
  const compare = /比较|对比|区别|相比|联系|另一张|其他分支|之前那张/.test(question)
  if (compare || (quote && !turns.some((t) => t.a.includes(quote) || t.q.includes(quote)))) {
    const matches = Object.values(ws.cards).filter(
      (c) =>
        c.status === 'done' &&
        c.id !== tip.card.id &&
        ((c.title.length >= 3 && question.includes(c.title)) ||
          (quote && (c.title === quote || cardTurns(c).some((t) => t.q.includes(quote) || t.a.includes(quote))))),
    )
    const distinct = new Set(matches.map((c) => c.title))
    if (matches.length && matches.length <= 3 && matches.length === distinct.size) {
      matches.forEach((c) => explicit.add(c.id))
    } else if (matches.length) notices.push('多个分支匹配，请用户指定卡片编号。')
  }
  const turnNumber = question.match(
    /第\s*(\d+|[一二三四五六七八九]?十[一二三四五六七八九]?|[一二三四五六七八九])\s*(轮|次追问)/,
  )?.[1]
  const number = parseTurn(turnNumber)
  const named: Turn[] = [],
    comparisons: Turn[] = []
  for (const id of explicit) {
    const c = ws.cards[id]
    if (!c || c.status !== 'done') {
      notices.push('找不到卡片#' + id + '，请确认编号。')
      continue
    }
    const all = cardTurns(c)
    const target = turnNumber ? all.find((t) => t.n === number) : all[0]
    if (!target) {
      notices.push('找不到卡片#' + id + '的指定轮次。')
      continue
    }
    const dest = (t: Turn) => (turns.some((x) => x.id === id && x.n === t.n) ? named : comparisons)
    dest(target).push(target)
    if (!turnNumber && all.length > 1) {
      const options =
        turns.some((t) => t.id === id) && !compare && !/后来|之后/.test(question)
          ? turns.filter((t) => t.id === id && t.n)
          : all.slice(1).reverse()
      if (!options.length) continue
      const best = rank(options, question)[0]?.t ?? options[0]
      dest(best).push(best)
    }
  }
  if (turnNumber && !explicit.size) {
    const match = turns.find((t) => t.n === number)
    if (match) named.push(match)
    else notices.push('找不到本分支的指定轮次，请确认卡片与轮次。')
  }
  const hint = (tip.source?.text.slice(0, 120) ?? '') + ' ' + (turns[0]?.q ?? '') + ' ' + tip.card.title
  const hits = rank(turns, question, hint)
  if (compare && !explicit.size && !hits.length && !notices.length)
    notices.push('比较对象不明确，请用户指定卡片。')
  return { hits, named, comparisons, notices }
}

function parseTurn(value?: string) {
  if (!value || /^\d+$/.test(value)) return Number(value)
  const digit = (s: string) => '零一二三四五六七八九'.indexOf(s)
  if (!value.includes('十')) return digit(value)
  const [tens, units] = value.split('十')
  return (tens ? digit(tens) : 1) * 10 + digit(units)
}
