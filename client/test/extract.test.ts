import test from 'node:test'
import assert from 'node:assert/strict'
import { extractPage } from '../src/pdf/extract.ts'

test('双栏同一基线宽间隔保留断行，按原文字层排列，标注偏移不变', () => {
  const run = (str: string, x: number, y: number) => ({
    str,
    width: 33,
    hasEOL: false,
    transform: [12, 0, 0, 12, x, y],
  })
  const page = extractPage([
    run('左侧甲', 50, 700),
    run('右侧甲', 350, 700),
    run('左侧乙', 50, 682),
    run('右侧乙', 350, 682),
  ])
  assert.equal(page.columns, true)
  assert.equal(page.text.replace(/\s/g, ''), '左侧甲右侧甲左侧乙右侧乙')
  assert.match(page.text, /左侧甲 \n\n右侧甲/)
})
