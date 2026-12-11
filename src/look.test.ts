import { describe, expect, it } from 'vitest'
import { applyLook, estimateLight } from './look'

/**
 * A synthetic photographed page: paper that reflects `paper` of the light, print that reflects
 * `ink`, lit by `light(x, y)` (0..255 per channel). Print is a ruled block of text lines.
 */
function page(width: number, height: number, options: {
  light: (x: number, y: number) => readonly [number, number, number]
  print?: (x: number, y: number) => readonly [number, number, number] | null
}) {
  const px = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const light = options.light(x, y)
      const reflect = options.print?.(x, y) ?? [0.92, 0.92, 0.92]
      const i = (y * width + x) * 4
      for (let c = 0; c < 3; c++) px[i + c] = light[c]! * reflect[c]!
      px[i + 3] = 255
    }
  }
  return px
}

const INK = [0.12, 0.12, 0.12] as const
/** Text lines: 3 px strokes every 14 px, in the middle of the page. */
const lines = (width: number) => (x: number, y: number) => (x > width * 0.1 && x < width * 0.9 && y % 14 < 3 ? INK : null)
const at = (px: Uint8ClampedArray, width: number, x: number, y: number) => px[(y * width + x) * 4]!
const rgbAt = (px: Uint8ClampedArray, width: number, x: number, y: number) => [...px.subarray((y * width + x) * 4, (y * width + x) * 4 + 3)]

describe('the document look evens out the light on a photographed page (fundus#175)', () => {
  it('turns paper white and print black from the bright side to the shaded side', () => {
    const width = 300
    const height = 420
    // Light falls from 250 on the right to 110 on the left, as next to a window.
    const px = page(width, height, { light: (x) => { const l = 110 + (140 * x) / width; return [l, l, l] }, print: lines(width) })
    applyLook(px, width, height, 'document')
    for (const x of [40, 150, 260]) {
      expect(at(px, width, x, 7), `paper at x=${x}`).toBeGreaterThanOrEqual(248)
      expect(at(px, width, x, 15), `ink at x=${x}`).toBeLessThanOrEqual(40)
    }
  })

  it('takes a hand\'s shadow off the paper but keeps the print inside it', () => {
    const width = 300
    const height = 420
    const shadow = (x: number, y: number) => x > 100 && x < 220 && y > 150 && y < 300
    const px = page(width, height, { light: (x, y) => (shadow(x, y) ? [130, 130, 130] : [235, 235, 235]), print: lines(width) })
    applyLook(px, width, height, 'document')
    expect(at(px, width, 160, 231)).toBeGreaterThanOrEqual(240)
    expect(at(px, width, 160, 225)).toBeLessThanOrEqual(60)
  })
})

describe('[regression] the scan look keeps a sparse page readable (#83, #150)', () => {
  it('leaves white paper white and a few strokes black when under 1 % of the page is ink', () => {
    const width = 200
    const height = 280
    const px = page(width, height, { light: () => [240, 240, 240], print: (x, y) => (y > 100 && y < 103 && x > 60 && x < 120 ? INK : null) })
    applyLook(px, width, height, 'document')
    expect(at(px, width, 20, 20)).toBe(255)
    expect(at(px, width, 90, 101)).toBeLessThanOrEqual(40)
  })

  it('keeps faint grey print visible instead of washing it out', () => {
    const width = 200
    const height = 280
    // Pencil-grey text: reflects 55 % where paper reflects 92 %.
    const px = page(width, height, { light: () => [220, 220, 220], print: (x, y) => (y % 14 < 3 && x > 20 && x < 180 ? [0.55, 0.55, 0.55] : null) })
    applyLook(px, width, height, 'document')
    expect(at(px, width, 100, 15)).toBeLessThanOrEqual(170)
    expect(at(px, width, 100, 8)).toBe(255)
  })
})

describe('print that is dark on purpose stays dark (fundus#175)', () => {
  it('does not lift a large black box to white as if it were shade', () => {
    const width = 300
    const height = 420
    const box = (x: number, y: number) => x > 60 && x < 240 && y > 120 && y < 300
    const px = page(width, height, { light: () => [235, 235, 235], print: (x, y) => (box(x, y) ? [0.06, 0.06, 0.06] : null) })
    applyLook(px, width, height, 'document')
    expect(at(px, width, 150, 210)).toBeLessThanOrEqual(60)
    expect(at(px, width, 20, 20)).toBe(255)
  })

  it('leaves a dark page (no paper) as it was', () => {
    const width = 120
    const height = 160
    const px = page(width, height, { light: () => [40, 40, 40], print: lines(width) })
    expect(estimateLight(px, width, height)).toBeNull()
  })
})

describe('the colour look keeps colours on white paper (fundus#175)', () => {
  it('takes a warm lamp\'s cast off the paper and keeps a red stamp red', () => {
    const width = 300
    const height = 420
    const stamp = (x: number, y: number) => x > 120 && x < 180 && y > 200 && y < 215
    const px = page(width, height, {
      light: () => [245, 225, 170],
      print: (x, y) => (stamp(x, y) ? [0.85, 0.15, 0.15] : lines(width)(x, y)),
    })
    applyLook(px, width, height, 'color')
    const [r, g, b] = rgbAt(px, width, 20, 8)
    expect(Math.min(r!, g!, b!)).toBeGreaterThanOrEqual(245)
    const [sr, sg, sb] = rgbAt(px, width, 150, 207)
    expect(sr! - Math.max(sg!, sb!)).toBeGreaterThan(90)
  })

  it('leaves the photo look untouched', () => {
    const width = 40
    const height = 40
    const px = page(width, height, { light: () => [200, 180, 150] })
    const before = px.slice()
    applyLook(px, width, height, 'photo')
    expect(px).toEqual(before)
  })
})
