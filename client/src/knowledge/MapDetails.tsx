import { useEffect, useState } from 'react'
import { Icon } from '../ui/Icon'
import { listDocs } from '../api'
import { Markdown } from '../cards/Markdown'
import { knowledgeQuestion, useLibrary, type KnowledgeMap, type KnowledgeNode } from './library'

function Excerpt({ node, parent }: { node: KnowledgeNode; parent?: KnowledgeNode }) {
  const text = node.excerpt
  if (!text) return null
  const content = parent?.content || node.parentContent || ''
  const at = content.indexOf(text)
  const unique = at >= 0 && at === content.lastIndexOf(text)
  const before = unique ? content.slice(0, at).split(/[。！？\n]/).at(-1)?.slice(-80) : ''
  const after = unique ? content.slice(at + text.length).match(/^[^。！？\n]{0,80}[。！？]?/)?.[0] : ''
  return <>
    <h4 className="map-origin">{node.parentId ? '上一级讲解中的划线' : '论文中的划线'}</h4>
    <blockquote>{before}<mark>{text}</mark>{after}</blockquote>
  </>
}

export function MapDetails({ map, node, show, onClose }: {
  map: KnowledgeMap
  node: KnowledgeNode
  show: (id: string) => void
  onClose: () => void
}) {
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
  const parent = map.nodes.find(item => item.id === node.parentId)
  const question = node.originalQuestion ?? (node.question === '这段文字是什么意思？' ? '' : node.question)
  const [menu, setMenu] = useState(false)
  return (
    <aside className="map-details" aria-label="讲解详情" onKeyDown={event => {
      if (event.key === 'Escape' && (editing || menu)) {
        event.preventDefault()
        setEditing(false)
        setMenu(false)
      }
    }}>
      <div className="knowledge-section-head">
        <Icon name="book" />讲解详情
        <div className="map-options" onBlur={event => {
          if (!event.currentTarget.contains(event.relatedTarget)) setMenu(false)
        }}>
          <button aria-label="讲解选项" aria-expanded={menu} onClick={() => setMenu(!menu)}><Icon name="more" /></button>
          {menu && <div className="detail-menu">
            <button onClick={() => { setEditing(true); setMenu(false) }}>编辑问题和摘要</button>
            {parent && <button onClick={() => show(parent.id)}>查看上一级讲解</button>}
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
            ? { ...entry, reviewQuestion: question, points, editedPoints: entry.editedPoints || points !== node.points } : entry),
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
        <Excerpt node={node} parent={parent} />
        {question && <><h4>你的提问</h4><h3>{question}</h3></>}
        <h4>完整讲解</h4>
        {missing && <p className="map-status">原 PDF 已删除，保留讲解与引用摘录。</p>}
        <Markdown unavailable={missing} report={node.report} source={node.content || '导入时尚无完整讲解。'} />
        {!!node.followups.length && <div className="map-history">
          <h4>历史追问 <small>{node.followups.length} 条</small></h4>
          {node.followups.map((entry, index) => (
            <details key={index}>
              <summary>{entry.q}<Icon name="down" size={16} /></summary>
              <Markdown unavailable={missing} report={entry.report} source={entry.a} />
            </details>
          ))}
        </div>}
      </>}
    </aside>
  )
}
