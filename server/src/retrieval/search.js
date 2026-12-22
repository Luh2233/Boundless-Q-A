import { requested, expand, subqueries, branchHint } from './query.js';
import { semanticRank, rerank } from './semantic.js';
import { terms } from './index.js';
import { sourceFor, verifySelection } from './source.js';

const skip = new Set(
  'what is was the when who how are where for at of and or to did in using does an were a 什么 如何 多少 为什 么是 研究 本文 论文 解释 请问 作者 这个 哪些 这里'.split(
    ' ',
  ),
);
const roles = [
  /abstract|摘要/i,
  /methods?|研究设计|方法/i,
  /results|结果/i,
  /discussion|讨论/i,
  /conclusion|结论/i,
  /limitations|局限/i,
];
const reference = /^references|^related work|^参考文献|^文献综述/i;
const distinct = (a) => [...new Set(a)];
const keys = (s) =>
  distinct(terms(s))
    .filter((t) => !skip.has(t))
    .slice(0, 100);

// Leave all output instructions intact in the prompt, but exclude them from
// retrieval so an English query with a Chinese style request stays English.
export function searchQuery(raw) {
  const text = String(raw || '').trim();
  return (
    text
      .replace(
        /(?:请)?(?:用|使用|以)(?:简体中文|中文|英文|英语|汉语)(?:简短|直接|简要)?(?:回答|作答|解释|回复)[，。,.\s]*/gi,
        '',
      )
      .replace(/(?:限|不超过|控制在)\s*\d+\s*(?:个)?字(?:以[内下])?[^？?]*$/u, '')
      .replace(/(?:please\s+)?(?:answer|respond) in (english|chinese)\b/gi, '')
      .trim() || text
  );
}

export function keyword(index, query, hint = '') {
  const scores = new Map();
  const add = (s, weight) => {
    for (const term of keys(s)) {
      if (!Object.hasOwn(index.postings, term)) continue;
      const hits = index.postings[term];
      const rarity = Math.log(1 + (index.chunks.length - hits.length + 0.5) / (hits.length + 0.5));
      for (const [id, tf] of hits) {
        const length = index.chunks[id].words;
        const score = (rarity * tf * 2.2) / (tf + 1.2 * (0.25 + (0.75 * length) / index.avg));
        scores.set(id, (scores.get(id) || 0) + weight * score);
      }
    }
  };
  add(query, 1);
  add(hint, 0.28);
  return [...scores].sort((a, b) => b[1] - a[1]).map(([id]) => id);
}

function passage(doc, c, marked) {
  const raw = doc.pages[c.page - 1].text;
  let text = raw.slice(c.start, c.end);
  const mark = marked.find((r) => r.page === c.page);
  if (mark && c.start < mark.end && mark.start < c.end) {
    text =
      raw.slice(c.start, Math.max(c.start, mark.start)) +
      '〔原划线〕' +
      raw.slice(Math.min(mark.end, c.end), c.end);
  }
  return { source: sourceFor(doc, c), text };
}

function prepare(doc, index, body) {
  const q = searchQuery(body.question);
  const request = requested(q, doc.pages.length);
  const branch = branchHint(doc, body, q);
  const marked = verifySelection(doc, body);
  const local =
    marked.length &&
    !request.explicit &&
    /^(?:请|帮我|能否)?(?:讲解|解释|翻译|说明|分析|解读)?(?:一下)?(?:这|该|上面)?(?:个|句话|段话|段|句|里|部分|原文|选段|内容|文字)*(?:是什么|什么意思|是什么意思|怎么理解)?[？?。！!\s]*$/u.test(
      q,
    );
  const terms = expand(request.lookup, index);
  const clauses = request.explicit || local || branch.change ? [] : subqueries(request.lookup);
  return { q, request, branch, marked, local, terms, clauses };
}

