import { memo } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import type { Root, Element, ElementContent } from 'hast'
import type { ContextReport } from '../types'
import { locateCitation } from '../pdf/citation'

// Only ordinary text in the parsed answer can create a citation. Code, links,
// math and arbitrary model-supplied URLs never become application actions.
function citationPlugin() {
  function visit(parent: Element | Root) {
    const out: ElementContent[] = []
    for (const node of parent.children) {
      if (node.type === 'doctype') continue
      if (
        node.type === 'element' &&
        !['code', 'pre', 'a', 'math', 'svg'].includes(node.tagName) &&
        !String(node.properties.className).includes('katex')
      )
        visit(node)
      if (node.type !== 'text') {
        out.push(node)
        continue
      }
      let pos = 0
      for (const match of node.value.matchAll(/\[(E\d{1,8})\]/g)) {
        out.push({ type: 'text', value: node.value.slice(pos, match.index) })
        out.push({ type: 'element', tagName: 'button', properties: { value: match[1] }, children: [] })
        pos = match.index + match[0].length
      }
      out.push({ type: 'text', value: node.value.slice(pos) })
    }
    parent.children = out
  }
  return visit
}

export const Markdown = memo(function Markdown({
  source,
  report,
  unavailable,
}: {
  source: string
  report?: ContextReport
  unavailable?: boolean
}) {
  return (
    <div className="md">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={report?.mode ? [rehypeKatex, citationPlugin] : [rehypeKatex]}
        components={{
          button: ({ value }) => {
            const ref = report?.sources?.find((s) => s.id === value)
            if (!ref) return null
            return (
              <button
                type="button"
                className="paper-cite"
                disabled={unavailable}
                title={(unavailable ? '原文已删除 · ' : '') + ref.snippet}
                onClick={() => void locateCitation(ref)}
              >
                第 {ref.page} 页
              </button>
            )
          },
          a: (props) => <a {...props} target="_blank" rel="noreferrer" />,
        }}
      >
        {source}
      </ReactMarkdown>
    </div>
  )
})
