import { describe, expect, test } from 'vitest'
import { layoutText, tidyLayout, type TextRun } from './layout'

const run = (str: string, x: number, y: number, width = str.length * 5, height = 10): TextRun => ({ str, transform: [height, 0, 0, height, x, y], width, height })

describe('PDF text layout', () => {
  /**
   * Requirement: a PDF's text layer reads in the order a person reads the page, so labels stand
   * before their values. pdf.js returns runs in drawing order (fundus#77: "05.03.2018 Nr. 471102 vom").
   */
  test('[requirement] runs in reading order: lines top to bottom, runs left to right', () => {
    const runs = [run('05.03.2018', 200, 700), run('Handelsrechnung Nr. 471102 vom', 40, 700, 150), run('Footer', 40, 40), run('Währung: EUR', 40, 680)]
    expect(layoutText(runs)).toBe('Handelsrechnung Nr. 471102 vom 05.03.2018\nWährung: EUR\nFooter')
  })

  test('[pinned] runs that touch form one word; a baseline shifted a little stays on its line', () => {
    expect(layoutText([run('Rech', 40, 700, 20), run('nung', 60, 700.5, 20), run('2025', 88, 699)])).toBe('Rechnung 2025')
  })

  /**
   * Requirement: columns stay apart and a value stays under its table header (fundus#87), so
   * understanding can pair "Rechnungs-Nr." with the number under it and not with the next column.
   */
  test('[requirement] a wide gap is a cell break at the column where the run stands', () => {
    const text = layoutText([
      run('Kunde:', 40, 700), run('Erika Muster', 120, 700), run('Rechnungs-Nr.', 300, 700),
      run('Rechnungsbetrag', 40, 680), run('4711', 300, 680),
    ])
    const [first, second] = text.split('\n')
    expect(first).toMatch(/^Kunde: {3,}Erika Muster {3,}Rechnungs-Nr\.$/)
    expect(second!.indexOf('4711')).toBe(first!.indexOf('Rechnungs-Nr.'))
    expect(tidyLayout(`${text}\n\n  a  b`)).toBe(`${text}\n  a b`)
  })
})