// Keep the original ranking independent of the branch query. A second view
// supplies candidates, without overriding explicit requests or the question.
export async function searchDocument(doc, index, body, vectors, signal) {
  signal?.throwIfAborted();
  const plan = prepare(doc, index, body);
  const { branch, terms, q, local, request } = plan;
  const query = q || body.selectionText || '';
  const extra = [terms, branch.refer && branch.hint].filter(Boolean).join(' ');
  let semantic = null;
  if (vectors && !local && !branch.ambiguous && query) {
    semantic = await semanticRank(vectors, query).catch(() => null);
    if (semantic && extra && !request.explicit)
      plan.expanded = await semanticRank(vectors, q + ' ' + extra).catch(() => null);
    // Supplement unmatched aspects locally; no generated answer is fed back
    // into the index. Any remaining gaps stay visible in the report.
    if (semantic && plan.clauses.length > 1) {
      plan.supplement = new Map();
      for (const part of plan.clauses) {
        signal?.throwIfAborted();
        if (keyword(index, part).length || keyword(index, expand(part, index)).length) continue;
        const match = await semanticRank(vectors, part).catch(() => null);
        if (match?.ids.length && match.top - match.median > 0.05) plan.supplement.set(part, match.ids[0]);
        else if (match && match.top > 0 && semantic.ids.length) {
          // Keep a weak neighbour for inspection only, never call it a match.
          const anchor = index.chunks[semantic.ids[0]];
          const near = match.reserve.find(
            (id) =>
              id !== semantic.ids[0] &&
              !!anchor.section &&
              index.chunks[id].section === anchor.section &&
              Math.abs(index.chunks[id].page - anchor.page) <= 1,
          );
          if (near != null) (plan.neighbours ??= new Set()).add(near);
        }
      }
    }
  }
  signal?.throwIfAborted();
  let result = retrieve(doc, index, body, semantic, plan);
  const reserve =
    !result.ranked.length &&
    semantic &&
    semantic.top > 0 &&
    semantic.top - semantic.median > 0.025 &&
    /[?？]|如何|什么|哪|谁|多少/.test(query)
      ? semantic.reserve
      : [];
  if (
    process.env.WUJIE_RERANK === 'bge' &&
    process.env.WUJIE_RETRIEVAL !== 'keyword' &&
    !local &&
    !request.explicit &&
    !branch.ambiguous &&
    (result.ranked.length > 1 || reserve.length)
  ) {
    const candidates = reserve.length ? reserve : result.ranked.slice(0, 16);
    const scores = await rerank(
      query,
      candidates.map((id) => {
        const c = index.chunks[id];
        return (c.heading || '') + ' ' + doc.pages[c.page - 1].text.slice(c.start, c.end);
      }),
    );
    if (scores) {
      plan.order = candidates
        .map((id, i) => ({ id, score: scores[i] }))
        .filter((c) => !reserve.length || c.score > 0)
        .sort((a, b) => b.score - a.score)
        .map((c) => c.id);
      result = retrieve(doc, index, body, semantic, plan);
    } else result.info += ' 重排序不可用，已保留原排序。';
  }
  if (vectors && !local && !branch.ambiguous && query && !semantic)
    result.info += ' 本轮语义检索不可用，已使用关键词。';
  return result;
}

