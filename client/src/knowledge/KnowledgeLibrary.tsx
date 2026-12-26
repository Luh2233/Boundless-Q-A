import { flushSync } from 'react-dom'
import { memo, useImperativeHandle, type Ref, useLayoutEffect, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import { Icon } from '../ui/Icon'
import { LibrarySearch } from './LibrarySearch'
import type { Destination } from './search'
import { MapDetails } from './MapDetails'
import { zoomAround } from '../geom'
import { branchDepths } from '../branches'
import type { Viewport } from '../types'
import { legacyFromBackup, missingLegacy } from './legacy'
import { hasPendingSummary, restoreCollections, knowledgeQuestion, summarizeMap, useLibrary, useMapGeneration } from './library'
import type { KnowledgeMap, KnowledgeNode } from './library'

const MapBranch = memo(function MapBranch({ node, parent, folded, toggle, branchesByParent, generationNode, failures, selected, show, onRemove }: {
  node: KnowledgeNode
  parent?: KnowledgeNode
  branchesByParent: Map<string | null, KnowledgeNode[]>
  folded: ReadonlySet<string>
  toggle: (id: string) => void
  generationNode?: string
  failures?: ReadonlyMap<string, string>
  selected: string | null
  show: (id: string) => void
  onRemove: (node: KnowledgeNode) => void
}) {
  const collapsed = folded.has(node.id)
  const branches = branchesByParent.get(node.id) ?? []
  const points = node.points.split('\n').filter(line => line.trim())
  const question = knowledgeQuestion(node, parent)
  const failure = hasPendingSummary(node) && failures?.get(node.id)
  let status = ''
  if (generationNode === node.id) status = '正在总结…'
  else if (failure) status = '生成失败'
  else if (node.needsReview) status = '待更新'
  else if (!points.length) status = node.content.trim() ? '待生成摘要' : '暂无讲解'
  return (
    <li className="map-branch" data-map-node={node.id} data-selected={selected === node.id || undefined}>
      <div className="map-question">
        {node.excerpt && <p title={node.excerpt}>{node.excerpt}</p>}
        <h4>{question}</h4>
      </div>
      <div className="map-answer-wrap">
        <button title={failure || (node.needsReview ? '已保留上次摘要，有新的讲解待提炼' : undefined)} aria-pressed={selected === node.id} className="map-answer" onClick={() => show(node.id)} aria-label={`查看回答：${question}${status && `，${status}`}`}>
          {status && <span className={failure ? 'map-status is-failed' : 'map-status'}>{status}</span>}
          {points.length > 0 && <span className="map-points">
            {points.slice(0, 3).map((point, index) => <span key={index}>{point}</span>)}
          </span>}
        </button>
        <button className="map-delete" title="从知识库删除此分支" aria-label={`删除分支：${question}`}
          onClick={() => onRemove(node)}><Icon name="trash" size={15} /></button>
        {branches.length > 0 && <button className="map-toggle"
          aria-expanded={!collapsed} aria-label={collapsed ? '展开追问分支' : '折叠追问分支'}
          onClick={event => {
            if (!collapsed && event.currentTarget.closest('li')?.querySelector('ul [data-selected]')) show(node.id)
            toggle(node.id)
          }}><Icon name={collapsed ? 'plus' : 'minus'} size={15} />{collapsed && branches.length}</button>}
      </div>
      {!collapsed && branches.length > 0 && (
        <ul className="map-children">{branches.map(child => <MapBranch key={child.id} node={child} parent={node}
          folded={folded} toggle={toggle} branchesByParent={branchesByParent} generationNode={generationNode} failures={failures} selected={selected} show={show} onRemove={onRemove} />)}</ul>
      )}
    </li>
  )
})

type Locate = (target: Destination) => void

function MapCanvas({ map, ref }: { map: KnowledgeMap; ref: Ref<Locate> }) {
  const [selection, setSelection] = useState<Destination | null>(null)
  const selected = selection?.nodeId ?? null
  const [folded, setFolded] = useState(new Set<string>())
  function toggle(id: string) {
    setFolded(previous => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }
  const locating = useRef(false)
  const motion = useRef<Animation | null>(null)
  const [view, setView] = useState<Viewport>({ x: 0, y: 0, scale: 1 })
  const [dragging, setDragging] = useState(false)
  const [spaceHeld, setSpaceHeld] = useState(false)
  const viewport = useRef<HTMLDivElement>(null)
  const drag = useRef<{ id: number; x: number; y: number } | null>(null)
  const job = useMapGeneration(s => s.jobs[map.id])
  const failures = map.nodes.filter(item => job?.failures.has(item.id) && hasPendingSummary(item))
  const batchError = !job?.nodeId && job?.error
  const failed = batchError ? undefined : failures.find(item => item.id === job?.nodeId) ?? failures[0]
  const error = failed ? job?.failures.get(failed.id) : batchError
  const failedTitle = failed && knowledgeQuestion(failed, map.nodes.find(item => item.id === failed.parentId))
  const previousView = useRef<Viewport | null>(null)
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
  const show = (id: string) => {
    previousView.current ??= view
    manualView.current = true
    setSelection({ mapId: map.id, nodeId: id })
  }
  const closeDetails = () => {
    if (previousView.current) setView(previousView.current)
    previousView.current = null
    setSelection(null)
    viewport.current?.focus({ preventScroll: true })
  }
  const removeBranch = (root: KnowledgeNode) => {
    const branch = branchDepths(map.nodes, [root.id])
    const title = knowledgeQuestion(root, map.nodes.find(item => item.id === root.parentId))
    const scope = branch.size > 1 ? `及其 ${branch.size - 1} 个子节点` : ''
    const last = branch.size === map.nodes.length ? '这将一并删除整张导图。' : '后续同步会跳过此分支。'
    if (!confirm(`从知识库删除「${title}」${scope}？\n${last}原对话和文档会保留。`)) return
    if (!useLibrary.getState().removeBranch(map.id, root.id)) return
    if (selected && branch.has(selected)) closeDetails()
  }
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
      const item = tree.querySelector(`[data-map-node="${CSS.escape(focusId)}"] > .map-answer-wrap`)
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

  useImperativeHandle(ref, () => (target: Destination) => {
    if (target.mapId !== map.id) return
    if (!target.nodeId) {
      closeDetails()
      manualView.current = false
      resetView()
      return
    }
    // Reveal just the ancestors. Folded siblings keep their own state.
    const byId = new Map(map.nodes.map(item => [item.id, item]))
    const match = byId.get(target.nodeId)
    if (!match) return
    const next = new Set(folded)
    for (let id = match.parentId; id; id = byId.get(id)?.parentId ?? null) next.delete(id)
    setFolded(next)
    previousView.current ??= view
    manualView.current = true
    locating.current = true
    setSelection(target)
    viewport.current?.focus({ preventScroll: true })
  })

  useLayoutEffect(() => {
    const element = viewport.current
    if (!element) return
    const fit = (jump = false) => {
      motion.current?.cancel()
      if (!selection?.nodeId) {
        if (!manualView.current) resetView(map.focusId)
        return
      }
      const branch = element.querySelector<HTMLElement>('[data-selected]')
      const q = branch?.querySelector('.map-question')?.getBoundingClientRect()
      const a = branch?.querySelector('.map-answer')?.getBoundingClientRect()
      if (!q || !a || !element.clientWidth || !a.height) return
      const box = element.getBoundingClientRect()
      const width = a.right - q.left
      const height = Math.max(a.height, q.height)
      const ratio = Math.min(1, (box.width - 32) / width, (box.height - 32) / height)
      const tree = element.firstElementChild as HTMLElement
      const matrix = new DOMMatrixReadOnly(getComputedStyle(tree).transform)
      const scale = Math.max(.25, matrix.a * ratio)
      const offset = tree.offsetLeft
      const dx = (q.left - box.left - offset - matrix.e + width / 2) / matrix.a
      const dy = (a.top - box.top - tree.offsetTop - matrix.f + a.height / 2) / matrix.a
      const clamp = (v: number, size: number, span: number) => {
        const pad = span * scale / matrix.a / 2 + 16
        return Math.max(pad, Math.min(v, size - pad))
      }
      const x = jump ? box.width / 2 : tree.offsetWidth * scale <= box.width - 32
        ? (box.width - tree.offsetWidth * scale) / 2 + dx * scale
        : clamp(q.left - box.left + width / 2, box.width, width)
      const y = jump ? box.height / 2 : clamp(a.top - box.top + a.height / 2, box.height, height)
      const next = { x: x - offset - dx * scale, y: y - tree.offsetTop - dy * scale, scale }
      if (jump && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        motion.current = tree.animate([
          { transform: tree.style.transform },
          { transform: `translate(${next.x}px, ${next.y}px) scale(${next.scale})` },
        ], { duration: 320, easing: 'cubic-bezier(.22,.75,.2,1)' })
        branch?.querySelector('.map-answer')?.animate([
          { boxShadow: '0 0 0 0 #46775700' }, { boxShadow: '0 0 0 6px #46775740' }, { boxShadow: '0 0 0 0 #46775700' },
        ], { delay: 180, duration: 1000 })
      }
      setView(next)
    }
    fit(locating.current)
    locating.current = false
    let width = element.clientWidth, height = element.clientHeight
    const observer = new ResizeObserver(() => {
      if (width === element.clientWidth && height === element.clientHeight) return
      width = element.clientWidth
      height = element.clientHeight
      fit()
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [map.focusId, selection])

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
    motion.current?.cancel()
    manualView.current = true
    setView(current => ({ ...current, x: current.x + dx, y: current.y + dy }))
  }

  function zoomBy(factor: number, x?: number, y?: number) {
    motion.current?.cancel()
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
    <section className="knowledge-map" aria-label="思维导图" onKeyDown={event => {
      if (event.key === 'Escape' && node && !event.defaultPrevented) {
        event.preventDefault()
        closeDetails()
      }
    }}>
      {(job?.running || map.nodes.some(hasPendingSummary)) && <div className="map-toolbar">
        {job?.running ? <span className="map-status" role="status">正在总结 {job.finished}/{job.total}</span>
          : <button className="ghost-btn" onClick={() => void summarizeMap(map.id)}>继续生成摘要</button>}
      </div>}
      {!job?.running && error && <div className="knowledge-save-error map-failure" role="status">
        {failed && <button title={failedTitle} onClick={() => show(failed.id)}>{failedTitle || '查看失败节点'}</button>}
        <span>{failed && failures.length > 1 && `${failures.length} 条生成失败 · `}{error}</span>
        {failed && <button className="ghost-btn" onClick={() => void summarizeMap(map.id, { ids: [failed.id] })}>只重试这条</button>}
      </div>}
      <div className="map-area">
        <div className={`map-viewport${dragging ? ' is-dragging' : ''}${spaceHeld ? ' is-space-panning' : ''}`}
          style={{ backgroundPosition: `${view.x}px ${view.y}px` }}
          tabIndex={0} ref={viewport} aria-label="导图画布" onPointerDown={startDrag} onPointerMove={moveDrag}
          onPointerUp={endDrag} onPointerCancel={endDrag} onLostPointerCapture={endDrag}
          onFocus={event => { if (event.target !== event.currentTarget && event.target.matches(':focus-visible')) reveal(event.target) }}
          onKeyDown={event => {
            if (event.target !== event.currentTarget) return
            const delta = { ArrowLeft: [56, 0], ArrowRight: [-56, 0], ArrowUp: [0, 56], ArrowDown: [0, -56] }[event.key]
            if (!delta) return
            event.preventDefault()
            pan(delta[0], delta[1])
          }}>
          <ul className="map-roots" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}>
            {(children.get(null) ?? []).map(root => <MapBranch key={root.id} node={root}
              folded={folded} toggle={toggle} branchesByParent={children} generationNode={job?.running ? job.nodeId : undefined} failures={job?.failures} selected={selected} show={show} onRemove={removeBranch} />)}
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
      {node && <MapDetails key={node.id} selection={selection} map={map} node={node} onClose={closeDetails} show={show} onRemove={removeBranch} />}
    </section>
  )
}

export function KnowledgeLibrary() {
  const { maps, open, current, saveError, setOpen, select, remove } = useLibrary()
  const locate = useRef<Locate>(null)
  const [notice, setNotice] = useState('')
  const [pending, setPending] = useState<KnowledgeMap[]>([])
  const [fragment, setFragment] = useState(location.hash)
  useEffect(() => {
    const update = () => setFragment(location.hash)
    window.addEventListener('hashchange', update)
    return () => window.removeEventListener('hashchange', update)
  }, [])
  const preview = (json: string) => {
    setPending([])
    try {
      const snapshots = legacyFromBackup(json)
      const additions = missingLegacy(useLibrary.getState().maps, snapshots)
      setPending(additions)
      setNotice(additions.length ? `找到 ${additions.length} 条旧收藏，共 ${additions.reduce((n, m) => n + m.nodes.length, 0)} 个节点。只追加缺少的收藏，保留现有导图。` : '这些旧收藏都已保存在知识库中。')
    } catch {
      setNotice('未找到有效的旧版收藏，请确认使用的是保存原记录的浏览器。')
    }
  }
  // Only the explicit migration link opens this read-only bridge. Never send
  // the active library or document data to the old origin.
  useEffect(() => {
    const session = /^#recover-legacy=([0-9a-f-]{36})$/.exec(fragment)?.[1]
    if (!session || location.origin !== 'http://127.0.0.1:8787') return
    const origin = 'http://127.0.0.1:5173'
    const frame = document.createElement('iframe')
    const done = () => {
      clearTimeout(timer)
      frame.remove()
      window.removeEventListener('message', receive)
    }
    const receive = (event: MessageEvent) => {
      if (event.source !== frame.contentWindow || event.origin !== origin || event.data?.session !== session) return
      done()
      history.replaceState(history.state, '', location.pathname + location.search)
      setFragment('')
      setOpen(true)
      const key = 'wujie-wenda:knowledge'
      preview(JSON.stringify({ 5173: { [key]: event.data.legacy }, 8787: { [key]: localStorage.getItem(key) } }))
    }
    const timer = setTimeout(() => {
      done()
      setOpen(true)
      setPending([])
      setNotice('无法连接旧端口，请重新启动收藏迁移工具。')
    }, 6000)
    window.addEventListener('message', receive)
    frame.hidden = true
    frame.src = origin + '/read-' + session
    document.body.append(frame)
    return done
  }, [fragment, setOpen])
  const restore = () => {
    try {
      const restored = restoreCollections(pending)
      setNotice(`已恢复 ${restored.length} 条旧收藏，现有导图已保留。可在顶部目录查看。`)
    } catch (err) {
      setNotice((err as Error).message)
    }
    setPending([])
  }
  const [readingPdf, setReadingPdf] = useState(false)
  useEffect(() => {
    const suspend = () => {
      setReadingPdf(true)
      setOpen(false)
    }
    const resume = () => setOpen(true)
    window.addEventListener('wujie-close-library', suspend)
    window.addEventListener('wujie-return-library', resume)
    return () => {
      window.removeEventListener('wujie-close-library', suspend)
      window.removeEventListener('wujie-return-library', resume)
    }
  }, [setOpen])
  const dialog = useRef<HTMLDialogElement>(null)
  const map = maps.find(item => item.id === current)
  const topics = useRef<HTMLDetailsElement>(null)

  useEffect(() => {
    const element = dialog.current
    if (open && element && !element.open) {
      element.showModal()
      window.dispatchEvent(new Event('wujie-library-open'))
      setReadingPdf(false)
    }
    if (!open && element?.open) element.close()
  }, [open])

  return (
    <dialog ref={dialog} className="knowledge-dialog" aria-labelledby="knowledge-heading"
      onCancel={event => {
        event.preventDefault()
        const close = event.currentTarget.querySelector<HTMLButtonElement>('.knowledge-section-head > button')
        if (close) close.click()
        else setOpen(false)
      }}>
      <header className="knowledge-header">
        <h2 id="knowledge-heading"><Icon name="library" size={21} />知识库</h2>
        {map && <details ref={topics} className="topic-picker" onBlur={event => {
          if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false
        }} onKeyDown={event => {
          if (event.key === 'Escape' && event.currentTarget.open) {
            event.preventDefault()
            event.currentTarget.open = false
            event.currentTarget.querySelector('summary')?.focus()
          }
        }}>
          <summary title={map.title}><span>{map.title}</span><Icon name="down" size={16} /></summary>
          <nav className="knowledge-topics" aria-label="对话导图">
            {maps.map(item => <button key={item.id} aria-current={item.id === current}
              onClick={() => { select(item.id); topics.current!.open = false }}>
              <Icon name="branch" size={16} /><span>{item.title}</span>
            </button>)}
          </nav>
        </details>}
        <div className="knowledge-actions">
          {open && map && <LibrarySearch maps={maps} current={map.id} locate={hit => {
            // A different map mounts its own canvas and may reuse the same node IDs.
            if (hit.mapId !== map.id) flushSync(() => select(hit.mapId))
            locate.current?.(hit)
          }} />}
          {map && <button className="delete-map" title="删除整张导图" aria-label="删除整张导图" onClick={() => {
            if (confirm(`删除整张导图「${map.title}」？\n知识库中的 ${map.nodes.length} 个节点将全部删除，原对话和文档会保留。`)) remove(map.id)
          }}><Icon name="trash" size={16} /><span>删除整图</span></button>}
          <button className="ghost-btn" onClick={() => setOpen(false)}><Icon name="back" size={16} />返回画布</button>
        </div>
      </header>
      {notice && <div className="knowledge-actions restore-notice">
        <span role="status">{notice}</span>
        {!!pending.length && <button className="ghost-btn" onClick={restore}>确认恢复</button>}
        <button className="ghost-btn" onClick={() => { setPending([]); setNotice('') }}>{pending.length ? '取消' : '知道了'}</button>
      </div>}
      {saveError && <p className="knowledge-save-error" role="alert">{saveError}</p>}
      {(open || readingPdf) && (map ? <MapCanvas key={map.id} map={map} ref={locate} /> : <div className="knowledge-empty">
        <Icon name="branch" size={34} />
        <h3>还没有思维导图</h3>
        <p>打开讲解小窗的「⋯」菜单，选择「创建思维导图并导入知识库」。</p>
        <p>之后的讲解和追问会自动同步到同一张导图。</p>
      </div>)}
    </dialog>
  )
}
