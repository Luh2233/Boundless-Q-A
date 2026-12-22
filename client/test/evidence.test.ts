import test from 'node:test'
import assert from 'node:assert/strict'
import { evidenceWarning } from '../src/cards/checkEvidence.ts'

test('引用核对仅提示可能的冲突，保留千位符、负数、小数和跨语言单位', () => {
  assert.match(evidenceWarning('随访时间为 12 个月', ['The study lasted 12 days.']), /单位/)
  assert.match(evidenceWarning('系数为 −0.42', ['Coefficient = 0.42.']), /数字/)
  assert.equal(evidenceWarning('共 1,764 人', ['1764 participants']), '')
  assert.equal(evidenceWarning('减少 12.5 分钟', ['12.5 minutes shorter']), '')
  assert.equal(evidenceWarning('降低 12％', ['12 percent']), '')
  assert.equal(evidenceWarning('相关系数为 0.25', []), '')
  assert.equal(evidenceWarning('观察 20 天', ['The sample has 20 observations.', 'It lasted 20 days.']), '')
})

test('识别方向相反的表述，不因多条引文或缺少可比关系而贴标签', () => {
  assert.match(evidenceWarning('有显著差异', ['There was no significant difference.']), /否定/)
  assert.match(evidenceWarning('可直接外推到全国', ['不能直接外推到全国。']), /否定/)
  assert.equal(evidenceWarning('无显著差异', ['No significant difference.']), '')
  assert.equal(evidenceWarning('无差异', ['结果不同。', '有差异']), '')
  assert.equal(evidenceWarning('有差异', ['未回答人数的具体统计。']), '')
})

test('一处相符的引用足够，数量不一致才提示核对', () => {
  for (let n = 1; n < 200; n++) {
    const claim = '采样频率为 ' + n + ' 赫兹'
    const other = n + 1 + ' Hz'
    assert.match(evidenceWarning(claim, [other]), /数字/)
    assert.equal(evidenceWarning(claim, [other, n + ' Hz']), '')
  }
})
