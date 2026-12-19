import type { Source, Viewport } from '../types'
import { useStore } from '../store'

const compact = (s: string) => s.replace(/\s/g, '')
export function citationRange(layer: HTMLElement, source: Source) {
  const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT)
  const chars: { node: Node; offset: number }[] = []
  let text = ''
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const value = node.textContent || ''
    for (let i = 0; i < value.length; i++)
      if (!/\s/.test(value[i])) {
        chars.push({ node, offset: i })
        text += value[i]
      }
  }
  const snippet = compact(source.snippet)
  if (!snippet || !source.length) return
  const matches: number[] = []
  for (let i = text.indexOf(snippet); i >= 0; i = text.indexOf(snippet, i + 1)) {
    const end = i + source.length
    if (end <= text.length && text.slice(0, i).endsWith(source.before) && text.slice(end).startsWith(source.after))
      matches.push(i)
  }
  if (matches.length !== 1 || matches[0] !== source.offset) return
  const start = chars[matches[0]],
    last = chars[matches[0] + source.length - 1]
  const range = document.createRange()
  range.setStart(start.node, start.offset)
  range.setEnd(last.node, last.offset + 1)
  return range
}

let serial = 0
export interface ReturnPoint {
  view: Viewport
  scroll: number
}
export async function locateCitation(source: Source) {
  const key = ++serial
  const state = useStore.getState
  const warn = (msg: string) => state().setToast(msg, 'error')
  if (state().doc?.id !== source.docId) await state().openDoc(source.docId)
  if (key !== serial) return
  const doc = state().doc
  if (doc?.id !== source.docId || doc.version !== source.version)
    return warn('原文已删除或发生变化，仍可查看保存的摘录。')
  const text = compact(doc.pages[source.page - 1]?.text || '')
  if (!source.snippet || !text.startsWith(compact(source.snippet), source.offset))
    return warn('原文位置发生变化，无法跳转。')
  window.dispatchEvent(new Event('wujie-close-library'))
  await new Promise(requestAnimationFrame)
  const reader = document.querySelector<HTMLElement>('.pdf-pages')
  const page = reader?.children[source.page - 1] as HTMLElement | undefined
  if (!page || !reader || key !== serial) return
  const point: ReturnPoint = { view: state().viewport, scroll: reader.scrollTop }
  window.dispatchEvent(new CustomEvent('wujie-cite', { detail: point }))
  state().fitDoc()
  reader.scrollTop = page.offsetTop - 12
  CSS.highlights?.delete('paper-source')
  for (let i = 0; i < 75; i++) {
    await new Promise((resolve) => setTimeout(resolve, 40))
    if (key !== serial || state().doc !== doc || !page.isConnected) return
    const layer = page.querySelector<HTMLElement>('.pdf-textlayer')
    if (!layer?.textContent) continue
    const range = citationRange(layer, source)
    if (!range) continue
    const rect = range.getBoundingClientRect()
    if (!rect.height) continue
    const view = reader.getBoundingClientRect()
    reader.scrollTop += (rect.top - view.top) / state().viewport.scale - reader.clientHeight * 0.22
    if (typeof Highlight !== 'undefined') {
      CSS.highlights.set('paper-source', new Highlight(range))
      setTimeout(() => {
        if (key === serial) CSS.highlights.delete('paper-source')
      }, 6000)
    }
    return
  }
  warn('已到原页，无法唯一确认原段。')
}
export function clearCitation() {
  serial++
  CSS.highlights?.delete('paper-source')
}
