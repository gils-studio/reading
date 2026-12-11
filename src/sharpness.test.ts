import { describe, expect, it } from 'vitest'
import { BLURRY_BELOW, sharpnessOf } from './sharpness'

/**
 * A photographed page at measuring size: greyish paper, sensor noise, lines of "words" made of
 * 2 to 3 px strokes like print seen from 40 cm. Seeded, so every run draws the same page.
 */
function page(options: { width?: number, height?: number, lines?: number, paper?: number, ink?: number } = {}) {
  const { width = 1200, height = 1600, lines = 40, paper = 228, ink = 40 } = options
  let seed = 7
  const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
  const grey = new Float32Array(width * height).fill(paper)
  const rect = (x0: number, y0: number, w: number, h: number) => {
    for (let y = y0; y < Math.min(height, y0 + h); y++) for (let x = x0; x < Math.min(width, x0 + w); x++) grey[y * width + x] = ink
  }
  for (let line = 0; line < lines; line++) {
    const y = 120 + line * 34
    if (y > height - 120) break
    let x = 100
    while (x < width - 140) {
      const word = 3 + Math.floor(random() * 7)
      for (let c = 0; c < word; c++) {
        // A letter: a stem, sometimes a bowl or a bar.
        rect(x, y + (random() < 0.3 ? -6 : 0), 2 + Math.floor(random() * 2), 16)
        if (random() < 0.6) rect(x, y + 6, 8, 2 + Math.floor(random() * 2))
        if (random() < 0.4) rect(x + 7, y + 4, 2, 10)
        x += 11
      }
      x += 12
    }
  }
  for (let i = 0; i < grey.length; i++) grey[i] = grey[i]! + (random() - 0.5) * 10
  return { grey, width, height }
}

/** Box blur applied three times: close to a Gaussian of the given radius, like a shot out of focus. */
function blur(img: ReturnType<typeof page>, radius: number, passes = 3) {
  const { width, height } = img
  let src = img.grey
  for (let pass = 0; pass < passes; pass++) {
    const tmp = new Float32Array(src.length)
    const out = new Float32Array(src.length)
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      let sum = 0, n = 0
      for (let k = -radius; k <= radius; k++) { const xx = x + k; if (xx >= 0 && xx < width) { sum += src[y * width + xx]!; n++ } }
      tmp[y * width + x] = sum / n
    }
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      let sum = 0, n = 0
      for (let k = -radius; k <= radius; k++) { const yy = y + k; if (yy >= 0 && yy < height) { sum += tmp[yy * width + x]!; n++ } }
      out[y * width + x] = sum / n
    }
    src = out
  }
  return { ...img, grey: src }
}

/** A sideways shake: every point smeared over `length` pixels. */
function shake(img: ReturnType<typeof page>, length: number) {
  const { width, height, grey } = img
  const out = new Float32Array(grey.length)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    let sum = 0, n = 0
    for (let k = 0; k < length; k++) { const xx = x + k; if (xx < width) { sum += grey[y * width + xx]!; n++ } }
    out[y * width + x] = sum / n
  }
  return { ...img, grey: out }
}

const bytes = (img: ReturnType<typeof page>) => Uint8ClampedArray.from(img.grey)
const measure = (img: ReturnType<typeof page>) => sharpnessOf(bytes(img), img.width, img.height)

/**
 * Requirement: the quick scan tells right away when a shot is blurry, and does not nag about sharp
 * ones (fundus#108, Gerrit 2026-12-01). Checks: sharp print passes, light and dim pages alike; a blur
 * of 2 px and more, or a shake of 6 px, fails; an empty page is not judged.
 */
describe('sharpnessOf', () => {
  it('passes a sharp page', () => {
    const result = measure(page())
    expect(result.blurry).toBe(false)
    expect(result.score!).toBeGreaterThan(BLURRY_BELOW * 2)
  })

  it('passes a sharp page shot in dim light (less contrast)', () => {
    expect(measure(page({ paper: 150, ink: 70 })).blurry).toBe(false)
  })

  it('passes a sharp page with only a few lines on it', () => {
    expect(measure(page({ lines: 3 })).blurry).toBe(false)
  })

  it('passes a page that is only a little soft (1 px), which OCR still reads', () => {
    expect(measure(blur(page(), 1, 1)).blurry).toBe(false)
  })

  // Blurring a full page twice takes about 1.5 s alone and over 9 s on a busy 4-core host
  // (`pnpm check` runs every package's tests at once), past vitest's 5 s default.
  it('fails a page out of focus', { timeout: 30_000 }, () => {
    expect(measure(blur(page(), 2)).blurry).toBe(true)
    expect(measure(blur(page(), 4)).blurry).toBe(true)
  })

  it('fails a shaken page', () => {
    expect(measure(shake(page(), 8)).blurry).toBe(true)
  })

  it('does not judge an empty page', () => {
    expect(measure(page({ lines: 0 }))).toEqual({ score: null, blurry: false })
  })
})
