// 「无界问答」讲解智能体：负责组装上下文（论文全文 + 画布记忆 + 祖先讲解链）、
// 构造提示词、解析模型输出末尾的记忆元数据（---MEMO--- JSON）。
//
// 注意本模块只做「上下文装配 + 输出结构化」，不发起任何模型调用；
// 流式转发与 hold-back 由 index.js 通过 createMemoGate() 驱动。

import { answerStyle } from './answer.js';
import { branchMessages } from './context.js';
export const MEMO_MARKER = '---MEMO---';

/* 输入规模上限：客户端可提交任意内容，服务端必须自己封顶，否则 prompt 会被灌爆。 */
const LIMITS = {
  selection: 4000,
  context: 8000,
  question: 2000,
  ancestors: 4,
  ancestorChars: 4500,
  cards: 200,
  cardSummary: 80,
  cardConcepts: 8,
};

function answerPrompt(doc, req, followup = false) {
  const role = followup
    ? '沿当前分支只答新增疑问，指代不明先澄清。'
    : '若有选段，围绕选段讲解。没有明确问题时，先加粗一句核心意思。';
  const ending = followup
    ? '不要输出 ---MEMO--- 标记。'
    : `正文结束后另起一行输出分隔标记和一行 JSON，供系统记录，格式如下：
---MEMO---
{"summary":"不超过30字的讲解标题","concepts":["关键词"],"related":[]}
related 只能填画布记忆中相关的卡片编号，没有就留空。JSON 后不要追加文字。`;
  return ['你是「无界问答」的讲解助手。' + role, answerStyle(req.question, !!doc), ending].join('\n');
}

const str = v => (typeof v === 'string' ? v : v == null ? '' : String(v));
const clip = (v, n) => {
  const s = str(v);
  return s.length > n ? s.slice(0, n) : s;
};

export function docContext(doc, page) {
  if (!Array.isArray(doc?.pages) || !doc.pages.length) return '（论文文本暂缺）';
  const pages = doc.pages;
  if (pages.length <= 200 && pages.reduce((size, page) => size + str(page?.text).length, 0) <= 26000) {
    return pages.map((p, index) => `【第${index + 1}页】\n${str(p?.text)}`).join('\n\n');
  }
  const keep = new Set([0, pages.length - 1]);
  if (Number.isInteger(page) && page >= 1 && page <= pages.length) {
    for (const i of [page - 2, page - 1, page]) if (i >= 0 && i < pages.length) keep.add(i);
  }
  const step = Math.ceil(pages.length / 60);
  const included = new Set(keep);
  for (let i = 0; i < pages.length; i += step) included.add(i);
  return [...included].sort((a, b) => a - b).map(i => {
    const text = str(pages[i]?.text);
    return keep.has(i) ? `【第${i + 1}页】\n${text.slice(0, 9000)}`
      : `【第${i + 1}页·开头】${text.slice(0, 130).replace(/\s+/g, ' ')}…`;
  }).join('\n\n');
}

function memoryIndex(cards) {
  if (!Array.isArray(cards) || !cards.length) return '';
  const rows = cards.slice(0, LIMITS.cards).filter(c => c && typeof c === 'object').map(c => {
    const concepts = Array.isArray(c.concepts) ? c.concepts.slice(0, LIMITS.cardConcepts).map(item => clip(item, 48)) : [];
    return `卡片#${Number(c.id)}｜第${Number(c.depth) || 1}层｜${clip(c.summary, LIMITS.cardSummary)}｜关键词：${concepts.join('、')}`;
  });
  return `【画布上已有的讲解记忆】\n${rows.join('\n')}`;
}

