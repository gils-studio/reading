/** The part of tesseract's result the line builder reads: words with their box and confidence, per line. */
export interface OcrBox { x0: number, y0: number, x1: number, y1: number }
export interface OcrWord { text: string, confidence: number, bbox: OcrBox }
export interface OcrLine {
  bbox: OcrBox
  words: OcrWord[]
  /** The line's baseline as tesseract found it: how much the photo is tilted. */
  baseline?: OcrBox
}

/** A gap between two words wider than this many line heights splits a line into columns. */
const COLUMN_GAP = 1.5
/** Mean confidence (weighted by length) a run of words needs to count as text. */
const TEXT_CONFIDENCE = 58
/** A word this sure, with at least three letters or digits, vouches for its run down to LOW. */
const SURE_WORD = 80
const LOW = 45

/** How sure a run of words must be to count as text (cleanRun). */
export interface RunFilter {
  /** Mean confidence, weighted by length. */
  text: number
  /** Mean confidence enough when one word of the run is SURE_WORD sure. */
  low: number
  /** A word of one or two letters or digits below this at a run's end is a scrap and goes. */
  scrap: number
}
/** Lines the print reader read. */
const PRINT_RUNS: RunFilter = { text: TEXT_CONFIDENCE, low: LOW, scrap: 70 }
/**
 * Lines the hand reader read (brodelbuch#425). It is less sure of what it reads right than the
 * print reader, so the print thresholds dropped whole lines of handwriting and their leading
 * amounts; the person can mend a line with a wrong letter, not one that is missing. With these the
 * scan corpus' handwritten pages kept a fifth of the letters more (letter error of all their text
 * 30.5 → 25.6 %), ingredients right or one letter off 28 → 30 %, steps' text 48 → 51 % alike; no
 * filter at all added junk lines and read no ingredient more.
 */
export const HAND_RUNS: RunFilter = { text: 40, low: 30, scrap: 50 }
/** Which reader read the lines: the hand reader's lines are filtered by HAND_RUNS. */
export interface LineOptions { hand?: boolean }
const filterOf = (options?: LineOptions) => (options?.hand ? HAND_RUNS : PRINT_RUNS)

const alnum = (s: string) => s.replace(/[^\p{L}\p{N}]/gu, '').length
/** An amount on its own: a number or a fraction ("1", "12", "1/2", "2,5", "½", "1½"). */
const AMOUNT = /^(?:\d+(?:[.,/]\d+)?|\d*[½⅓⅔¼¾⅛⅜⅝⅞])$/u

/**
 * The text of a photographed page from tesseract's lines, column by column (fundus#87).
 *
 * On a phone photo of a letter tesseract often finds one block for the whole page, so a line runs
 * across the address window and the contact column ("Gerrit Muster Nutzen Sie gern …"), and the
 * print of the back page shining through, the binder rings and the paper's edge come out as runs
 * of junk ("SE KR Ya ME"). Here a line is cut where a gap between words is wider than the line is
 * high: each run is one cell, set at the character column where it stands on the page and at least
 * three spaces after the cell before (like `pdftotext -layout`), so a label and its value stay
 * together, the next column stays apart, and a value under a table header stands under it. Runs that tesseract was not sure of and
 * that carry no word it was sure of are noise and left out; the image stays, so nothing is lost
 * that a person could still read there.
 */
export function linesToText(lines: readonly OcrLine[], options?: LineOptions): string {
  const filter = filterOf(options)
  const rows = mergeRows(lines).map((line) => splitColumns(line).map((run) => cleanRun(run, filter)).filter((run): run is OcrWord[] => run !== null)).filter((cells) => cells.length > 0)
  const words = rows.flat(2)
  if (words.length === 0) return ''
  const left = Math.min(...words.map((w) => w.bbox.x0))
  const charWidth = median(words.filter((w) => w.text.length >= 3).map((w) => (w.bbox.x1 - w.bbox.x0) / w.text.length)) || 10
  return rows.map((cells) => {
    let out = ''
    for (const run of cells) {
      const column = Math.round((run[0]!.bbox.x0 - left) / charWidth)
      const gap = out ? Math.max(CELL_GAP, column - out.length) : Math.min(column, MAX_INDENT)
      out += ' '.repeat(gap) + run.map((w) => unglue(w.text)).join(' ')
    }
    return out
  }).join('\n')
}

