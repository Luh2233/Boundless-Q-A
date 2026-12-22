import test from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ReactMarkdown from 'react-markdown'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import { answerFormatting } from '../src/cards/answerFormatting.ts'

function render(source: string, enabled = true) {
  return renderToStaticMarkup(
    createElement(
      ReactMarkdown,
      {
        remarkPlugins: [remarkMath],
        rehypePlugins: enabled ? [answerFormatting, rehypeKatex] : [rehypeKatex],
      },
      source,
    ),
  )
}

test('中文冒号后的正文不影响段首和列表加粗，保留代码和转义的星号', () => {
  const html = render('**主要差异：**剔除周末。\n\n- **混杂因素：**作息。')
  assert.ok(html.includes('<strong>主要差异：</strong>剔除周末。'))
  assert.ok(html.includes('<strong>混杂因素：</strong>作息。'))
  for (const text of ['\\*\\*示例：\\*\\*正文', '`**标签：**正文`', '**标签：** 正文']) {
    assert.equal(render(text), render(text, false))
  }
})

test('独立一行的双美元公式和多行公式使用相同的展示模式', () => {
  const html = render('从\n$$x^2=3x$$\n移项得到\n$$x(x-3)=0$$\n\n$$\nx=0,3\n$$')
  assert.equal(html.match(/class="katex-display"/g)?.length, 3)
  assert.doesNotMatch(html, /katex-error/)
})

test('行内数学、未闭合的流式片段和代码中的美元符号保持原样', () => {
  const html = render('令 $$x=1$$\n$$x=2$$ 是另一种情况。\n$x$\n\n`$$x$$`\n\n```js\n$$x$$\n```')
  assert.doesNotMatch(html, /katex-display/)
  assert.equal(html.match(/class="katex"/g)?.length, 3)
  assert.ok(html.includes('<code>$$x$$</code>'))
  for (const fragment of ['$$x=', '已知\n$$x=', '$$\nx=']) {
    assert.equal(render(fragment), render(fragment, false))
  }
})
