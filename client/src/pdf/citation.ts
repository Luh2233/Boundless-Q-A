import type { Source, Viewport } from '../types'
import { useStore } from '../store.ts'

const compact = (s: string) => s.replace(/\s/g, '')
// Check both the saved text and the rendered layer. An offset alone cannot resolve identical passages.
export function matchesCitation(text: string, source: Source) {
  const snippet = compact(source.snippet)
  if (!snippet || !Number.isSafeInteger(source.length) || source.length < snippet.length) return false
  let found = false
  for (let i = text.indexOf(snippet); i >= 0; i = text.indexOf(snippet, i + 1)) {
    const end = i + source.length
    if (end > text.length || !text.slice(0, i).endsWith(source.before) || !text.slice(end).startsWith(source.after)) continue
    if (i !== source.offset || found) return false
    found = true
  }
  return found
}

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
  if (!matchesCitation(text, source)) return
  const start = chars[source.offset],
    last = chars[source.offset + source.length - 1]
  const range = document.createRange()
  range.setStart(start.node, start.offset)
  range.setEnd(last.node, last.offset + 1)
  return range
}

let serial = 0
export interface ReturnPoint {
  view: Viewport
  scroll: number
  library: boolean
}
export async function locateCitation(source: Source) {
  const key = ++serial
  const state = useStore.getState
  const library = !!document.querySelector('dialog.knowledge-dialog[open]')
  const warn = (msg: string) => {
    if (library && document.querySelector('dialog.knowledge-dialog[open]'))
      window.dispatchEvent(new CustomEvent('wujie-library-warning', { detail: msg }))
    else state().setToast(msg, 'error')
  }
  CSS.highlights?.delete('paper-source')
  if (state().doc?.id !== source.docId) await state().openDoc(source.docId)
  if (key !== serial) return
  const doc = state().doc
  if (doc?.id !== source.docId || doc.version !== source.version)
    return warn('原文已删除或发生变化，仍可查看保存的摘录。')
  const text = compact(doc.pages[source.page - 1]?.text || '')
  if (!matchesCitation(text, source))
    return warn('无法唯一确认原文位置，仍可查看已保存的摘录。')
  await new Promise(requestAnimationFrame)
  const reader = document.querySelector<HTMLElement>('.pdf-pages')
  const page = reader?.children[source.page - 1] as HTMLElement | undefined
  if (key !== serial || state().doc !== doc) return
  if (!page || !reader) return warn('原页尚未加载，请稍后重试。')
  if (library) {
    if (!document.querySelector('dialog.knowledge-dialog[open]')) return
    window.dispatchEvent(new Event('wujie-close-library'))
  }
  const point: ReturnPoint = { view: state().viewport, scroll: reader.scrollTop, library }
  window.dispatchEvent(new CustomEvent('wujie-cite', { detail: point }))
  state().fitDoc()
  reader.scrollTop = page.offsetTop - 12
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
