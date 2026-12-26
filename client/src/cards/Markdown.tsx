import { memo, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import type { Root, Element, ElementContent } from 'hast'
import type { ContextReport, Source } from '../types'
import { Citation } from './Citation'
import { evidenceWarning } from './checkEvidence'
import { answerFormatting } from './answerFormatting'

// Only ordinary text in the parsed answer can create a citation. Code, links,
// math and arbitrary model-supplied URLs never become application actions.
function citationPlugin() {
  function visit(parent: Element | Root) {
    const out: ElementContent[] = []
    let preceding = ''
    for (const node of parent.children) {
      if (node.type === 'doctype') continue
      if (
        node.type === 'element' &&
        !['code', 'pre', 'a', 'math', 'svg'].includes(node.tagName) &&
        !String(node.properties.className).includes('katex')
      )
        visit(node)
      if (node.type !== 'text') {
        if (node.type === 'element' && ['strong', 'em', 'del'].includes(node.tagName))
          preceding += node.children.map((child) => (child.type === 'text' ? child.value : '')).join('')
        else preceding = ''
        out.push(node)
        continue
      }
      let pos = 0
      for (const match of node.value.matchAll(/(?:\[E\d{1,8}\][ \t]*)+/g)) {
        const fragment = node.value.slice(pos, match.index)
        out.push({ type: 'text', value: fragment })
        const claim =
          (preceding + fragment)
            .trim()
            .replace(/[。！？.!?]+$/, '')
            .split(/[。！？!?；;\n]|\.\s+/)
            .at(-1) || ''
        const refs = match[0].match(/E\d+/g) || []
        for (const value of refs)
          out.push({
            type: 'element',
            tagName: 'button',
            properties: { value, 'data-claim': claim, 'data-refs': refs.join(' ') },
            children: [],
          })
        preceding = ''
        pos = match.index! + match[0].trimEnd().length
      }
      preceding += node.value.slice(pos)
      out.push({ type: 'text', value: node.value.slice(pos) })
    }
    parent.children = out
  }
  return visit
}

function CodeBlock({ children }: { children?: ReactNode }) {
  const ref = useRef<HTMLPreElement>(null)
  const [label, setLabel] = useState('复制代码')
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(ref.current?.textContent || '')
      setLabel('已复制')
    } catch {
      setLabel('请手动复制')
    }
  }
  useLayoutEffect(() => {
    if (label === '复制代码') return
    const timer = window.setTimeout(() => setLabel('复制代码'), 1800)
    return () => window.clearTimeout(timer)
  }, [label])
  return (
    <div className="answer-code">
      <button type="button" onClick={copy}>
        {label}
      </button>
      <pre ref={ref}>{children}</pre>
    </div>
  )
}

function AnswerTable({ children }: { children?: ReactNode }) {
  return (
    <div className="answer-table" role="region" aria-label="表格">
      <table>{children}</table>
    </div>
  )
}

function showOverflow(node: HTMLElement) {
  const remaining = node.scrollWidth - node.clientWidth
  if (remaining > 1) node.tabIndex = 0
  else node.removeAttribute('tabindex')
  node.toggleAttribute('data-more-left', node.scrollLeft > 1)
  node.toggleAttribute('data-more-right', remaining - node.scrollLeft > 1)
}

export const Markdown = memo(function Markdown({
  source,
  report,
  unavailable,
}: {
  source: string
  report?: ContextReport
  unavailable?: (source: Source) => string | undefined
}) {
  const root = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const nodes = root.current?.querySelectorAll<HTMLElement>('.answer-table,pre,.katex-display') ?? []
    if (!nodes.length) return
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) showOverflow(entry.target as HTMLElement)
    })
    nodes.forEach((node) => observer.observe(node))
    return () => observer.disconnect()
  }, [source])
  const components = useMemo<Components>(
    () => ({
      pre: CodeBlock,
      table: AnswerTable,
      button: ({ value, node }) => {
        const ref = report?.sources?.find((s) => s.id === value)
        if (!ref) return null
        const refs = String(node?.properties['data-refs'] || value).split(' ')
        const snippets = report?.sources.filter((s) => refs.includes(s.id)).map((s) => s.snippet) || []
        const warning = evidenceWarning(String(node?.properties['data-claim'] || ''), snippets)
        return <Citation source={ref} warning={warning} unavailable={unavailable?.(ref)} />
      },
      a: ({ children, href, title }) => (
        <a href={href} title={title} target="_blank" rel="noreferrer">
          {children}
        </a>
      ),
    }),
    [report, unavailable],
  )
  return (
    <div
      className="md"
      ref={root}
      onScrollCapture={(e) => {
        if (e.target instanceof HTMLElement && e.target.matches('.answer-table,pre,.katex-display'))
          showOverflow(e.target)
      }}
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={report?.mode ? [answerFormatting, rehypeKatex, citationPlugin] : [answerFormatting, rehypeKatex]}
        components={components}
      >
        {source}
      </ReactMarkdown>
    </div>
  )
})
