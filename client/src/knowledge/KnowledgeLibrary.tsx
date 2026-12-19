import { memo, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import { Icon } from '../ui/Icon'
import {listDocs} from '../api'
import { Markdown } from '../cards/Markdown'
import { zoomAround } from '../geom'
import type { Viewport } from '../types'
import { hasPendingSummary, knowledgeQuestion, summarizeMap, useLibrary, useMapGeneration } from './library'
import type { KnowledgeMap, KnowledgeNode } from './library'

const MapBranch = memo(function MapBranch({ node, parent, branchesByParent, generationNode, show }: {
  node: KnowledgeNode
  parent?: KnowledgeNode
  branchesByParent: Map<string | null, KnowledgeNode[]>
  generationNode?: string
  show: (id: string) => void
}) {
  const [collapsed, setCollapsed] = useState(false)
  const branches = branchesByParent.get(node.id) ?? []
  const points = node.points.split('\n').filter(line => line.trim())
  const question = knowledgeQuestion(node, parent)
  return (
    <li className="map-branch" data-map-node={node.id}>
      <div className="map-question">
        {node.excerpt && <p title={node.excerpt}>{node.excerpt}</p>}
        <h4>{question}</h4>
      </div>
      <div className="map-answer-wrap">
        <button className="map-answer" onClick={() => show(node.id)} aria-label={`查看回答：${question}`}>
          {points.length ? <span className="map-points">
            {points.slice(0, 2).map((point, index) => <span key={index}>{point}</span>)}
          </span> : <span className="map-placeholder">
            {generationNode === node.id ? '正在总结…' : node.content.trim() ? '待生成摘要' : '暂无讲解'}
          </span>}
        </button>
        {branches.length > 0 && <button className="map-toggle"
          aria-expanded={!collapsed} aria-label={collapsed ? '展开追问分支' : '折叠追问分支'}
          onClick={() => setCollapsed(value => !value)}>{collapsed ? '+' + branches.length : '−'}</button>}
      </div>
      {!collapsed && branches.length > 0 && (
        <ul className="map-children">{branches.map(child => <MapBranch key={child.id} node={child} parent={node}
          branchesByParent={branchesByParent} generationNode={generationNode} show={show} />)}</ul>
      )}
    </li>
  )
})

function MapDetails({ map, node, onClose }: { map: KnowledgeMap; node: KnowledgeNode; onClose: () => void }) {
  const [missing,setMissing]=useState(false)
  useEffect(()=>{
    let live=true
    if(map.id.startsWith('pdf:'))void listDocs().then(docs=>{
      if(live)setMissing(!docs.some(d=>'pdf:'+d.id===map.id))
    }).catch(()=>{})
    return ()=>{live=false}
  },[map.id])
  const update = useLibrary(s => s.update)
  const title = knowledgeQuestion(node, map.nodes.find(item => item.id === node.parentId))
  const [editing, setEditing] = useState(false)
  return (
    <aside className="map-details" aria-label="回答详情">
      <div className="knowledge-section-head">
        <h3>{title}</h3>
        <button className="ghost-btn" onClick={onClose}>关闭</button>
      </div>
      {editing ? <form onSubmit={event => {
        event.preventDefault()
        const values = new FormData(event.currentTarget)
        const question = String(values.get('question') ?? '').trim()
        const points = String(values.get('points') ?? '').trim()
        if (question && update(map.id, item => ({
          ...item, nodes: item.nodes.map(entry => entry.id === node.id
            ? { ...entry, reviewQuestion: question, points, editedPoints: entry.editedPoints || points !== node.points } : entry),
        }))) setEditing(false)
      }}>
        <label htmlFor="map-edit-question">问题</label>
        <textarea id="map-edit-question" name="question" rows={2} defaultValue={title} required />
        <label htmlFor="map-edit-points">摘要</label>
        <textarea id="map-edit-points" name="points" rows={4} defaultValue={node.points} />
        <div className="knowledge-actions">
          <button className="ghost-btn" type="submit">保存</button>
          <button className="ghost-btn" type="button" onClick={() => setEditing(false)}>取消</button>
        </div>
      </form> : <>
        {node.points && <Markdown source={node.points.split('\n').filter(Boolean).map(line => '- ' + line).join('\n')} />}
        <button className="ghost-btn" onClick={() => setEditing(true)}>编辑问题和摘要</button>
      </>}
      <details className="map-original">
        <summary>完整讲解与追问</summary>
        {missing && <p>原 PDF 已删除，保留讲解与引用摘录。</p>}
        <Markdown unavailable={missing} report={node.report} source={node.content || '导入时尚无完整讲解。'} />
        {node.followups.map((entry, index) => <div key={index}><h4>{entry.q}</h4><Markdown unavailable={missing} source={entry.a} report={entry.report} /></div>)}
      </details>
    </aside>
  )
}

function MapCanvas({ map }: { map: KnowledgeMap }) {
  const [selected, setSelected] = useState<string | null>(null)
  const [view, setView] = useState<Viewport>({ x: 0, y: 0, scale: 1 })
  const [dragging, setDragging] = useState(false)
  const [spaceHeld, setSpaceHeld] = useState(false)
  const viewport = useRef<HTMLDivElement>(null)
  const drag = useRef<{ id: number; x: number; y: number } | null>(null)
  const job = useMapGeneration(s => s.jobs[map.id])
  const remove = useLibrary(s => s.remove)
  const node = map.nodes.find(item => item.id === selected)
  const children = useMemo(() => {
    const ids = new Set(map.nodes.map(item => item.id))
    const branches = new Map<string | null, KnowledgeNode[]>()
    for (const item of map.nodes) {
      const parentId = item.parentId && ids.has(item.parentId) && item.parentId !== item.id ? item.parentId : null
      const siblings = branches.get(parentId) ?? []
      siblings.push(item)
      branches.set(parentId, siblings)
    }
    return branches
  }, [map.nodes])
  const reveal = (element: Element) => {
    const frame = viewport.current?.getBoundingClientRect()
    if (!frame?.width || !frame.height) return
    const rect = element.getBoundingClientRect()
    const dx = rect.left < frame.left ? frame.left + 16 - rect.left
      : rect.right > frame.right ? Math.max(frame.right - 16 - rect.right, frame.left + 16 - rect.left) : 0
    const dy = rect.top < frame.top ? frame.top + 16 - rect.top
      : rect.bottom > frame.bottom ? Math.max(frame.bottom - 16 - rect.bottom, frame.top + 16 - rect.top) : 0
    if (dx || dy) setView(current => ({ ...current, x: current.x + dx, y: current.y + dy }))
  }

  // Center small maps, but reveal the focused question on a larger tree.
  // Resizing the window should never override a pan or zoom made by the reader.
  const manualView = useRef(false)
  const resetView = (focusId?: string) => {
    const frame = viewport.current
    const tree = frame?.firstElementChild as HTMLElement | null
    if (!frame || !tree || !frame.clientWidth) return
    let x = Math.max(0, (frame.clientWidth - tree.offsetWidth) / 2 - tree.offsetLeft)
    let y = Math.max(0, (frame.clientHeight - tree.offsetHeight) / 2 - tree.offsetTop)
    if (focusId) {
      const item = tree.querySelector(`[data-map-node="${CSS.escape(focusId)}"] .map-question`)
      if (item) {
        const box = item.getBoundingClientRect()
        const bounds = tree.getBoundingClientRect()
        const ratio = tree.offsetWidth / bounds.width
        x = Math.min(x, frame.clientWidth - tree.offsetLeft - (box.right - bounds.left) * ratio - 16)
        y = Math.min(y, frame.clientHeight - tree.offsetTop - (box.bottom - bounds.top) * ratio - 16)
      }
    }
    setView({ x, y, scale: 1 })
  }

  useEffect(() => {
    const element = viewport.current
    if (!element) return
    const observer = new ResizeObserver(() => {
      if (!manualView.current) resetView(map.focusId)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [map.focusId])

  useEffect(() => {
    const element = viewport.current
    if (!element) return
    const wheel = (event: WheelEvent) => {
      event.preventDefault()
      const rect = element.getBoundingClientRect()
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1
      if (event.ctrlKey || event.metaKey || event.altKey) {
        const content = element.firstElementChild as HTMLElement | null
        zoomBy(Math.exp(-event.deltaY * unit * 0.0016),
          event.clientX - rect.left - (content?.offsetLeft ?? 0),
          event.clientY - rect.top - (content?.offsetTop ?? 0))
      } else {
        const horizontal = event.shiftKey && !event.deltaX
        pan(-unit * (horizontal ? event.deltaY : event.deltaX), horizontal ? 0 : -unit * event.deltaY)
      }
    }
    const down = (event: KeyboardEvent) => {
      if (event.code === 'Space' && element.contains(document.activeElement) &&
          !(event.target as Element | null)?.closest('button, input, textarea, select, a[href], [contenteditable="true"]')) {
        event.preventDefault()
        setSpaceHeld(true)
      }
    }
    const up = (event: KeyboardEvent) => { if (event.code === 'Space') setSpaceHeld(false) }
    const blur = () => setSpaceHeld(false)
    element.addEventListener('wheel', wheel, { passive: false })
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', blur)
    return () => {
      element.removeEventListener('wheel', wheel)
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
      window.removeEventListener('blur', blur)
    }
  }, [])

  function pan(dx: number, dy: number) {
    manualView.current = true
    setView(current => ({ ...current, x: current.x + dx, y: current.y + dy }))
  }

  function zoomBy(factor: number, x?: number, y?: number) {
    manualView.current = true
    const element = viewport.current
    const content = element?.firstElementChild as HTMLElement | null
    const cx = x ?? (element?.clientWidth ?? 0) / 2 - (content?.offsetLeft ?? 0)
    const cy = y ?? (element?.clientHeight ?? 0) / 2 - (content?.offsetTop ?? 0)
    setView(current => zoomAround(current, factor, cx, cy, 0.25, 2.5))
  }

  const startDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current || (event.button !== 0 && event.button !== 1)) return
    if (event.button === 0 && !spaceHeld && (event.target as Element).closest('button, a[href]')) return
    event.preventDefault()
    event.currentTarget.focus({ preventScroll: true })
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY }
    setDragging(true)
  }

  const moveDrag = (event: PointerEvent<HTMLDivElement>) => {
    const start = drag.current
    if (start?.id !== event.pointerId) return
    pan(event.clientX - start.x, event.clientY - start.y)
    drag.current = { id: start.id, x: event.clientX, y: event.clientY }
  }

  const endDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.id !== event.pointerId) return
    drag.current = null
    setDragging(false)
  }

  return (
    <section className="knowledge-map" aria-label="思维导图">
      <header className="map-toolbar">
        <h3 title={map.title}>{map.title}</h3>
        <div className="knowledge-actions">
          {job?.running ? <span className="map-status" role="status">正在总结 {job.finished}/{job.total}</span>
            : map.nodes.some(hasPendingSummary) && <button className="ghost-btn" onClick={() => void summarizeMap(map.id)}>继续生成摘要</button>}
          <button className="ghost-btn danger" disabled={job?.running} onClick={() => {
            if (confirm('删除这张知识库导图？')) remove(map.id)
          }}>删除导图</button>
        </div>
      </header>
      {job?.error && <p className="knowledge-save-error" role="status">{job.error}</p>}
      <div className="map-area">
        <div className={`map-viewport${dragging ? ' is-dragging' : ''}${spaceHeld ? ' is-space-panning' : ''}`}
          style={{ backgroundPosition: `${view.x}px ${view.y}px` }}
          tabIndex={0} ref={viewport} aria-label="导图画布" onPointerDown={startDrag} onPointerMove={moveDrag}
          onPointerUp={endDrag} onPointerCancel={endDrag} onLostPointerCapture={endDrag}
          onFocus={event => { if (event.target !== event.currentTarget) reveal(event.target) }}
          onKeyDown={event => {
            if (event.target !== event.currentTarget) return
            const delta = { ArrowLeft: [56, 0], ArrowRight: [-56, 0], ArrowUp: [0, 56], ArrowDown: [0, -56] }[event.key]
            if (!delta) return
            event.preventDefault()
            pan(delta[0], delta[1])
          }}>
          <ul className="map-roots" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}>
            {(children.get(null) ?? []).map(root => <MapBranch key={root.id} node={root}
              branchesByParent={children} generationNode={job?.running ? job.nodeId : undefined} show={setSelected} />)}
          </ul>
        </div>
        <div className="map-navigation" role="group" aria-label="导图视图">
          <button aria-label="缩小导图" disabled={view.scale <= 0.25} onClick={() => zoomBy(1 / 1.25)}><Icon name="minus" size={16} /></button>
          <button aria-label="回到导图起点" title="回到起点" onClick={() => { manualView.current = false; resetView() }}>
            {Math.round(view.scale * 100)}%
          </button>
          <button aria-label="放大导图" disabled={view.scale >= 2.5} onClick={() => zoomBy(1.25)}><Icon name="plus" size={16} /></button>
        </div>
      </div>
      {node && <MapDetails key={node.id} map={map} node={node} onClose={() => setSelected(null)} />}
    </section>
  )
}

