/** A text run of a PDF page as pdf.js gives it: the string and where it stands (PDF units, y upwards). */
export interface TextRun {
  str: string
  transform: number[]
  width: number
  height: number
}

/**
 * The text of a PDF page in reading order: runs on the same baseline form a line, lines go top to
 * bottom, runs left to right. pdf.js returns the runs in the order the PDF draws them, which is
 * often not the reading order (a date drawn before the words that precede it, a footer first), so
 * "Rechnung Nr. 471102 vom 05.03.2018" came out as "05.03.2018 Nr. 471102 vom" (fundus#77).
 */
export function layoutText(runs: readonly TextRun[]): string {
  const items = runs
    .filter((r) => r.str.trim() !== '')
    .map((r) => ({ str: r.str, x: r.transform[4]!, y: r.transform[5]!, width: r.width, size: Math.abs(r.height) || Math.abs(r.transform[3]!) || 10 }))
  const lines: Array<{ y: number, size: number, items: typeof items }> = []
  // Top to bottom; a run joins the line whose baseline lies within half its height.
  for (const item of [...items].sort((a, b) => b.y - a.y)) {
    const line = lines.find((l) => Math.abs(l.y - item.y) <= Math.min(l.size, item.size) * 0.5)
    if (line) line.items.push(item)
    else lines.push({ y: item.y, size: item.size, items: [item] })
  }
  // Cells (fundus#87): a gap wider than COLUMN_GAP letter heights starts a new cell, set at the
  // character column where it stands and at least CELL_GAP spaces after the cell before, like OCR
  // text (ocr-lines.ts), so a label keeps its value and a value under a table header stands under it.
  const left = Math.min(...items.map((i) => i.x))
  const charWidth = median(items.filter((i) => i.str.trim().length >= 3).map((i) => i.width / i.str.length)) || 5
  const column = (x: number) => Math.round((x - left) / charWidth)
  return lines
    .sort((a, b) => b.y - a.y)
    .map((line) => {
      const sorted = line.items.sort((a, b) => a.x - b.x)
      let out = ''
      let end = -Infinity
      for (const item of sorted) {
        const gap = item.x - end
        if (!out) out = ' '.repeat(Math.min(column(item.x), MAX_INDENT))
        else if (gap > item.size * COLUMN_GAP) out = out.trimEnd() + ' '.repeat(Math.max(CELL_GAP, column(item.x) - out.trimEnd().length))
        // Runs that touch belong to one word; a small gap is a space.
        else if (gap > item.size * 0.15 && !/\s$/.test(out) && !/^\s/.test(item.str)) out += ' '
        out += item.str
        end = item.x + item.width
      }
      return out.trimEnd()
    })
    .join('\n')
}

/** A gap between runs wider than this many letter heights is a column break. */
const COLUMN_GAP = 1.5
/** Spaces that mark a column break (readers split cells at three or more). */
const CELL_GAP = 3
const MAX_INDENT = 60

function median(values: number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[sorted.length >> 1]!
}

/**
 * Tidies laid-out text without losing its layout: runs of spaces inside a cell become one, the
 * breaks between cells (three or more) and the indent stay; blank lines are dropped, since a blank
 * line separates pages.
 */
export function tidyLayout(text: string): string {
  return text
    .split('\n')
    .map((line) => line.replace(/\t/g, '   ').replace(/(\S) {2}(?=\S)/g, '$1 ').trimEnd())
    .filter((line) => line.trim() !== '')
    .join('\n')
}
