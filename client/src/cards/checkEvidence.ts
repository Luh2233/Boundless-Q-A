// A preview is usually only the beginning of a passage. Flag possible
// mismatches, never certify that a sentence is supported by the document.
const units: Record<string, string> = {
  '%': '%',
  percent: '%',
  分钟: 'min',
  min: 'min',
  minutes: 'min',
  minute: 'min',
  小时: 'h',
  h: 'h',
  hr: 'h',
  hours: 'h',
  hour: 'h',
  秒: 's',
  s: 's',
  seconds: 's',
  天: 'day',
  days: 'day',
  day: 'day',
  个月: 'month',
  months: 'month',
  month: 'month',
  年: 'year',
  years: 'year',
  year: 'year',
  人: 'person',
  participants: 'person',
  次: 'count',
  observations: 'count',
  赫兹: 'hz',
  hz: 'hz',
  mg: 'mg',
  kg: 'kg',
  g: 'g',
}

function quantities(s: string) {
  const normalized = s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/(?<=\d),(?=\d{3}\b)/g, '')
  return [
    ...normalized.matchAll(
      /(?<![\da-z.])([−-]?\d+(?:\.\d+)?)\s*(%|分钟|小时|秒|天|个月|年|人|次|赫兹|[a-z]+\b)?/g,
    ),
  ].map(([, value, unit]) => ({
    value: Number(value.replace('−', '-')),
    unit: Object.hasOwn(units, unit) ? units[unit] : undefined,
  }))
}

const predicates = [
  /(?:有|无|存在|观察到|发现)(?:显著)?(?:差异|关联|相关性)|\b(?:association|difference|correlation)s?\b/i,
  /(?:能|可以|支持|可)(?:直接)?(?:外推|推广)|\bgenerali[sz]\w*/i,
  /(?:达到|具有|有)?统计学意义|\bsignificant\b/i,
]
const negative =
  /未发现|没有|未观察到|无显著|无差异|无关联|不存在|不能|不支持|不可|不具|未达到|并无|\b(?:no|not|never|cannot|without)\b/i

export function evidenceWarning(claim: string, snippets: string[]): string {
  if (!claim || !snippets.length) return ''
  const text = snippets.join(' ')
  const facts = quantities(text)
  const values = quantities(claim)
  if (
    values.length === 1 &&
    facts.length === 1 &&
    !values[0].unit &&
    !facts[0].unit &&
    values[0].value !== facts[0].value &&
    /系数|比值|样本量|人数|ratio|coefficient|sample size/i.test(claim)
  )
    return '数字可能与摘录不符，请核对原文。'
  for (const q of values) {
    if (!q.unit || !facts.length) continue
    if (facts.some((f) => f.value === q.value && (!f.unit || f.unit === q.unit))) continue
    if (facts.some((f) => f.unit && f.unit !== q.unit && f.value === q.value))
      return '回答与引用摘录中的单位可能不同，请核对原文。'
    if (facts.some((f) => f.unit === q.unit)) return '数字可能与摘录不符，请核对原文。'
  }
  if (
    snippets.length === 1 &&
    predicates.some((p) => p.test(claim) && p.test(text)) &&
    negative.test(claim) !== negative.test(text)
  )
    return '回答与引用摘录的肯定或否定表述可能不同，请核对原文。'
  return ''
}
