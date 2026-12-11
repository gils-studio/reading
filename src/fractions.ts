/**
 * Stacked fractions read again by their halves (gils-kit#353). Old print sets a fraction as a
 * numerator over a bar over a denominator, a glyph a third of the line high. A recognizer fine-tuned
 * on such print (the `print` set) reads it as a fraction, but nearly always as ½, and sure of it:
 * ¼ and ⅓ look alike at 48 px. Cut at its bar, the two halves are single digits the recognizer reads
 * right. These are the pure steps: where the glyph stands in the line, where its bar is, and which
 * fraction two digits make. paddle.ts cuts and reads the halves.
 */
import type { Rgba } from './paddle'

/** The fractions a line may read, by numerator and denominator. */
const FRACTIONS: Record<string, string> = { '1/2': '½', '1/4': '¼', '3/4': '¾', '1/3': '⅓', '2/3': '⅔', '1/8': '⅛' }
export const isFraction = (char: string) => Object.values(FRACTIONS).includes(char)

/** A numerator 1 reads as one of these at this size. */
const ONE = new Set(['1', 'i', 'I', 'l', '|', '!'])

/** The bar is looked for in this band of the glyph's height (top 0, bottom 1)... */
const BAR_BAND = [0.3, 0.75] as const
/** ...and taken only in this one: a bar higher or lower is a letter's stroke, not a fraction's. */
const BAR_TAKEN = [0.35, 0.65] as const

/**
 * The time steps of a line's reading the character at `index` stands between: from halfway to the
 * one before to halfway to the one after (at the ends three steps out), as [from, to) in steps.
 */
export function glyphSteps(starts: readonly number[], index: number): [number, number] {
  const at = starts[index]!
  const from = index > 0 ? (starts[index - 1]! + at) / 2 : Math.max(0, at - 3)
  const to = (index + 1 < starts.length ? (starts[index + 1]! + at) / 2 : at + 3) + 1
  return [from, to]
}

/** Dark pixels of an image: below the middle between its 5th and 95th brightness percentile. */
function inkOf(image: Rgba, x0 = 0, x1 = image.width): Uint8Array {
  const { data, width, height } = image
  const w = x1 - x0
  const grey = new Float32Array(w * height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * width + x0 + x) * 4
      grey[y * w + x] = 0.299 * data[i]! + 0.587 * data[i + 1]! + 0.114 * data[i + 2]!
    }
  }
  const sorted = Float32Array.from(grey).sort()
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!
  const cut = (at(0.05) + at(0.95)) / 2
  return grey.map((g) => (g < cut ? 1 : 0)) as unknown as Uint8Array
}

/**
 * Where a stacked fraction stands in an image of its stretch of the line (full line height): its
 * columns [x0, x1) trimmed to the ink with two pixels to spare, and the row of its bar. Null when no
 * bar stands near the middle, so the glyph is not a stacked fraction.
 */
export function fractionParts(image: Rgba): { x0: number, x1: number, bar: number } | null {
  const { width, height } = image
  if (width < 2 || height < 8) return null
  const all = inkOf(image)
  const columns: number[] = []
  for (let x = 0; x < width; x++) {
    let ink = 0
    for (let y = 0; y < height; y++) ink += all[y * width + x]!
    if (ink) columns.push(x)
  }
  if (!columns.length) return null
  const x0 = Math.max(0, columns[0]! - 2)
  const x1 = Math.min(width, columns.at(-1)! + 3)
  const ink = inkOf(image, x0, x1)
  const w = x1 - x0
  let bar = -1
  let most = -1
  for (let y = Math.floor(height * BAR_BAND[0]); y < Math.floor(height * BAR_BAND[1]); y++) {
    let row = 0
    for (let x = 0; x < w; x++) row += ink[y * w + x]!
    if (row > most) {
      most = row
      bar = y
    }
  }
  if (bar < 0 || bar < BAR_TAKEN[0] * height || bar > BAR_TAKEN[1] * height) return null
  return { x0, x1, bar }
}

/** The fraction a numerator and a denominator read as, or null when they make none. */
export function fractionOf(numerator: string, denominator: string): string | null {
  const n = numerator.trim()
  return FRACTIONS[`${ONE.has(n) ? '1' : n}/${denominator.trim()}`] ?? null
}
