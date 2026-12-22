import { versionOf } from './index.js';

// Explicit requests are obligations. Expand only real pages, even for huge ranges.
const pageLists =
  /第\s*(\d+(?:\s*(?:[,，、和及至到~～–—-]|与)\s*第?\s*\d+)*)\s*页|\bpages?\s+(\d+(?:\s*(?:,|and\b|to\b|[–—-])\s*\d+)*)/giu;
export function requested(text, count) {
  const pages = new Set(),
    missing = new Set();
  text = text.replace(/第\s*(\d+)\s*页\s*([至到~～–—-])\s*第?\s*(\d+)\s*页/g, '第$1$2$3页');
  const lookup = text.replace(pageLists, (_, zh, en) => {
    let last;
    for (const m of (zh || en).matchAll(/(\D*)(\d+)/g)) {
      const n = Number(m[2]);
      if (last != null && /至|到|to|[~～–—-]/i.test(m[1])) {
        const lo = Math.min(last, n),
          hi = Math.max(last, n);
        for (let p = Math.max(1, lo); p <= Math.min(hi, count); p++) pages.add(p);
        if (hi > count) missing.add(Math.max(count + 1, lo) + '–' + hi);
      } else if (n < 1 || n > count) missing.add(m[2]);
      else pages.add(n);
      last = n;
    }
    return ' ';
  });
  return {
    pages: [...pages],
    missing: [...missing],
    lookup: lookup.trim(),
    explicit: !!(pages.size || missing.size),
  };
}

// Local academic terminology supplements the original query. Never send
// these expansions to the generator as facts or use them as quoted text.
const vocabulary = [
  [/资助|经费|基金|出资/, 'funding funded grant support'],
  [/随访|再次联系|再联系|再找|复访|回访|追踪间隔/, 'follow-up interval reassessment'],
  [/监护人|家长|父母|知情同意|授权书/, 'parental consent permission'],
  [/脱敏|去标识|匿名|数据副本|数据共享|获取数据|申请.*(?:数据|资料)/, 'anonymized data availability request'],
  [/置信区间/, 'confidence interval'],
  [/流失|退出|失访/, 'attrition dropout'],
  [/排除|剔除/, 'exclusion excluded'],
  [/样本|抽样/, 'sampling sample'],
  [/对照组|对照实验/, 'control group'],
  [/偏差|偏倚/, 'bias'],
  [/局限|推广|外推/, 'limitations generalizability'],
  [/显著性|显著差异/, 'statistical significance'],
  [/结局|结果指标/, 'outcome measure'],
  [/\b(?:funding|funded|sponsor|paid for)\b/i, '资助 经费 基金 funding funded'],
  [/\b(?:missing|absent) (?:data|values|observations)\b/i, '缺失值 missing observations imputation'],
  [/\bsampl(?:e|ing)\b/i, '样本 抽样'],
  [/\blimitations?\b/i, '局限性 限制'],
  [/\bconfidence interval\b/i, '置信区间'],
];

export function expand(query, index) {
  const variants = vocabulary.filter(([pattern]) => pattern.test(query)).map(([, value]) => value);
  const normalized = query.toLowerCase();
  for (const [zh, en] of index.aliases || []) {
    if (normalized.includes(zh)) variants.push(en);
    if (normalized.includes(en.toLowerCase())) variants.push(zh);
  }
  return [...new Set(variants)].join(' ');
}

export function branchHint(doc, body, q) {
  const ctx = body.context || {};
  const items = Array.isArray(ctx.items) ? ctx.items : [];
  const previous = Array.isArray(body.followups) ? body.followups.at(-1) : null;
  const change =
    /换(?:个|一?个)?(?:话题|问题)|另一个问题|先不谈|无关问题|\b(?:new topic|unrelated|switch topics)\b/i.test(
      q,
    );
  // Short subjectless predicates often contain no pronoun or document keyword.
  const elliptical =
    /^(?:是|怎么|如何|用|测|算|做|选|从|有|需要|相差|持续|多久|谁).{0,3}(?:的|了|是|要)?(?:什么|多少|哪[个位种里]|多久|吗|的)?[？?]$/u.test(
      q,
    );
  const refer =
    !change &&
    (elliptical ||
      /刚才|上[一次面]|前面|这[个些种项里]|沿用|那|前者|后者|它|他们|为何|为什么|多少呢|呢[？?]?$|\b(it|they|them|that|these|previous|former|latter|those|its)\b/i.test(
        q,
      ));
  const origin = items.find((i) => i?.kind === 'source');
  const turn =
    items.find((i) => i?.kind === 'named') || previous || items.find((i) => i?.kind === 'current') || origin;
  const ambiguous =
    refer &&
    /^(?:那|这个|它|该值|这个值|这个数字|它的值|这个指标|it|that)(?:是|的)?(?:多少|什么|呢|是多少|怎么样|是多少呢)?[？?。]*$/i.test(
      q,
    ) &&
    /和|与|、|以及|\band\b/i.test(turn?.q || '') &&
    !body.selectionText;
  const clue = ctx.clue;
  const n = turn === previous && Array.isArray(ctx.recent) ? ctx.recent.at(-1) : turn?.n;
  const id = turn === previous ? body.cardId : turn?.id;
  const links =
    refer &&
    !ambiguous &&
    id &&
    Number.isSafeInteger(n) &&
    clue?.n === n &&
    clue?.id === id &&
    Array.isArray(clue?.refs)
      ? clue.refs.filter(
          (s) =>
            s?.docId === doc.id &&
            s.version === versionOf(doc) &&
            Number.isSafeInteger(s.page) &&
            s.page > 0 &&
            s.page <= doc.pages.length &&
            Number.isSafeInteger(s.offset) &&
            s.offset >= 0,
        )
      : [];
  const hint =
    change || ambiguous
      ? ''
      : [
          ...new Set(
            [body.selectionText, ctx.quote, origin?.q, refer && turn?.q, refer && origin?.excerpt]
              .filter((v) => typeof v === 'string' && v)
              .map((s) => s.slice(0, 160)),
          ),
        ].join(' ');
  const label =
    refer && hint && Number.isSafeInteger(n)
      ? (turn === origin ? '父卡片' : '卡片') +
        (turn === previous ? body.cardId || '' : turn?.id || '') +
        (n ? '第' + n + '次追问' : '首答')
      : '';
  return { hint, links, label, ambiguous, refer, change };
}

export function subqueries(lookup) {
  // Separate explicit comparison dimensions. Don't split words like 共和国 or 参与.
  return [
    ...new Set(
      lookup
        .split(/以及|同时|(?<!共)和(?!平)|(?<!参)与|[、，？；;]|\band\b/i)
        .map((s) => s.trim())
        .filter(
          (s) => s.length >= 2 && !/^(?:是什么|为什么|怎么样|有哪些|是多少|如何|请问|请对比|比较)$/.test(s),
        ),
    ),
  ];
}
