import { describe, expect, it } from 'vitest'
import { contrastLevels } from './image'

function histogramOf(counts: Record<number, number>) {
  const histogram = new Uint32Array(256)
  let total = 0
  for (const [grey, n] of Object.entries(counts)) {
    histogram[Number(grey)] = n
    total += n
  }
  return { histogram, total }
}

const stretch = (grey: number, { lo, span }: { lo: number, span: number }) => Math.min(255, Math.max(0, ((grey - lo) * 255) / span))

describe('[regression] the page reading sees keeps a sparse page readable (#83)', () => {
  it('leaves white paper white and ink black when under 2 % of the page is ink', () => {
    const { histogram, total } = histogramOf({ 0: 10, 255: 990 })
    const levels = contrastLevels(histogram, total)
    expect(stretch(255, levels)).toBe(255)
    expect(stretch(0, levels)).toBe(0)
  })

  it('still stretches a grey photo of a page to black ink on white paper', () => {
    const { histogram, total } = histogramOf({ 60: 100, 120: 100, 200: 800 })
    const levels = contrastLevels(histogram, total)
    expect(stretch(200, levels)).toBe(255)
    expect(stretch(60, levels)).toBe(0)
  })
})

describe('[regression] a page cut out of its photo keeps the ink in its shadows (#150)', () => {
  it('does not turn shaded paper black when no table darkens the picture', () => {
    // A cut page: 1 % ink (60) in a shadow of 6 % (120), the rest lit paper (220). Before the cap
    // the darkest 2 % (the shadow itself) became black, and the ink with it.
    const { histogram, total } = histogramOf({ 60: 10, 120: 60, 220: 930 })
    const levels = contrastLevels(histogram, total)
    expect(stretch(60, levels)).toBe(0)
    expect(stretch(120, levels)).toBeGreaterThan(80)
  })
})
