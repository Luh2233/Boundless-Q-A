// Offline comparison. Both arms share the current system prompt and tokenizer.
// Vary only the history payload / selection algorithm, never the model.
import { assemble } from '../../client/src/context/assemble.ts';
import { buildFollowupMessages } from '../src/agent.js';
import { measure } from '../src/context.js';
import { evaluate } from './evaluate.mjs';

if (process.env.WUJIE_LEGACY_CONTEXT === '1') throw Error('请先取消 WUJIE_LEGACY_CONTEXT 再进行对照。');

function history(length) {
  const filler = '记录正反面朝上的次数，按实验顺序整理表格。重复试验时保持其他条件相同。'.repeat(25);
  const card = {
    id: '1', parentId: null, status: 'done', title: '概率练习', question: '如何记录投币结果？',
    content: '每次记录硬币朝上的一面。', sourceText: '如何记录投币结果？',
    followups: Array.from({ length }, (_, i) => ({
      q: '练习 ' + (i + 1),
      a: ((i === 12 ? '硬币标识为苔绿47。' : '本次练习记录完毕。') + filler).slice(0, 800),
    })),
  };
  const base = {
    cardId: card.id, question: '第 13 轮的硬币标识是什么？',
    content: card.content, sourceText: card.sourceText,
  };
  // The original client sent all completed turns. The compatibility path
  // in buildFollowupMessages reads the last eight when context is absent.
  const legacy = {
    ...base, followups: card.followups,
    cards: [{ id: 1, depth: 1, summary: card.title, concepts: [] }],
  };
  const branch = { ...base, ...assemble({ cards: { 1: card }, marks: {} }, card.id, base.question), cards: [] };
  return [legacy, branch].map((req) => {
    const messages = buildFollowupMessages(null, req);
    return {
      turns: length, strategy: req.context ? 'branch' : 'last8',
      bytes: Buffer.byteLength(JSON.stringify(req)),
      estimatedTokens: measure(messages),
      containsAnswer: messages[1].content.includes('苔绿47'),
    };
  });
}

console.table([100, 1000, 5000].flatMap(history));
for (const mode of ['baseline', 'keyword']) {
  const { counts, failures } = await evaluate(null, mode);
  const { missing, ...answerable } = counts;
  const hits = Object.values(answerable).reduce((sum, n) => sum + n, 0);
  console.log(mode, { ...answerable, hits, missing });
  if (mode === 'keyword') console.log('缺少目标证据的题目', failures.map((item) => item.question));
}
