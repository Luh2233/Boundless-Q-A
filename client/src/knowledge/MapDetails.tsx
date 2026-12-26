import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Destination } from './search'
import { Icon } from '../ui/Icon'
import { listDocs } from '../api'
import { Markdown } from '../cards/Markdown'
import type { Source } from '../types'
import { hasPendingSummary, summarizeMap, useMapGeneration, knowledgeQuestion, useLibrary, type KnowledgeMap, type KnowledgeNode } from './library'

function Excerpt({ node }: { node: KnowledgeNode }) {
  const { excerpt: text, origin } = node
  if (!text) return null
  let label = '已保存的划线'
  if (origin?.kind === 'pdf') {
    const pages = origin.pages.map(item => item.page)
    label = '论文中的划线' + (pages.length ? ' · 第 ' + pages.join('、') + ' 页' : '')
  } else if (origin?.kind === 'card') {
    const turn = (n: number) => n ? '第 ' + n + ' 轮追问' : '首答'
    const { start, end } = origin
    label = '上一级讲解中的划线'
    if (start != null && end != null) label += ' · ' + turn(start) + (start === end ? '' : '至' + turn(end))
  }
  const { before, after } = origin?.context ?? {}
  return <>
    <h4 className="map-origin">{label}</h4>
    <blockquote>{before}<mark>{text}</mark>{after}</blockquote>
  </>
}

export function MapDetails({ map, node, selection, show, onClose, onRemove }: {
  selection: Destination | null
  map: KnowledgeMap
  node: KnowledgeNode
  show: (id: string) => void
  onClose: () => void
  onRemove: (node: KnowledgeNode) => void
}) {
  const sourceId = map.sourceMapId ?? map.id
  const [version, setVersion] = useState<string | null>()
  const [error, setError] = useState('')
  const running = useMapGeneration(s => s.jobs[map.id]?.running)
  useEffect(() => {
    let live = true
    if (sourceId.startsWith('pdf:')) void listDocs().then(docs => {
      if (live) setVersion(docs.find(d => 'pdf:' + d.id === sourceId)?.version ?? null)
    }).catch(() => { if (live) setError('暂时无法核对原文') })
    const warn = (event: Event) => setError((event as CustomEvent<string>).detail)
    window.addEventListener('wujie-library-warning', warn)
    return () => { live = false; window.removeEventListener('wujie-library-warning', warn) }
  }, [sourceId])
  const unavailable = useCallback((source: Source) => {
    if ('pdf:' + source.docId !== sourceId) return '来源文档不匹配'
    if (version === null) return '原文已删除'
    if (!version) return error || '正在核对原文'
    if (version !== source.version) return '原文版本已变化'
    if (!source.snippet?.trim() || !source.length) return '原文缺少可定位文本'
  }, [sourceId, version, error])
  const update = useLibrary(s => s.update)
  const [editing, setEditing] = useState(false)
  const parent = map.nodes.find(item => item.id === node.parentId)
  const title = knowledgeQuestion(node, parent)
  const question = node.originalQuestion ?? (node.question === '这段文字是什么意思？' ? '' : node.question)
  const [menu, setMenu] = useState(false)
  const panel = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const aside = panel.current
    if (!aside) return
    if (selection?.turn == null) {
      aside.scrollTop = 0
      return
    }
    const turn = aside.querySelectorAll<HTMLDetailsElement>('.map-history details')[selection.turn]
    if (turn) {
      turn.open = true
      aside.scrollTop += turn.getBoundingClientRect().top - aside.getBoundingClientRect().top - 66
    }
  }, [selection])
  return (
    <aside ref={panel} className="map-details" aria-label="讲解详情" onKeyDown={event => {
      if (event.key === 'Escape' && (editing || menu)) {
        event.preventDefault()
        setEditing(false)
        setMenu(false)
      }
    }}>
      <div className="knowledge-section-head">
        <Icon name="book" />讲解详情
        {(node.editedQuestion || node.editedPoints) && <small>已手动编辑</small>}
        <div className="map-options" onBlur={event => {
          if (!event.currentTarget.contains(event.relatedTarget)) setMenu(false)
        }}>
          <button aria-label="讲解选项" aria-expanded={menu} onClick={() => setMenu(!menu)}><Icon name="more" /></button>
          {menu && <div className="detail-menu">
            <button onClick={() => { setEditing(true); setMenu(false) }}>编辑问题和摘要</button>
            {hasPendingSummary(node) && <button disabled={running} onClick={() => {
              setMenu(false)
              void summarizeMap(map.id, { ids: [node.id] })
            }}>仅生成本条摘要</button>}
            {parent && <button onClick={() => show(parent.id)}>查看上一级讲解</button>}
            <button className="danger" onClick={() => { setMenu(false); onRemove(node) }}>
              <Icon name="trash" size={16} />删除此分支
            </button>
          </div>}
        </div>
        <button aria-label="关闭详情" onClick={onClose}><Icon name="close" size={21} /></button>
      </div>
      {editing ? <form onSubmit={event => {
        event.preventDefault()
        const values = new FormData(event.currentTarget)
        const question = String(values.get('question') ?? '').trim()
        const points = String(values.get('points') ?? '').trim()
        if (question && update(map.id, item => ({
          ...item, nodes: item.nodes.map(entry => entry.id === node.id
            ? { ...entry, reviewQuestion: question, editedQuestion: entry.editedQuestion || question !== title,
              points, evidence: points === node.points ? entry.evidence : undefined,
              needsReview: points === node.points && entry.needsReview, editedPoints: entry.editedPoints || points !== node.points } : entry),
        }))) setEditing(false)
      }}>
        <label htmlFor="map-edit-question">导图问题</label>
        <textarea id="map-edit-question" name="question" rows={2} defaultValue={title} required />
        <label htmlFor="map-edit-points">摘要</label>
        <textarea id="map-edit-points" name="points" rows={4} defaultValue={node.points} />
        <div className="knowledge-actions">
          <button className="ghost-btn" type="submit">保存</button>
          <button className="ghost-btn" type="button" onClick={() => setEditing(false)}>取消</button>
        </div>
      </form> : <>
        <Excerpt node={node} />
        {question && <><h4>你的提问</h4><h3>{question}</h3></>}
        <h4>完整讲解</h4>
        {error && <p className="map-status" role="status">{error}</p>}
        {version === null && <p className="map-status">原 PDF 已删除，保留讲解与引用摘录。</p>}
        <Markdown unavailable={unavailable} report={node.report} source={node.content || '导入时尚无完整讲解。'} />
        {!!node.followups.length && <div className="map-history">
          <h4>历史追问 <small>{node.followups.length} 条</small></h4>
          {node.followups.map((entry, index) => (
            <details key={index}>
              <summary>{entry.q}<Icon name="down" size={16} /></summary>
              <Markdown unavailable={unavailable} report={entry.report} source={entry.a} />
            </details>
          ))}
        </div>}
      </>}
    </aside>
  )
}
