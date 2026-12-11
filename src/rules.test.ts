import { describe, expect, it } from 'vitest'
import { otsu, removeRules } from './rules'

/** A white page with ink drawn by `draw(x, y)`. */
function page(width: number, height: number, draw: (x: number, y: number) => boolean) {
  const grey = new Uint8ClampedArray(width * height)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) grey[y * width + x] = draw(x, y) ? 20 : 235
  return { grey, width, height, at: (x: number, y: number) => grey[y * width + x]! }
}

describe('[regression] form rules do not reach OCR (#94)', () => {
  it('paints a long underline white', () => {
    const p = page(400, 60, (x, y) => y >= 40 && y <= 41 && x >= 20 && x < 380)
    removeRules(p)
    expect(p.at(200, 40)).toBe(255)
    expect(p.at(200, 41)).toBe(255)
  })

  it('keeps a letter stroke that crosses the rule', () => {
    // A vertical stroke (a letter's stem) from y 20 to 50 crossing the underline at y 40.
    const p = page(400, 60, (x, y) => (y === 40 && x >= 20 && x < 380) || (x >= 100 && x <= 102 && y >= 20 && y <= 50))
    removeRules(p)
    expect(p.at(150, 40)).toBe(255)
    expect(p.at(101, 40)).toBe(20)
    expect(p.at(101, 30)).toBe(20)
  })

  it('leaves short ink alone: letters and dashes are no rules', () => {
    const p = page(400, 60, (x, y) => y === 30 && x >= 50 && x < 80)
    expect(removeRules(p)).toBe(0)
  })

  it('removes a vertical table border too', () => {
    const p = page(200, 400, (x, y) => x === 10 && y >= 10 && y < 390)
    removeRules(p)
    expect(p.at(10, 200)).toBe(255)
  })
})

describe('otsu', () => {
  it('splits ink from paper between their grey levels', () => {
    const grey = new Uint8ClampedArray([...Array(100).fill(30), ...Array(900).fill(220)])
    const t = otsu(grey)
    expect(t).toBeGreaterThan(30)
    expect(t).toBeLessThanOrEqual(220)
  })
})
