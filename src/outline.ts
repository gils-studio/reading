/**
 * Where the page is in a photo (fundus#5): the pure steps around the corner model, shared by the
 * outline worker, the corpus bench and the tests. The model is fundus' own corner model
 * (`@gils/fundus-corner-model`, fundus#286): DocAligner's lcnet100 heatmap model (DocsaidLab,
 * Apache-2.0) fine-tuned on fundus' rendered scenes (binders, stacks, sleeves, pages cut off) and
 * chosen by the corner bench (`pnpm corpus --corners`). It sees the photo squeezed to 256 x 256 and
 * answers one heatmap per corner.
 */
import { isConvex, orderCorners, type Point, type Quad } from './quad'

/** The model's input side. */
export const OUTLINE_SIDE = 256

/**
 * A page counts as found when the mean of the four heatmap peaks reaches this. Photos with a whole
 * page score about 0.8 to 1, photos without one below 0.3 (corner bench).
 */
export const OUTLINE_SURE = 0.5

/** A corner this close to the frame's edge (share of the side) means the page may run past it. */
export const CUT_OFF_MARGIN = 0.012

/**
 * The second look: the photo with a plain grey margin around it, this share of its long side on
 * every side. Squeezed to 256 x 256 as it is, a page that fills half of a 3:4 photo or more often
 * looks like nothing to the model: on Gerrit's binder photos (a sheet on a stack of sheets, the page
 * 45-55 % of the frame) it was sure of 4 pages in 48, with the margin of most (private corner bench).
 * The model was trained on pages with background all around them; the margin gives it that. It is
 * only the second look: where the plain look is sure (a page on a table, most public photos) it is
 * the more exact one, and with a margin a page filling the frame reads as a page along the frame.
 */
export const OUTLINE_MARGIN = 0.15

/** Grey of the margin: a neutral mid tone, no step towards white paper or a dark table that reads as an edge of its own. */
export const MARGIN_GREY = 128

/** Where the photo sits in the model's input, in shares of its side: the margin around it. */
export interface InputFrame {
  x: number
  y: number
  width: number
  height: number
}

/** The whole input is the photo: no margin. */
export const FULL_FRAME: InputFrame = { x: 0, y: 0, width: 1, height: 1 }

/** The photo's place in the model's input when it gets a margin of `margin` of its long side all around. */
export function marginFrame(width: number, height: number, margin = OUTLINE_MARGIN): InputFrame {
  const pad = margin * Math.max(width, height)
  const w = width + 2 * pad
  const h = height + 2 * pad
  return { x: pad / w, y: pad / h, width: width / w, height: height / h }
}

/** A point of the model's input in shares of the photo inside it, held to the photo. */
function toPhoto([x, y]: Point, frame: InputFrame): Point {
  const clamp = (v: number) => Math.min(1, Math.max(0, v))
  return [clamp((x - frame.x) / frame.width), clamp((y - frame.y) / frame.height)]
}

/** The outline found in a photo, in shares of its width and height (0..1). */
export interface Outline {
  /** Page order (top left, top right, bottom right, bottom left); null when no page was found. */
  corners: Quad | null
  /** Mean heatmap peak, 0..1. */
  score: number
  /** Whether the outline is good enough to cut the page out without asking. */
  sure: boolean
  /** Share of the page's area that is blown out white: a reflection that may hide text. */
  glare: number
  /**
   * Some corners clearly seen and others not at all, or only faintly at the frame's border: a
   * page that runs out of the frame. Or a sure outline with a corner on the frame's edge, or an
   * outline along the border with paper on both sides of that edge (fundus#148).
   */
  cutOff: boolean
}

/** DocAligner's input: NCHW, x / 255, in OpenCV's BGR order as its Python code reads images. */
export function outlineInput(rgba: ArrayLike<number>, side = OUTLINE_SIDE): Float32Array {
  const plane = side * side
  const input = new Float32Array(3 * plane)
  for (let i = 0, j = 0; j < plane; i += 4, j++) {
    input[j] = rgba[i + 2]! / 255
    input[plane + j] = rgba[i + 1]! / 255
    input[2 * plane + j] = rgba[i]! / 255
  }
  return input
}

