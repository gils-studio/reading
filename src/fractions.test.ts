import { describe, expect, it } from 'vitest'
import { fractionOf, fractionParts, glyphSteps, isFraction } from './fractions'
import { readFractions, type PaddleModels, type Rgba, type TextBox } from './paddle'

/** A white image with black rectangles (x, y, w, h). */
function image(width: number, height: number, rects: Array<[number, number, number, number]>): Rgba {
  const data = new Uint8ClampedArray(width * height * 4).fill(255)
  for (const [x, y, w, h] of rects) {
    for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) data.set([0, 0, 0], (yy * width + xx) * 4)
  }
  return { data, width, height }
}

/** A stacked fraction at the left of a glyph image 96 px high: a stroke, a bar, a block. */
const STACKED: Array<[number, number, number, number]> = [[12, 8, 3, 34], [4, 46, 22, 4], [8, 56, 14, 32]]

/** Stacked fractions in old print (gils-kit#353): cut at the bar, each half read as a digit. */
describe('stacked fractions', () => {
  it('finds the bar near the middle and the ink left and right', () => {
    expect(fractionParts(image(34, 96, STACKED))).toEqual({ x0: 2, x1: 28, bar: 46 })
  })

  it('takes a glyph without a bar near the middle for no fraction', () => {
    // A stroke from top to bottom (an l): every row inks the same, the first of the band is too high.
    expect(fractionParts(image(20, 96, [[8, 4, 4, 88]]))).toBeNull()
    // A bar low down: an underscore, not a fraction's.
    expect(fractionParts(image(20, 96, [[2, 80, 16, 4]]))).toBeNull()
    expect(fractionParts(image(20, 96, []))).toBeNull()
  })

  it('makes a fraction only of digits that make one', () => {
    expect(fractionOf('1', '4')).toBe('¼')
    expect(fractionOf('i', '3')).toBe('⅓')
    expect(fractionOf('3', '4')).toBe('¾')
    expect(fractionOf('a', '3')).toBeNull()
    expect(fractionOf('1', '72')).toBeNull()
    expect(fractionOf('', '2')).toBeNull()
    expect(isFraction('⅓')).toBe(true)
    expect(isFraction('1')).toBe(false)
  })

  it('takes a character from halfway to its neighbours', () => {
    expect(glyphSteps([1, 4, 6], 0)).toEqual([0, 3.5])
    expect(glyphSteps([1, 4, 6], 1)).toEqual([2.5, 6])
    expect(glyphSteps([1, 4, 6], 2)).toEqual([5, 10])
  })

  describe('read again by their halves', () => {
    const dict = ['1', '3', '4', '½', '¼', 'c']
    // A line 200 × 48: the fraction (as STACKED, at half the size) at its left, then a letter.
    const page = image(200, 48, [[6, 4, 2, 17], [2, 23, 11, 2], [4, 28, 7, 16], [40, 20, 10, 14]])
    const box: TextBox = { cx: 100, cy: 24, ux: 1, uy: 0, halfLength: 100, halfHeight: 24, score: 1 }
    const line = (text: string) => [...text].map((char, i) => ({ char, p: 0.9, from: i * 4 + 1, to: i * 4 + 1 }))
    /** A recognizer that reads the given texts, one per call, and notes how often it was asked. */
    const reader = (...texts: string[]) => {
      const asked: string[] = []
      const recognize: PaddleModels['recognize'] = async () => {
        const text = texts[asked.length] ?? ''
        asked.push(text)
        const classes = dict.length + 2
        const probs = new Float32Array(Math.max(1, text.length) * classes)
        ;[...text].forEach((ch, t) => (probs[t * classes + dict.indexOf(ch) + 1] = 0.9))
        return { probs, steps: Math.max(1, text.length), classes }
      }
      return { recognize, asked }
    }
    const read = async (text: string, ...halves: string[]) => {
      const { recognize, asked } = reader(...halves)
      const chars = await readFractions(page, box, line(text), 25, recognize, dict)
      return { text: chars.map((c) => c.char).join(''), asked: asked.length }
    }

    it('replaces the fraction its halves make', async () => {
      expect(await read('½ c', '1', '4')).toEqual({ text: '¼ c', asked: 2 })
    })

    it('keeps the fraction read when the halves make none', async () => {
      expect(await read('½ c', '1', 'c')).toEqual({ text: '½ c', asked: 2 })
    })

    it('asks nothing of a line without a fraction', async () => {
      expect(await read('1 c', '1', '4')).toEqual({ text: '1 c', asked: 0 })
    })
  })
})
