// Keep layout guidance in the same request as the answer. A follow-up can
// change format without carrying the previous card's template forward.
export function answerStyle(question, paper) {
  const q = String(question || '').trim();
  const brief =
    /一句话|只.{0,2}(?:给|答|说|要).{0,3}(?:结论|结果|答案)|简答|one sentence/i.test(q) &&
    !/不要.{0,4}一句话|不止一句话|不[用必]简答/.test(q);
  const detailed = /详细|展开|讲透|一步步|别跳步|从头|in detail|step.by.step/i.test(q);
  const depth =
    brief && !detailed
      ? '按要求直接给简短答案，省去标题与例子，保留影响结论的条件。'
      : detailed
        ? '按用户要求展开，补足必要前提和中间步骤，别重复已讲清的部分。'
        : '结合前文和选段，单项事实一两句答完，隐含条件、多步推理或证据冲突分开讲清。';
  const form = brief && !detailed ? '' : formatHint(q);
  return [
    '直接回答用户的问题，默认中文 Markdown，用户指定的格式、篇幅和语言优先。',
    depth,
    form,
    '公式用 $...$ 或独立行 $$...$$，代码块标语言。',
    paper && '区分原文事实、推断与补充解释。先答结论再讲依据和局限，保留单位、否定和样本范围，勿把相关当因果。',
  ]
    .filter(Boolean)
    .join('\n');
}

function formatHint(q) {
  if (/这一步|这步|这[个条]等式|怎么得到|怎么来的|为何成立|为什么成立|凭什么|why does .*hold/i.test(q))
    return '先定位所问的那一步，说明它成立所需的前提和用到的规则，补出省略的中间步骤。前提不成立就指出问题。';
  if (/推导|证明|怎么算|求解|计算过程|解题|derive|prove|step.by.step/i.test(q))
    return '先交代已知条件和符号，再分步推导。每步说明依据，最后核对结果的单位或适用条件。';
  if (/区别|对比|比较|差异|异同|相同点|各自|优缺点|compare|difference|\bvs\b/i.test(q))
    return '先点出主要差异。按相同维度比较，适合时用简短的 Markdown 表格，长解释放在表格外。';
  if (/什么是|是什么|什么意思|解释|定义|怎么理解|what is|explain/i.test(q) || !q)
    return '先用一句通俗的话说明含义，再按需给出贴近选段的例子。首次出现的专业术语可附英文。';
  return '';
}