/**
 * One heatmap per corner (TL, TR, BR, BL): above 0.3, the largest connected blob's weighted centre,
 * as DocAligner's postprocess does. Corners in `width` x `height` (1 x 1 for shares); the score is
 * the mean of the four peaks.
 */
export function heatmapCorners(maps: Float32Array, side: number, width = 1, height = 1): { corners: Quad | null, score: number, peaks: number[] } {
  const plane = side * side
  const points: Array<Point | null> = []
  const peaks: number[] = []
  for (let c = 0; c < 4; c++) {
    const map = maps.subarray(c * plane, (c + 1) * plane)
    const seen = new Uint8Array(plane)
    let best: { sum: number, x: number, y: number } | null = null
    let peak = 0
    for (let start = 0; start < plane; start++) {
      peak = Math.max(peak, map[start]!)
      if (seen[start] || map[start]! < 0.3) continue
      const stack = [start]
      seen[start] = 1
      let sum = 0
      let sx = 0
      let sy = 0
      while (stack.length) {
        const k = stack.pop()!
        const v = map[k]!
        const x = k % side
        const y = (k - x) / side
        sum += v
        sx += v * x
        sy += v * y
        for (const n of [x > 0 ? k - 1 : -1, x < side - 1 ? k + 1 : -1, y > 0 ? k - side : -1, y < side - 1 ? k + side : -1]) {
          if (n >= 0 && !seen[n] && map[n]! >= 0.3) {
            seen[n] = 1
            stack.push(n)
          }
        }
      }
      if (!best || sum > best.sum) best = { sum, x: sx / sum, y: sy / sum }
    }
    peaks.push(peak)
    points.push(best && [((best.x + 0.5) / side) * width, ((best.y + 0.5) / side) * height])
  }
  const score = peaks.reduce((a, b) => a + b, 0) / 4
  return { corners: points.every(Boolean) ? points as unknown as Quad : null, score, peaks }
}

/**
 * Share of the outline's pixels that are blown out (all channels at 250 or more), in the same
 * squeezed image the model saw. White paper in good light stays below that; a lamp's reflection
 * on glossy paper clips. A page that is white all over is overexposed, not glared, and counts 0.
 */
export function glareShare(rgba: ArrayLike<number>, side: number, corners: Quad): number {
  const quad = corners.map(([x, y]) => [x * side, y * side] as const)
  let inside = 0
  let clipped = 0
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      if (!contains(quad, x + 0.5, y + 0.5)) continue
      inside++
      const i = (y * side + x) * 4
      if (rgba[i]! >= 250 && rgba[i + 1]! >= 250 && rgba[i + 2]! >= 250) clipped++
    }
  }
  const share = inside ? clipped / inside : 0
  return share > 0.6 ? 0 : share
}

/** Glare above this share of the page gets a warning. */
export const GLARE_ABOVE = 0.015

function contains(quad: ReadonlyArray<readonly [number, number]>, x: number, y: number): boolean {
  let sign = 0
  for (let i = 0; i < 4; i++) {
    const a = quad[i]!
    const b = quad[(i + 1) % 4]!
    const cross = (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0])
    if (cross === 0) continue
    if (!sign) sign = Math.sign(cross)
    else if (Math.sign(cross) !== sign) return false
  }
  return true
}

/**
 * A page's edge is a step in brightness: paper on one side, the table on the other. The model
 * sometimes outlines the printed block or a fold of a page with lots of empty paper (corner bench,
 * synthetic letters); there both sides of an edge are the same paper. Each edge's step is the
 * median grey difference just inside against just outside, at points along it; an edge on the
 * frame's border has no outside and counts as a step.
 */
export const EDGE_STEP = 10