export function KnowledgeLibrary() {
  const { maps, open, current, saveError, setOpen, select } = useLibrary()
  useEffect(()=>{
    const close=()=>setOpen(false)
    window.addEventListener('wujie-close-library',close)
    return ()=>window.removeEventListener('wujie-close-library',close)
  },[setOpen])
  const dialog = useRef<HTMLDialogElement>(null)
  const map = maps.find(item => item.id === current)

  useEffect(() => {
    const element = dialog.current
    if (open && element && !element.open) element.showModal()
    if (!open && element?.open) element.close()
  }, [open])

  return (
    <dialog ref={dialog} className="knowledge-dialog" aria-labelledby="knowledge-heading"
      onCancel={event => { event.preventDefault(); setOpen(false) }}>
      <header className="knowledge-header">
        <h2 id="knowledge-heading"><Icon name="library" size={21} />知识库</h2>
        <button className="ghost-btn" onClick={() => setOpen(false)}>返回画布</button>
      </header>
      {saveError && <p className="knowledge-save-error" role="alert">{saveError}</p>}
      {open && (map ? <div className="knowledge-layout">
        <nav className="knowledge-topics" aria-label="对话导图">
          {maps.map(item => <button key={item.id} aria-current={item.id === current ? 'true' : undefined}
            onClick={() => select(item.id)}><Icon name="branch" size={16} /><span>{item.title}</span></button>)}
        </nav>
        <MapCanvas key={map.id} map={map} />
      </div> : <div className="knowledge-empty">
        <Icon name="branch" size={34} />
        <h3>还没有思维导图</h3>
        <p>打开讲解小窗的「⋯」菜单，选择「创建思维导图并导入知识库」。</p>
        <p>之后的讲解和追问会自动同步到同一张导图。</p>
      </div>)}
    </dialog>
  )
}