/** A form's underline read between a label and its value ("Rechnungsnummer_2025-0193377") is a space (fundus#127). */
const unglue = (word: string) => word.replace(/(?<=\p{L})_+(?=\d)/gu, ' ')

/** Two pieces of text are on one row when their middles are less than this share of their height apart. */
const SAME_ROW = 0.5

/**
 * Tesseract's lines joined into rows across the page, top to bottom (fundus#94). Read as sparse
 * text, a form comes back as separate pieces: the label, its value, the note beside them. Pieces
 * whose middles are at the same height and that do not overlap are one row; on a tilted photo the
 * height is compared with the piece nearest along the row, so a row may climb or fall slowly.
 */
export function mergeRows(lines: readonly OcrLine[]): OcrLine[] {
  const tilt = pageTilt(lines)
  const pieces = lines.filter((l) => l.words.some((w) => w.text.trim() !== '')).map((l) => {
    const x = (l.bbox.x0 + l.bbox.x1) / 2
    return { line: l, mid: (l.bbox.y0 + l.bbox.y1) / 2 - tilt * x, height: Math.max(1, l.bbox.y1 - l.bbox.y0) }
  })
  pieces.sort((a, b) => a.mid - b.mid)
  const rows: Array<typeof pieces> = []
  for (const piece of pieces) {
    const row = rows.slice(-8).reverse().find((r) => {
      if (r.some((o) => o.line.bbox.x0 < piece.line.bbox.x1 && piece.line.bbox.x0 < o.line.bbox.x1)) return false
      const nearest = r.reduce((best, o) => (gapX(o.line, piece.line) < gapX(best.line, piece.line) ? o : best))
      return Math.abs(nearest.mid - piece.mid) < SAME_ROW * Math.min(nearest.height, piece.height)
    })
    if (row) row.push(piece)
    else rows.push([piece])
  }
  return rows.map((row) => {
    row.sort((a, b) => a.line.bbox.x0 - b.line.bbox.x0)
    const n = row.length
    return {
      bbox: {
        x0: row[0]!.line.bbox.x0,
        x1: Math.max(...row.map((p) => p.line.bbox.x1)),
        y0: row.reduce((s, p) => s + p.line.bbox.y0, 0) / n,
        y1: row.reduce((s, p) => s + p.line.bbox.y1, 0) / n,
      },
      words: row.flatMap((p) => p.line.words),
    }
  })
}

/** How far the page's text falls per pixel to the right: the median slope of the longer baselines. */
export function pageTilt(lines: readonly OcrLine[]): number {
  const slopes = lines
    .map((l) => l.baseline)
    .filter((b): b is OcrBox => !!b && b.x1 - b.x0 >= 100)
    .map((b) => (b.y1 - b.y0) / (b.x1 - b.x0))
    .filter((slope) => Math.abs(slope) < 0.2)
  return median(slopes)
}

const gapX = (a: OcrLine, b: OcrLine) => Math.max(0, a.bbox.x0 - b.bbox.x1, b.bbox.x0 - a.bbox.x1)

/** Spaces between two cells at least: what readers of the text take for a column break (`\s{3,}`). */
export const CELL_GAP = 3
/** A first cell further right than this is indented only this far, so a line never starts with a wall of spaces. */
const MAX_INDENT = 60

function median(values: number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[sorted.length >> 1]!
}

/** The runs of a line, cut at gaps wider than COLUMN_GAP line heights. */
export function splitColumns(line: OcrLine): OcrWord[][] {
  const words = line.words.filter((w) => w.text.trim() !== '')
  if (words.length === 0) return []
  const height = Math.max(1, line.bbox.y1 - line.bbox.y0)
  const runs: OcrWord[][] = [[words[0]!]]
  for (let i = 1; i < words.length; i++) {
    const gap = words[i]!.bbox.x0 - words[i - 1]!.bbox.x1
    if (gap > COLUMN_GAP * height) runs.push([words[i]!])
    else runs.at(-1)!.push(words[i]!)
  }
  return runs
}

