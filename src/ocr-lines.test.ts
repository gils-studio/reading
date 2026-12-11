import { describe, expect, it } from 'vitest'
import { headingsOf, linesToText, textCells, type OcrLine, type OcrWord } from './ocr-lines'

/** A line of words at x positions; each word 10 px per character, the line 20 px high. */
function line(...words: Array<[string, number, number]>): OcrLine {
  const ws: OcrWord[] = words.map(([text, confidence, x]) => ({ text, confidence, bbox: { x0: x, y0: 0, x1: x + text.length * 10, y1: 20 } }))
  return { bbox: { x0: ws[0]!.bbox.x0, y0: 0, x1: ws.at(-1)!.bbox.x1, y1: 20 }, words: ws }
}

describe('linesToText', () => {
  it('keeps columns apart at their place on the page', () => {
    // Address window and contact column on one tesseract line (a phone photo of a letter).
    expect(linesToText([line(['Gerrit', 93, 0], ['Muster', 90, 70], ['Nutzen', 85, 600], ['Sie', 90, 670])])).toBe(`Gerrit Muster${' '.repeat(47)}Nutzen Sie`)
  })

  it('puts a value under its table header', () => {
    const text = linesToText([line(['Ordner', 90, 0], ['Rechnungs-Nr.:', 90, 300]), line(['Must/1', 90, 0], ['20249999', 95, 300])])
    const [head, values] = text.split('\n')
    expect(values!.indexOf('20249999')).toBe(head!.indexOf('Rechnungs-Nr.:'))
  })

  it('drops runs of show-through noise and edge scraps', () => {
    expect(linesToText([
      line(['SE', 30, 0], ['KR', 20, 30], ['Ya', 10, 60]),
      line(['a', 17, 0], ['Kunde:', 84, 40], ['Gerrit', 93, 120], ['Muster', 90, 190]),
    ])).toBe('Kunde: Gerrit Muster')
  })

  it('keeps an unsure run when a sure word vouches for it', () => {
    expect(linesToText([line(['Lieferbeginn:', 40, 0], ['05.04.2024', 88, 140])])).toBe('Lieferbeginn: 05.04.2024')
  })

  it('parts a label from the value an underscore glued to it (fundus#127)', () => {
    expect(linesToText([line(['Rechnungsnummer_2025-0193377', 90, 0])])).toBe('Rechnungsnummer 2025-0193377')
    expect(linesToText([line(['kunden_nr', 90, 0])])).toBe('kunden_nr')
  })

  it('keeps an unsure amount before the words it counts, and a fraction alone in its column (brodelbuch#349)', () => {
    expect(linesToText([line(['½', 40, 0], ['tsp', 90, 20], ['salt', 92, 60])])).toBe('½ tsp salt')
    expect(linesToText([line(['1', 55, 0], ['c', 75, 20], ['sugar', 92, 40])])).toBe('1 c sugar')
    expect(linesToText([line(['½', 50, 0]), line(['3/4', 50, 0])])).toBe('½\n3/4')
    // An unsure scrap before more unsure scraps is still noise, and so is a lone unsure digit.
    expect(linesToText([line(['1', 30, 0], ['a', 20, 20], ['Kunde:', 84, 40])])).toBe('Kunde:')
    expect(linesToText([line(['7', 50, 0])])).toBe('')
    // A bullet read as a digit before the real amount is no amount.
    expect(linesToText([line(['0', 50, 0], ['800', 96, 20], ['g', 95, 50], ['tomatoes', 97, 70])])).toBe('800 g tomatoes')
  })

  it('keeps the hand reader\'s less sure lines and their leading amounts (brodelbuch#425)', () => {
    const unsure = [line(['2', 40, 0], ['cups', 48, 20], ['flour', 46, 70])]
    expect(linesToText(unsure)).toBe('')
    expect(linesToText(unsure, { hand: true })).toBe('2 cups flour')
    expect(textCells(unsure, 200, 40, { hand: true }).map((c) => c.text)).toEqual(['2 cups flour'])
    // Still too unsure: a scrap of the paper's edge.
    expect(linesToText([line(['ll', 20, 0], ['xv', 25, 30])], { hand: true })).toBe('')
  })

  it('keeps a sure position number in a table and the salutation of the address window', () => {
    expect(linesToText([line(['1', 92, 0], ['Technikerstunde', 95, 200]), line(['Herrn', 50, 0])])).toBe(`1${' '.repeat(19)}Technikerstunde\nHerrn`)
  })
})