export function edgeSteps(rgba: ArrayLike<number>, side: number, corners: Quad, frame: InputFrame = FULL_FRAME): number[] {
  const grey = (x: number, y: number) => {
    const i = (Math.round(y) * side + Math.round(x)) * 4
    return rgba[i]! * 0.299 + rgba[i + 1]! * 0.587 + rgba[i + 2]! * 0.114
  }
  const offset = Math.max(2, side * 0.012)
  // The photo's pixels in the input: a point in the margin is outside the photo, as one past the frame.
  const left = frame.x * side
  const top = frame.y * side
  const right = (frame.x + frame.width) * side - 1
  const bottom = (frame.y + frame.height) * side - 1
  const inPhoto = (x: number, y: number) => x >= left && y >= top && x <= right && y <= bottom
  const quad = corners.map(([x, y]) => [x * side, y * side] as const)
  const cx = quad.reduce((s, p) => s + p[0], 0) / 4
  const cy = quad.reduce((s, p) => s + p[1], 0) / 4
  return quad.map((a, i) => {
    const b = quad[(i + 1) % 4]!
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1
    let nx = -(b[1] - a[1]) / length
    let ny = (b[0] - a[0]) / length
    // The normal pointing out of the page.
    if (nx * ((a[0] + b[0]) / 2 - cx) + ny * ((a[1] + b[1]) / 2 - cy) < 0) {
      nx = -nx
      ny = -ny
    }
    const steps: number[] = []
    for (let k = 0; k < 32; k++) {
      const t = 0.1 + (0.8 * k) / 31
      const x = a[0] + (b[0] - a[0]) * t
      const y = a[1] + (b[1] - a[1]) * t
      const ox = x + nx * offset
      const oy = y + ny * offset
      const ix = x - nx * offset
      const iy = y - ny * offset
      if (!inPhoto(ox, oy) || !inPhoto(ix, iy)) continue
      steps.push(Math.abs(grey(ix, iy) - grey(ox, oy)))
    }
    if (steps.length < 8) return Infinity
    steps.sort((p, q) => p - q)
    return steps[Math.floor(steps.length / 2)]!
  })
}

/**
 * The outline from the model's raw heatmaps and the image it saw: corners, sureness, glare. `frame`
 * is where the photo sits in that image (a margin around it); the corners come back in shares of
 * the photo.
 */
export function outlineFrom(maps: Float32Array, mapSide: number, rgba: ArrayLike<number>, side = OUTLINE_SIDE, frame: InputFrame = FULL_FRAME): Outline {
  const found = heatmapCorners(maps, mapSide)
  const partial = found.peaks.filter((p) => p >= 0.6).length >= 2 && found.peaks.some((p) => p < 0.3)
  if (!found.corners) return { corners: null, score: found.score, sure: false, glare: 0, cutOff: partial }
  // heatmapCorners answers in heatmap order (TL, TR, BR, BL), so the peaks still belong to found.corners.
  const runsOff = partial || weakAtBorder(found.corners.map((p) => toPhoto(p, frame)) as unknown as Quad, found.peaks)
  // Steps and glare are measured in the image the model saw, the rest in the photo.
  const seen = orderCorners(found.corners)
  const corners = seen.map((p) => toPhoto(p, frame)) as unknown as Quad
  const steps = edgeSteps(rgba, side, seen, frame)
  const sure = found.score >= OUTLINE_SURE && isConvex(seen) && Math.min(...steps) >= EDGE_STEP
  if (sure) return { corners, score: found.score, sure, glare: glareShare(rgba, side, seen), cutOff: touchesEdge(corners) }
  return { corners, score: found.score, sure, glare: 0, cutOff: runsOff || (found.score >= OUTLINE_SURE && paperPastBorder(corners, steps)) }
}

/**
 * How close to the frame's border (share of the side) an outline edge or corner counts as lying on
 * it when the page may run past (fundus#148).
 */
export const BORDER_BAND = 0.06

const nearBorder = ([x, y]: Point, band = BORDER_BAND) => x < band || y < band || x > 1 - band || y > 1 - band

/**
 * A page running out of the frame at a side (fundus#148): the model often outlines it at the
 * frame's border, an edge just inside it with paper on both sides. An edge without a step that
 * lies along a border, both its ends near the same side, means the paper goes on past the frame.
 */
function paperPastBorder(corners: Quad, steps: number[]): boolean {
  return corners.some((a, i) => {
    const b = corners[(i + 1) % 4]!
    if (steps[i]! >= EDGE_STEP) return false
    return (a[0] < BORDER_BAND && b[0] < BORDER_BAND) || (a[0] > 1 - BORDER_BAND && b[0] > 1 - BORDER_BAND)
      || (a[1] < BORDER_BAND && b[1] < BORDER_BAND) || (a[1] > 1 - BORDER_BAND && b[1] > 1 - BORDER_BAND)
  })
}

