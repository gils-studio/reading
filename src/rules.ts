/**
 * Ruled lines out of a page before OCR (fundus#94).
 *
 * Forms print every value on an underline and frame tables with rules. Tesseract reads such a
 * line as part of the text next to it: on a photographed contract the whole customer block came
 * out as junk ("EMA 7 emiwdmmemgomede") or not at all. Long, thin runs of ink, horizontal or
 * vertical, are painted paper-white here; a letter that crosses a rule keeps its stroke, because
 * only the thin part of a run goes (where the ink is no thicker than a rule). Only the image given
 * to OCR changes, never the stored page.
 */

/** Grey levels of one page, row by row (0 black, 255 white). */
export interface GreyPage {
  grey: Uint8Array | Uint8ClampedArray
  width: number
  height: number
}

/** A rule is at least this long: a share of the page side, and never shorter than MIN_RULE pixels. */
const RULE_SHARE = 1 / 25
const MIN_RULE = 40
/** Ink thicker than this across a rule is a stroke of a letter that touches it: it stays. */
const MAX_THICKNESS = 5

/** Paints the rules of the page white, in place. Returns how many pixels it painted. */
export function removeRules(page: GreyPage): number {
  const { width, height } = page
  const ink = inkMask(page)
  const erase = new Uint8Array(width * height)
  // Horizontal rules, then vertical ones; both read the original ink, so a crossing stays found.
  const horizontal: Axis = { length: width, lines: height, at: (a, b) => b * width + a, across: width }
  const vertical: Axis = { length: height, lines: width, at: (a, b) => a * width + b, across: 1 }
  scan(horizontal, Math.max(MIN_RULE, Math.round(width * RULE_SHARE)), ink, erase)
  scan(vertical, Math.max(MIN_RULE, Math.round(height * RULE_SHARE)), ink, erase)
  let painted = 0
  for (let i = 0; i < erase.length; i++) {
    if (erase[i]) {
      page.grey[i] = 255
      painted++
    }
  }
  return painted
}

/** One direction over the page: `at(a, b)` is the index of position a on line b; `across` the index step between lines. */
interface Axis {
  length: number
  lines: number
  at: (a: number, b: number) => number
  across: number
}

/** A rule may break off for this many pixels (worn print, a speck of paper) and still be one rule. */
const MAX_GAP = 3
/**
 * A rule on a photo is straight but tilted: it moves to the next line at most once in STEP pixels,
 * and drifts at most SLOPE of its length from where it began. So a run that would climb along the
 * letters standing on a rule stays on the rule instead.
 */
const STEP = 4
const SLOPE = 1 / 10

/**
 * Marks the rules along one direction. A photographed page is never quite straight, so a rule
 * climbs or falls a pixel every so often: each run of ink is followed step by step, onto the
 * neighbouring line where it continues there, over gaps of up to MAX_GAP pixels. A run at least
 * `min` long is a rule. Of the ink on it, only what is thin across the rule goes; a letter
 * standing on the rule is thicker there and stays.
 */
function scan(axis: Axis, min: number, ink: Uint8Array, erase: Uint8Array) {
  const { length, lines, at } = axis
  const seen = new Uint8Array(ink.length)
  const inked = (a: number, b: number) => b >= 0 && b < lines && ink[at(a, b)] === 1
  const path: number[] = []
  for (let b = 0; b < lines; b++) {
    for (let a = 0; a < length; a++) {
      const start = at(a, b)
      if (!ink[start] || seen[start]) continue
      path.length = 0
      let line = b
      let x = a
      let moved = -STEP
      const lines3 = (l: number) => (x - moved >= STEP && Math.abs(l - b) <= 2 + (x - a) * SLOPE ? [l, l - 1, l + 1] : [l])
      while (x < length) {
        const next = lines3(line).find((l) => inked(x, l))
        if (next !== undefined) {
          if (next !== line) moved = x
          line = next
          path.push(x, line)
          seen[at(x, line)] = 1
          x++
          continue
        }
        let jump = 0
        for (let g = 1; g <= MAX_GAP && x + g < length && !jump; g++) {
          if (inked(x + g, line)) jump = g
        }
        if (!jump) break
        x += jump
      }
      if (path.length / 2 < min) continue
      // A rule is thin nearly all along; a run through a line of bold letters keeps hitting stems.
      const across = []
      for (let k = 0; k < path.length; k += 2) across.push(thickness(axis, path[k]!, path[k + 1]!, ink))
      const thin = across.filter((t) => t <= MAX_THICKNESS).length
      if (thin < across.length * THIN_SHARE) continue
      // Erase only as thick as the rule itself is, so a letter's stroke where it touches the rule stays.
      const rule = Math.min(MAX_THICKNESS, median(across) + 1)
      for (let k = 0; k < path.length; k += 2) {
        if (across[k / 2]! <= rule) clear(axis, path[k]!, path[k + 1]!, ink, erase)
      }
    }
  }
}

/** Share of a run that must be thin for it to count as a rule. */
const THIN_SHARE = 0.85

/** The ink across the direction at position a of line b: from where it starts to where it ends. */
function extent({ lines, at, across }: Axis, a: number, b: number, ink: Uint8Array): { i: number, from: number, to: number } {
  const i = at(a, b)
  let from = 0
  let to = 0
  while (b - from - 1 >= 0 && ink[i - (from + 1) * across] && to + from < MAX_THICKNESS) from++
  while (b + to + 1 < lines && ink[i + (to + 1) * across] && to + from < MAX_THICKNESS) to++
  return { i, from, to }
}

function thickness(axis: Axis, a: number, b: number, ink: Uint8Array): number {
  const { from, to } = extent(axis, a, b, ink)
  return from + to + 1
}

function clear(axis: Axis, a: number, b: number, ink: Uint8Array, erase: Uint8Array) {
  const { i, from, to } = extent(axis, a, b, ink)
  for (let d = -from; d <= to; d++) erase[i + d * axis.across] = 1
}

function median(values: number[]): number {
  const sorted = [...values].sort((x, y) => x - y)
  return sorted[sorted.length >> 1] ?? 0
}

/** Ink against paper, split at the page's own threshold (Otsu), so a grey photo and a crisp render both work. */
function inkMask({ grey }: GreyPage): Uint8Array {
  const threshold = otsu(grey)
  const ink = new Uint8Array(grey.length)
  for (let i = 0; i < grey.length; i++) ink[i] = grey[i]! < threshold ? 1 : 0
  return ink
}

/** The grey level that best splits the page into two classes (ink and paper). */
export function otsu(grey: Uint8Array | Uint8ClampedArray): number {
  const histogram = new Float64Array(256)
  for (let i = 0; i < grey.length; i++) histogram[grey[i]!]!++
  const total = grey.length
  let sum = 0
  for (let v = 0; v < 256; v++) sum += v * histogram[v]!
  let sumB = 0
  let weightB = 0
  let best = 0
  let threshold = 128
  for (let v = 0; v < 256; v++) {
    weightB += histogram[v]!
    if (weightB === 0) continue
    const weightF = total - weightB
    if (weightF === 0) break
    sumB += v * histogram[v]!
    const meanB = sumB / weightB
    const meanF = (sum - sumB) / weightF
    const between = weightB * weightF * (meanB - meanF) ** 2
    if (between > best) {
      best = between
      threshold = v + 1
    }
  }
  return threshold
}
