import { describe, expect, it } from 'vitest'
import type { OcrLine } from './ocr-lines'
import { acceptReading, lineText, rereadLines, respaced, suspectLine, type LineReader } from './reread'

const line = (texts: string[], confidence = 95): OcrLine => ({
  bbox: { x0: 0, y0: 10, x1: 200, y1: 22 },
  words: texts.map((text, i) => ({ text, confidence, bbox: { x0: i * 50, y0: 10, x1: i * 50 + 40, y1: 22 } })),
})

/** The second look at unsure lines (fundus#115): it may fix word breaks and a letter, never a number. */
describe('rereading unsure lines', () => {
  it('picks lines with run-together words or low confidence', () => {
    expect(suspectLine(line(['Rechnungsnummer123456']))).toBe(true)
    expect(suspectLine(line(['Rechnung', 'vom', '12.03.2024'], 60))).toBe(true)
    expect(suspectLine(line(['Rechnung', 'vom', '12.03.2024']))).toBe(false)
  })

  it('takes a reading that only adds word breaks or changes a letter', () => {
    expect(acceptReading('Rechnungsnummer123456', 'Rechnungsnummer 123456')).toBe('Rechnungsnummer 123456')
    expect(acceptReading('IhreKundennummer:4711', 'Ihre Kundennummer: 4711')).toBe('Ihre Kundennummer: 4711')
    expect(acceptReading('Vertragsende3l.12.2025', 'Vertragsende 3l.12.2025')).toBe('Vertragsende 3l.12.2025')
  })

  it('refuses a reading that changes a digit, invents text or spans lines', () => {
    expect(acceptReading('Betrag 120,50 EUR', 'Betrag 129,50 EUR')).toBeNull()
    expect(acceptReading('Betrag 120,50 EUR', 'Der Betrag beläuft sich auf 120,50 EUR')).toBeNull()
    expect(acceptReading('Betrag 120,50', 'Betrag\n120,50')).toBeNull()
    expect(acceptReading('Betrag 120,50', null)).toBeNull()
    expect(acceptReading('Betrag 120,50', 'Betrag 120,50')).toBeNull()
  })

  it('sets the new words along the line', () => {
    const out = respaced(line(['abcdef']), 'abc def')
    expect(out.words.map((w) => w.text)).toEqual(['abc', 'def'])
    expect(out.words[0]!.bbox.x0).toBe(0)
    expect(out.words[1]!.bbox.x1).toBe(200)
    expect(out.words[0]!.bbox.x1).toBeLessThan(out.words[1]!.bbox.x0)
  })

  it('replaces only the lines it has a crop for and an accepted reading', async () => {
    const lines = [line(['Rechnungsnummer123456']), line(['Kundennummer4711']), line(['Datum'])]
    const asked: string[] = []
    const reader: LineReader = {
      async read(_crop, guess) {
        asked.push(guess)
        return guess === 'Rechnungsnummer123456' ? 'Rechnungsnummer 123456' : 'Kundennummer 4712'
      },
    }
    const crops = new Map([[0, new Blob()], [1, new Blob()]])
    const out = await rereadLines(lines, crops, reader)
    expect(out.map(lineText)).toEqual(['Rechnungsnummer 123456', 'Kundennummer4711', 'Datum'])
    expect(asked).toHaveLength(2)
  })

  it('keeps the first reading when the reader fails', async () => {
    const reader: LineReader = { read: async () => { throw new Error('gone') } }
    const out = await rereadLines([line(['abcdefghijklmnop'])], new Map([[0, new Blob()]]), reader)
    expect(lineText(out[0]!)).toBe('abcdefghijklmnop')
  })
})
