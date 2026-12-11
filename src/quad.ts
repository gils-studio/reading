/**
 * The four corners of a page in a photo and the plane geometry around them (fundus#5): put corners
 * in page order, measure the page they enclose, and map the photo's pixels onto a flat page. Pure,
 * so the corner editor, the detector and the corpus bench share one definition of a page outline.
 */

/** A point in image pixels. */
export type Point = readonly [number, number]

/** The page's corners in page order: top left, top right, bottom right, bottom left. */
export type Quad = readonly [Point, Point, Point, Point]

/**
 * Any four points as a page outline: sorted clockwise around their centre, starting with the one
 * nearest the image's top left. A page photographed sideways stays sideways, as the photo was;
 * the person turns it on the review screen as before.
 */
export function orderCorners(points: readonly Point[]): Quad {
  if (points.length !== 4) throw new Error('a page outline has four corners')
  const cx = points.reduce((s, p) => s + p[0], 0) / 4
  const cy = points.reduce((s, p) => s + p[1], 0) / 4
  const sorted = [...points].sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx))
  // Clockwise in image coordinates (y down) is increasing angle. Start at the top left.
  let start = 0
  for (let i = 1; i < 4; i++) if (sorted[i]![0] + sorted[i]![1] < sorted[start]![0] + sorted[start]![1]) start = i
  return [0, 1, 2, 3].map((i) => sorted[(start + i) % 4]!) as unknown as Quad
}

const distance = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1])

/** The size of the flat page: the longer of each pair of opposite edges. */
export function pageSize(quad: Quad): { width: number, height: number } {
  const [tl, tr, br, bl] = quad
  return {
    width: Math.max(distance(tl, tr), distance(bl, br)),
    height: Math.max(distance(tl, bl), distance(tr, br)),
  }
}

/** Twice the signed area; positive for a clockwise quad in image coordinates. */
function signedArea(points: readonly Point[]): number {
  let sum = 0
  for (let i = 0; i < points.length; i++) {
    const a = points[i]!
    const b = points[(i + 1) % points.length]!
    sum += a[0] * b[1] - b[0] * a[1]
  }
  return sum / 2
}

export function area(points: readonly Point[]): number {
  return Math.abs(signedArea(points))
}

/** Whether the outline is a plausible page: convex, not folded over itself, not a sliver. */
export function isConvex(quad: Quad): boolean {
  let sign = 0
  for (let i = 0; i < 4; i++) {
    const a = quad[i]!
    const b = quad[(i + 1) % 4]!
    const c = quad[(i + 2) % 4]!
    const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])
    if (Math.abs(cross) < 1e-9) return false
    if (sign === 0) sign = Math.sign(cross)
    else if (Math.sign(cross) !== sign) return false
  }
  return true
}

/**
 * The 3x3 homography (row major, h[8] = 1) that maps `from` onto `to`: solves the eight equations
 * of the four point pairs by Gaussian elimination.
 */
export function homography(from: Quad, to: Quad): number[] {
  const a: number[][] = []
  for (let i = 0; i < 4; i++) {
    const [x, y] = from[i]!
    const [u, v] = to[i]!
    a.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u])
    a.push([0, 0, 0, x, y, 1, -v * x, -v * y, v])
  }
  for (let col = 0; col < 8; col++) {
    let pivot = col
    for (let row = col + 1; row < 8; row++) if (Math.abs(a[row]![col]!) > Math.abs(a[pivot]![col]!)) pivot = row
    if (Math.abs(a[pivot]![col]!) < 1e-12) throw new Error('the corners do not span a plane')
    ;[a[col], a[pivot]] = [a[pivot]!, a[col]!]
    for (let row = 0; row < 8; row++) {
      if (row === col) continue
      const f = a[row]![col]! / a[col]![col]!
      for (let k = col; k < 9; k++) a[row]![k]! -= f * a[col]![k]!
    }
  }
  return [...a.map((row, i) => row[8]! / row[i]!), 1]
}

export function applyHomography(h: readonly number[], p: Point): Point {
  const w = h[6]! * p[0] + h[7]! * p[1] + h[8]!
  return [(h[0]! * p[0] + h[1]! * p[1] + h[2]!) / w, (h[3]! * p[0] + h[4]! * p[1] + h[5]!) / w]
}

/** The corners scaled, e.g. from a small preview frame to the full photo. */
export function scaleQuad(quad: Quad, sx: number, sy = sx): Quad {
  return quad.map(([x, y]) => [x * sx, y * sy] as const) as unknown as Quad
}

/**
 * The corners after the photo turned a quarter clockwise (`height`: the photo's height before the
 * turn), still in page order: the page turned with it, so its old bottom left is its new top left.
 */
export function rotateQuad(quad: Quad, height: number): Quad {
  const [tl, tr, br, bl] = quad.map(([x, y]) => [height - y, x] as const)
  return [bl!, tl!, tr!, br!]
}

/** Corners pulled into the image, so a dragged handle never leaves it. */
export function clampQuad(quad: Quad, width: number, height: number): Quad {
  return quad.map(([x, y]) => [Math.min(width, Math.max(0, x)), Math.min(height, Math.max(0, y))] as const) as unknown as Quad
}

/** The whole image as an outline: what an unsure detector leaves the person to adjust. */
export function fullQuad(width: number, height: number): Quad {
  return [[0, 0], [width, 0], [width, height], [0, height]]
}

/** Clips a convex polygon by another (Sutherland-Hodgman); for the overlap of two outlines. */
function clip(subject: Point[], by: readonly Point[]): Point[] {
  const clockwise = signedArea(by) > 0
  let out = subject
  for (let i = 0; i < by.length && out.length; i++) {
    const a = by[i]!
    const b = by[(i + 1) % by.length]!
    const inside = (p: Point) => {
      const cross = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])
      return clockwise ? cross >= 0 : cross <= 0
    }
    const input = out
    out = []
    for (let j = 0; j < input.length; j++) {
      const p = input[j]!
      const q = input[(j + 1) % input.length]!
      const pin = inside(p)
      const qin = inside(q)
      if (pin) out.push(p)
      if (pin !== qin) {
        const dx = q[0] - p[0]
        const dy = q[1] - p[1]
        const ex = b[0] - a[0]
        const ey = b[1] - a[1]
        const t = ((a[0] - p[0]) * ey - (a[1] - p[1]) * ex) / (dx * ey - dy * ex)
        out.push([p[0] + t * dx, p[1] + t * dy])
      }
    }
  }
  return out
}

/** Intersection over union of two convex outlines: 1 when they cover the same area. */
export function iou(a: Quad, b: Quad): number {
  const overlap = area(clip([...a], b))
  const union = area(a) + area(b) - overlap
  return union > 0 ? overlap / union : 0
}