/**
 * A run as text, or null when it is noise. Unsure scraps of one or two characters at its ends go
 * ("a Kunde:" → "Kunde:"), except an amount before the words it counts ("½ tsp salt", "1 c sugar":
 * a lone 1 or ½ is short and often read unsure, brodelbuch#349); a run left with no letter or digit,
 * or one too unsure, is dropped.
 */
export function cleanRun(run: OcrWord[], filter: RunFilter = PRINT_RUNS): OcrWord[] | null {
  // A fraction alone in its column, the name in the next one ("½" | "tsp salt"), read less sure than words.
  if (run.length === 1 && AMOUNT.test(run[0]!.text) && /[½⅓⅔¼¾⅛⅜⅝⅞/]/u.test(run[0]!.text) && run[0]!.confidence >= filter.low) return run
  const scrap = (w: OcrWord) => alnum(w.text) <= 2 && w.confidence < filter.scrap
  let from = 0
  let to = run.length
  // An unsure amount stays before a sure word it counts ("½" "tsp"), not before another number ("0" "800 g": a bullet).
  const counts = (i: number) => AMOUNT.test(run[i]!.text) && i + 1 < to && !scrap(run[i + 1]!) && !/^\d/u.test(run[i + 1]!.text)
  while (from < to && scrap(run[from]!) && !counts(from)) from++
  while (to > from && scrap(run[to - 1]!)) to--
  const words = run.slice(from, to)
  const chars = words.reduce((n, w) => n + alnum(w.text), 0)
  if (chars === 0) return null
  const confidence = words.reduce((n, w) => n + w.confidence * Math.max(1, alnum(w.text)), 0) / words.reduce((n, w) => n + Math.max(1, alnum(w.text)), 0)
  const vouched = words.some((w) => w.confidence >= SURE_WORD && alnum(w.text) >= 3)
  if (confidence >= filter.text || (vouched && confidence >= filter.low)) {
    // A lone letter or two is a scrap of the paper's edge, unless it is a sure number (a table's position).
    if (chars <= 2 && !(/^\p{N}+$/u.test(words.map((w) => w.text).join('')) && confidence >= SURE_WORD)) return null
    return words
  }

  // A salutation line of the address window, which tesseract reads unsure next to the window's edge.
  if (words.length === 1 && /^(Herrn|Frau|Firma|An)$/.test(words[0]!.text) && words[0]!.confidence >= 40) return words
  return null
}

/** A line counts as a heading when its letters stand at least this many times as tall as the page's usual line. */
export const HEADING_SIZE = 1.5
/** Headings stand in the upper part of a page: above this share of its text, from the top. */
const HEADING_ZONE = 0.6
/** Most headings a page keeps, top first. */
const MAX_HEADINGS = 4

/**
 * How tall a run's letters stand: the median of its words' heights, each without what the tilt of
 * the photo adds to an upright box (a long word on a tilted page has a taller box, not taller letters).
 */
function sizeOf(words: readonly OcrWord[], tilt: number): number {
  return median(words.map((w) => Math.max(1, w.bbox.y1 - w.bbox.y0 - Math.abs(tilt) * (w.bbox.x1 - w.bbox.x0))))
}

/**
 * The page's large lines, top first (fundus#225): the heading of a letter ("Gut versorgt für
 * lange Zeit"), the title of a form or of terms ("Allgemeine Lieferbedingungen"). A run counts when
 * its letters stand HEADING_SIZE times as tall as the page's usual line, in the upper part of the
 * page's text; a heading set on two lines comes back as one. Which of them names the paper (and
 * which is only the sender's logo or a label) is for understanding to tell; the text keeps every
 * line as it was.
 */