export function retrieve(doc, index, body, semantic = null, plan = prepare(doc, index, body)) {
  const { q, request, branch, marked, local, clauses, terms } = plan;
  const { pages, lookup, explicit } = request;
  const { hint, links, ambiguous } = branch;
  const overview = /全文|整篇|整体|概要|概述|概览|summari[sz]e|overview/i.test(q);
  const critique = /可信|可靠吗|局限|推广|外推|凭什么|成立吗|反证|generali[sz]|reliable/i.test(q);
  const direct = keyword(index, lookup);
  const lexical = hint ? keyword(index, lookup, hint) : direct;
  const translated = terms ? keyword(index, terms) : [];
  const scores = new Map();
  const rank = (ids, w) =>
    ids.slice(0, 24).forEach((id, r) => scores.set(id, (scores.get(id) || 0) + w / (12 + r)));
  const bare =
    !hint &&
    !lexical.length &&
    !overview &&
    !critique &&
    !explicit &&
    keys(lookup).length <= 8 &&
    !/[?？]|如何|为什么|什么|哪些|\b(why|how|who|what|when)\b/i.test(lookup);
  const supported = !bare || (semantic?.top > 0.055 && semantic.top - semantic.median > 0.05);
  if (semantic?.only) rank(supported ? semantic.ids : [], 1);
  else {
    rank(lexical, /[0-9κ]/.test(lookup) ? 2 : direct.length ? 1 : 0.35);
    if (semantic && supported) rank(semantic.ids, 1);
    if (plan.expanded && supported) rank(plan.expanded.ids, 0.28);
    rank(translated, 0.65);
  }
  const chunks = index.chunks;
  const ranked =
    plan.order ||
    [...scores]
      .map(([id, score]) => {
        if (reference.test(chunks[id].section) && !/文献|literature/i.test(q)) score *= 0.22;
        return { id, score };
      })
      .sort((a, b) => b.score - a.score)
      .map((r) => r.id);
  const chosen = new Set(),
    required = new Set(),
    notices = [],
    details = [];
  const takenOnPage = new Map();
  function take(id, must = false) {
    const c = chunks[id];
    if (!c || (!must && chosen.size >= 8)) return;
    const existing = takenOnPage.get(c.page) || [];
    const overlap = existing.find(
      (k) => Math.abs(chunks[k].offset - c.offset) < 0.5 * Math.min(chunks[k].length, c.length),
    );
    if (overlap != null) {
      if (must) required.add(overlap);
      return;
    }
    chosen.add(id);
    if (must) required.add(id);
    existing.push(id);
    takenOnPage.set(c.page, existing);
  }
  if (body.context?.pages?.length && !marked.length) notices.push('原划线无法唯一定位，请重新划选。');
  if (ambiguous) notices.push('前文有多个可能的对象，请先澄清用户指的是哪一项，不自行选择。');
  if (branch.label) details.push('检索参考了' + branch.label);
  if (plan.order) details.push('本地 BGE 重排序');
  if (!local && translated.length) details.push('中英文术语补查');
  if (request.missing.length) notices.push('第' + request.missing.join('、') + '页超出文档页数。');
  if (explicit) {
    const byPage = new Map(pages.map((p) => [p, []]));
    for (let i = 0; i < chunks.length; i++) byPage.get(chunks[i].page)?.push(i);
    const empty = [],
      partial = [];
    for (const [page, ids] of byPage) {
      if (!ids.length) {
        empty.push(page);
        continue;
      }
      const best =
        lexical.find((id) => chunks[id].page === page) ?? ranked.find((id) => chunks[id].page === page);
      if (best == null || /全文|逐段|逐页|完整|整页|翻译/.test(q)) {
        for (const id of ids) take(id, true);
      } else {
        take(best, true);
        if (ids.length > 1) partial.push(page);
      }
    }
    if (empty.length) notices.push('第' + empty.join('、') + '页没有可读取的文本。');
    if (partial.length) notices.push('第' + partial.join('、') + '页按相关片段读取，不保证覆盖整页。');
    const found = pages.filter((p) => takenOnPage.has(p));
    if (found.length) details.push('已覆盖指定页 ' + found.join('、'));
  }
  for (const mark of [marked[0], marked.at(-1)].filter(Boolean))
    take(
      chunks.findIndex((c) => c.page === mark.page && c.start <= mark.start && c.end > mark.start),
      true,
    );

  if (!local && !ambiguous && (!explicit || pages.some((p) => takenOnPage.has(p)))) {
    if (overview && !explicit) {
      for (const role of roles)
        take(
          chunks.findIndex((c) => role.test(c.section)),
          true,
        );
      notices.push('概览仅覆盖下列代表段，未逐页核验。');
    }
    // A page may name the claim under review. Allow external evidence for
    // critique unless the reader explicitly confined the answer to those pages.
    if (critique && (!explicit || !/只|仅|限于|限定|\bonly\b/i.test(q)))
      for (const id of keyword(index, 'sampling recruitment 样本来源 抽样方式 外推 局限性 limitations').slice(
        0,
        4,
      ))
        take(id, true);
    if (!semantic?.only && clauses.length > 1) {
      const uncovered = [];
      for (const part of clauses) {
        const id =
          keyword(index, part)[0] ?? keyword(index, expand(part, index))[0] ?? plan.supplement?.get(part);
        if (id != null) take(id, true);
        else uncovered.push(part);
      }
      details.push('分项检索 ' + clauses.length + ' 项');
      if (uncovered.length)
        notices.push('未单独匹配到「' + uncovered.join('」「') + '」，请核对其他候选，缺少依据时说明。');
    }
    // Historical references are hints only. Required coverage always wins.
    if (!explicit && !semantic?.only) {
      if (translated.length) take(translated[0]);
      if (links.length) {
        const link = links[0];
        take(
          chunks.findIndex(
            (c) => c.page === link.page && c.offset <= link.offset && link.offset < c.offset + c.length,
          ),
        );
      }
      for (const id of plan.neighbours || []) take(id);
    }
    for (const id of ranked) {
      if (explicit && !pages.includes(chunks[id].page)) continue;
      take(id);
    }
  }
  // Carry a sentence across a physical break, not across unrelated columns.
  for (const id of [...chosen]) {
    const c = chunks[id],
      next = chunks[id + 1];
    if (
      next?.page === c.page + 1 &&
      !doc.pages[c.page - 1].columns &&
      !doc.pages[next.page - 1].columns &&
      /[a-z,，、：-]$/.test(doc.pages[c.page - 1].text.trim()) &&
      /^[a-z\p{Script=Han}]/u.test(doc.pages[next.page - 1].text.trim())
    )
      take(id + 1, required.has(id));
  }
  if (!chosen.size && !ambiguous) notices.push('未找到能核实问题的论文证据，请说明材料不足，不要猜测。');
  if ([...chosen].some((id) => doc.pages[chunks[id].page - 1].columns))
    notices.push('部分页面可能分栏，勿将相邻栏拼作一句；请核对原页。');
  const entries = [...chosen]
    .sort((a, b) => Number(required.has(b)) - Number(required.has(a)))
    .map((id) => {
      const c = chunks[id],
        mark = marked.find((m) => m.page === c.page);
      if (!local || !mark) return { ...passage(doc, c, marked), required: required.has(id) };
      const raw = doc.pages[c.page - 1].text;
      const start = Math.max(0, mark.start - 420),
        end = Math.min(raw.length, mark.end + 420);
      const text = raw.slice(start, mark.start) + '〔原划线〕' + raw.slice(mark.end, end);
      return { source: sourceFor(doc, mark), text };
    });
  return {
    mode: local ? 'local' : semantic ? (semantic.only ? 'semantic' : 'hybrid') : 'keyword',
    entries,
    notice: notices.join(''),
    info: details.join(' · '),
    ranked,
    markedPages: marked.map((m) => m.page),
  };
}
