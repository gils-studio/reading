import type { OcrLine, OcrWord } from './ocr-lines'

/**
 * How well a page could be read (fundus#128): how much of its text the OCR was sure of, where it
 * was not, and how sharp the picture is. Raw measures only; whether a page counts as hard to read
 * is judged where it is shown (documents/shared/legibility.ts), so the line can move without
 * reading any page again.
 */
export interface PageLegibility {
  /** Share of the letters and digits read in sure words, 0..1; null when the page has too little text to judge. */
  sure: number | null
  /** Runs of unsure words, as shares of the page's width and height (0..1), surest last. */
  unsure: Array<{ x: number, y: number, w: number, h: number }>
  /** Edge sharpness of the picture read (sharpness.ts); null when not measured or not judgeable. */
  sharpness: number | null
}

/** Words below this confidence (0..100) are unsure. */
export const SURE_WORD = 80
/** Fewer letters and digits than this on a page say nothing about it (an empty back side). */
const MIN_CHARS = 40
/** At most this many regions are kept per page: the least sure ones. */
const MAX_REGIONS = 60

const signs = (w: OcrWord) => w.text.replace(/[^\p{L}\p{N}]/gu, '').length

/**
 * The legibility of a page from its OCR lines; `width` and `height` are the size of the image the
 * lines' boxes are in. Unsure words next to each other on a line form one region, so a garbled
 * amount is one mark and not three.
 */
export function legibilityOf(lines: readonly OcrLine[], width: number, height: number, sharpness: number | null = null): PageLegibility {
  let all = 0
  let sure = 0
  const runs: Array<{ x0: number, y0: number, x1: number, y1: number, confidence: number, n: number }> = []
  for (const line of lines) {
    let run: (typeof runs)[number] | null = null
    for (const word of line.words) {
      const n = signs(word)
      all += n
      if (word.confidence >= SURE_WORD) {
        sure += n
        run = null
        continue
      }
      // A lone stray mark is noise, not a value the page lost.
      if (n < 2 && !run) continue
      const b = word.bbox
      if (run) {
        run.x0 = Math.min(run.x0, b.x0)
        run.y0 = Math.min(run.y0, b.y0)
        run.x1 = Math.max(run.x1, b.x1)
        run.y1 = Math.max(run.y1, b.y1)
        run.confidence = (run.confidence * run.n + word.confidence * n) / (run.n + n)
        run.n += n
      } else {
        run = { x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1, confidence: word.confidence, n }
        runs.push(run)
      }
    }
  }
  const round = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 1000) / 1000
  const unsure = width > 0 && height > 0
    ? runs
        .sort((a, b) => a.confidence - b.confidence)
        .slice(0, MAX_REGIONS)
        .map((r) => ({ x: round(r.x0 / width), y: round(r.y0 / height), w: round((r.x1 - r.x0) / width), h: round((r.y1 - r.y0) / height) }))
        .filter((r) => r.w > 0 && r.h > 0)
    : []
  return { sure: all >= MIN_CHARS ? Math.round((sure / all) * 1000) / 1000 : null, unsure, sharpness }
}
