import test from 'node:test'
import assert from 'node:assert/strict'
import { highlightParts, highlightPattern, indexLibrary, searchLibrary } from '../src/knowledge/search.ts'
import type { KnowledgeMap, KnowledgeNode } from '../src/knowledge/library.ts'

function node(id: string, question: string, extra: Partial<KnowledgeNode> = {}): KnowledgeNode {
  return { id, parentId: null, question, excerpt: '', points: '', content: '', followups: [], ...extra }
}

const maps: KnowledgeMap[] = [
  { id: 'a', title: '算法分析', nodes: [
    node('1', '复杂度', { content: '补充例子还有缓存失效。比较符号为 O(log n)。' }),
    node('2', '怎么做？', { points: '比较两种缓存失效策略', parentId: '1' }),
    node('3', 'LRU', { excerpt: '缓存失效与回源', parentId: '1' }),
  ] },
  { id: 'b', title: '分布式系统', nodes: [
    node('1', '缓存失效如何处理？', {
      excerpt: '同时过期', points: '随机过期时间', content: '请求应当合并，减少回源。',
      followups: [{ q: '失败', a: '泄露内容', failed: true }, { q: 'TTL 的单位呢？', a: '毫秒或秒' }],
      turnNumbers: [1, 6],
    }),
    node('2', '缓存失效', { parentId: '1', content: '缓存失效，缓存失效。', points: '缓存失效。' }),
    node('3', '为什么？', { reviewQuestion: '怎样避免缓存雪崩？', originalQuestion: '有何风险？' }),
  ] },
]
const index = indexLibrary(maps)
const keys = (query: string, scope?: string) => searchLibrary(index, query, scope).map(r => r.mapId + '/' + (r.nodeId ?? ''))

test('同名和同编号跨图隔离，精确问题优先，其次是部分问题、划线、摘要、正文，单节点去重', () => {
  assert.deepEqual(keys('缓存失效'), ['b/2', 'b/1', 'a/3', 'a/2', 'a/1'])
  assert.deepEqual(keys('缓存失效', 'a'), ['a/3', 'a/2', 'a/1'])
  assert.deepEqual(keys('缓存失效', 'b'), ['b/2', 'b/1'])
  assert.deepEqual(keys('分布式系统'), ['b/'])
  assert.deepEqual(keys('算法分析', 'b'), [])
  assert.deepEqual(keys('复杂度'), ['a/1'])
})

test('改写前后、原始问题、无摘要、历史追问均可查找，追问位置与原轮次分开', () => {
  for (const term of ['为什么', '雪崩', '有何风险']) assert.deepEqual(keys(term), ['b/3'])
  for (const term of ['毫秒', 'ttL', 'ＴＴｌ']) {
    const [hit] = searchLibrary(index, term)
    assert.equal(hit.turn, 1)
    assert.match(hit.label, /追问 6/)
    assert.ok(hit.snippet.includes('TTL') || hit.snippet.includes('毫秒'))
  }
  assert.deepEqual(keys('泄露内容'), [])
})

test('关键词在同一节点内取交集，空白和未命中不返回，符号按字面匹配', () => {
  assert.deepEqual(keys('  合并   同时过期  '), ['b/1'])
  assert.deepEqual(keys('毫秒\n回源'), ['b/1'])
  assert.deepEqual(keys('复杂度 LRU'), [])
  assert.deepEqual(keys('O(log n)'), ['a/1'])
  for (const term of [' ', '', '.*', '缓存雪崩 随机过期', '正则[']) assert.deepEqual(keys(term), [])
})

test('长讲解末尾可命中，重建后只返回新节点及编辑后的摘要', () => {
  const nodes = [node('4', '更新后的问题', { content: '长文'.repeat(10000) + '目标字串。' }),
    { ...maps[0].nodes[1], points: '手动修订' }]
  const current = indexLibrary([{ ...maps[0], nodes }])
  assert.match(searchLibrary(current, '目标字串')[0].snippet, /目标字串/)
  assert.equal(searchLibrary(current, '缓存失效').length, 0)
  assert.equal(searchLibrary(current, '手动修订')[0].nodeId, '2')
  assert.equal(searchLibrary(current, '分布式系统').length, 0)
})

