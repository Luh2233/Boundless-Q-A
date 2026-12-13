import { useEffect, useRef, useState } from 'react'
import { useStore } from '../store'
import { elWorldRect, clamp } from '../geom'

interface EdgePath {
  id: string
  fresh: boolean
  cardId: string
  d: string
  ax: number
  ay: number
  bx: number
  by: number
}

function computeEdges(layer: SVGSVGElement): EdgePath[] {
  const { marks, viewport } = useStore.getState()
  const stage = layer.closest('#stage')
  const connected = Object.values(marks).filter(mark => mark.targetCardId)
  if (!stage || !connected.length) return []
  const bounds = stage.getBoundingClientRect()
  const cardRoots = new Map(Array.from(stage.querySelectorAll<HTMLElement>('[data-card-root]'), el => [el.dataset.cardRoot, el]))
  const anchors = new Map(Array.from(stage.querySelectorAll<HTMLElement>('[data-mark-anchor]'), el => [el.dataset.markAnchor, el]))
  const rects = new Map<Element, ReturnType<typeof elWorldRect>>()
  const rect = (el: Element) => {
    const cached = rects.get(el)
    if (cached) return cached
    const world = elWorldRect(el, viewport, bounds)
    rects.set(el, world)
    return world
  }
  const out: EdgePath[] = []
  for (const m of connected) {
    const cardId = m.targetCardId!
    const cardEl = cardRoots.get(cardId)
    if (!cardEl) continue
    const anchorEl = anchors.get(m.id) || (m.kind === 'card' ? cardRoots.get(m.ownerCardId) : undefined)
    if (!anchorEl) continue
    const a = rect(anchorEl)
    const c = rect(cardEl)
    const sourceCenter = a.x + a.w / 2
    const targetCenter = c.x + c.w / 2
    const direction = targetCenter >= sourceCenter ? 1 : -1
    const ax = direction === 1 ? a.x + a.w : a.x
    const clip = anchorEl.closest('.card-body-wrap, .pdf-pages')
    const visible = clip ? rect(clip) : null
    if (m.kind === 'pdf' && visible && (a.y + a.h <= visible.y || a.y >= visible.y + visible.h)) continue
    const ay = visible ? clamp(a.y + a.h + (m.kind === 'pdf' ? 0 : 3), visible.y, visible.y + visible.h) : a.y + a.h / 2
    const bx = direction === 1 ? c.x - 2 : c.x + c.w + 2
    const by = clamp(ay, c.y + 22, c.y + c.h - 16)
    const owner = visible ? anchorEl.closest('[data-card-root], [data-pdf-root]') : null
    const ownerRect = owner ? rect(owner) : null
    const exit = ownerRect ? (direction === 1 ? ownerRect.x + ownerRect.w : ownerRect.x) : ax
    const bend = direction * (bx - exit) > 12 ? exit : ax
    const cp = Math.max(18, Math.abs(bx - bend) * 0.42) * direction
    out.push({
      id: m.id,
      fresh: Date.now() - m.createdAt < 500,
      cardId,
      d: `M ${ax.toFixed(1)} ${ay.toFixed(1)} H ${bend.toFixed(1)} C ${(bend + cp).toFixed(1)} ${ay.toFixed(1)}, ${(bx - cp).toFixed(1)} ${by.toFixed(1)}, ${bx.toFixed(1)} ${by.toFixed(1)}`,
      ax, ay, bx, by,
    })
  }
  return out
}

/** 标注 → 讲解卡片 的虚线关联层（世界坐标，随画布缩放） */
export function EdgeLayer() {
  const edgesVersion = useStore(s => s.edgesVersion)
  const hover = useStore(s => s.hover)
  const [paths, setPaths] = useState<EdgePath[]>([])
  const layer = useRef<SVGSVGElement>(null)

  useEffect(() => {
    const raf = requestAnimationFrame(() => { if (layer.current) setPaths(computeEdges(layer.current)) })
    return () => cancelAnimationFrame(raf)
  }, [edgesVersion])

  // 卡片尺寸变化（内容增长/加宽）也刷新
  useEffect(() => {
    const ro = new ResizeObserver(() => useStore.getState().bumpEdges())
    ro.observe(document.body)
    const t = setTimeout(() => useStore.getState().bumpEdges(), 600)
    return () => { ro.disconnect(); clearTimeout(t) }
  }, [])

  return (
    <svg ref={layer} aria-hidden="true" className="edge-layer" style={{ overflow: 'visible' }}>
      {paths.map(p => {
        const active = hover?.cardId === p.cardId || hover?.markId === p.id
        return (
          <g key={p.id} data-edge-card={p.cardId} className={`edge${active ? ' active' : ''}${p.fresh ? ' tracing' : ''}`}>
            <path d={p.d} />
            <circle cx={p.ax} cy={p.ay} r={3.2} className="edge-dot" />
            <circle cx={p.bx} cy={p.by} r={2.4} className="edge-dot end" />
          </g>
        )
      })}
      <g className="closing-edges" />
    </svg>
  )
}