export function buildExplainMessages(doc, req = {}, budget) {
  if (req.context?.version === 1 && process.env.WUJIE_LEGACY_CONTEXT !== '1') {
    return branchMessages(answerPrompt(doc, req), doc, req, budget);
  }
  const selectionText = str(req.selectionText);
  const question = clip(req.question, LIMITS.question).trim();
  if (!selectionText.trim() && !question) throw new Error('缺少选段内容或问题');

  const parts = [];
  if (doc) {
    parts.push(`【论文】《${clip(doc.title, 200)}》`);
    parts.push(`【论文文本】\n${docContext(doc, req.page)}`);
  }

  const ancestors = Array.isArray(req.ancestors) ? req.ancestors.slice(-LIMITS.ancestors) : [];
  if (ancestors.length) {
    parts.push(`【本次选段所在的讲解卡片（从上层到本层）】\n` +
      ancestors.map(a =>
        `卡片#${clip(a?.id, 64)}（其讲解对象：「${clip(a?.sourceText, 80)}」）：\n${clip(a?.content, LIMITS.ancestorChars)}`
      ).join('\n\n'));
  }

  const memory = memoryIndex(req.cards);
  if (memory) parts.push(memory);

  if (selectionText.trim()) parts.push(`【本次要讲解的选段】（出处：${clip(req.sourceDesc, 120) || '论文'}）\n>>> ${clip(selectionText, LIMITS.selection)} <<<`);
  const contextText = clip(req.contextText, LIMITS.context);
  if (contextText) parts.push(`【选段前后文】\n${contextText}`);
  if (question) parts.push(`【用户的问题】${question}`);

  return [
    { role: 'system', content: answerPrompt(doc, req) },
    { role: 'user', content: parts.join('\n\n') },
  ];
}

export function buildFollowupMessages(doc, req = {}, budget) {
  if (req.context?.version === 1 && process.env.WUJIE_LEGACY_CONTEXT !== '1') {
    return branchMessages(answerPrompt(doc, req, true), doc, req, budget);
  }
  const question = clip(req.question, LIMITS.question).trim();
  if (!question) throw new Error('缺少追问内容');

  const parts = [];
  if (doc) {
    parts.push(`【论文】《${clip(doc.title, 200)}》`);
    parts.push(`【论文文本】\n${docContext(doc, null)}`);
  }

  const memory = memoryIndex(req.cards);
  if (memory) parts.push(memory);

  parts.push(`【当前卡片】卡片#${clip(req.cardId, 64)}，其讲解对象：「${clip(req.sourceText, 100)}」`);
  const memo = clip(req.memo, 200).trim();
  if (memo) parts.push(`【当前卡片摘要】${memo}`);
  parts.push(`【当前卡片的讲解内容】\n${clip(req.content, 6000)}`);

  const followups = Array.isArray(req.followups) ? req.followups.slice(-8) : [];
  if (followups.length) {
    parts.push(`【此前的追问记录】\n` + followups
      .map(f => `用户问：${clip(f?.q, 500)}\n你答：${clip(f?.a, 2000)}`)
      .join('\n\n'));
  }

  parts.push(`【用户的新问题】${question}`);
  return [
    { role: 'system', content: answerPrompt(doc, req, true) },
    { role: 'user', content: parts.join('\n\n') },
  ];
}