export function headingsOf(lines: readonly OcrLine[], options?: LineOptions): string[] {
  const filter = filterOf(options)
  const tilt = pageTilt(lines)
  const cells = mergeRows(lines).flatMap((line) => splitColumns(line).map((run) => cleanRun(run, filter)).filter((run): run is OcrWord[] => run !== null))
  const words = cells.flat().filter((w) => alnum(w.text) >= 3)
  if (words.length < 8) return []
  // The usual line: the median word, so a page of body text sets it, not its few large lines.
  const usual = sizeOf(words, tilt)
  const top = Math.min(...words.map((w) => w.bbox.y0))
  const bottom = Math.max(...words.map((w) => w.bbox.y1))
  const zone = top + HEADING_ZONE * (bottom - top)
  const large = cells
    .map((run) => ({ run, size: sizeOf(run, tilt), x: run[0]!.bbox.x0, y0: Math.min(...run.map((w) => w.bbox.y0)), y1: Math.max(...run.map((w) => w.bbox.y1)) }))
    .filter((c) => c.size >= HEADING_SIZE * usual && c.y0 <= zone && alnum(c.run.map((w) => w.text).join('')) >= 4)
    .sort((a, b) => a.y0 - b.y0)
  const headings: Array<{ text: string, size: number, x: number, y1: number }> = []
  for (const c of large) {
    const text = c.run.map((w) => unglue(w.text)).join(' ')
    const last = headings.at(-1)
    // The next line of the same heading: as large, starting where it starts, right below it.
    if (last && Math.abs(c.size - last.size) <= 0.2 * last.size && Math.abs(c.x - last.x) <= 2 * last.size && c.y0 - last.y1 <= last.size) {
      last.text += ` ${text}`
      last.y1 = c.y1
    } else headings.push({ text, size: c.size, x: c.x, y1: c.y1 })
  }
  return headings.slice(0, MAX_HEADINGS).map((h) => h.text)
}

/**
 * A run of text as it stands on the page: one column's piece of a row, as `linesToText` keeps it.
 * Boxes are shares (0..1) of the image read, like legibility's spots, so an app can point at the
 * place in the picture it shows.
 */
export interface TextCell {
  text: string
  /** Left, top, width and height as shares of the image's width and height. */
  box: { x: number, y: number, w: number, h: number }
  /** How tall its letters stand, as a share of the image's height (the tilt of the photo taken out). */
  size: number
  /** How sure the reader was: the mean confidence of its words by letters (0..100), and its least sure word. */
  confidence: number
  lowest: number
  /** Its row, counted from the top: cells of one row stand side by side. */
  row: number
}

/** A run wider than this share of the page's text runs across the page's columns, if it has any. */
const ACROSS = 0.55
/** Least runs a page needs on each side of a gutter, ending before it and starting after it. */
const GUTTER_SIDES = 4
/** Share of the runs over a gutter that must break between two words there: else the text runs across. */
const GUTTER_BREAKS = 0.6
/** How much wider than the run's usual space between words its break in a gutter is, at least. */
const GUTTER_WIDER = 1.3

/**
 * Where a word's edge stands along the page's columns: x moved by `slant` per pixel down, so the
 * edge of a column stands at one place from the top of the page to the bottom. The columns of a
 * photographed page lean on their own: a sheet that bulges or was taken at an angle slants them
 * further than its lines are tilted, and the other way (columnGutters tries the slants).
 */
function alongColumns(slant: number) {
  return (w: OcrWord, x: number) => x + slant * ((w.bbox.y0 + w.bbox.y1) / 2)
}

type Along = ReturnType<typeof alongColumns>

/** The slants columnGutters tries: x moved per pixel down, either way (a column leaning up to 17°). */
const SLANTS = Array.from({ length: 31 }, (_, i) => Math.round((i - 15) * 0.02 * 100) / 100)

/**
 * The page's gutters at the slant of its columns: the slant where the most runs break in a gutter
 * (pageGutters), the straighter one where two break as many. None, as on most pages: no cut.
 */
function columnGutters(runs: readonly OcrWord[][]): { found: Array<[number, number]>; at: Along } {
  let best = { found: [] as Array<[number, number]>, at: alongColumns(0), breaks: 0, slant: 0 }
  for (const slant of SLANTS) {
    const at = alongColumns(slant)
    const found = pageGutters(runs, at)
    const breaks = found.reduce((n, [from, to]) => n + runs.filter((r) => r.length > 1 && breakAt(r, from, to, at) > 0 &&
      at(r[0]!, r[0]!.bbox.x0) < from && at(r.at(-1)!, r.at(-1)!.bbox.x1) > to).length, 0)
    if (breaks > best.breaks || (breaks === best.breaks && breaks > 0 && Math.abs(slant) < Math.abs(best.slant))) best = { found, at, breaks, slant }
  }
  return best
}

