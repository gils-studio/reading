import { describe, expect, it } from 'vitest'
import { applyHomography, homography, type Quad } from './quad'
import { warp } from './straighten'

/** The warp as it was written before fundus#246, with applyHomography per pixel: the reference. */
function reference(src: Uint8ClampedArray, sw: number, sh: number, out: Uint8ClampedArray, width: number, height: number, corners: Quad) {
  const h = homography([[0, 0], [width, 0], [width, height], [0, height]], corners)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [fx, fy] = applyHomography(h, [x + 0.5, y + 0.5])
      const px = Math.min(sw - 1.001, Math.max(0, fx - 0.5))
      const py = Math.min(sh - 1.001, Math.max(0, fy - 0.5))
      const x0 = px | 0
      const y0 = py | 0
      const ax = px - x0
      const ay = py - y0
      const i00 = (y0 * sw + x0) * 4
      const i10 = i00 + 4
      const i01 = i00 + sw * 4
      const i11 = i01 + 4
      const o = (y * width + x) * 4
      for (let c = 0; c < 3; c++) {
        const top = src[i00 + c]! + (src[i10 + c]! - src[i00 + c]!) * ax
        const bottom = src[i01 + c]! + (src[i11 + c]! - src[i01 + c]!) * ax
        out[o + c] = top + (bottom - top) * ay
      }
      out[o + 3] = 255
    }
  }
}

describe('warp', () => {
  it('gives the very same pixels as with applyHomography per pixel', () => {
    const sw = 157
    const sh = 211
    let seed = 7
    const src = new Uint8ClampedArray(sw * sh * 4).map(() => (seed = (seed * 1103515245 + 12345) % 2147483648) % 256)
    const quads: Quad[] = [
      [[12.3, 9.8], [140.1, 20.4], [150.7, 200.2], [3.1, 190.9]],
      [[0, 0], [sw, 0], [sw, sh], [0, sh]],
      [[40.5, 30.25], [120, 15], [130.75, 170.5], [20, 160]],
    ]
    for (const quad of quads) {
      const a = new Uint8ClampedArray(97 * 131 * 4)
      const b = new Uint8ClampedArray(97 * 131 * 4)
      warp(src, sw, sh, a, 97, 131, quad)
      reference(src, sw, sh, b, 97, 131, quad)
      expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true)
    }
  })
})