/**
 * Two corners seen clearly away from the frame's border and the others only faintly, at it: the
 * model's guess for corners that lie outside the frame (fundus#148).
 */
function weakAtBorder(corners: Quad, peaks: number[]): boolean {
  const clear = peaks.map((p, i) => p >= 0.6 && !nearBorder(corners[i]!))
  if (clear.filter(Boolean).length < 2) return false
  const faint = peaks.map((p, i) => !clear[i] && p < 0.6)
  return faint.some(Boolean) && faint.every((f, i) => !f || nearBorder(corners[i]!))
}

/** Whether a corner touches the frame's edge, so the page may run past it (outline in shares). */
export function touchesEdge(corners: Quad, margin = CUT_OFF_MARGIN): boolean {
  return corners.some(([x, y]) => x < margin || y < margin || x > 1 - margin || y > 1 - margin)
}

/** How close to the photo's own corners (share of the side) an outline counts as the frame itself. */
export const FRAME_BAND = 0.04

/**
 * The outline is the photo's own frame: every corner near the photo's corner (TL, TR, BR, BL). With
 * the margin, the model draws that on a photo filled by paper (a page past the frame, a page on a
 * table close around it); it says no more than the plain look did (public corner bench).
 */
export function alongFrame(corners: Quad, band = FRAME_BAND): boolean {
  const frame: Quad = [[0, 0], [1, 0], [1, 1], [0, 1]]
  return corners.every(([x, y], i) => Math.abs(x - frame[i]![0]) < band && Math.abs(y - frame[i]![1]) < band)
}

/** How far from its own corner of the photo (share of the side) a corner on the photo's edge is a misplaced one. */
export const FRAME_STRAY = 0.1

/**
 * The outline of paper that fills the photo (a clipping photographed close, brodelbuch#349): three
 * corners in the photo's corners and the fourth on the photo's edge, far from its own corner, where
 * the model took the end of a line running out of the frame (a headline) for the paper's corner.
 * Straightened along it, the page leans and its columns run into each other; the fourth corner is
 * the photo's own. Any other outline comes back as it is.
 */
export function framedCorners(corners: Quad, band = FRAME_BAND): Quad {
  const frame: Quad = [[0, 0], [1, 0], [1, 1], [0, 1]]
  const at = corners.map(([x, y], i) => Math.abs(x - frame[i]![0]) < band && Math.abs(y - frame[i]![1]) < band)
  if (at.filter(Boolean).length !== 3) return corners
  const odd = at.indexOf(false)
  const [x, y] = corners[odd]!
  const onEdge = x < CUT_OFF_MARGIN * 2 || y < CUT_OFF_MARGIN * 2 || x > 1 - CUT_OFF_MARGIN * 2 || y > 1 - CUT_OFF_MARGIN * 2
  if (!onEdge || Math.hypot(x - frame[odd]![0], y - frame[odd]![1]) < FRAME_STRAY) return corners
  return corners.map((p, i) => (i === odd ? frame[i]! : p)) as unknown as Quad
}

/**
 * The app's two looks at a photo of `width` x `height` (fundus#227): as it is first and, when the
 * model is not sure there, once more inside the margin (OUTLINE_MARGIN); the margin look counts only
 * when it found more than the photo's own frame. An unsure answer is the look with the higher score.
 * `look` runs the model with the photo placed at a frame; `marginFirst` tries the margin first.
 */
export async function lookTwice(width: number, height: number, look: (frame: InputFrame) => Promise<Outline>, marginFirst = false): Promise<{ outline: Outline, frame: InputFrame }> {
  const looks = [FULL_FRAME, marginFrame(width, height)]
  if (marginFirst) looks.reverse()
  let best: { outline: Outline, frame: InputFrame } | null = null
  for (const frame of looks) {
    const outline = await look(frame)
    if (frame !== FULL_FRAME && outline.corners && alongFrame(outline.corners)) continue
    if (outline.sure) return { outline, frame }
    if (!best || outline.score > best.outline.score) best = { outline, frame }
  }
  return best!
}

/** How far the outline moved, as the largest corner shift in shares of the frame: for steadiness. */
export function outlineShift(a: Quad, b: Quad): number {
  return Math.max(...a.map((p, i) => Math.hypot(p[0] - b[i]![0], p[1] - b[i]![1])))
}