/**
 * The gutters between the columns of a page, as [from, to] along the columns (`alongColumns`).
 * A newspaper sets its columns so close that the reader runs many lines across the gap, and the gap
 * is narrower than COLUMN_GAP line heights, so splitColumns keeps those lines whole. What gives
 * the gutter away is the rest of the page: the runs no wider than a column (ACROSS) leave the
 * stretch empty, several of them end before it and start after it, and the runs over it break
 * right there at a space wider than their others (GUTTER_WIDER), which text that runs across a page
 * does not: most of several runs (GUTTER_BREAKS), or every one that stands between the columns' lines.
 */
function pageGutters(runs: readonly OcrWord[][], at: Along): Array<[number, number]> {
  const spans = runs.filter((r) => r.length > 0).map((r) => ({ run: r, x0: at(r[0]!, r[0]!.bbox.x0), x1: at(r.at(-1)!, r.at(-1)!.bbox.x1), y: (r[0]!.bbox.y0 + r[0]!.bbox.y1) / 2 }))
  if (spans.length < GUTTER_SIDES * 2) return []
  const left = Math.min(...spans.map((s) => s.x0))
  const width = Math.max(...spans.map((s) => s.x1)) - left
  if (width <= 0) return []
  const narrow = spans.filter((s) => s.x1 - s.x0 <= ACROSS * width)
  if (narrow.length < GUTTER_SIDES * 2) return []
  const bins = 200
  const bin = width / bins
  const cover = new Array<number>(bins).fill(0)
  for (const s of narrow) {
    for (let i = Math.max(0, Math.floor((s.x0 - left) / bin)); i < Math.min(bins, Math.ceil((s.x1 - left) / bin)); i++) cover[i]!++
  }
  const allowed = Math.max(1, Math.round(narrow.length * 0.04))
  // A gutter is at least as wide as half a letter is tall: a slant that only just threads between
  // two columns' words finds a crack, not the page's gutter.
  const heights = narrow.flatMap((s) => s.run.map((w) => w.bbox.y1 - w.bbox.y0)).sort((a, b) => a - b)
  const least = heights[heights.length >> 1]! / 2
  const found: Array<[number, number]> = []
  for (let i = 1; i < bins - 1;) {
    if (cover[i]! > allowed) { i++; continue }
    let k = i
    while (k < bins - 1 && cover[k]! <= allowed) k++
    const [from, to] = [left + i * bin, left + k * bin]
    i = k
    if (to - from < least) continue
    // Ragged column edges: a run may end or start inside the stretch, where few runs reach.
    const near = 0.1 * width
    const middle = (from + to) / 2
    const ending = narrow.filter((s) => s.x1 <= middle && s.x1 >= from - near)
    const starting = narrow.filter((s) => s.x0 >= middle && s.x0 <= to + near)
    if (ending.length < GUTTER_SIDES || starting.length < GUTTER_SIDES) continue
    const over = spans.filter((s) => s.x0 < from && s.x1 > to)
    const breaking = over.filter((s) => breakAt(s.run, from, to, at) > 0)
    if (over.length >= GUTTER_SIDES && breaking.length >= GUTTER_BREAKS * over.length) {
      found.push([from, to])
      continue
    }
    // A line or two over the stretch above or below the columns is a heading or a line set across
    // the page: no gutter to cut. Between the columns' lines, with lines of both columns above and
    // below, it is two lines the reader ran together, and it breaks right in the gap (brodelbuch#349).
    const inner = over.filter((s) => [ending, starting].every((side) => side.some((o) => o.y < s.y) && side.some((o) => o.y > s.y)))
    if (inner.length > 0 && inner.every((s) => breaking.includes(s))) found.push([from, to])
  }
  return found
}

