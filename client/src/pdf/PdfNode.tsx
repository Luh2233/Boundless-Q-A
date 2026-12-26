import { PDF_MAX_HEIGHT, PDF_MIN_HEIGHT, pdfViewerHeight, useStore } from '../store'
import { PdfPage } from './PdfPage'
import { clearCitation, type ReturnPoint } from './citation'
import type { Mark, PdfMarkPage } from '../types'
import { bindPdfSelection } from './pdfPointerSelection'
import { dragPointer } from '../canvas/pointerDrag'
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

/** 画布上的 PDF 文档节点：标题栏（拖拽柄）+ 逐页渲染 */
export const PdfNode = memo(function PdfNode() {
  const doc = useStore(s => s.doc)
  const pdfNode = useStore(s => s.pdfNode)
  const ratio = useStore(s => s.pdfPageRatio)
  const resizePdf = useStore(s => s.resizePdf)
  const resizePdfHeight = useStore(s => s.resizePdfHeight)
  const [gutter, setGutter] = useState(24)
  const pageWidth = pdfNode.width - gutter
  const viewHeight = pdfViewerHeight(pdfNode, ratio, gutter)
  const anchor = useRef<{ index: number; fraction: number } | null>(null)
  const movePdfNode = useStore(s => s.movePdfNode)
  const numPages = doc?.pages.length ?? 0
  const reader = useRef<HTMLDivElement>(null)
  const [back,setBack]=useState<ReturnPoint|null>(null)
  useEffect(()=>{
    const remember = (e: Event) => {
      const point = (e as CustomEvent<ReturnPoint>).detail
      setBack(old => point.library || !old ? point : old)
    }
    const reset = () => setBack(null)
    window.addEventListener('wujie-library-open', reset)
    window.addEventListener('wujie-cite',remember)
    return () => {
      window.removeEventListener('wujie-cite', remember)
      window.removeEventListener('wujie-library-open', reset)
      CSS.highlights?.delete('paper-source')
    }
  },[doc?.id])
  const jumpedTo = useRef<{ page: number; scrollTop: number } | null>(null)
  const [currentPage, setCurrentPage] = useState(1)
  const [pageInput, setPageInput] = useState<string | null>(null)
  const savePdfScroll = useStore(s => s.savePdfScroll)
  const dismiss = useStore(s => s.setSelectionToolbar)
  const marks = useStore(s => s.marks)
  const marksByPage = useMemo(() => {
    const grouped = new Map<number, { mark: Mark; group: PdfMarkPage }[]>()
    for (const mark of Object.values(marks)) {
      for (const group of mark.pages ?? []) {
        const entries = grouped.get(group.page) ?? []
        entries.push({ mark, group })
        grouped.set(group.page, entries)
      }
    }
    return grouped
  }, [marks])
  const [visibility, setVisibility] = useState({ nearby: new Set<number>(), visited: new Set<number>() })
  useLayoutEffect(() => {
    if (reader.current) reader.current.scrollTop = useStore.getState().pdfNode.scrollTop ?? 0
  }, [doc?.id])
  useLayoutEffect(() => {
    const element = reader.current
    if (!element) return
    const measure = () => setGutter(element.offsetWidth - element.clientWidth + 18)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [doc?.id])

  useLayoutEffect(() => {
    const element = reader.current
    const position = anchor.current
    const page = position && element?.children[position.index] as HTMLElement | undefined
    if (element && position && page) {
      element.scrollTop = page.offsetTop - 12 + page.offsetHeight * position.fraction
      anchor.current = null
    }
  }, [pageWidth])

  const [dragging, setDragging] = useState(false)

  useEffect(() => {
    const element = reader.current
    if (!element) return
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.altKey && !event.metaKey) event.stopPropagation()
    }
    element.addEventListener('wheel', wheel)
    const unbindSelection = bindPdfSelection(element)
    const observer = new IntersectionObserver(entries => {
      setVisibility(previous => {
        const nearby = new Set(previous.nearby)
        const visited = new Set(previous.visited)
        for (const { target, isIntersecting } of entries) {
          const page = Number((target as HTMLElement).dataset.pageIndex)
          if (isIntersecting) {
            nearby.add(page)
            visited.add(page)
          } else nearby.delete(page)
        }
        return nearby.size === previous.nearby.size && [...nearby].every(page => previous.nearby.has(page))
          ? previous : { nearby, visited }
      })
    }, { root: element, rootMargin: '700px' })
    Array.from(element.children).forEach(page => observer.observe(page))
    return () => {
      observer.disconnect()
      unbindSelection()
      element.removeEventListener('wheel', wheel)
    }
  }, [doc?.id])

  // Scrolling, dragging, and editing the page number do not change page elements.
  const pages = useMemo(() => Array.from({ length: numPages }, (_, i) => (
    <PdfPage key={i} pageIndex={i} pageWidth={pageWidth} fallbackRatio={ratio} marks={marksByPage.get(i + 1)}
      visible={visibility.nearby.has(i + 1)} visited={visibility.visited.has(i + 1)} />
  )), [numPages, pageWidth, ratio, marksByPage, visibility])

  if (!doc) return null

  const zoom = (width: number) => {
    const element = reader.current
    const page = element?.children[currentPage - 1] as HTMLElement | undefined
    if (element && page) {
      anchor.current = { index: currentPage - 1, fraction: (element.scrollTop - page.offsetTop + 12) / page.offsetHeight }
    }
    resizePdf(width)
  }

  const dragResize = (event: React.PointerEvent<HTMLDivElement>, resize: (dx: number, dy: number) => void) => {
    if (!event.isPrimary || event.button !== 0 || event.currentTarget.closest('.space-pan')) return
    event.preventDefault()
    event.stopPropagation()
    const scale = useStore.getState().viewport.scale
    dragPointer(event, (dx, dy) => resize(dx / scale, dy / scale))
  }

  const resizeFromCorner = (event: React.PointerEvent<HTMLDivElement>) => {
    const windowRatio = pdfNode.height === undefined ? ratio : viewHeight / pdfNode.width
    dragResize(event, (dx, dy) => zoom(pdfNode.width + (dx + dy * windowRatio) / (1 + windowRatio * windowRatio)))
  }

  const jump = (raw: string) => {
    const value = Number(raw)
    const element = reader.current
    setPageInput(null)
    if (!element || !Number.isInteger(value) || !raw.trim()) return
    const target = Math.max(1, Math.min(numPages, value))
    const page = element.children[target - 1] as HTMLElement | undefined
    if (page) {
      element.scrollTop = page.offsetTop - 12
      jumpedTo.current = { page: target, scrollTop: element.scrollTop }
    }
    setCurrentPage(target)
  }

  const onScroll = () => {
    const element = reader.current
    if (!element) return
    const y = element.scrollTop + element.clientHeight * 0.35
    let first = 0
    let last = element.children.length - 1
    while (first < last) {
      const middle = Math.ceil((first + last) / 2)
      if ((element.children[middle] as HTMLElement).offsetTop <= y) first = middle
      else last = middle - 1
    }
    const jump = jumpedTo.current
    if (jump?.scrollTop !== element.scrollTop) jumpedTo.current = null
    setCurrentPage(jumpedTo.current?.page ?? first + 1)
    dismiss(null)
    savePdfScroll(element.scrollTop)
  }

  const onHeaderDown = (e: React.PointerEvent) => {
    if (!e.isPrimary || e.button !== 0 || (e.target as Element).closest('form, button, .space-pan')) return
    e.preventDefault()
    e.stopPropagation()
    setDragging(true)
    const { scale } = useStore.getState().viewport
    dragPointer(e, (dx, dy) => movePdfNode(pdfNode.x + dx / scale, pdfNode.y + dy / scale), () => setDragging(false))
  }

  return (
    <div
      className="pdf-node"
      data-pdf-root="1"
      style={{ left: pdfNode.x, top: pdfNode.y, width: pdfNode.width, height: viewHeight }}
    >
      <div className={`pdf-head${dragging ? ' dragging' : ''}`} onPointerDown={onHeaderDown}>
        <span className="pdf-grip">⠿</span>
        <span className="pdf-title">{doc.title}</span>
        <form className="pdf-pagination" aria-label="PDF 页码跳转" onSubmit={e => { e.preventDefault(); jump(pageInput ?? String(currentPage)) }}>
          <button type="button" aria-label="上一页" disabled={currentPage <= 1} onClick={() => jump(String(currentPage - 1))}>‹</button>
          <input aria-label="跳转到页码" inputMode="numeric" value={pageInput ?? String(currentPage)}
            onFocus={e => e.currentTarget.select()} onBlur={() => setPageInput(null)}
            onChange={e => setPageInput(e.target.value.replace(/[^0-9]/g, ''))} />
          <span>/ {numPages}</span>
          <button type="button" aria-label="下一页" disabled={currentPage >= numPages} onClick={() => jump(String(currentPage + 1))}>›</button>
        </form>
        <div className="pdf-zoom">
          {back && <button type="button" className="source-return" onClick={()=>{
            clearCitation()
            if(reader.current) reader.current.scrollTop=back.scroll
            useStore.getState().setViewport(back.view)
            setBack(null)
            if (back.library) window.dispatchEvent(new Event('wujie-return-library'))
          }}>{back.library ? '返回导图' : '返回原位'}</button>}
          <button type="button" aria-label="缩小 PDF" disabled={pdfNode.width <= 360} onClick={() => zoom(pdfNode.width / 1.2)}>−</button>
          <button type="button" aria-label="放大 PDF" disabled={pdfNode.width >= 1800} onClick={() => zoom(pdfNode.width * 1.2)}>+</button>
        </div>
      </div>
      <div className="pdf-pages" ref={reader} onScroll={onScroll} tabIndex={0} aria-label="PDF 阅读区">
        {pages}
      </div>
      <div className="pdf-resize" title="拖动缩放 PDF" onPointerDown={resizeFromCorner} />
      {(['top', 'bottom'] as const).map(edge => {
        const top = edge === 'top'
        const label = `${top ? '向上' : '向下'}拖动调整 PDF 高度`
        const resizeHeight = (dy: number) =>
          resizePdfHeight(viewHeight + (top ? -dy : dy), top ? pdfNode.y + viewHeight : undefined)
        return (
          <div key={edge} className={`pdf-height-resize ${edge}`} title={label} aria-label={label}
            role="separator" tabIndex={0} aria-valuemin={PDF_MIN_HEIGHT} aria-valuemax={PDF_MAX_HEIGHT}
            aria-valuenow={Math.round(viewHeight)} aria-orientation="horizontal"
            onPointerDown={event => dragResize(event, (_dx, dy) => resizeHeight(dy))}
            onKeyDown={event => {
              if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
              event.preventDefault()
              resizeHeight(event.key === 'ArrowUp' ? -48 : 48)
            }} />
        )
      })}
    </div>
  )
})
