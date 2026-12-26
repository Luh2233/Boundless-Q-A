import test from 'node:test'
import assert from 'node:assert/strict'
import { changeKind, memory } from '../src/context/memory.ts'
import { reviewMaterial } from '../src/knowledge/review.ts'
import type { KnowledgeNode } from '../src/knowledge/library.ts'
import type { Step } from '../src/context/path.ts'

const createNode = (id: string, parentId: string | null = null): KnowledgeNode =>
  ({ id, parentId, question: '试验对象有哪些？', content: '讲解', excerpt: '', followups: [], points: '' })
const prepare = (node: KnowledgeNode, ...others: KnowledgeNode[]) =>
  reviewMaterial({ id: 'test', title: '主题', nodes: [node, ...others] }, node, node.question)

test('更正和假设无论位于哪轮都可见，旧条件只在确认更正后被取代', () => {
  for (const [q, kind] of [['样本量改为 50 会怎样？', 'hypothesis'], ['更正，样本量改为 50', 'correction'],
    ['如果样本量改为 50 呢？', 'hypothesis'], ['样本量改为 50 吗？', 'hypothesis']]) {
    assert.equal(changeKind(q), kind)
    const turns = ['样本量为 100', q].map((q,n) => ({ id:'1', n, q, a:'讲解' }))
    const step = { turns, selected: [] } as unknown as Step
    assert.equal(memory([step]).superseded.has(turns[0]), kind === 'correction')
    for (let i = 0; i < 30; i++) {
      const node = createNode('1')
      node.followups = Array.from({ length: 30 }, (_, j) => i === j ? { q, a: '关键内容' } : { q: '换个排版', a: '好的' })
      const out = prepare(node)
      assert.ok(out.followups.some(t => t.n === i + 1 && t.kind === kind && t.a === '关键内容'))
      assert.ok(out.followups.length < 15)
      assert.equal(node.followups.length, 30)
    }
  }
})

test('删掉画布后沿保存的分叉读取，跳过失败、事后更正、兄弟和子级回答', () => {
  const parent = createNode('1')
  parent.turnNumbers = [1, 3, 4, 5]
  parent.followups = ['说明', '划线来源', '分叉时未完成', '之后改动'].map(a => ({ q: '更正条件', a }))
  const node = createNode('2', '1')
  node.excerpt = '来源'
  node.origin = { kind:'card', owner:'1', start:3, end:3, cutoff:4, excluded:[4], context:{before:'划线',after:'。'} }
  const others = [createNode('3','1'), createNode('4','2')]
  for (const item of others) item.content = '无关内容'
  const payload = prepare(node, JSON.parse(JSON.stringify(parent)), ...others)
  assert.deepEqual(payload.background.source.map(t => t.n), [1,3])
  assert.equal(payload.background.context?.before, '划线')
  assert.doesNotMatch(JSON.stringify(payload), /分叉时未完成|之后改动|无关内容/)
  delete parent.turnNumbers
  assert.deepEqual(prepare(node, parent).background.source, [])
  delete node.origin.cutoff
  assert.deepEqual(prepare(node, parent).background.source, [])
})

test('超长原文、追问和上级材料保留中间关键句及尾部条件，划线来自原文而非子回答', () => {
  const node = createNode('1')
  const filler = Array.from({ length: 300 }, (_, i) => '这是无关的记录和描述，省略后不影响内容。'.repeat(2) + i + '。').join('')
  node.content = filler + '试验对象包括社区人员。' + filler + '最后补充。'
  node.followups = Array.from({ length: 20 }, (_, i) => ({ q:'其他问题', a: i === 2 ? filler + '关键划线。' + filler + '必要条件是签名。' : '好的' }))
  const child = createNode('2','1')
  child.excerpt = '关键划线'
  child.origin = { kind:'card', owner:'1' }
  const out = prepare(node, child)
  assert.match(out.content, /试验对象包括社区人员/)
  assert.match(out.content, /最后补充/)
  assert.match(out.followups.find(t => t.n === 3)!.a, /关键划线[\s\S]+必要条件是签名/)
  assert.ok(out.content.length < node.content.length)
  assert.match(prepare(child, node).background.first, /最后补充/)
})