// 从完整输出中分离讲解正文与记忆元数据
export function parseMemo(text) {
  let body = text;
  let memo = null;
  const i = text.indexOf(MEMO_MARKER);
  if (i >= 0) {
    body = text.slice(0, i);
    let raw = text.slice(i + MEMO_MARKER.length).trim();
    raw = raw.replace(/```json|```/g, '').trim();
    const m = raw.match(/\{[\s\S]*\}/);
    if (m) {
      try {
        const j = JSON.parse(m[0]);
        const summary = typeof j.summary === 'string' ? j.summary.trim().slice(0, 60) : '';
        memo = {
          summary,
          concepts: Array.isArray(j.concepts)
            ? j.concepts.filter(c => typeof c === 'string' && c.trim()).map(c => c.trim()).slice(0, 8)
            : [],
          // 只接受正整数：Number(null) === 0 会让脏数据变成「卡片#0」这种幽灵引用
          related: Array.isArray(j.related)
            ? [...new Set(j.related.filter(id => typeof id === 'number' || (typeof id === 'string' && /^\d+$/.test(id)))
              .map(Number).filter(n => Number.isSafeInteger(n) && n > 0))]
            : [],
        };
        if (!memo.summary) memo = null; // summary 为空视为无效，走正文兜底
      } catch { /* 解析失败走兜底 */ }
    }
  }
  if (!memo) {
    const plain = body.replace(/[#*`>\-\[\]()]/g, '').replace(/\s+/g, ' ').trim();
    memo = { summary: plain.slice(0, 26) || '讲解', concepts: [], related: [] };
  }
  return { body: body.trimEnd(), memo };
}

/* ---------------- 流式 hold-back ---------------- */

/**
 * full 末尾有多长的一部分「可能是 marker 的前缀」，必须扣住不发。
 * 精确到字符级：只有真的构得成 marker 开头时才扣，避免无谓地把正文尾巴压住。
 */
export function holdbackLength(full, marker = MEMO_MARKER) {
  const max = Math.min(marker.length - 1, full.length);
  for (let k = max; k > 0; k--) {
    if (full.endsWith(marker.slice(0, k))) return k;
  }
  return 0;
}

/**
 * 流式转发的守门器：保证 ---MEMO--- 及其后的 JSON 永不外泄，同时不丢正文尾巴。
 *
 * push(chunk) 返回本次可安全下发的文本；finish() 在模型收敛后冲刷残余。
 * 关键点：没有 marker 时 finish 必须把整段尾部发完（旧实现会固定扣住 10 个字符）。
 */
export function createMemoGate(marker = MEMO_MARKER) {
  const chunks = [];
  let tail = '';
  let foundMarker = false;

  return {
    push(chunk) {
      if (!chunk) return '';
      chunks.push(chunk);
      if (foundMarker) return '';
      const part = tail + chunk;
      const position = part.indexOf(marker);
      if (position !== -1) {
        foundMarker = true;
        tail = '';
        return part.slice(0, position);
      }
      const cut = part.length - holdbackLength(part, marker);
      tail = part.slice(cut);
      return part.slice(0, cut);
    },
    finish() {
      const out = tail;
      tail = '';
      return out;
    },
    get full() {
      return chunks.join('');
    },
    get truncated() {
      return !foundMarker;
    },
  };
}

/* ---------------- 演示模式 ---------------- */

function esc(s) {
  return String(s ?? '').replace(/"/g, '”');
}

export function mockExplain(req = {}) {
  if (!req.docId && (req.question || req.sourceCardId)) {
    const text = clip(req.question || req.selectionText, 100).replace(/\s+/g, ' ');
    const memo = { summary: clip(text, 30), concepts: [], related: [] };
    return `**当前为演示模式。** 你刚刚提交了「${text}」。

## 划选继续讲解

你可以划选这段话里的任意词句，再输入具体问题，在画布上打开一个相连的小窗。

配置模型后，回答会直接解释你的问题。打开右上角「设置」，填入模型服务地址、模型名称和 API Key。

---MEMO---
${JSON.stringify(memo)}`;
  }

  const sel = (str(req.selectionText) || '选段').trim().replace(/\s+/g, ' ');
  const head = sel.length > 40 ? sel.slice(0, 40) + '…' : sel;
  return `**一句话：**「${esc(head)}」是${esc(req.sourceDesc || '论文')}中的一段关键表述，下面把它拆开讲清楚。

## 拆解

- **这段话在说什么**（演示模式）：选段围绕「${esc(head.slice(0, 20))}」展开。真实模式下，智能体会结合可定位的论文原文、划线和当前分支的讲解记忆，用通俗的语言解释概念。
- **公式怎么呈现**：若选段含数学内容，讲解会用 LaTeX 排版，例如 $f(x)=\\sum_{i=1}^{n} w_i x_i + b$，独立公式如：

$$\\mathcal{L}_{\\text{simple}} = \\mathbb{E}_{t,\\,x_0,\\,\\epsilon}\\;\\bigl\\| \\epsilon - \\epsilon_\\theta(\\sqrt{\\bar\\alpha_t}\\,x_0 + \\sqrt{1-\\bar\\alpha_t}\\,\\epsilon,\\; t) \\bigr\\|^2$$

${req.question ? `> 你对选段的问题是：「${esc(clip(req.question, 120))}」。\n\n` : ''}## 在论文中的位置

（演示模式）此处会说明该选段在整篇论文论证链条中的作用，以及它与引言、方法、实验部分的关系。

## 联系

（演示模式）若画布上已有相关讲解卡片，这里会指出本讲解与卡片#几 相呼应、是深化还是补充。

> 💡 当前处于**演示模式**（未配置模型 API）。在右上角「设置」中填入任意 OpenAI 兼容服务（智谱 GLM、DeepSeek、OpenAI 等）即可获得真实讲解。

---MEMO---
{"summary":"演示讲解：${esc(head.slice(0, 16))}","concepts":["演示模式"],"related":[]}`;
}

export function mockFollowup(req = {}) {
  return `（演示模式）你问的是：「${esc(req.question)}」。

真实模式下，智能体会结合当前分支的问答和相关原文来回答。你也可以指定想回顾的轮次。

> 在右上角「设置」中配置模型 API 后即可获得真实回答。`;
}
