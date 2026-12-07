import { memo, useEffect, useRef, useState } from 'react'
import type { PageViewport, RenderTask, TextLayerRenderTask } from 'pdfjs-dist'
import type { Mark, PdfMarkPage } from '../types'
import { pdfRef, useStore } from '../store'
import { clamp } from '../geom'

interface PageProps {
  pageIndex: number
  pageWidth: number
  fallbackRatio: number
  marks?: { mark: Mark; group: PdfMarkPage }[]
  visible: boolean
  visited: boolean
}

const PIXEL_BUDGET = 4_000_000
const MAX_CANVAS_SIDE = 4096

export const PdfPage = memo(function PdfPage({ pageIndex, pageWidth, fallbackRatio, marks, visible, visited }: PageProps) {
  const [base, setBase] = useState<PageViewport | null>(null)
  const pageNumber = pageIndex + 1
  const pageHeight = pageWidth * (base ? base.height / base.width : fallbackRatio)
  const bumpEdges = useStore(s => s.bumpEdges)

  useEffect(() => {
    let cancelled = false
    void pdfRef.pdf?.getPage(pageNumber).then(page => {
      if (!cancelled) setBase(page.getViewport({ scale: 1 }))
    }).catch(() => {})
    return () => { cancelled = true }
  }, [pageNumber])

  useEffect(() => { if (base && marks?.length) bumpEdges() }, [base, marks, bumpEdges])

  return (
    <div className="pdf-page" data-page-index={pageNumber} style={{ width: pageWidth, height: pageHeight }}>
      {base && visible && <PageBitmap pageNumber={pageNumber} pageWidth={pageWidth} base={base} />}
      {base && visited && <PageText pageNumber={pageNumber} scale={pageWidth / base.width} base={base} />}
      {marks?.map(({ mark, group }) => group.rects.map((r, i) => (
        <div key={`${mark.id}-${i}`} className={`mark-overlay d${Math.min(mark.depth, 5)}`}
          data-mark-anchor={mark.pages?.[0]?.page === pageNumber && i === 0 ? mark.id : undefined}
          data-mark-id={mark.id}
          style={{ left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` }} />
      )))}
      <div className="pdf-page-num">{pageNumber}</div>
    </div>
  )
})

function PageBitmap({ pageNumber, pageWidth, base }: { pageNumber: number; pageWidth: number; base: PageViewport }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const zoom = useStore(s => s.viewport.scale)
  useEffect(() => {
    let cancelled = false
    let task: RenderTask | undefined
    const pdf = pdfRef.pdf
    const canvas = canvasRef.current
    const context = canvas?.getContext('2d')
    if (!pdf || !canvas || !context) return
    const timer = setTimeout(async () => {
      try {
        const page = await pdf.getPage(pageNumber)
        if (cancelled) return
        const viewport = page.getViewport({ scale: pageWidth / base.width })
        const target = clamp(clamp(window.devicePixelRatio || 1, 1, 2) * zoom, 0.7, 3.2)
        const scale = Math.min(target, Math.sqrt(PIXEL_BUDGET / (viewport.width * viewport.height)),
          MAX_CANVAS_SIDE / Math.max(viewport.width, viewport.height))
        canvas.width = Math.max(1, Math.floor(viewport.width * scale))
        canvas.height = Math.max(1, Math.floor(viewport.height * scale))
        task = page.render({ canvasContext: context, viewport, transform: [scale, 0, 0, scale, 0, 0] })
        await task.promise
      } catch (error) {
        if (!cancelled && (error as Error).name !== 'RenderingCancelledException') {
          useStore.getState().setToast(`第 ${pageNumber} 页渲染失败，请重新打开 PDF。`, 'error')
        }
      }
    }, 180)
    return () => {
      cancelled = true
      clearTimeout(timer)
      task?.cancel()
    }
  }, [base, pageNumber, pageWidth, zoom])

  return <canvas ref={canvasRef} className="pdf-canvas" width={0} height={0} />
}

function PageText({ pageNumber, scale, base }: { pageNumber: number; scale: number; base: PageViewport }) {
  const layerRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const layer = layerRef.current
    const pdf = pdfRef.pdf
    if (!layer || !pdf) return
    let cancelled = false
    let task: TextLayerRenderTask | undefined
    layer.replaceChildren()
    layer.style.setProperty('--scale-factor', '1')
    void Promise.all([import('./engine'), pdf.getPage(pageNumber)]).then(async ([{ renderTextLayer }, page]) => {
      if (cancelled) return
      task = renderTextLayer({ container: layer, viewport: base, textContentSource: page.streamTextContent() })
      await task.promise
    }).catch(() => {})
    return () => { cancelled = true; task?.cancel() }
  }, [base, pageNumber])

  return (
    <div className="pdf-text-fit" style={{ width: base.width, height: base.height, transform: `scale(${scale})` }}>
      <div className="pdf-textlayer" ref={layerRef} />
    </div>
  )
}
