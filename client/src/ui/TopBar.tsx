import { Icon } from './Icon'
import { useEffect, useRef, useState } from 'react'
import { useStore } from '../store'
import * as api from '../api'
import { useLibrary } from '../knowledge/library'

/** 顶部浮动胶囊：文档名 / 文档切换 / 设置 / 帮助 */
export function TopBar() {
  const doc = useStore(s => s.doc)
  const conversations = useStore(s => s.conversations)
  const conversationId = useStore(s => s.conversationId)
  const switchConversation = useStore(s => s.switchConversation)
  const deleteConversation = useStore(s => s.deleteConversation)
  const [menu, setMenu] = useState<'history' | 'docs' | null>(null)
  const historyOpen = menu === 'history'
  const menuOpen = menu === 'docs'
  const menuRef = useRef<HTMLDivElement>(null)
  const historyRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!menu) return
    const active = menu === 'history' ? historyRef : menuRef
    const close = (event: PointerEvent) => {
      if (!active.current?.contains(event.target as Node)) setMenu(null)
    }
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setMenu(null) }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('keydown', escape)
    }
  }, [menu])
  const setSettingsOpen = useStore(s => s.setSettingsOpen)
  const setHelpOpen = useStore(s => s.setHelpOpen)
  const openDoc = useStore(s => s.openDoc)
  const closeDoc = useStore(s => s.closeDoc)
  const importFile = useStore(s => s.importFile)
  const [docs, setDocs] = useState<{ id: string; title: string; numPages: number }[]>([])
  const [docHistory, setDocHistory] = useState<typeof docs>([])
  const hasDocCards = useStore(s => historyOpen && !!s.doc && Object.keys(s.cards).length > 0)
  const visibleDocHistory = doc
    ? [
      ...(hasDocCards ? [{ id: doc.id, title: doc.title, numPages: doc.pages.length }] : []),
      ...docHistory.filter(item => item.id !== doc.id),
    ]
    : docHistory

  const fileRef = useRef<HTMLInputElement>(null)
  const [listStatus, setListStatus] = useState('')
  const toggleMenu = (next: 'docs' | 'history') => {
    setListStatus('正在读取…')
    setMenu(menu === next ? null : next)
  }
  useEffect(() => {
    if (!menu) return
    let cancelled = false
    const update = menu === 'history' ? setDocHistory : setDocs
    api.listDocs(menu === 'history').then(items => {
      if (!cancelled) { update(items); setListStatus('') }
    }).catch(() => { if (!cancelled) setListStatus('读取失败，请重新打开菜单。') })
    return () => { cancelled = true }
  }, [menu, doc?.id])

  const pickFile = (f: File | undefined) => {
    if (!f) return
    if (!/\.pdf$/i.test(f.name)) { useStore.getState().setToast('请选择 PDF 文件', 'error'); return }
    importFile(f)
    setMenu(null)
  }

  const brand = (
    <>
      <img className="logo" src="/wujie-tab-icon.png" alt="" width="30" height="30" />
      无界问答
    </>
  )

  return (
    <div className="topbar">
      {doc
        ? <button className="brand brand-lockup" onClick={() => closeDoc()} title="返回问答画布">{brand}</button>
        : <span className="brand brand-lockup">{brand}</span>}
      {doc && <span className="topbar-sep" />}
      {doc && <span className="doc-name">{doc.title}</span>}

      <div className="topbar-right">
        <button className="pill-btn" onClick={() => useLibrary.getState().openLibrary()}><Icon name="library" />知识库</button>
        <div className="dropdown" ref={historyRef}>
          <button className="pill-btn" aria-expanded={historyOpen} onClick={() => toggleMenu('history')}><Icon name="chat" />对话<Icon name="down" size={13} /></button>
          {historyOpen && (
            <div className="dropdown-menu conversation-menu">
              <button className="dropdown-item primary" onClick={() => { switchConversation(); setMenu(null) }}><Icon name="plus" size={16} />新建对话</button>
              <div className="dropdown-sep" />
              {!conversations.length && !visibleDocHistory.length && <div className="dropdown-empty">{listStatus || '暂无历史对话'}</div>}
              {conversations.map(item => (
                <div key={item.id} className="dropdown-item row">
                  <button className={`doc-open${!doc && conversationId === item.id ? ' current' : ''}`}
                    title={item.title} onClick={() => { switchConversation(item.id); setMenu(null) }}>
                    <span className="doc-title">{item.title}</span>
                  </button>
                  <button className="doc-del" aria-label={`删除对话：${item.title}`} onClick={() => {
                    if (confirm(`删除对话「${item.title}」及其讲解小窗？`)) deleteConversation(item.id)
                  }}><Icon name="close" size={15} /></button>
                </div>
              ))}
              {visibleDocHistory.length > 0 && (
                <>
                  <div className="dropdown-sep" />
                  <div className="dropdown-empty">文档讲解</div>
                  {visibleDocHistory.map(item => (
                    <button key={item.id} className={`doc-open${doc?.id === item.id ? ' current' : ''}`}
                      title={item.title} onClick={() => {
                        if (doc?.id !== item.id) void openDoc(item.id)
                        setMenu(null)
                      }}>
                      <span className="doc-title">{item.title}</span>
                      <span className="doc-pages">PDF</span>
                    </button>
                  ))}
                </>
              )}
            </div>
          )}
        </div>
        <div className="dropdown" ref={menuRef}>
          <button className="pill-btn" aria-expanded={menuOpen} title="文档" onClick={() => toggleMenu('docs')}><Icon name="folder" />文档<Icon name="down" size={13} /></button>
          {menuOpen && (
            <div className="dropdown-menu">
              <button className="dropdown-item primary" onClick={() => fileRef.current?.click()}>
                <Icon name="upload" size={16} />导入 PDF…
              </button>
              <div className="dropdown-sep" />
              {docs.length === 0 && <div className="dropdown-empty">{listStatus || '暂无文档'}</div>}
              {docs.map(d => (
                <div key={d.id} className="dropdown-item row">
                  <button className={`doc-open${d.id === doc?.id ? ' current' : ''}`}
                    onClick={() => { if (d.id !== doc?.id) void openDoc(d.id); setMenu(null) }}>
                    <span className="doc-title">{d.title}</span>
                    <span className="doc-pages">{d.numPages} 页</span>
                  </button>
                  <button
                    className="doc-del"
                    title="删除文档" aria-label={`删除文档：${d.title}`}
                    onClick={async e => {
                      e.stopPropagation()
                      if (!confirm(`删除文档「${d.title}」及其全部讲解？知识库已收藏的讲解和引用摘录会保留，无法再跳转到原文。`)) return
                      try {
                        await api.deleteDoc(d.id)
                        if (d.id === useStore.getState().doc?.id) closeDoc(false)
                        setDocs(ds => ds.filter(x => x.id !== d.id))
                        setDocHistory(items => items.filter(x => x.id !== d.id))
                      } catch {
                        useStore.getState().setToast('删除文档失败，请重试。', 'error')
                      }
                    }}
                  ><Icon name="close" size={15} /></button>
                </div>
              ))}
            </div>
          )}
        </div>
        <span className="tool-separator" />
        <button className="pill-btn tool" title="模型设置" aria-label="设置" onClick={() => setSettingsOpen(true)}><Icon name="settings" size={20} /></button>
        <button className="pill-btn tool" title="操作帮助" aria-label="帮助" onClick={() => setHelpOpen(true)}><Icon name="help" size={19} /></button>
      </div>

      <input
        id="pdf-upload" ref={fileRef}
        type="file"
        accept="application/pdf,.pdf"
        style={{ display: 'none' }}
        onChange={e => { pickFile(e.target.files?.[0]); e.target.value = '' }}
      />
    </div>
  )
}
