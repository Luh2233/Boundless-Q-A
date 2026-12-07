import { memo, useEffect, useRef } from 'react'
import { useStore } from '../store'
import { GridBackground } from './GridBackground'
import { EdgeLayer } from './EdgeLayer'
import { PdfNode } from '../pdf/PdfNode'
import { ExplanationCard } from '../cards/ExplanationCard'
import { dragPointer } from './pointerDrag'

const CanvasContent = memo(function CanvasContent({ scope, docId }: { scope: string; docId?: string }) {
  const cards = useStore(s => s.cards)
  return <>
    <GridBackground />
    <EdgeLayer key={scope} />
    {docId && <PdfNode key={docId} />}
    <div key={'closing-' + scope} className="closing-cards" inert aria-hidden="true" />
    {Object.values(cards).map(card => <ExplanationCard key={scope + '-' + card.id} card={card} />)}
  </>
})

/** 无限画布：世界容器 + 平移缩放手势 */
export function CanvasStage() {
  const stageRef = useRef<HTMLDivElement>(null)
  const viewport = useStore(s => s.viewport)
  const doc = useStore(s => s.doc)
  const conversationId = useStore(s => s.conversationId)
  const scope = doc?.id ?? conversationId

  const zoomAt = useStore(s => s.zoomAt)
  const panBy = useStore(s => s.panBy)

  /* 滚轮：平移；Ctrl/⌘/Alt + 滚轮：缩放（卡片内的交给卡片自身的捕获监听） */
  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      if (e.ctrlKey || e.metaKey || e.altKey) {
        zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.0016))
      } else {
        const mul = e.deltaMode === 1 ? 16 : 1
        panBy(-e.deltaX, -e.deltaY * mul)
      }
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [zoomAt, panBy])

  /* 全局兜底：任何位置的 Ctrl/⌘/Alt+滚轮都不触发浏览器整页缩放 */
  useEffect(() => {
    const guard = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) e.preventDefault()
    }
    document.addEventListener('wheel', guard, { capture: true, passive: false })
    return () => document.removeEventListener('wheel', guard, { capture: true })
  }, [])

  /* 防御：stage 元素一旦被程序性滚动（历史遗留），随视口变化归零，避免变换基准漂移 */
  useEffect(() => {
    const el = stageRef.current
    if (el && (el.scrollTop !== 0 || el.scrollLeft !== 0)) {
      el.scrollTop = 0
      el.scrollLeft = 0
    }
  }, [viewport])

  /* 空格按住 → 任意位置拖拽平移 */
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || isControl(e.target)) return
      e.preventDefault()
      stageRef.current?.classList.add('space-pan')
    }
    const up = (e: KeyboardEvent) => {
      if (e.code === 'Space') reset()
    }
    const reset = () => stageRef.current?.classList.remove('space-pan')
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', reset)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
      window.removeEventListener('blur', reset)
    }
  }, [])

  /* 空白处按下拖拽平移（左键空白 / 中键任意位置） */
  const onPointerDown = (e: React.PointerEvent) => {
    const el = stageRef.current
    if (!el) return
    const stage = el.classList.contains('space-pan')
    const target = e.target as HTMLElement
    // 点击落在 stage 本体（空白）或点阵背景上才算空白；卡片/文档/连线各归其交互
    const onEmpty = e.target === el || target.dataset?.stageBg === '1' || target.classList?.contains('world')
    if (!e.isPrimary || (e.button !== 1 && (e.button !== 0 || !(onEmpty || stage)))) return
    e.preventDefault()
    const { x, y, scale } = useStore.getState().viewport
    dragPointer(e, (dx, dy) => useStore.getState().setViewport({ x: x + dx, y: y + dy, scale }))
  }

  return (
    <div
      id="stage"
      ref={stageRef}
      className={`stage${doc ? '' : ' empty'}`}
      onPointerDown={onPointerDown}
    >
      <div
        className="world"
        style={{
          transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.scale})`,
        }}
      >
        <CanvasContent scope={scope} docId={doc?.id} />
      </div>
    </div>
  )
}

function isControl(target: EventTarget | null) {
  return target instanceof HTMLElement &&
    (target.isContentEditable || !!target.closest('button, input, textarea, select, a[href]'))
}
