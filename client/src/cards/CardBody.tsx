import { useEffect, useRef } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { Card, Mark } from '../types'
import { useStore } from '../store'
import { Markdown } from './Markdown'
import { findRangeByText, wrapRangeWithMark } from '../marks/wrapRange'

/** 卡片正文：主讲解 + 追问记录；DOM 稳定以保住内联标注 */
export function CardBody({ card }: { card: Card }) {
  const bodyRef = useRef<HTMLDivElement>(null)
  const related = useStore(useShallow(s => card.memo?.related.filter(id => s.cards[String(id)]) ?? []))
  const done = card.status === 'done'

  /* 主讲解渲染完成后：恢复（重载后的）本卡片内容上的标注 */
  useEffect(() => {
    const body = bodyRef.current
    if (card.status !== 'done' || !body) return
    const st = useStore.getState()
    const todo = Object.values(st.marks).filter(
      m => m.kind === 'card' && m.ownerCardId === card.id && !m.applied,
    )
    if (!todo.length) return
    const updates: Record<string, Mark> = {}
    for (const m of todo) {
      const range = findRangeByText(body, m.text, m.fork?.offset)
      const anchor = range && wrapRangeWithMark(range, m.id, m.depth)
      updates[m.id] = { ...m, applied: true, dangling: !anchor }
    }
    useStore.setState(s => ({ marks: { ...s.marks, ...updates }, edgesVersion: s.edgesVersion + 1 }))
  }, [card.status, card.id])

  const pending = card.followups.at(-1)?.pending ? card.followups.length : 0
  useEffect(() => {
    const body = bodyRef.current
    const scroller = body?.closest<HTMLElement>('.card-body-wrap')
    if (!pending || !body || !scroller) return
    let following = true
    let previous = scroller.scrollTop
    const track = () => {
      const distance = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop
      if (distance <= 3) following = true
      else if (scroller.scrollTop < previous) following = false
      previous = scroller.scrollTop
    }
    const pause = (event: WheelEvent) => {
      if (event.deltaY < 0 && scroller.scrollHeight > scroller.clientHeight) following = false
    }
    const follow = () => {
      if (!following) return
      const selection = document.getSelection()
      if (selection && !selection.isCollapsed && body.contains(selection.anchorNode)) return
      scroller.scrollTop = scroller.scrollHeight
      previous = scroller.scrollTop
    }
    follow()
    scroller.addEventListener('scroll', track)
    scroller.addEventListener('wheel', pause, { passive: true })
    const observer = new ResizeObserver(follow)
    observer.observe(body)
    return () => {
      observer.disconnect()
      scroller.removeEventListener('scroll', track)
      scroller.removeEventListener('wheel', pause)
    }
  }, [pending])

  return (
    <div
      className={`card-body selectable${done ? '' : ' streaming'}`}
      data-card-body={card.id}
      ref={bodyRef}
      style={{ fontSize: `${16 * card.fontScale}px` }}
    >
      <Markdown source={card.content} report={card.report} />
      {card.status === 'streaming' && !card.content && (
        <div className="card-loading">
          <span className="dot" /><span className="dot" /><span className="dot" />
          <em>正在组织讲解…</em>
        </div>
      )}
      {card.status === 'error' && (
        <div className="card-error">⚠️ {card.error || '生成失败。'} 请关闭此小窗后重新提问。</div>
      )}
      {card.followups.length > 0 && (
        <div className="followups">
          {card.followups.map((f, i) => (
            <div className="followup" key={i} data-turn={i + 1} data-pending={f.pending || f.failed ? true : undefined}>
              <div className="fu-q" title={`卡片 #${card.id} · 第 ${i + 1} 轮`}>问 · {f.q}</div>
              <div className="fu-a">
                <Markdown source={f.a} report={f.report} />
                {f.pending && !f.a && <div className="card-loading small"><span className="dot" /><span className="dot" /><span className="dot" /></div>}
              </div>
            </div>
          ))}
        </div>
      )}
      {related.length > 0 ? (
        <div className="card-related">
          {related.map(rid => (
            <button
              key={rid}
              className="related-chip"
              onClick={() => useStore.getState().locateCard(String(rid))}
            >
              ↗ 卡片#{rid}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
}
