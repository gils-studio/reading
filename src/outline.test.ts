import { describe, expect, it } from 'vitest'
import { alongFrame, framedCorners, FULL_FRAME, glareShare, heatmapCorners, lookTwice, MARGIN_GREY, marginFrame, outlineFrom, outlineInput, outlineShift, touchesEdge, type InputFrame, type Outline } from './outline'
import type { Quad } from './quad'

/** Four heatmaps of `side` with a soft spot at each point (shares of the side). */
function maps(side: number, points: Array<[number, number]>, peak = 0.9): Float32Array {
  const out = new Float32Array(4 * side * side)
  points.forEach(([px, py], c) => {
    for (let y = 0; y < side; y++) {
      for (let x = 0; x < side; x++) {
        const d = Math.hypot(x + 0.5 - px * side, y + 0.5 - py * side)
        out[c * side * side + y * side + x] = peak * Math.exp(-(d * d) / 4)
      }
    }
  })
  return out
}

const page: Array<[number, number]> = [[0.1, 0.12], [0.88, 0.1], [0.9, 0.92], [0.12, 0.9]]

/** A light page (the quad, roughly) on a dark table, as RGBA of `side`. */
function photo(side: number, quad: Array<[number, number]>): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(side * side * 4)
  const [minX, maxX] = [Math.min(...quad.map((p) => p[0])), Math.max(...quad.map((p) => p[0]))]
  const [minY, maxY] = [Math.min(...quad.map((p) => p[1])), Math.max(...quad.map((p) => p[1]))]
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const inside = (x + 0.5) / side > minX && (x + 0.5) / side < maxX && (y + 0.5) / side > minY && (y + 0.5) / side < maxY
      rgba.set(inside ? [240, 236, 228, 255] : [90, 80, 70, 255], (y * side + x) * 4)
    }
  }
  return rgba
}