test('两千节点逐个核对关键词结果集合和顺序，跨图同号、前缀相似、未命中均可区分', () => {
  const corpus = Array.from({ length: 20 }, (_, i) => ({
    id: 'map' + i, title: '专题' + i, nodes: Array.from({ length: 100 }, (_, j) => {
      const code = String(i * 100 + j).padStart(4, '0')
      return node(String(j), '研究 ' + code, { points: '分析方向 ' + (j % 5), content: '相关研究 ' + String((i * 100 + j + 1) % 2000).padStart(4,'0') })
    }),
  }))
  const data = indexLibrary(corpus)
  for (let i = 0; i < 2000; i++) {
    const hits = searchLibrary(data, '研究 ' + String(i).padStart(4,'0'))
    const expected = [i, (i + 1999) % 2000].map(n => ['map' + Math.floor(n / 100), String(n % 100)])
    assert.deepEqual(hits.map(r => [r.mapId, r.nodeId]), expected)
  }
  assert.equal(searchLibrary(data, '分析方向 2').length, 400)
  assert.equal(searchLibrary(data, '研究 2000').length, 0)
})

test('独立数字、带单位的小数和全角字母在命中与高亮中保持一致', () => {
  const rows = ['118分钟', '0.18分钟', '18分钟', '18.5分钟', '１８分钟']
  const data = indexLibrary([{ id: 'm', title: '时长', nodes: rows.map((q, i) => node(String(i), q)) }])
  for (const term of ['18', '18分钟', '１８分钟']) {
    assert.deepEqual(searchLibrary(data, term).map(r => r.nodeId), ['2', '4'])
    const pattern = highlightPattern(term)
    assert.deepEqual(rows.map(row => highlightParts(row, pattern).length), [1,1,3,1,3])
  }
  assert.deepEqual(highlightParts('ＡＰＩ 延迟？', highlightPattern('api')), ['', 'ＡＰＩ', ' 延迟？'])
  assert.deepEqual(highlightParts('公式 O(log n)', highlightPattern('O(log n)')), ['公式 ', 'O(log', ' ', 'n)', ''])
  assert.deepEqual(highlightParts('c++ [x]', highlightPattern('C++ [x]')), ['', 'c++', ' ', '[x]', ''])
})

test('复习时按原话、改写后的完整问句和追问分别找到同一分支，新增和同名导图无串图', () => {
  const base = { id: 'chat:1', title: '日历', nodes: [
    node('1', '日历有几种？', { content: '阳历和阴历。' }),
    node('2', '起源是什么？', { parentId: '1', excerpt: '阳历', points: '来自天体周期观测。' }),
  ] }
  const second = { id: 'pdf:1', title: '日历', nodes: [
    node('2', '阳历的起源是什么？', { followups: [{ q: '对应哪颗恒星？', a: '太阳。' }] }),
  ] }
  const before = indexLibrary([base])
  const after = indexLibrary([base, second])
  assert.equal(searchLibrary(before, '哪颗恒星').length, 0)
  assert.deepEqual(searchLibrary(after, '日历').filter(r => !r.nodeId).map(r => r.mapId), ['chat:1', 'pdf:1'])
  for (const q of ['阳历 天体周期', '日历的起源是什么', '起源是什么']) {
    const first = searchLibrary(after, q)[0]
    assert.deepEqual([first.mapId, first.nodeId, first.title], ['chat:1','2','日历的起源是什么？'])
  }
  assert.deepEqual(searchLibrary(after, '阳历').map(r => r.label), ['问题', '划线', '讲解'])
  assert.deepEqual(searchLibrary(after, '哪颗恒星').map(r => [r.mapId,r.turn]), [['pdf:1',0]])
})
