import { useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '../ui/Icon'
import type { KnowledgeMap } from './library'
import { highlightParts, highlightPattern, indexLibrary, searchLibrary, type Destination } from './search'

const pageSize = 30

export function LibrarySearch({ maps, current, locate }: {
  maps: KnowledgeMap[]
  current: string
  locate: (target: Destination) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [local, setLocal] = useState(false)
  const [active, setActive] = useState(0)
  const [limit, setLimit] = useState(pageSize)
  const index = useMemo(() => open ? indexLibrary(maps) : [], [open, maps])
  const results = useMemo(() => searchLibrary(index, query, local ? current : undefined), [index, query, local, current])
  const selected = Math.min(active, results.length - 1, limit - 1)

  function show() {
    setOpen(true)
    dialog.current?.showModal()
    input.current?.select()
  }

  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.key.toLowerCase() !== 'k' || event.isComposing) return
      event.preventDefault()
      show()
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [])

  useEffect(() => {
    dialog.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [selected, query, local, open])

  function choose(target: Destination) {
    dialog.current?.close()
    locate({ mapId: target.mapId, nodeId: target.nodeId, turn: target.turn })
  }

  const pattern = useMemo(() => highlightPattern(query), [query])
  const highlight = (text: string) => highlightParts(text, pattern).map((s, i) => i % 2 ? <mark key={i}>{s}</mark> : s)

  return <>
    <button className="library-find" title="搜索知识库 (Ctrl + K)" aria-label="搜索知识库" aria-keyshortcuts="Control+k Meta+k"
      onClick={show}><Icon name="search" size={18} /><span>搜索</span></button>
    <dialog ref={dialog} className="library-search" aria-label="搜索知识库"
      onClose={() => setOpen(false)} onCancel={event => event.stopPropagation()}
      onClick={event => { if (event.target === event.currentTarget) dialog.current?.close() }}>
      <div className="library-query">
        <Icon name="search" size={20} />
        <input ref={input} aria-label="查找知识点" role="combobox" aria-controls="library-results"
          aria-expanded={open} aria-autocomplete="list" aria-activedescendant={selected >= 0 ? 'library-hit-' + selected : undefined}
          placeholder="搜索问题、划线、摘要或讲解" value={query}
          onChange={event => { setQuery(event.target.value); setActive(0); setLimit(pageSize) }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || selected < 0) return
            if (event.key === 'Enter') choose(results[selected])
            else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              const next = Math.max(0, Math.min(results.length - 1, selected + (event.key === 'ArrowDown' ? 1 : -1)))
              if (next >= limit) setLimit(limit + pageSize)
              setActive(next)
            } else return
            event.preventDefault()
          }} />
        <button aria-label="关闭搜索" onClick={() => dialog.current?.close()}><Icon name="close" /></button>
      </div>
      <div className="library-scope">
        {['全部导图', '当前导图'].map((label, i) => <button key={label} aria-pressed={local === !!i}
          onClick={() => { setLocal(!!i); setActive(0); setLimit(pageSize); input.current?.focus() }}>{label}</button>)}
        <span role="status">{query.trim() ? results.length + ' 条结果' : '本地搜索'}</span>
      </div>
      <div className="library-hits">
        <div id="library-results" role="listbox" aria-label="搜索结果">
          {results.slice(0, limit).map((hit, i) => <button key={JSON.stringify([hit.mapId, hit.nodeId])}
            role="option" id={'library-hit-' + i} aria-selected={selected === i} tabIndex={-1}
            onClick={() => choose(hit)}>
            <small><span>{hit.path}</span><em>{hit.label}</em></small>
            <strong>{highlight(hit.title)}</strong>
            {hit.label !== '导图' && hit.label !== '问题' && <span>{highlight(hit.snippet)}</span>}
          </button>)}
        </div>
        {limit < results.length && <button className="ghost-btn" onClick={() => setLimit(limit + pageSize)}>显示更多</button>}
        {!results.length && <p>{query.trim() ? '没有匹配结果，请试试其他关键词。' : '也可以搜索导图名称和历史追问。多个关键词用空格隔开。'}</p>}
      </div>
    </dialog>
  </>
}