describe('page outline (fundus#5)', () => {
  it('finds each corner at the centre of its heatmap spot', () => {
    const found = heatmapCorners(maps(64, page), 64)
    expect(found.score).toBeGreaterThan(0.8)
    found.corners!.forEach((p, i) => {
      expect(p[0]).toBeCloseTo(page[i]![0], 2)
      expect(p[1]).toBeCloseTo(page[i]![1], 2)
    })
  })

  it('is not sure of a page when the spots are faint', () => {
    const rgba = photo(64, page)
    const faint = outlineFrom(maps(64, page, 0.35), 64, rgba, 64)
    expect(faint.sure).toBe(false)
    expect(outlineFrom(maps(64, page), 64, rgba, 64).sure).toBe(true)
  })

  it('is not sure of an outline whose edge runs through the paper, as along a fold', () => {
    // The model outlines the upper half of the page: below its lower edge is more paper.
    const upper: Array<[number, number]> = [[0.1, 0.12], [0.88, 0.1], [0.89, 0.5], [0.11, 0.5]]
    const found = outlineFrom(maps(64, upper), 64, photo(64, page), 64)
    expect(found.corners).not.toBeNull()
    expect(found.sure).toBe(false)
  })

  it('finds no page when a corner has no spot at all', () => {
    const m = maps(64, page)
    m.fill(0, 2 * 64 * 64, 3 * 64 * 64)
    expect(heatmapCorners(m, 64).corners).toBeNull()
    // Three corners clear, one missing: the page runs out of the frame.
    expect(outlineFrom(m, 64, new Uint8ClampedArray(64 * 64 * 4), 64).cutOff).toBe(true)
  })

  it('notices a page running out of the frame at a side (fundus#148)', () => {
    // The paper goes on past the right border; the model outlines it at the frame's edge, just inside.
    const paper = photo(256, [[0.1, 0.12], [1.2, 0.12], [1.2, 0.9], [0.1, 0.9]])
    const atBorder: Array<[number, number]> = [[0.1, 0.12], [0.97, 0.12], [0.97, 0.9], [0.1, 0.9]]
    const found = outlineFrom(maps(64, atBorder), 64, paper, 256)
    expect(found.sure).toBe(false)
    expect(found.cutOff).toBe(true)
    // The same outline on a page that really ends there is a whole page.
    const whole = outlineFrom(maps(64, atBorder), 64, photo(256, [[0.1, 0.12], [0.97, 0.12], [0.97, 0.9], [0.1, 0.9]]), 256)
    expect(whole.sure).toBe(true)
    expect(whole.cutOff).toBe(false)
  })

  it('notices a page whose far corners the model sees only faintly at the border (fundus#148)', () => {
    const m = maps(64, [[0.1, 0.12], [0.98, 0.15], [0.98, 0.85], [0.1, 0.9]], 0.65)
    // The left corners clear, the right ones faint guesses at the frame's edge: not sure of a page.
    for (const c of [1, 2]) for (let k = c * 64 * 64; k < (c + 1) * 64 * 64; k++) m[k] = m[k]! * 0.5
    const found = outlineFrom(m, 64, photo(64, [[0.1, 0.12], [1.2, 0.12], [1.2, 0.9], [0.1, 0.9]]), 64)
    expect(found.sure).toBe(false)
    expect(found.cutOff).toBe(true)
    // A whole page seen faintly everywhere is not cut off.
    expect(outlineFrom(maps(64, page, 0.45), 64, photo(64, page), 64).cutOff).toBe(false)
  })

  it('feeds the model BGR planes scaled to 0..1', () => {
    const input = outlineInput([255, 0, 51, 255], 1)
    expect(input[0]).toBeCloseTo(0.2)
    expect([input[1], input[2]]).toEqual([0, 1])
  })

  it('counts a blown-out spot on the page as glare, white paper and a fully white frame not', () => {
    const side = 32
    const rgba = new Uint8ClampedArray(side * side * 4)
    for (let i = 0; i < rgba.length; i += 4) rgba.set([235, 232, 225, 255], i)
    const whole: Quad = [[0, 0], [1, 0], [1, 1], [0, 1]]
    expect(glareShare(rgba, side, whole)).toBe(0)
    for (let y = 10; y < 16; y++) for (let x = 10; x < 16; x++) rgba.set([255, 255, 255, 255], (y * side + x) * 4)
    expect(glareShare(rgba, side, whole)).toBeCloseTo(36 / 1024, 3)
    rgba.fill(255)
    expect(glareShare(rgba, side, whole)).toBe(0)
  })

  it('tells the photo\'s own frame from a page inside it', () => {
    // The margin look on a fuel receipt filling the photo (public corner bench).
    expect(alongFrame([[0, 0.002], [0.994, 0.002], [0.993, 0.993], [0, 0.994]])).toBe(true)
    // A real page close to the frame on one side only, and a binder page.
    expect(alongFrame([[0.024, 0.031], [0.976, 0.039], [0.958, 0.944], [0.047, 0.957]])).toBe(false)
    expect(alongFrame([[0.12, 0.21], [0.93, 0.2], [0.95, 0.8], [0.1, 0.82]])).toBe(false)
  })

  it('puts a corner the model set on the edge of a photo filled by paper back in the photo\'s corner', () => {
    // A clipping photographed close: the top right corner on the right edge, a fifth down, at a headline.
    expect(framedCorners([[0.001, 0.001], [0.992, 0.179], [0.997, 0.992], [0, 0.997]])).toEqual([[0.001, 0.001], [1, 0], [0.997, 0.992], [0, 0.997]])
    // A real corner of the paper close to the photo's: kept.
    expect(framedCorners([[0.059, 0.007], [0.984, 0.013], [0.985, 0.988], [0.04, 0.979]])).toEqual([[0.059, 0.007], [0.984, 0.013], [0.985, 0.988], [0.04, 0.979]])
    // The fourth corner inside the photo (a page lying on the table): kept.
    expect(framedCorners([[0.01, 0.01], [0.99, 0.01], [0.99, 0.99], [0.2, 0.8]])).toEqual([[0.01, 0.01], [0.99, 0.01], [0.99, 0.99], [0.2, 0.8]])
    // A page inside the photo: kept.
    const page: Array<[number, number]> = [[0.12, 0.21], [0.93, 0.2], [0.95, 0.8], [0.1, 0.82]]
    expect(framedCorners(page as never)).toEqual(page)
  })

  it('looks inside the margin only when the plain look is unsure, and ignores the frame found there', async () => {
    const page: Quad = [[0.12, 0.21], [0.93, 0.2], [0.95, 0.8], [0.1, 0.82]]
    const frame: Quad = [[0, 0.002], [0.994, 0.002], [0.993, 0.993], [0, 0.994]]
    const answer = (corners: Quad, sure: boolean, score: number): Outline => ({ corners, sure, score, glare: 0, cutOff: false })
    const looks = (plain: Outline, margin: Outline) => {
      const seen: InputFrame[] = []
      return { seen, look: async (at: InputFrame) => (seen.push(at), at === FULL_FRAME ? plain : margin) }
    }
    const sure = looks(answer(page, true, 0.8), answer(page, true, 0.9))
    expect((await lookTwice(400, 300, sure.look)).outline.score).toBe(0.8)
    expect(sure.seen).toHaveLength(1)
    const unsure = looks(answer(page, false, 0.3), answer(page, true, 0.7))
    const second = await lookTwice(400, 300, unsure.look)
    expect([second.outline.score, second.frame]).toEqual([0.7, marginFrame(400, 300)])
    // The margin look found only the photo's frame: the plain look stands, though less sure.
    expect((await lookTwice(400, 300, looks(answer(page, false, 0.3), answer(frame, true, 0.9)).look)).outline.score).toBe(0.3)
    // Neither sure: the higher score.
    expect((await lookTwice(400, 300, looks(answer(page, false, 0.3), answer(page, false, 0.45)).look)).outline.score).toBe(0.45)
    const first = looks(answer(page, true, 0.8), answer(page, true, 0.9))
    expect((await lookTwice(400, 300, first.look, true)).outline.score).toBe(0.9)
  })

  it('notices a corner on the frame edge and measures how far an outline moved', () => {
    const inside: Quad = [[0.1, 0.1], [0.9, 0.1], [0.9, 0.9], [0.1, 0.9]]
    expect(touchesEdge(inside)).toBe(false)
    expect(touchesEdge([[0.1, 0.1], [0.999, 0.1], [0.9, 0.9], [0.1, 0.9]])).toBe(true)
    expect(outlineShift(inside, [[0.1, 0.1], [0.93, 0.14], [0.9, 0.9], [0.1, 0.9]])).toBeCloseTo(0.05)
  })

  it('places a photo inside the margin, its long side a share of the input', () => {
    const frame = marginFrame(3000, 4000, 0.15)
    // 600 px of margin on every side: 4200 x 5200 in all.
    expect(frame.x).toBeCloseTo(600 / 4200)
    expect(frame.y).toBeCloseTo(600 / 5200)
    expect(frame.width).toBeCloseTo(3000 / 4200)
    expect(frame.height).toBeCloseTo(4000 / 5200)
  })

  it('answers the corners in shares of the photo inside the margin (fundus#227)', () => {
    const frame = marginFrame(300, 400)
    const atInput = (p: [number, number]): [number, number] => [frame.x + p[0] * frame.width, frame.y + p[1] * frame.height]
    const found = outlineFrom(maps(64, page.map(atInput)), 64, framed(256, frame, page), 256, frame)
    expect(found.sure).toBe(true)
    expect(found.cutOff).toBe(false)
    found.corners!.forEach((p, i) => {
      expect(p[0]).toBeCloseTo(page[i]![0], 1)
      expect(p[1]).toBeCloseTo(page[i]![1], 1)
    })
  })

  it('takes the margin for no edge of the page: paper running past the photo stays cut off (fundus#227)', () => {
    const frame = marginFrame(300, 400)
    const atInput = (p: [number, number]): [number, number] => [frame.x + p[0] * frame.width, frame.y + p[1] * frame.height]
    // The paper goes on past the photo's right side; the model outlines it at the photo's edge, just inside.
    const atBorder: Array<[number, number]> = [[0.1, 0.12], [0.97, 0.12], [0.97, 0.9], [0.1, 0.9]]
    const found = outlineFrom(maps(64, atBorder.map(atInput)), 64, framed(256, frame, [[0.1, 0.12], [1.2, 0.12], [1.2, 0.9], [0.1, 0.9]]), 256, frame)
    expect(found.sure).toBe(false)
    expect(found.cutOff).toBe(true)
    // A corner the model puts in the margin is held to the photo's edge, and the page counts as cut off.
    const past: Array<[number, number]> = [[0.1, 0.12], [1.08, 0.12], [1.08, 0.9], [0.1, 0.9]]
    const outside = outlineFrom(maps(64, past.map(atInput)), 64, framed(256, frame, [[0.1, 0.12], [1.2, 0.12], [1.2, 0.9], [0.1, 0.9]]), 256, frame)
    expect(Math.max(...outside.corners!.map((p) => p[0]))).toBe(1)
    expect(outside.cutOff).toBe(true)
  })
})

/** `photo` drawn into the model's input at `frame`, the margin grey around it. */
function framed(side: number, frame: InputFrame, quad: Array<[number, number]>): Uint8ClampedArray {
  const inner = photo(side, quad)
  const rgba = new Uint8ClampedArray(side * side * 4)
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const u = ((x + 0.5) / side - frame.x) / frame.width
      const v = ((y + 0.5) / side - frame.y) / frame.height
      const i = (y * side + x) * 4
      if (u < 0 || v < 0 || u >= 1 || v >= 1) rgba.set([MARGIN_GREY, MARGIN_GREY, MARGIN_GREY, 255], i)
      else {
        const j = (Math.floor(v * side) * side + Math.floor(u * side)) * 4
        rgba.set(inner.subarray(j, j + 4), i)
      }
    }
  }
  return rgba
}