describe('[regression] pieces of a form read as sparse text become rows again (#94)', () => {
  /** A piece of text at (x, y), 20 px high, with a baseline falling `tilt` px per px. */
  function piece(text: string, x: number, y: number, tilt = 0): OcrLine {
    const x1 = x + text.length * 10
    const word: OcrWord = { text, confidence: 95, bbox: { x0: x, y0: y, x1, y1: y + 20 } }
    return { bbox: word.bbox, words: [word], baseline: { x0: x, y0: y + 16, x1, y1: y + 16 + tilt * (x1 - x) } }
  }

  it('puts a label and its value on one line', () => {
    expect(linesToText([piece('Verbrauch', 0, 102), piece('E-Mail:', 0, 70), piece('11.700 kWh', 300, 100), piece('erika@example.org', 300, 70)]))
      .toBe(`E-Mail:${' '.repeat(23)}erika@example.org\nVerbrauch${' '.repeat(21)}11.700 kWh`)
  })

  it('follows the tilt of a photo across the page', () => {
    // The page falls 1 px every 40 px: the right window stands 15 px lower than the left one.
    const tilt = 1 / 40
    const text = linesToText([piece('Herrn', 0, 100, tilt), piece('Herrn', 600, 115, tilt), piece('Erika Muster', 0, 130, tilt), piece('Erika Muster', 600, 145, tilt)])
    expect(text.split('\n')).toHaveLength(2)
  })
})

describe('headingsOf (fundus#225)', () => {
  /** A line of text at (x, y) whose letters stand `size` px tall, each character `size / 2` wide, falling `tilt` px per px. */
  function text(words: string, x: number, y: number, size = 20, tilt = 0): OcrLine {
    let at = x
    const ws: OcrWord[] = words.split(' ').map((word) => {
      const w = word.length * size / 2
      const y0 = y + tilt * (at - x)
      const out = { text: word, confidence: 95, bbox: { x0: at, y0, x1: at + w, y1: y0 + size + tilt * w } }
      at += w + size / 2
      return out
    })
    return { bbox: { x0: x, y0: y, x1: at, y1: y + size + tilt * (at - x) }, words: ws, baseline: { x0: x, y0: y + size, x1: at, y1: y + size + tilt * (at - x) } }
  }
  /** Ten lines of body text from `y` down, 30 px apart. */
  const body = (y: number, tilt = 0) => Array.from({ length: 10 }, (_, i) => text('nach wie vor bedingt durch viele Faktoren kann eine Prognose', 0, y + 30 * i, 20, tilt))

  it('finds the large line of a letter, not its body', () => {
    expect(headingsOf([text('Lindenau Energie', 0, 0), text('Gut versorgt für lange Zeit', 0, 100, 40), ...body(200)])).toEqual(['Gut versorgt für lange Zeit'])
  })

  it('joins a heading set on two lines', () => {
    expect(headingsOf([text('Danke schön', 0, 100, 40), text('für Ihre Bestellung', 0, 145, 40), ...body(260)])).toEqual(['Danke schön für Ihre Bestellung'])
  })

  it('keeps two headings apart when they stand apart, top first', () => {
    expect(headingsOf([text('lumina', 600, 0, 60), text('Gut versorgt für lange Zeit', 0, 120, 40), ...body(200)])).toEqual(['lumina', 'Gut versorgt für lange Zeit'])
  })

  it('leaves out large print low on the page', () => {
    expect(headingsOf([...body(0), text('Jetzt sichern', 0, 330, 40)])).toEqual([])
  })

  it('does not take long words on a tilted photo for large letters', () => {
    expect(headingsOf([text('Gut versorgt für lange Zeit', 0, 100, 40, 0.05), ...body(200, 0.05)])).toEqual(['Gut versorgt für lange Zeit'])
    expect(headingsOf([text('Vertragsbestätigungsunterlagen', 0, 100, 20, 0.05), ...body(200, 0.05)])).toEqual([])
  })

  it('finds none on a page with too little text to tell', () => {
    expect(headingsOf([text('Gut versorgt', 0, 100, 40), text('Summe 14,80', 0, 200)])).toEqual([])
  })
})

