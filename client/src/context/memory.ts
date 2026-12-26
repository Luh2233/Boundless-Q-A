import type { Card, FollowUp } from '../types'
import { cardTurns, type Step, type Turn } from './path.ts'

// A counterfactual can contain the same verb as a retraction ("改为").
export function changeKind(q: string) {
  if (/更正|纠正|说错了|修正|笔误|有误|实际是|原题是|以此为准|\bcorrection\b|i meant|i was wrong/i.test(q)) return 'correction'
  if (/如果|假如|若|假使|假设改|会怎样|会如何|会发生|会怎么|是否|能否|可否|吗[？?]?$|呢[？?]?$|what if|suppose|would happen/i.test(q)) return 'hypothesis'
  if (/改为|改成|应该是|instead of/i.test(q)) return 'correction'
}
export const condition =
  /假设|设定|前提|令\s*[\wα-ω]|约定|定义为|记住|独立|不放回|请用|只能|务必|不要|仍不懂|还没(理解|明白)|\b(assume|suppose|given|define|remember)\b|[\wα-ω]\s*[=<>≤≥]/i
const sizeCache = new WeakMap<FollowUp, number>()

function size(t: Turn) {
  if (!t.original) return t.q.length + t.a.length
  const old = sizeCache.get(t.original)
  if (old !== undefined) return old
  const text = t.q + t.a
  const estimate = Math.ceil(text.length / 3 + (text.match(/\P{ASCII}/gu)?.length ?? 0) * 0.7)
  sizeCache.set(t.original, estimate)
  return estimate
}

// Only complete, visible batches are eligible. Never reuse another branch's summary.
function batches(turns: Turn[]) {
  const groups: Turn[][] = []
  let group: Turn[] = [],
    tokens = 0
  for (const t of turns) {
    group.push(t)
    tokens += size(t)
    if (group.length >= 6 || tokens >= 2000) {
      groups.push(group)
      group = []
      tokens = 0
    }
  }
  return groups
}

function subject(q: string) {
  const key = q.match(/([\p{Script=Han}A-Za-zα-ω]{1,16}?)\s*(?:改为|改成|设为|等于|为|=)\s*[-+]?\d/iu)?.[1]
  return key?.replace(/^(?:设定|假设|更正|令|设)/, '').toLowerCase()
}

export function memory(path: Step[]) {
  const constraints: Turn[] = [],
    notes: Turn[] = []
  const keys = new Set<string>()
  const superseded = new Set<Turn>()
  let laterCorrection = false
  for (let i = path.length - 1; i >= 0; i--) {
    const step = path[i]
    const fork = path[i + 1]?.source?.fork
    if (
      fork &&
      step.card.followups.some((f, j) => j >= fork.cutoff && !f.pending && !f.failed && changeKind(f.q) === 'correction')
    ) {
      laterCorrection = true
    }
    for (const turn of [...step.turns].reverse()) {
      const key = subject(turn.q)
      if (key && keys.has(key)) {
        superseded.add(turn)
        continue
      }
      // A different hypothetical value alone is not a retraction.
      if (key && changeKind(turn.q) === 'correction') keys.add(key)
      if (key || changeKind(turn.q) === 'correction' || condition.test(turn.q)) constraints.push(turn)
    }
    const older = step.turns.filter((t) => t.n).slice(0, -4)
    for (const group of batches(older).reverse()) {
      const saved = group.at(-1)?.original?.digest
      const eligible = group.filter((t) => !superseded.has(t))
      const picks =
        saved?.from === group[0].n && Array.isArray(saved.picks)
          ? eligible.filter((t) => saved.picks.includes(t.n))
          : []
      const representative = picks.length
        ? picks
        : [eligible.find((t) => /定义|结论|因此|所以|也就是说|还不懂/.test(t.q + t.a)) ?? eligible.at(-1)]
      for (const pick of representative) if (pick) notes.push(pick)
    }
  }
  return { constraints, notes, laterCorrection, superseded }
}

const setting = 'wujie-wenda:memory-compression'
export function compressionMode() {
  try {
    return localStorage.getItem(setting)
  } catch {
    return null
  }
}
export function setCompressionMode(mode: string | null) {
  if (mode) localStorage.setItem(setting, mode)
  else localStorage.removeItem(setting)
  cancelCompression()
}

const jobs = new Map<string, AbortController>()
export function cancelCompression(ids?: ReadonlyMap<string, number>) {
  for (const [id, controller] of jobs) {
    if (ids && !ids.has(id)) continue
    controller.abort()
    jobs.delete(id)
  }
}

// An opt-in model selects source rounds. Never store arbitrary generated claims.
// The raw record remains authoritative even if a completion is stale or malformed.
export async function compress(card: Card, current: () => Card | undefined, save: (card: Card) => void) {
  const mode = compressionMode()
  if (!mode || jobs.has(card.id) || card.followups.some((t) => t.pending)) return
  const older = cardTurns(card)
    .filter((t) => t.n)
    .slice(0, -4)
  const group = batches(older).at(-1)
  if (!group || group.at(-1) !== older.at(-1) || group.at(-1)?.original?.digest) return
  const controller = new AbortController()
  jobs.set(card.id, controller)
  try {
    const response = await fetch('/api/context/summary', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        mode,
        turns: group.map((t) => ({ n: t.n, q: t.q.slice(0, 350), a: t.a.slice(0, 650) })),
      }),
    })
    if (!response.ok) return
    const { picks } = await response.json()
    const latest = current()
    if (
      !latest ||
      controller.signal.aborted ||
      compressionMode() !== mode ||
      group.some((t) => latest.followups[t.n - 1] !== t.original) ||
      !Array.isArray(picks) ||
      !picks.length ||
      picks.length > 2 ||
      !picks.every((n) => group.some((t) => t.n === n))
    )
      return
    const followups = latest.followups.slice()
    const last = group.at(-1)!.n - 1
    followups[last] = { ...followups[last], digest: { from: group[0].n, picks } }
    save({ ...latest, followups })
  } catch {
    /* continue using the local extract */
  } finally {
    if (jobs.get(card.id) === controller) jobs.delete(card.id)
  }
}
