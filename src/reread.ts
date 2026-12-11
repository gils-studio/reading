import type { OcrLine, OcrWord } from './ocr-lines'

/**
 * A second look at single lines by a model on the device (Gemini Nano in Chrome, nano.ts), where
 * the neural OCR is unsure (fundus#115). Its main gain is word breaks: PaddleOCR runs small print
 * together ("Rechnungsnummer123456"), which breaks label matching in understanding. The second
 * reading is only taken when it keeps the same characters give or take a few letters and the
 * very same digits, so a model that guesses can neither invent text nor change a number.
 */

/** A word this long without a break is likely two or more run together. */
const RUN_TOGETHER = 14
/** Below this mean confidence a line is worth a second look. */
const UNSURE = 85
/** Share of the letters a second reading may change. */
const LETTER_CHANGES = 0.15

/** A reader of one cropped line; null when it gave no usable answer. */
export interface LineReader {
  read(crop: Blob, guess: string): Promise<string | null>
}

export const lineText = (line: OcrLine) => line.words.map((w) => w.text).join(' ')

/** Whether a line deserves a second reading: run-together words or low confidence. */
export function suspectLine(line: OcrLine): boolean {
  const letters = line.words.reduce((n, w) => n + w.text.length, 0)
  if (!letters) return false
  if (line.words.some((w) => w.text.replace(/[^\p{L}\p{N}]/gu, '').length >= RUN_TOGETHER)) return true
  const confidence = line.words.reduce((n, w) => n + w.confidence * w.text.length, 0) / letters
  return confidence < UNSURE
}

const digits = (s: string) => s.replace(/\D/g, '')
const squeeze = (s: string) => s.replace(/\s+/g, '')

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++) next.push(Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)))
    row = next
  }
  return row[b.length]!
}

/** The second reading if it may replace the first, else null. */
export function acceptReading(guess: string, reading: string | null): string | null {
  if (!reading) return null
  const text = reading.replace(/\s+/g, ' ').trim()
  if (!text || text === guess || text.includes('\n')) return null
  if (digits(text) !== digits(guess)) return null
  const a = squeeze(guess)
  const b = squeeze(text)
  return distance(a, b) <= Math.floor(LETTER_CHANGES * a.length) ? text : null
}

/** The line with new words, each set along the line where its characters stand. */
export function respaced(line: OcrLine, text: string): OcrLine {
  const parts = text.split(' ')
  const total = parts.reduce((n, p) => n + p.length, 0) + parts.length - 1
  const { x0, y0, x1, y1 } = line.bbox
  const confidence = line.words.reduce((n, w) => n + w.confidence, 0) / line.words.length
  let at = 0
  const words: OcrWord[] = parts.map((part) => {
    const from = at / total
    const to = (at + part.length) / total
    at += part.length + 1
    return { text: part, confidence, bbox: { x0: x0 + (x1 - x0) * from, y0, x1: x0 + (x1 - x0) * to, y1 } }
  })
  return { ...line, words }
}

/** Every suspect line read again where a crop of it is at hand; lines keep their order. */
export async function rereadLines(lines: readonly OcrLine[], crops: ReadonlyMap<number, Blob>, reader: LineReader): Promise<OcrLine[]> {
  const out = [...lines]
  for (const [index, crop] of crops) {
    const line = lines[index]
    if (!line) continue
    const guess = lineText(line)
    const text = acceptReading(guess, await reader.read(crop, guess).catch(() => null))
    if (text) out[index] = respaced(line, text)
  }
  return out
}
