// Frozen synthetic corpus. Targets refer to physical pages, never to search ranks.
export const sections = [
  [1, 'Abstract', 'A longitudinal study examines sleep and academic performance after evening gaming.'],
  [4, 'Related work', '文献回顾：前人使用全国样本。该数据并非本文的样本。'],
  [9, 'Methods', '研究设计为前瞻性队列。随访采集游戏时间和成绩。'],
  [11, 'Recruitment', 'Recruitment was conducted through school newsletters.'],
  [13, 'Consent', 'Participation required written parental consent.'],
  [17, 'Sampling', '抽样方式为分层整群抽样。初始招募人数为 1764 人。'],
  [19, 'Eligibility', '年龄范围为十一至十四周岁。未成年人签署同意书。'],
  [21, 'Exclusion', '排除条件是跨时区旅行，避免时差干扰。'],
  [23, 'Sample', '样本来源仅限一座城市的四所中学，城市为海州。'],
  [25, 'Instruments', '睡眠时长由腕部活动记录仪测量，数据采样频率为 30 Hz。'],
  [27, 'Outcome', 'Academic achievement was measured using standardized mathematics tests.'],
  [30, 'Covariates', '混杂变量包括家庭收入和基线睡眠时长。'],
  [32, 'Follow-up', 'The follow-up interval was eighteen months.'],
  [35, 'Exposure', '晚间游戏的定义为晚九点后进行电子游戏。'],
  [38, 'Quality', '有效夜晚必须连续佩戴设备六小时。'],
  [40, 'Protocol', 'Study registration identifier: TRIAL-7364.'],
  [43, 'Retention', 'Attrition was primarily caused by relocation.'],
  [45, 'Analysis', 'Missing observations were handled by multiple imputation.'],
  [48, 'Model', '公式 (3.2) 中的变量 κ 表示组内相关系数。'],
  [51, 'Results', '主要结果是晚间游戏与睡眠时长负相关，平均减少 18 分钟。'],
  [53, 'Results', 'Table 7 reports the adjusted odds ratio of 1.42.'],
  [55, 'Results', '敏感性分析剔除周末数据，效应缩小至 9 分钟。'],
  [57, 'Results', 'The confidence interval for the main estimate was 12 to 24 minutes.'],
  [60, 'Results', 'Subgroup analysis found no difference between girls and boys.'],
  [65, 'Robustness', '安慰剂测试没有发现上午游戏与睡眠时长存在关联。'],
  [68, 'Ethics', 'The ethics committee approval code was IRB-928.'],
  [70, 'Funding', 'The project was funded by a municipal science foundation.'],
  [72, 'Availability', 'Anonymized data are available on reasonable request.'],
  [75, 'Discussion', '讨论指出睡眠不足可能是游戏影响学习的中介机制。'],
  [77, 'Bias', '自报游戏时间可能导致回忆偏差，设备仅测睡眠。'],
  [81, 'Limitations', '观察性研究设计无法确定因果关系，仍有未测量混杂。'],
  [83, 'Limitations', 'The sample excluded rural districts.'],
  [86, 'Discussion', '研究结果可推广到所有青年。此主张值得检验。'],
  [89, 'Limitations', '局限性：单一城市的样本不能直接外推到全国青年。'],
  [91, 'Future research', 'Future research should replicate the findings in multiple regions.'],
  [95, 'Conclusion', '结论：游戏时间和睡眠有关，尚需更多证据。'],
  [99, 'References', 'Other publications report a national randomized experiment in adults.'],
];
export function paper(size = 100) {
  const pages = Array.from({ length: size }, (_, index) => ({
    index,
    text: 'Appendix ' + (index + 1) + '\nTechnical records for laboratory calibration and device maintenance.',
  }));
  for (const [n, title, text] of sections) pages[n - 1].text = title + '\n' + text;
  pages[37].text =
    'Quality\n' + '环境记录与温度校准。'.repeat(275) + pages[37].text + '场地检查通过。'.repeat(340);
  pages[93].text = '';
  return { id: 'synthetic', title: '青少年睡眠追踪研究', pages };
}
export const cases = [];
const add = (kind, question, pages, source, history) => cases.push({ kind, question, pages, source, history });
for (const p of [11, 17, 23, 25, 35, 38, 51, 86]) add('local', '请解释这句原文', [p], p);
for (const [q, p] of [
  ['初始招募人数是多少？', 17],
  ['研究的年龄范围？', 19],
  ['数据采样频率是多少？', 25],
  ['公式 (3.2) 的 κ 表示什么？', 48],
  ['Table 7 adjusted odds ratio?', 53],
  ['What is the registration identifier?', 40],
  ['IRB approval code?', 68],
  ['第38页有效夜晚必须佩戴多久？', 38],
  ['混杂变量有哪些？', 30],
  ['敏感性分析的效应？', 55],
])
  add('exact', q, [p]);
for (const [q, p] of [
  ['孩子参加前需要父母签字吗？', 13],
  ['How did schools advertise the opportunity to join?', 11],
  ['How was scholastic attainment assessed?', 27],
  ['How long until participants were reassessed?', 32],
  ['为什么有些被试中途退出？', 43],
  ['What did scientists do about absent values?', 45],
  ['男生和女生有差别吗？', 60],
  ['Who paid for this investigation?', 70],
  ['能否申请拿到去标识后的资料？', 72],
  ['下一步建议在哪里重复验证？', 91],
])
  add('semantic', q, [p]);
for (const [q, pages] of [
  ['结合抽样方式、样本来源和外推局限性评估结论', [17, 23, 89]],
  ['结合主要结果和敏感性分析比较效应大小', [51, 55]],
  ['测量睡眠时长的设备与有效夜晚标准是什么？', [25, 38]],
  ['如何定义晚间游戏？自报游戏时间有什么偏差？', [35, 77]],
  ['抽样方式与排除条件？', [17, 21]],
  ['主要结果可以确定因果关系吗？', [51, 81]],
  ['样本来源和年龄范围？', [23, 19]],
  ['对照安慰剂测试与主要结果', [65, 51]],
  ['研究设计和混杂变量？', [9, 30]],
  ['样本来源可以直接外推到全国青年吗？', [23, 89]],
])
  add('cross', q, pages);
for (const q of ['概述全文', '全文在论证什么？', '总结整篇论文', 'Summarize the paper', '给出文章整体结构'])
  add('overview', q, [1, 9, 51, 75, 95]);
for (const [q, p] of [
  ['这个定义是什么？', 35],
  ['为什么不能推广？', 89],
  ['如何测量？', 25],
  ['效应如何变化？', 55],
  ['那这意味着什么？', 81],
])
  add('branch', q, [p], p, '沿用这一前提');
for (const q of [
  '火星矿物丰度',
  '胰岛素浓度',
  '月球轨道周期',
  '熊猫基因序列',
  '量子纠缠态',
  '冰川融化速率',
  '飞机发动机型号',
  '第94页说明什么',
  '第999页的数据',
  '第0页的图',
  '见第94页的图片',
  '第700页的公式',
])
  add('missing', q, []);
export function request(c) {
  const quote = sections.find(([n]) => n === c.source)?.[2];
  return {
    question: c.question,
    cardId: '3',
    context: {
      version: 1,
      quote,
      pages: quote ? [{ page: c.source }] : [],
      items: c.history ? [{ kind: 'source', id: '2', n: 1, q: c.history, a: '同一分支' }] : [],
    },
  };
}
