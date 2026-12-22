// Presentation belongs to the answer request. Keep question text in the user
// message so quoting a keyword cannot select a template for the whole card.
const style = `直接回答本轮问题，默认用中文 Markdown，优先遵循用户指定的语言、篇幅和格式。
结合选段和前文决定详略。能简答就直说，需要展开时讲清关键前提、依据和中间步骤，按需举例，不重复前文。
按内容选用短段落、标题、列表或窄表格，不套固定模板。公式用 $...$ 或独立行 $$...$$，代码块标语言。`;
const paperStyle = `
区分原文事实、推断与补充解释。先答结论再讲依据和局限，保留单位、否定和样本范围，勿把相关当因果。`;

export function answerStyle(paper) {
  return paper ? style + paperStyle : style;
}