describe('textCells', () => {
  /** A word at (x, y), 10 px per character, `size` px tall. */
  const word = (text: string, x: number, y: number, confidence = 95, size = 20): OcrWord => ({ text, confidence, bbox: { x0: x, y0: y, x1: x + text.length * size / 2, y1: y + size } })
  const row = (...words: OcrWord[]): OcrLine => ({ bbox: { x0: words[0]!.bbox.x0, y0: Math.min(...words.map((w) => w.bbox.y0)), x1: words.at(-1)!.bbox.x1, y1: Math.max(...words.map((w) => w.bbox.y1)) }, words })

  it('gives each column of a row its own cell, with its place as shares of the page', () => {
    const cells = textCells([row(word('200', 100, 200), word('g', 140, 200), word('Mehl', 160, 200), word('Den', 600, 200), word('Ofen', 640, 200))], 1000, 2000)
    expect(cells.map((c) => c.text)).toEqual(['200 g Mehl', 'Den Ofen'])
    expect(cells[0]!.box).toEqual({ x: 0.1, y: 0.1, w: 0.1, h: 0.01 })
    expect(cells.map((c) => c.row)).toEqual([0, 0])
  })

  it('says how large its letters stand and how sure the reader was', () => {
    const [title, body] = textCells([row(word('Apfelkuchen', 0, 0, 90, 60)), row(word('Mehl', 0, 100, 60), word('sieben', 50, 100, 98))], 1000, 1000)
    expect(title!.size).toBeCloseTo(0.06)
    expect(body!.size).toBeCloseTo(0.02)
    expect(body!.lowest).toBe(60)
    expect(body!.confidence).toBe(Math.round((60 * 4 + 98 * 6) / 10))
    expect([title!.row, body!.row]).toEqual([0, 1])
  })

  it('leaves out the noise linesToText leaves out', () => {
    expect(textCells([row(word('SE', 0, 0, 30), word('KR', 30, 0, 20))], 100, 100)).toEqual([])
  })
  /**
   * A newspaper page in two columns 24 px apart, less than COLUMN_GAP line heights (brodelbuch#349):
   * the reader ran every other row across the gutter, the rows between it read as two pieces.
   * `tilt`: how far the page falls per pixel to the right (a photo held at a slant).
   */
  /** Two newspaper columns; `tilt` turns the lines, `lean` slants the columns (a page taken at an angle). */
  function newspaper(tilt = 0, lean = 0): OcrLine[] {
    const left = ['Feeding the festive', 'throngs that visit', 'your home between', 'Thanksgiving and New', 'Year is no small job', 'even for the most', 'enthusiastic of the', 'hostesses who plan']
    const right = ['6 chicken breasts', '2 eggs, beaten', '1 cup cracker crumbs', '1/3 cup butter', '1/2 cup water', '1/4 cup sherry', 'Remove the skin', 'and pound flat']
    const words = (text: string, x: number, y: number) => {
      const out: OcrWord[] = []
      for (const t of text.split(' ')) {
        out.push(word(t, x, y + tilt * x))
        x += t.length * 10 + 10
      }
      return out
    }
    const lineOf = (ws: OcrWord[]): OcrLine => ({ ...row(...ws), baseline: { x0: ws[0]!.bbox.x0, y0: ws[0]!.bbox.y0, x1: ws.at(-1)!.bbox.x1, y1: ws.at(-1)!.bbox.y0 } })
    return left.flatMap((text, i) => {
      const y = 100 + i * 40
      // The left column ends at 220 at most, the right one starts at 244.
      const [a, b] = [words(text, 20 - lean * y, y), words(right[i]!, 244 - lean * y, y)]
      return i % 2 === 0 ? [lineOf([...a, ...b])] : [lineOf(a), lineOf(b)]
    })
  }

  it('parts a line the reader ran across the narrow gutter of a newspaper, also on a turned or slanted photo', () => {
    for (const [tilt, lean] of [[0, 0], [0.03, 0], [0, 0.2], [-0.03, 0.16]] as const) {
      const cells = textCells(newspaper(tilt, lean), 1000, 1000)
      expect(cells.map((c) => c.text)).toContain('Feeding the festive')
      expect(cells.map((c) => c.text)).toContain('6 chicken breasts')
      expect(cells.map((c) => c.text)).toContain('your home between')
      expect(cells.map((c) => c.text)).toContain('1 cup cracker crumbs')
    }
    // Columns set well apart with two lines across them, spaced a little wider at the gap: headings, kept whole.
    const spaced = (text: string, x: number, y: number, wide: number) =>
      text.split(' ').map((t, i) => { const w = word(t, x, y); x += t.length * 10 + (i === wide ? 24 : 10); return w })
    const headed = [
      row(...spaced('Our Thanksgiving and New Year menus', 20, 60, 2)),
      ...newspaper().flatMap((l) => [l.words.filter((w) => w.bbox.x0 < 230), l.words.filter((w) => w.bbox.x0 >= 230).map((w) => word(w.text, w.bbox.x0 + 40, w.bbox.y0))])
        .filter((ws) => ws.length > 0).map((ws) => row(...ws)),
      row(...spaced('Our Thanksgiving and New Year menus', 20, 440, 2)),
    ]
    expect(textCells(headed, 1000, 1000).filter((c) => c.text === 'Our Thanksgiving and New Year menus')).toHaveLength(2)
    // The text, read as tesseract's lines, stays as it was.
    expect(linesToText(newspaper())).toContain('Thanksgiving and New 1/3 cup butter')
  })

  it('parts two lines run across the gutter between the columns, under a title over both', () => {
    // Only rows 3 and 5 read across; a large title over both columns breaks nowhere near the gap.
    const lines = newspaper().flatMap((l) => {
      const y = l.words[0]!.bbox.y0
      const parts = [l.words.filter((w) => w.bbox.x0 < 230), l.words.filter((w) => w.bbox.x0 >= 230)].filter((ws) => ws.length > 0)
      return y === 220 || y === 300 ? [row(...parts.flat())] : parts.map((ws) => row(...ws))
    })
    const title = row(word('Serve', 20, 20, 95, 60), word('Chicken', 200, 20, 95, 60))
    const cells = textCells([title, ...lines], 1000, 1000).map((c) => c.text)
    expect(cells).toContain('Thanksgiving and New')
    expect(cells).toContain('1/3 cup butter')
    expect(cells).toContain('enthusiastic of the')
    expect(cells).toContain('Remove the skin')
    expect(cells).toContain('Serve Chicken')
  })

  it('keeps prose whole that runs across the page, though its word gaps stand under each other', () => {
    // Words of four letters 10 px apart: every line breaks at the same places, by chance.
    const prose = Array.from({ length: 10 }, (_, i) => Array.from({ length: 9 }, (_, j) => `w${i}${j}x`).join(' '))
    const lines = prose.map((text, i) => row(...text.split(' ').map((t, j) => word(t, 20 + j * 50, 100 + i * 40))))
    expect(textCells(lines, 1000, 1000).map((c) => c.text)).toEqual(prose)
  })
})
