import { describe, expect, it } from 'vitest'
import { applyHomography, homography, iou, isConvex, orderCorners, pageSize, rotateQuad, type Quad } from './quad'

describe('page outlines (fundus#5)', () => {
  it('puts any four points in page order, starting top left, clockwise', () => {
    expect(orderCorners([[100, 210], [10, 200], [110, 5], [0, 0]])).toEqual([[0, 0], [110, 5], [100, 210], [10, 200]])
  })

  it('maps the corners exactly onto the flat page', () => {
    const photo: Quad = [[120, 80], [910, 140], [980, 1300], [60, 1250]]
    const { width, height } = pageSize(photo)
    const page: Quad = [[0, 0], [width, 0], [width, height], [0, height]]
    const h = homography(page, photo)
    page.forEach((p, i) => {
      const [x, y] = applyHomography(h, p)
      expect(x).toBeCloseTo(photo[i]![0], 6)
      expect(y).toBeCloseTo(photo[i]![1], 6)
    })
  })

  it('measures overlap: the same outline is 1, half of it 0.5, apart 0', () => {
    const a: Quad = [[0, 0], [10, 0], [10, 10], [0, 10]]
    expect(iou(a, a)).toBeCloseTo(1)
    expect(iou(a, [[0, 0], [10, 0], [10, 5], [0, 5]])).toBeCloseTo(0.5)
    expect(iou(a, [[20, 20], [30, 20], [30, 30], [20, 30]])).toBe(0)
  })

  it('refuses an outline folded over itself', () => {
    expect(isConvex([[0, 0], [10, 0], [0, 10], [10, 10]])).toBe(false)
    expect(isConvex([[0, 0], [10, 0], [10, 10], [0, 10]])).toBe(true)
  })
})

describe('corners follow a photo turned a quarter (fundus#175)', () => {
  it('maps the corners onto the turned photo and keeps them in page order', () => {
    // A 400x300 photo with a page in its left half; turned clockwise it is 300x400.
    const quad: Quad = [[10, 20], [190, 20], [190, 280], [10, 280]]
    const turned = rotateQuad(quad, 300)
    expect(turned).toEqual([[20, 10], [280, 10], [280, 190], [20, 190]])
    expect(orderCorners(turned)).toEqual(turned)
  })
})
