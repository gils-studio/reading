import { describe, expect, it } from 'vitest'
import { legibilityOf } from './legibility'
import type { OcrLine } from './ocr-lines'

/** A line of words at x positions on row y; each word 10 px per character, 20 px high. */
function line(y: number, ...words: Array<[string, number, number]>): OcrLine {
  const ws = words.map(([text, confidence, x]) => ({ text, confidence, bbox: { x0: x, y0: y, x1: x + text.length * 10, y1: y + 20 } }))
  return { bbox: { x0: ws[0]!.bbox.x0, y0: y, x1: ws.at(-1)!.bbox.x1, y1: y + 20 }, words: ws }
}

describe('legibility of a page (fundus#128)', () => {
  it('counts the letters read sure and marks unsure words next to each other as one spot', () => {
    const lines = [
      line(100, ['Rechnungsbetrag', 95, 0], ['1.2B4,5G', 40, 200], ['EUR', 60, 290]),
      line(200, ['Kundennummer', 92, 0], ['4711', 90, 200]),
    ]
    const { sure, unsure } = legibilityOf(lines, 1000, 1000)
    expect(sure).toBeCloseTo((15 + 12 + 4) / (15 + 6 + 3 + 12 + 4), 3)
    expect(unsure).toEqual([{ x: 0.2, y: 0.1, w: 0.12, h: 0.02 }])
  })

  it('says nothing about a page with hardly any text, and passes a lone stray mark over', () => {
    const page = legibilityOf([line(0, ['Seite', 90, 0], ['2', 95, 80], ['~', 10, 120], ['i', 20, 200])], 1000, 1000, 0.8)
    expect(page).toEqual({ sure: null, unsure: [], sharpness: 0.8 })
  })

  it('keeps the least sure spots first, and no more than a page can show', () => {
    const lines = Array.from({ length: 80 }, (_, i) => line(i * 10, ['ab', i, 0]))
    const { unsure } = legibilityOf(lines, 1000, 1000)
    expect(unsure).toHaveLength(60)
    expect(unsure[0]!.y).toBe(0)
  })
})
