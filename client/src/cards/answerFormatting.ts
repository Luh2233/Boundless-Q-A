import type { Root, Element } from 'hast'

// Work on parsed nodes so Markdown examples in code stay literal.
export function answerFormatting() {
  return (tree: Root, file: { value: unknown }) => {
    const source = String(file.value)
    if (!source.includes('$$') && !source.includes('：**')) return
    function visit(parent: Root | Element) {
      // CommonMark cannot close **标签：** directly before a Chinese word.
      const first = parent.children[0]
      if (
        first?.type === 'text' &&
        parent.type === 'element' &&
        (parent.tagName === 'p' || parent.tagName === 'li')
      ) {
        const match = /^\*\*([^*\n]+：)\*\*(?=\p{Script=Han})/u.exec(first.value)
        const offset = first.position?.start.offset
        if (match && offset != null && source.startsWith(match[0], offset)) {
          first.value = first.value.slice(match[0].length)
          parent.children.unshift({
            type: 'element',
            tagName: 'strong',
            properties: {},
            children: [{ type: 'text', value: match[1] }],
          })
        }
      }
      for (const node of parent.children) {
        if (node.type !== 'element') continue
        if (node.tagName !== 'code') {
          visit(node)
          continue
        }
        // remark-math treats $$x$$ on its own line as inline math.
        const classes = node.properties.className
        if (!Array.isArray(classes) || !classes.includes('math-inline')) continue
        const start = node.position?.start.offset
        const end = node.position?.end.offset
        if (start == null || end == null || !source.startsWith('$$', start)) continue
        const lineStart = source.lastIndexOf('\n', start - 1) + 1
        if (source.slice(lineStart, start).trim() || !/^[ \t]*(?:[\r\n]|$)/.test(source.slice(end))) continue
        node.properties.className = ['language-math', 'math-display']
      }
    }
    visit(tree)
  }
}
