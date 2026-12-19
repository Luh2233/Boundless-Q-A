// Preserve PDF.js item order to keep the reader and server offsets identical.
// A wide gutter on a shared baseline should not join two columns into one sentence.
type TextRun = { str: string; hasEOL: boolean; width: number; transform: number[] }
export function extractPage(items: Array<TextRun | object>) {
  let text = '',
    previous: TextRun | undefined,
    gutters = 0
  for (const item of items) {
    if (!('str' in item)) continue
    const [, , , height, x, y] = item.transform
    if (previous && item.str.trim()) {
      const dx = x - (previous.transform[4] + previous.width)
      const dy = y - previous.transform[5]
      const em = Math.max(4, Math.abs(height))
      if ((Math.abs(dy) < 0.6 * em && dx > 3 * em) || (dy > 6 * em && x > previous.transform[4] + 4 * em)) {
        text += '\n\n'
        gutters++
      }
    }
    text += item.str + (item.hasEOL ? '\n' : ' ')
    if (item.str.trim()) previous = item
  }
  return { text, ...(gutters > 1 ? { columns: true } : {}) }
}