/** Where a run breaks between two words over [from, to]: the index of the first word after it, or -1. */
function breakAt(run: readonly OcrWord[], from: number, to: number, at: Along): number {
  const slack = (to - from) / 2 + bin(run)
  // A gutter is wider than the spaces between the run's words (GUTTER_WIDER), where it has enough to tell.
  const gaps = run.slice(1).map((w, i) => w.bbox.x0 - run[i]!.bbox.x1)
  const usual = gaps.length > 2 ? [...gaps].sort((a, b) => a - b)[gaps.length >> 1]! : 0
  let best = -1
  let off = Infinity
  for (let i = 1; i < run.length; i++) {
    const end = at(run[i - 1]!, run[i - 1]!.bbox.x1)
    const start = at(run[i]!, run[i]!.bbox.x0)
    if (end > to + slack || start < from - slack || gaps[i - 1]! < GUTTER_WIDER * usual) continue
    const miss = Math.abs((end + start) / 2 - (from + to) / 2)
    if (miss < off) [best, off] = [i, miss]
  }
  return best
}

/** Half a letter of the run: how far a word's box may reach into a gutter. */
function bin(run: readonly OcrWord[]): number {
  const w = run[0]!
  return Math.max(1, (w.bbox.y1 - w.bbox.y0) / 2)
}

/** A run cut where it crosses a gutter of the page between two of its words; a heading over the columns stays whole. */
function cutAtGutters(run: OcrWord[], found: ReadonlyArray<[number, number]>, at: Along, heading: (run: OcrWord[]) => boolean): OcrWord[][] {
  if (heading(run)) return [run]
  for (const [from, to] of found) {
    if (run.length < 2 || at(run[0]!, run[0]!.bbox.x0) >= from || at(run.at(-1)!, run.at(-1)!.bbox.x1) <= to) continue
    const i = breakAt(run, from, to, at)
    if (i > 0) return [...cutAtGutters(run.slice(0, i), found, at, heading), ...cutAtGutters(run.slice(i), found, at, heading)]
  }
  return [run]
}

/**
 * The page's text as cells, row by row from the top and left to right in a row: the same runs,
 * cut and cleaned as `linesToText` cuts them, with where each stands, how large and how sure. For an
 * app that reads structure from the layout (a recipe's ingredient column, its large title) rather
 * than from the plain text. `width` and `height`: the size of the image the lines' boxes are in.
 */
export function textCells(lines: readonly OcrLine[], width: number, height: number, options?: LineOptions): TextCell[] {
  const filter = filterOf(options)
  if (width <= 0 || height <= 0) return []
  const tilt = pageTilt(lines)
  const share = (v: number, of: number) => Math.round(Math.min(1, Math.max(0, v / of)) * 10000) / 10000
  const split = mergeRows(lines).map(splitColumns)
  const { found, at } = columnGutters(split.flat())
  const usual = sizeOf(split.flat(2).filter((w) => alnum(w.text) >= 3), tilt)
  const heading = (run: OcrWord[]) => usual > 0 && sizeOf(run, tilt) >= HEADING_SIZE * usual
  const rows = split
    .map((runs) => runs.flatMap((run) => cutAtGutters(run, found, at, heading)).map((run) => cleanRun(run, filter)).filter((run): run is OcrWord[] => run !== null))
    .filter((cells) => cells.length > 0)
  return rows.flatMap((runs, row) => runs.map((run): TextCell => {
    const x0 = Math.min(...run.map((w) => w.bbox.x0))
    const y0 = Math.min(...run.map((w) => w.bbox.y0))
    const x1 = Math.max(...run.map((w) => w.bbox.x1))
    const y1 = Math.max(...run.map((w) => w.bbox.y1))
    const letters = run.reduce((n, w) => n + Math.max(1, alnum(w.text)), 0)
    return {
      text: run.map((w) => unglue(w.text)).join(' '),
      box: { x: share(x0, width), y: share(y0, height), w: share(x1 - x0, width), h: share(y1 - y0, height) },
      size: share(sizeOf(run, tilt), height),
      confidence: Math.round(run.reduce((n, w) => n + w.confidence * Math.max(1, alnum(w.text)), 0) / letters),
      lowest: Math.round(Math.min(...run.map((w) => w.confidence))),
      row,
    }
  }))
}
