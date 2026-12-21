/**
 * Text recognition with PaddleOCR's mobile models (PP-OCRv5 detection + Latin recognition, ONNX,
 * fundus#115): the pure steps around the two models, so they can be tested without them.
 *
 * Detection gives a map of how likely each pixel is text; every connected region above its threshold is
 * one line of text. Its pixels give its direction (principal axis), so a line on a tilted photo is
 * cut out along itself, not as an upright box that takes the neighbouring lines along. Recognition
 * reads each line crop (48 px high) into one character guess per time step (CTC); where a character
 * was seen gives its position, so the words of a line get real boxes and linesToText can set the
 * columns as on the page.
 */
import type { OcrLine, OcrWord } from './ocr-lines'
import { legibilityOf } from './legibility'
import { acceptReading, lineText, suspectLine } from './reread'
import { letterBeam, type Letters } from './letters'
import { knownWords, type Words } from './words'
import { fractionOf, fractionParts, glyphSteps, isFraction } from './fractions'

/**
 * A detection model's own post-processing (its inference.yml, scripts/paddle-models.mjs): pixels
 * above `threshold` text probability belong to a text region, a region whose mean stays below
 * `boxThreshold` is no text, and `unclip` grows a region again (the model marks a shrunk core of each
 * line). These are PP-OCRv5 mobile's; PP-OCRv6 uses 0.2, 0.45 and 1.4.
 */
export interface DetectionSettings { threshold: number, boxThreshold: number, unclip: number }
export const DETECTION: DetectionSettings = { threshold: 0.3, boxThreshold: 0.6, unclip: 1.5 }
/**
 * Long side of the page for detection. The model's own setting is 960, but on a 2200 px page small
 * print then melts into its neighbours: 1600 read 676 values right on the synthetic corpus, 960 597.
 */
export const DETECTION_SIDE = 1600
/** Height of a line crop for recognition. */
export const LINE_HEIGHT = 48
/** Widest line crop: long enough for a full line of a page. */
const MAX_LINE_WIDTH = 3200
/** Detection input: ImageNet mean and deviation per channel, over 0..1. */
const MEAN = [0.485, 0.456, 0.406]
const STD = [0.229, 0.224, 0.225]

export interface Rgba { data: Uint8ClampedArray<ArrayBuffer>, width: number, height: number }

/** A text line as found: its centre, its direction (unit vector along the text), half length and half height. */
export interface TextBox {
  cx: number
  cy: number
  ux: number
  uy: number
  halfLength: number
  halfHeight: number
  score: number
  /**
   * A bent line's centre: where it stands across the box at u along it, sampled every `step` from
   * u = `from` (between samples linear, beyond them the end values). Missing for a straight line.
   */
  path?: { from: number, step: number, offsets: readonly number[] }
}

/** Where a box's centre line stands across it, u along it. */
function across(box: TextBox, u: number): number {
  if (!box.path) return 0
  const { from, step, offsets } = box.path
  const at = Math.min(offsets.length - 1, Math.max(0, (u - from) / step))
  const i = Math.min(offsets.length - 2, Math.floor(at))
  if (i < 0) return offsets[0]!
  return offsets[i]! + (offsets[i + 1]! - offsets[i]!) * (at - i)
}

/** Size the page is fed to detection at: the long side `side`, both sides multiples of 32. */
export function detectionSize(width: number, height: number, side: number): { width: number, height: number } {
  const scale = side / Math.max(width, height)
  const round = (v: number) => Math.max(32, Math.round((v * scale) / 32) * 32)
  return { width: round(width), height: round(height) }
}

/** The detection input tensor (1×3×h×w, normalised) from an image already scaled to its size. */
export function detectionInput(image: Rgba): Float32Array {
  const { data, width, height } = image
  const plane = width * height
  const out = new Float32Array(3 * plane)
  for (let i = 0; i < plane; i++) {
    // The model was trained on BGR.
    for (let c = 0; c < 3; c++) out[c * plane + i] = (data[i * 4 + 2 - c]! / 255 - MEAN[c]!) / STD[c]!
  }
  return out
}

/**
 * The text lines in a probability map (w × h), in map coordinates. Regions are 8-connected; each
 * becomes a rectangle along its principal axis, grown by the DB unclip distance (area × unclip /
 * perimeter of the rectangle), and following its centre line where the page curves (regionBox).
 */
export function textBoxes(prob: Float32Array, width: number, height: number, settings: DetectionSettings = DETECTION): TextBox[] {
  const { threshold, boxThreshold, unclip } = settings
  const seen = new Uint8Array(width * height)
  const stack = new Int32Array(width * height)
  const boxes: TextBox[] = []
  for (let start = 0; start < prob.length; start++) {
    if (seen[start] || prob[start]! <= threshold) continue
    let top = 0
    stack[top++] = start
    seen[start] = 1
    let sum = 0
    const members: number[] = []
    while (top > 0) {
      const i = stack[--top]!
      const x = i % width
      const y = (i - x) / width
      sum += prob[i]!
      members.push(i)
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx
          const yy = y + dy
          if (xx < 0 || yy < 0 || xx >= width || yy >= height) continue
          const j = yy * width + xx
          if (seen[j] || prob[j]! <= threshold) continue
          seen[j] = 1
          stack[top++] = j
        }
      }
    }
    if (members.length < 6 || sum / members.length < boxThreshold) continue
    const box = regionBox(members, width, sum / members.length, unclip)
    if (box) boxes.push(box)
  }
  return boxes
}

/**
 * Most a line may turn against the page's own lines, in degrees, before it counts as another
 * paper's: papers lying beside the photographed one are turned their own way, and their sender,
 * dates and amounts ended up in the document (fundus#127). 0 keeps every line.
 */
export const PAGE_SKEW = 6
/** A line this many times longer than high gives its direction reliably. */
const LONG = 5

const degrees = (box: TextBox) => {
  const a = (Math.atan2(box.uy, box.ux) * 180) / Math.PI
  return a > 90 ? a - 180 : a <= -90 ? a + 180 : a
}

/** How far apart two line directions are, in degrees: lines have no front, so 89° and −89° are 2° apart. */
const gap = (a: number, b: number) => {
  const d = Math.abs(a - b) % 180
  return Math.min(d, 180 - d)
}

/** The direction most of the long lines run, weighted by length (within 2° of it), in degrees; null with fewer than `least` lines. */
function mainDirection(long: readonly TextBox[], least = 3): number | null {
  if (long.length < least) return null
  const angles = long.map(degrees)
  let best = 0
  let weight = -1
  for (const centre of angles) {
    const w = long.reduce((n, b, i) => n + (gap(angles[i]!, centre) <= 2 ? b.halfLength : 0), 0)
    if (w > weight) [best, weight] = [centre, w]
  }
  return best
}

/**
 * The lines of the photographed page: those running the way most text runs. Short lines, whose
 * direction is unsure, go with the nearest long line.
 */
export function pageBoxes(boxes: readonly TextBox[], skew = PAGE_SKEW): TextBox[] {
  if (!skew) return [...boxes]
  const long = boxes.filter((b) => b.halfLength >= LONG * b.halfHeight)
  const best = mainDirection(long)
  if (best === null) return [...boxes]
  const own = new Set(long.filter((b) => gap(degrees(b), best) <= skew))
  return boxes.filter((b) => {
    if (own.has(b)) return true
    if (b.halfLength >= LONG * b.halfHeight) return false
    let nearest: TextBox | null = null
    let distance = Infinity
    for (const l of long) {
      const d = Math.hypot(l.cx - b.cx, l.cy - b.cy) - l.halfLength
      if (d < distance) [nearest, distance] = [l, d]
    }
    return !nearest || own.has(nearest)
  })
}

/** A box at most this many times longer than high is a mark of one to three characters. */
const MARK = 2.2
/** Widest gap between a mark and its line, in line heights: about a word space. */
const MARK_GAP = 1

/**
 * Marks the detector boxed apart from the line they stand before are read with it (brodelbuch#349):
 * the "½" of "½ cup butter" set as a vertical fraction, a bullet, a lone digit. Alone, a crop of
 * one glyph reads as scraps ("1/") that the line builder drops; read with its line it reads as
 * what it is. A mark joins the nearest straight line to its right on its row, at most a word space
 * away and about as tall.
 */
export function joinMarks(boxes: readonly TextBox[]): TextBox[] {
  const out = [...boxes]
  // Passes until none joins: the mark before a mark ("1" "½" "cup") reaches the line once the other has joined it.
  for (let joined = true; joined;) {
    joined = false
    for (const mark of out.filter((b) => b.halfLength <= MARK * b.halfHeight)) {
      // A mark that has grown over another one since is a line of its own now.
      if (out.includes(mark) && joinMark(out, mark)) joined = true
    }
  }
  return out
}

/** Joins `mark` into the line it stands before, in place; false when it stands before none. */
function joinMark(out: TextBox[], mark: TextBox): boolean {
  let best = -1
  let bestGap = Infinity
  let reach = 0
  out.forEach((line, i) => {
    if (line === mark || line.path || line.halfLength <= mark.halfLength) return
    if (mark.halfHeight > 1.6 * line.halfHeight || mark.halfHeight < 0.5 * line.halfHeight) return
    // The mark's centre in the line's own frame: u along it, v across it.
    const dx = mark.cx - line.cx
    const dy = mark.cy - line.cy
    const u = dx * line.ux + dy * line.uy
    const v = -dx * line.uy + dy * line.ux
    if (Math.abs(v) > 0.5 * line.halfHeight) return
    const gap = -line.halfLength - (u + mark.halfLength)
    if (gap < -line.halfHeight || gap > MARK_GAP * 2 * line.halfHeight || gap >= bestGap) return
    ;[best, bestGap, reach] = [i, gap, u - mark.halfLength]
  })
  if (best < 0) return false
  const line = out[best]!
  // The line grown to the left over the mark, as tall as the taller of both (but never much taller than the line).
  const left = Math.min(-line.halfLength, reach)
  const mid = (left + line.halfLength) / 2
  out[best] = {
    ...line,
    cx: line.cx + mid * line.ux,
    cy: line.cy + mid * line.uy,
    halfLength: (line.halfLength - left) / 2,
    halfHeight: Math.max(line.halfHeight, Math.min(mark.halfHeight, 1.25 * line.halfHeight)),
  }
  out.splice(out.indexOf(mark), 1)
  return true
}

/** A region this much thicker than its line is where it stands is bent: its crop follows the bend (fundus#115). */
const BENT = 1.3

/** The principal axis of some pixels, pointing right, and their projections onto it. */
function axisOf(members: readonly number[], width: number) {
  let sx = 0
  let sy = 0
  let sxx = 0
  let syy = 0
  let sxy = 0
  for (const i of members) {
    const x = i % width
    const y = (i - x) / width
    sx += x
    sy += y
    sxx += x * x
    syy += y * y
    sxy += x * y
  }
  const n = members.length
  const cx = sx / n
  const cy = sy / n
  const vxx = sxx / n - cx * cx
  const vyy = syy / n - cy * cy
  const vxy = sxy / n - cx * cy
  // Principal axis; a text line runs left to right, so it points right.
  let angle = 0.5 * Math.atan2(2 * vxy, vxx - vyy)
  if (Math.abs(angle) > Math.PI / 4 && vxx >= vyy) angle = 0
  let ux = Math.cos(angle)
  let uy = Math.sin(angle)
  if (ux < 0) {
    ux = -ux
    uy = -uy
  }
  const u = new Float32Array(n)
  const v = new Float32Array(n)
  for (const [k, i] of members.entries()) {
    const x = (i % width) - cx
    const y = Math.floor(i / width) - cy
    u[k] = x * ux + y * uy
    v[k] = -x * uy + y * ux
  }
  return { cx, cy, ux, uy, u, v }
}

const range = (values: Float32Array) => {
  let lo = Infinity
  let hi = -Infinity
  for (const x of values) {
    if (x < lo) lo = x
    if (x > hi) hi = x
  }
  return [lo, hi] as const
}

/** Window of the moving median along a bent line's centre, in its thicknesses: wide enough to pass over letters. */
const SMOOTH = 6

/**
 * The box of one detected region: its pixels give its direction and extent, grown by `unclip`. On a
 * photo of a curved page a long line bends, and a straight box over it takes the neighbouring lines
 * along, so recognition read almost nothing (2 of 90 characters on a private sample). Such a box
 * gets the line's centre line (a moving median of where it stands, column by column) and only the
 * line's own thickness, and its crop follows that path (lineInput), so the line comes out straight.
 */
function regionBox(members: readonly number[], width: number, score: number, unclip: number): TextBox | null {
  const { cx, cy, ux, uy, u, v } = axisOf(members, width)
  const [minU, maxU] = range(u)
  const [minV, maxV] = range(v)
  const length = maxU - minU + 1
  const thickness = maxV - minV + 1
  if (Math.min(length, thickness) < 2) return null
  const grow = (length * thickness * unclip) / (2 * (length + thickness))
  const mu = (minU + maxU) / 2
  const straight = { cx: cx + mu * ux - ((minV + maxV) / 2) * uy, cy: cy + mu * uy + ((minV + maxV) / 2) * ux, ux, uy, halfLength: length / 2 + grow, halfHeight: thickness / 2 + grow, score }
  // Per column along the line: where it stands across, and how thick it is there.
  const columns = Math.ceil(length)
  const lo = new Float32Array(columns).fill(Infinity)
  const hi = new Float32Array(columns).fill(-Infinity)
  for (let k = 0; k < u.length; k++) {
    const c = Math.min(columns - 1, Math.floor(u[k]! - minU))
    if (v[k]! < lo[c]!) lo[c] = v[k]!
    if (v[k]! > hi[c]!) hi[c] = v[k]!
  }
  const filled = [...lo.keys()].filter((c) => lo[c]! <= hi[c]!)
  const own = filled.map((c) => hi[c]! - lo[c]! + 1).sort((a, b) => a - b)
  const usual = own[own.length >> 1] ?? thickness
  if (thickness <= BENT * usual || filled.length < 8) return straight
  // The centre line: per column the median centre of the filled columns within the window.
  const reach = Math.max(2, Math.round((SMOOTH * usual) / 2))
  const centre = (c: number) => (lo[c]! + hi[c]!) / 2
  const offsets: number[] = []
  let first = 0
  for (let c = 0; c < columns; c++) {
    while (first < filled.length && filled[first]! < c - reach) first++
    const near: number[] = []
    for (let k = first; k < filled.length && filled[k]! <= c + reach; k++) near.push(centre(filled[k]!))
    offsets.push(near.length ? near.sort((a, b) => a - b)[near.length >> 1]! : offsets.at(-1) ?? 0)
  }
  // Thick enough for the line where it stands, plus how far its columns stray from the centre line.
  const stray = filled.map((c) => Math.abs(centre(c) - offsets[c]!)).sort((a, b) => a - b)
  const half = (own[Math.floor(own.length * 0.9)] ?? usual) / 2 + (stray[Math.floor(stray.length * 0.9)] ?? 0)
  const g = (length * 2 * half * unclip) / (2 * (length + 2 * half))
  return { cx: cx + mu * ux, cy: cy + mu * uy, ux, uy, halfLength: length / 2 + g, halfHeight: half + g, score, path: { from: minU + 0.5 - mu, step: 1, offsets } }
}

/** A box scaled from map to page coordinates. */
export function scaleBox(box: TextBox, sx: number, sy: number): TextBox {
  // Non-uniform scaling bends the direction a little; the extents follow the scaled axes.
  const ux = box.ux * sx
  const uy = box.uy * sy
  const len = Math.hypot(ux, uy) || 1
  const vx = -box.uy * sx
  const vy = box.ux * sy
  const across = Math.hypot(vx, vy)
  const path = box.path && { from: box.path.from * len, step: box.path.step * len, offsets: box.path.offsets.map((o) => o * across) }
  return { ...box, cx: box.cx * sx, cy: box.cy * sy, ux: ux / len, uy: uy / len, halfLength: box.halfLength * len, halfHeight: box.halfHeight * across, ...(path ? { path } : {}) }
}

/** Width of a line's crop at LINE_HEIGHT. */
export function cropWidth(box: TextBox): number {
  return Math.max(LINE_HEIGHT / 2, Math.min(MAX_LINE_WIDTH, Math.round((LINE_HEIGHT * box.halfLength) / box.halfHeight)))
}

/**
 * The page sampled along a box's axes and its bend, bilinear, so the line comes out straight:
 * `put` gets each output pixel's index and its red, green and blue.
 */
function sampleLine(page: Rgba, box: TextBox, width: number, height: number, put: (o: number, r: number, g: number, b: number) => void) {
  const { data, width: pw, height: ph } = page
  const stepU = (2 * box.halfLength) / width
  const stepV = (2 * box.halfHeight) / height
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const u = -box.halfLength + (x + 0.5) * stepU
      const v = -box.halfHeight + (y + 0.5) * stepV + across(box, u)
      const px = Math.min(pw - 1.001, Math.max(0, box.cx + u * box.ux - v * box.uy))
      const py = Math.min(ph - 1.001, Math.max(0, box.cy + u * box.uy + v * box.ux))
      const x0 = Math.floor(px)
      const y0 = Math.floor(py)
      const fx = px - x0
      const fy = py - y0
      const i00 = (y0 * pw + x0) * 4
      const i01 = i00 + pw * 4
      const at = (k: number) => (data[i00 + k]! * (1 - fx) + data[i00 + 4 + k]! * fx) * (1 - fy) + (data[i01 + k]! * (1 - fx) + data[i01 + 4 + k]! * fx) * fy
      put(y * width + x, at(0), at(1), at(2))
    }
  }
}

/** The recognition input for one line (1×3×48×w, (v/255 − 0.5)/0.5, BGR as for detection), straightened. */
export function lineInput(page: Rgba, box: TextBox, width: number): Float32Array {
  const plane = LINE_HEIGHT * width
  const out = new Float32Array(3 * plane)
  sampleLine(page, box, width, LINE_HEIGHT, (o, r, g, b) => {
    out[o] = (b / 255 - 0.5) / 0.5
    out[plane + o] = (g / 255 - 0.5) / 0.5
    out[2 * plane + o] = (r / 255 - 0.5) / 0.5
  })
  return out
}

/** A line straightened into an image `height` px high, for a second reader that takes images (fundus#133). */
export function lineImage(page: Rgba, box: TextBox, height: number): Rgba {
  const width = Math.max(1, Math.round((height * box.halfLength) / box.halfHeight))
  const data = new Uint8ClampedArray(width * height * 4)
  sampleLine(page, box, width, height, (o, r, g, b) => {
    data.set([r, g, b, 255], o * 4)
  })
  return { data, width, height }
}

/** The stretch of a box from u0 to u1 along it, straight, at the height the box has there. */
export function stretchOf(box: TextBox, u0: number, u1: number): TextBox {
  const u = (u0 + u1) / 2
  const v = across(box, u)
  return { cx: box.cx + u * box.ux - v * box.uy, cy: box.cy + u * box.uy + v * box.ux, ux: box.ux, uy: box.uy, halfLength: (u1 - u0) / 2, halfHeight: box.halfHeight, score: box.score }
}

/** The recognition input for an image (1×3×48×w, as lineInput), scaled to LINE_HEIGHT; returns its width too. */
export function imageInput(image: Rgba): { input: Float32Array, width: number } {
  const width = Math.max(LINE_HEIGHT / 2, Math.min(MAX_LINE_WIDTH, Math.round((LINE_HEIGHT * image.width) / image.height)))
  const small = resizeRgba(image, width, LINE_HEIGHT)
  const plane = LINE_HEIGHT * width
  const input = new Float32Array(3 * plane)
  for (let o = 0; o < plane; o++) {
    input[o] = (small.data[o * 4 + 2]! / 255 - 0.5) / 0.5
    input[plane + o] = (small.data[o * 4 + 1]! / 255 - 0.5) / 0.5
    input[2 * plane + o] = (small.data[o * 4]! / 255 - 0.5) / 0.5
  }
  return { input, width }
}

/** Rows y0..y1 and columns x0..x1 of an image, its edge pixels repeated `padX` and `padY` px out around it. */
export function cutRgba(image: Rgba, x0: number, y0: number, x1: number, y1: number, padX = 0, padY = 0): Rgba {
  const width = x1 - x0 + 2 * padX
  const height = y1 - y0 + 2 * padY
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++) {
    const sy = Math.min(y1 - 1, Math.max(y0, y0 + y - padY))
    for (let x = 0; x < width; x++) {
      const sx = Math.min(x1 - 1, Math.max(x0, x0 + x - padX))
      const i = (sy * image.width + sx) * 4
      data.set(image.data.subarray(i, i + 4), (y * width + x) * 4)
    }
  }
  return { data, width, height }
}

/** Height a fraction's stretch of the line is cut at, to split it at its bar. */
const GLYPH_HEIGHT = 96
/** Rows left out above and below the bar, and the edge repeated around each half, in shares of the height. */
const ABOVE_BAR = 0.02
const BELOW_BAR = 0.04
const HALF_PAD_X = 0.12
const HALF_PAD_Y = 0.06

/**
 * A line's reading with each stacked fraction read again by its halves (fractions.ts): the glyph's
 * stretch is cut out, split at its bar, and numerator and denominator are read as their own lines.
 * The fraction they make replaces the one read; anything else keeps it.
 */
export async function readFractions(page: Rgba, box: TextBox, chars: readonly CtcChar[], steps: number, recognize: PaddleModels['recognize'], dict: ReadonlyArray<string | null>): Promise<CtcChar[]> {
  if (!chars.some((c) => isFraction(c.char))) return [...chars]
  const starts = chars.map((c) => c.from)
  const along = (step: number) => -box.halfLength + (2 * box.halfLength * Math.min(steps, Math.max(0, step))) / steps
  const readImage = async (image: Rgba) => {
    const { input, width } = imageInput(image)
    const out = await recognize(input, width)
    return ctcDecode(out.probs, out.steps, out.classes, dict).map((c) => c.char).join('').trim()
  }
  const out = [...chars]
  for (const [index, c] of chars.entries()) {
    if (!isFraction(c.char)) continue
    const [from, to] = glyphSteps(starts, index)
    const glyph = lineImage(page, stretchOf(box, along(from), along(to)), GLYPH_HEIGHT)
    const parts = fractionParts(glyph)
    if (!parts) continue
    const { x0, x1, bar } = parts
    const h = glyph.height
    const padX = Math.round(HALF_PAD_X * h)
    const padY = Math.round(HALF_PAD_Y * h)
    const top = bar - Math.round(ABOVE_BAR * h)
    const bottom = bar + Math.round(BELOW_BAR * h)
    if (top < 4 || bottom > h - 4) continue
    const numerator = await readImage(cutRgba(glyph, x0, 0, x1, top, padX, padY))
    const denominator = await readImage(cutRgba(glyph, x0, bottom, x1, h, padX, padY))
    const fraction = fractionOf(numerator, denominator)
    if (fraction) out[index] = { ...c, char: fraction }
  }
  return out
}

/** One character read from a line: what, how sure, and between which time steps it was seen. */
export interface CtcChar { char: string, p: number, from: number, to: number }

/**
 * A recognizer whose classes follow another character list, read as one with `to`'s (brodelbuch#425):
 * a hand reader fine-tuned from PP-OCRv6 (one list of 18,708 characters) next to a first reader with
 * the Latin list. Each class goes to the class of the same character in `to` (or of its NFKC form:
 * fullwidth A is A), blank and space to theirs; a class with none (another script) is dropped and
 * each step summed to 1 again. The decoders, the known words and the fractions then read its output
 * as the first reader's.
 */
export function inClassesOf(recognize: PaddleModels['recognize'], from: ReadonlyArray<string | null>, to: ReadonlyArray<string | null>): PaddleModels['recognize'] {
  const index = new Map<string, number>()
  to.forEach((char, i) => {
    if (char !== null && !index.has(char)) index.set(char, i + 1)
  })
  const target = new Int32Array(from.length + 2).fill(-1)
  target[0] = 0
  target[from.length + 1] = to.length + 1
  from.forEach((char, i) => {
    if (char === null) return
    const at = index.get(char) ?? (char === ' ' ? to.length + 1 : index.get(char.normalize('NFKC')))
    if (at !== undefined) target[i + 1] = at
  })
  const classes = to.length + 2
  return async (input, width) => {
    const out = await recognize(input, width)
    if (out.classes !== target.length) throw new Error(`the reader gives ${out.classes} classes, its character list ${target.length}`)
    const probs = new Float32Array(out.steps * classes)
    for (let t = 0; t < out.steps; t++) {
      let sum = 0
      for (let c = 0; c < out.classes; c++) {
        const at = target[c]!
        if (at < 0) continue
        const p = out.probs[t * out.classes + c]!
        probs[t * classes + at]! += p
        sum += p
      }
      if (sum > 0) for (let c = 0; c < classes; c++) probs[t * classes + c]! /= sum
    }
    return { probs, steps: out.steps, classes }
  }
}

/**
 * Greedy CTC decoding of one line's output (steps × classes, softmax): class 0 is blank, 1..n the
 * dictionary, n+1 the space. A repeated class without a blank between is one character. A null
 * entry is a character the app does not read (another script, fundus#133): never chosen.
 */
export function ctcDecode(probs: Float32Array, steps: number, classes: number, dict: ReadonlyArray<string | null>): CtcChar[] {
  const out: CtcChar[] = []
  let previous = 0
  for (let t = 0; t < steps; t++) {
    let best = 0
    let p = probs[t * classes]!
    for (let c = 1; c < classes; c++) {
      const q = probs[t * classes + c]!
      if (q > p && (c > dict.length || dict[c - 1] !== null)) {
        p = q
        best = c
      }
    }
    if (best !== 0 && best === previous) {
      const last = out.at(-1)!
      last.to = t
      last.p = Math.max(last.p, p)
    } else if (best !== 0) {
      out.push({ char: best <= dict.length ? dict[best - 1]! : ' ', p, from: t, to: t })
    }
    previous = best
  }
  return out
}

/**
 * The line as tesseract would give it: words split at spaces, each word's box from the time steps
 * its characters were seen at, mapped back along the line onto the page. Confidence is 0..100.
 */
export function toOcrLine(box: TextBox, chars: readonly CtcChar[], steps: number): OcrLine | null {
  const words: OcrWord[] = []
  let current: CtcChar[] = []
  const flush = () => {
    if (!current.length) return
    const text = current.map((c) => c.char).join('')
    const u0 = -box.halfLength + (2 * box.halfLength * current[0]!.from) / steps
    const u1 = -box.halfLength + (2 * box.halfLength * (current.at(-1)!.to + 1)) / steps
    words.push({ text, confidence: (100 * current.reduce((s, c) => s + c.p, 0)) / current.length, bbox: alongBox(box, u0, u1) })
    current = []
  }
  for (const c of chars) {
    if (c.char === ' ') flush()
    else current.push(c)
  }
  flush()
  if (!words.length) return null
  const all = alongBox(box, -box.halfLength, box.halfLength)
  return {
    bbox: all,
    words,
    baseline: { x0: box.cx - box.halfLength * box.ux, y0: box.cy - box.halfLength * box.uy, x1: box.cx + box.halfLength * box.ux, y1: box.cy + box.halfLength * box.uy },
  }
}

/** The upright bounding box of the part of a line between u0 and u1 along it. */
function alongBox(box: TextBox, u0: number, u1: number) {
  const xs: number[] = []
  const ys: number[] = []
  for (const u of [u0, u1]) {
    for (const side of [-box.halfHeight, box.halfHeight]) {
      const v = side + across(box, u)
      xs.push(box.cx + u * box.ux - v * box.uy)
      ys.push(box.cy + u * box.uy + v * box.ux)
    }
  }
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) }
}

/** An image scaled to width × height, bilinear (detection gets the page at its own size). */
export function resizeRgba(image: Rgba, width: number, height: number): Rgba {
  const { data, width: sw, height: sh } = image
  const out = new Uint8ClampedArray(width * height * 4)
  const fx = sw / width
  const fy = sh / height
  for (let y = 0; y < height; y++) {
    const py = Math.min(sh - 1.001, Math.max(0, (y + 0.5) * fy - 0.5))
    const y0 = Math.floor(py)
    const wy = py - y0
    for (let x = 0; x < width; x++) {
      const px = Math.min(sw - 1.001, Math.max(0, (x + 0.5) * fx - 0.5))
      const x0 = Math.floor(px)
      const wx = px - x0
      const i = (y0 * sw + x0) * 4
      const j = i + sw * 4
      const o = (y * width + x) * 4
      for (let c = 0; c < 4; c++) {
        out[o + c] = (data[i + c]! * (1 - wx) + data[i + 4 + c]! * wx) * (1 - wy) + (data[j + c]! * (1 - wx) + data[j + 4 + c]! * wx) * wy
      }
    }
  }
  return { data: out, width, height }
}

/** Input side of the page orientation classifier (PP-LCNet doc_ori): the page's short side at 256, its centre 224 × 224. */
const ORIENTATION_SIDE = 224

/** The orientation classifier's input (1×3×224×224, ImageNet-normalised RGB): the page's middle, its short side at 256 px. */
export function orientationInput(page: Rgba): Float32Array {
  const scale = 256 / Math.min(page.width, page.height)
  const small = resizeRgba(page, Math.max(ORIENTATION_SIDE, Math.round(page.width * scale)), Math.max(ORIENTATION_SIDE, Math.round(page.height * scale)))
  const left = (small.width - ORIENTATION_SIDE) >> 1
  const top = (small.height - ORIENTATION_SIDE) >> 1
  const plane = ORIENTATION_SIDE * ORIENTATION_SIDE
  const out = new Float32Array(3 * plane)
  for (let y = 0; y < ORIENTATION_SIDE; y++) {
    for (let x = 0; x < ORIENTATION_SIDE; x++) {
      const i = ((top + y) * small.width + left + x) * 4
      for (let c = 0; c < 3; c++) out[c * plane + y * ORIENTATION_SIDE + x] = (small.data[i + c]! / 255 - MEAN[c]!) / STD[c]!
    }
  }
  return out
}

/** An image turned clockwise by `quarters` quarter turns. */
export function turnRgba(image: Rgba, quarters: number): Rgba {
  const q = ((quarters % 4) + 4) % 4
  if (!q) return image
  const { data, width, height } = image
  const w = q % 2 ? height : width
  const h = q % 2 ? width : height
  const out = new Uint8ClampedArray(data.length)
  // One pixel at a time as 32 bits: a whole page in tens of milliseconds.
  const from = new Uint32Array(data.buffer, data.byteOffset, width * height)
  const to = new Uint32Array(out.buffer, 0, width * height)
  for (let y = 0; y < height; y++) {
    const row = y * width
    for (let x = 0; x < width; x++) {
      const at = q === 1 ? x * w + height - 1 - y : q === 2 ? (height - 1 - y) * w + width - 1 - x : (width - 1 - x) * w + y
      to[at] = from[row + x]!
    }
  }
  return { data: out, width: w, height: h }
}

/** The two models, however they run: detection gives the probability map, recognition steps × classes. */
export interface PaddleModels {
  detect(input: Float32Array, width: number, height: number): Promise<Float32Array>
  recognize(input: Float32Array, width: number): Promise<{ probs: Float32Array, steps: number, classes: number }>
  dict: ReadonlyArray<string | null>
  /** The detection model's own post-processing; PP-OCRv5 mobile's when missing. */
  detection?: DetectionSettings
  /**
   * A second, larger recognition model with the same character list, for the unsure lines only
   * (fundus#133): its reading replaces the first where acceptReading allows it.
   */
  reread?: PaddleModels['recognize']
  /**
   * A recognition model for handwriting (brodelbuch#349), loaded on the first page that needs it,
   * giving the classes of `dict` (one with its own list is wrapped in inClassesOf): a page read less than HAND_BELOW sure is read again, every line,
   * by this reader, and that reading is what the page says (`BoxedReading.hand`).
   */
  hand?: () => Promise<PaddleModels['recognize']>
  /** Known words the hand reader's unknown words are read against (words.ts). */
  words?: Words
  /** How letters follow each other in the app's texts: the hand reader's lines are read by beam search with it (letters.ts). */
  letters?: Letters
  /**
   * Which way the page lies (fundus#133, bench only; the app tells it from the lines, fundus#165):
   * probabilities for turned by 0, 90, 180 and 270 degrees. readBoxedLines with `model` turns the page back first.
   */
  orient?: (input: Float32Array) => Promise<Float32Array>
  /**
   * How many lines `recognize` reads at once (several line readers, fundus#246); 1 when missing.
   * A line reads the same either way; only the time changes.
   */
  parallel?: number
  /**
   * The recognizer reads stacked fractions as fraction characters, but cannot tell them apart well
   * (the `print` set, gils-kit#353): each one read is read again by its halves (readFractions).
   */
  fractions?: boolean
}

/**
 * `work` for every item, at most `limit` at once, the results in the items' order. `onDone` after
 * each, in the order they finish.
 */
export async function inParallel<T, R>(items: readonly T[], limit: number, work: (item: T) => Promise<R>, onDone?: () => void, cost?: (item: T) => number): Promise<R[]> {
  const out = new Array<R>(items.length)
  // With a cost, the dearest go first, so no lane is left with a long one at the end; the results
  // keep the items' order either way.
  const order = items.map((_, i) => i)
  if (cost && limit > 1) {
    const costs = items.map(cost)
    order.sort((a, b) => costs[b]! - costs[a]! || a - b)
  }
  let next = 0
  const lane = async () => {
    while (next < order.length) {
      const i = order[next++]!
      out[i] = await work(items[i]!)
      onDone?.()
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, lane))
  return out
}

/**
 * Below this the orientation classifier is not sure enough to turn a page. It gives at most about
 * 0.93 on clean pages, and up to 0.7 for a wrong label on crumpled ones.
 */
const ORIENTATION_SURE = 0.8

/** Quarter turns clockwise that bring the page upright, by the classifier (labels 0, 90, 180, 270). */
async function pageTurn(page: Rgba, orient: NonNullable<PaddleModels['orient']>): Promise<number> {
  const p = await orient(orientationInput(page))
  let best = 0
  for (let i = 1; i < 4; i++) if (p[i]! > p[best]!) best = i
  return best && p[best]! >= ORIENTATION_SURE ? ORIENTATION_TURN[best]! : 0
}

/** Per label, the quarter turns clockwise back to upright: label 90 is a page turned 90° clockwise (checked on rotated corpus photos). */
const ORIENTATION_TURN = [0, 3, 2, 1]


/**
 * How the page is turned upright before its lines are read (fundus#165): `lines` from the lines
 * themselves (free: detection and recognition only), `model` with the doc_ori classifier when the
 * models have it (bench only), `off` not at all.
 */
export type Orienting = 'lines' | 'model' | 'off'

/** The longest lines of the page are read both ways to tell which way it lies; more only cost time. */
const ORIENT_SAMPLE = 4
/** Of each, its middle this many half heights long is read (samplePiece). */
const SAMPLE_LENGTH = 12
/** A character read at least this sure counts for the way the lines are read. */
const SURE_CHAR = 0.9
/** Lines that read this share of their characters sure are upright: no need to read them backwards. */
const UPRIGHT_SHARE = 0.75
/** The other way wins with at least this many sure characters, and this many times the first's. */
const TURN_LEAST = 8
const TURN_RATIO = 2

/** The same box read from its other end: along −u, so an upside-down line comes out upright. */
export function flipBox(box: TextBox): TextBox {
  const flipped: TextBox = { ...box, ux: -box.ux, uy: -box.uy }
  if (!box.path) return flipped
  const { from, step, offsets } = box.path
  return { ...flipped, path: { from: -from - (offsets.length - 1) * step, step, offsets: offsets.map((o) => -o).reverse() } }
}

/** Characters read sure of a line. */
const sure = (chars: readonly CtcChar[]) => chars.filter((c) => c.char !== ' ' && c.p >= SURE_CHAR).length

/**
 * The page's lines across it (detection boxes in page coordinates): whether they run down the page
 * (a page turned a quarter, which way still open), and the longest of them, pointing right or down.
 */
export function orientationSample(boxes: readonly TextBox[]): { sideways: boolean, sample: TextBox[] } | null {
  const long = boxes.filter((b) => b.halfLength >= 3 * b.halfHeight)
  const best = mainDirection(long, 1)
  if (best === null) return null
  const sideways = Math.abs(best) > 45
  const sample = long
    .filter((b) => gap(degrees(b), best) <= PAGE_SKEW)
    .sort((a, b) => b.halfLength - a.halfLength)
    .slice(0, ORIENT_SAMPLE)
    // Down the page: pointing down, so forwards means the text runs top to bottom.
    .map((b) => (sideways && b.uy < 0 ? flipBox(b) : b))
  return { sideways, sample }
}

/**
 * The middle of a long line, at most SAMPLE_LENGTH line heights long: enough letters to tell which
 * way they stand, and a crop a fraction of a full line's width.
 */
export function samplePiece(box: TextBox): TextBox {
  const most = SAMPLE_LENGTH * box.halfHeight
  if (box.halfLength <= most) return box
  // A bend stays: across() takes it at every u.
  return { ...box, halfLength: most }
}

/**
 * Which of two readings of the sample wins: 1 the backwards one, 0 the forwards one, null neither
 * clearly (then the page stays as it is).
 */
export function orientationVote(forwards: number, backwards: number): 0 | 1 | null {
  if (backwards >= TURN_LEAST && backwards >= TURN_RATIO * forwards) return 1
  if (forwards >= TURN_LEAST && forwards >= TURN_RATIO * backwards) return 0
  return null
}

/** A page read into tesseract-shaped lines: detection at `side` px on the long side, then each line of the page itself (pageBoxes). */
export async function readLines(page: Rgba, models: PaddleModels, side = DETECTION_SIDE, onProgress?: (share: number) => void, skew = PAGE_SKEW): Promise<OcrLine[]> {
  return (await readBoxedLines(page, models, side, onProgress, skew)).lines.map((l) => l.line)
}

/**
 * How the way a page lies was told from its lines (fundus#165), for the corpus bench: whether they
 * run down the page, the sure characters of the sample read forwards (of how many) and backwards
 * (null: not read backwards), and what that cost, in crop columns over those of the page's lines.
 */
export interface OrientationCheck { sideways: boolean, ahead: number, letters: number, back: number | null, cost: number }

/** One page as read: its lines with their boxes, the page as read (turned upright) and the quarter turns clockwise that took. */
export interface BoxedReading { page: Rgba, lines: Array<{ line: OcrLine, box: TextBox }>, turn: number, check?: OrientationCheck, stages: Stages, hand?: Array<{ line: OcrLine, box: TextBox }> }

/** Milliseconds spent per step of one page's reading, for the corpus bench. */
export type Stages = Record<string, number>

/**
 * readLines, each line with the box it was read from, and the page as read. A page shot sideways or
 * upside down is turned upright first (fundus#165), from its own lines: recognition has never seen
 * a line on its side or upside down, so a line read the right way gives many characters it is sure
 * of and the wrong way almost none. The middles of the longest lines are read once; lines running
 * down the page, or lines across that read unsure, are read backwards too, and a clear winner says
 * how the page lies.
 */
export async function readBoxedLines(page: Rgba, models: PaddleModels, side = DETECTION_SIDE, onProgress?: (share: number) => void, skew = PAGE_SKEW, orienting: Orienting = 'lines'): Promise<BoxedReading> {
  let turn = 0
  const stages: Stages = {}
  const timed = async <T>(name: string, work: () => T | Promise<T>): Promise<T> => {
    const t = performance.now()
    try {
      return await work()
    } finally {
      stages[name] = (stages[name] ?? 0) + performance.now() - t
    }
  }
  if (orienting === 'model' && models.orient) {
    turn = await pageTurn(page, models.orient)
    page = turnRgba(page, turn)
  }
  const detect = async (image: Rgba) => {
    const size = detectionSize(image.width, image.height, side)
    const input = await timed('detInput', () => detectionInput(resizeRgba(image, size.width, size.height)))
    const prob = await timed('detRun', () => models.detect(input, size.width, size.height))
    return timed('detBoxes', () => textBoxes(prob, size.width, size.height, models.detection).map((b) => scaleBox(b, image.width / size.width, image.height / size.height)))
  }
  const readBox = async (image: Rgba, box: TextBox, recognize: PaddleModels['recognize'] = models.recognize, words?: Words, letters?: Letters) => {
    const width = cropWidth(box)
    const input = await timed('recInput', () => lineInput(image, box, width))
    const { probs, steps, classes } = await timed('recRun', () => recognize(input, width))
    let chars = await timed('recDecode', () => (letters ? letterBeam(probs, steps, classes, models.dict, letters) : ctcDecode(probs, steps, classes, models.dict)))
    if (words) chars = await timed('recWords', () => knownWords(chars, probs, steps, classes, models.dict, words))
    if (models.fractions) chars = await timed('recFractions', () => readFractions(image, box, chars, steps, recognize, models.dict))
    return { chars, line: toOcrLine(box, chars, steps) }
  }
  const parallel = models.parallel ?? 1
  let columns = 0
  /** Characters read sure on some boxes, of how many read. */
  const readPieces = async (image: Rgba, boxes: readonly TextBox[]) => {
    let sureChars = 0
    let letters = 0
    for (const box of boxes) columns += cropWidth(box)
    for (const { chars } of await inParallel(boxes, parallel, (box) => readBox(image, box), undefined, cropWidth)) {
      sureChars += sure(chars)
      letters += chars.filter((c) => c.char !== ' ').length
    }
    return { sure: sureChars, letters }
  }

  let boxes = await detect(page)
  // The turned page is searched for its lines anew: detection finds them better upright than the
  // boxes found on their side turned with it (public photos turned 90°: 121 right against 119).
  const turnTo = (quarters: number) => {
    page = turnRgba(page, quarters)
    turn = (turn + quarters) % 4
    return detect(page)
  }
  const readAll = async () => {
    const found = joinMarks(pageBoxes(boxes, skew))
    onProgress?.(0.2)
    let read = 0
    const t = performance.now()
    const all = await inParallel(found, parallel, async (box) => {
      let { line, chars } = await readBox(page, box)
      if (line && models.reread && suspectLine(line)) {
        const second = (await readBox(page, box, models.reread)).line
        if (second && acceptReading(lineText(line), lineText(second))) line = second
      }
      return line ? { line, box, chars } : null
    }, () => onProgress?.(0.2 + (0.8 * ++read) / found.length), cropWidth)
    stages.lines = (stages.lines ?? 0) + performance.now() - t
    const lines = all.filter((l): l is { line: OcrLine, box: TextBox, chars: CtcChar[] } => l !== null)
    return { lines, columns: found.reduce((n, b) => n + cropWidth(b), 0) }
  }
  /**
   * The sample's middles read forwards and backwards: 1 the backwards reading wins, 0 the forwards
   * one, null neither. Middles that read sure forwards need no backwards reading: the wrong way
   * reads almost nothing sure (public photos: at most 22 sure characters against 130).
   */
  const vote = async (sample: readonly TextBox[]) => {
    const pieces = sample.map(samplePiece)
    const ahead = await readPieces(page, pieces)
    const sureAhead = ahead.sure >= TURN_LEAST && ahead.sure >= UPRIGHT_SHARE * ahead.letters
    const back = sureAhead ? { sure: 0 } : await readPieces(page, pieces.map(flipBox))
    // Across the page, `ahead` stays the full lines' reading that asked for this.
    const backSure = sureAhead ? null : back.sure
    check = check!.sideways ? { ...check!, ahead: ahead.sure, letters: ahead.letters, back: backSure } : { ...check!, back: backSure }
    return orientationVote(ahead.sure, back.sure)
  }

  const lying = orienting === 'lines' ? orientationSample(boxes) : null
  let check: OrientationCheck | undefined = lying ? { sideways: lying.sideways, ahead: 0, letters: 0, back: null, cost: 0 } : undefined
  if (lying?.sideways) {
    // Down the page forwards: the page was turned clockwise and goes three quarters on, backwards one.
    const v = await vote(lying.sample)
    if (v !== null) boxes = await turnTo(v ? 1 : 3)
  }
  let read = await readAll()
  if (lying && !lying.sideways && check) {
    // Lines across the page: upright when the longest read sure, as on nearly every page, at no cost.
    // Else their middles are read both ways, and a page upside down is turned and read again.
    const sample = new Set(lying.sample)
    const own = read.lines.filter((l) => sample.has(l.box))
    check.ahead = own.reduce((n, l) => n + sure(l.chars), 0)
    check.letters = own.reduce((n, l) => n + l.chars.filter((c) => c.char !== ' ').length, 0)
    if (check.ahead < TURN_LEAST || check.ahead < UPRIGHT_SHARE * check.letters) {
      if ((await vote(lying.sample)) === 1) {
        boxes = await turnTo(2)
        columns += read.columns
        read = await readAll()
      }
    }
  }
  const lines = read.lines.map(({ line, box }) => ({ line, box }))
  if (check) check.cost = columns / Math.max(1, read.columns)
  const sureShare = lines.length ? legibilityOf(lines.map((l) => l.line), page.width, page.height).sure : null
  const hand = models.hand && sureShare !== null && sureShare < HAND_BELOW ? await readByHand(models.hand) : null
  return { page, lines, turn, ...(check ? { check } : {}), stages, ...(hand ? { hand } : {}) }

  /** Every line again by the hand reader; null when it cannot load (offline before its first use). */
  async function readByHand(load: NonNullable<PaddleModels['hand']>) {
    let recognize: PaddleModels['recognize']
    try {
      recognize = await timed('handLoad', load)
    } catch (error) {
      console.warn('the handwriting reader is unavailable', error)
      return null
    }
    const t = performance.now()
    const again = await inParallel(lines, 1, async ({ box }) => ({ line: (await readBox(page, box, recognize, models.words, models.letters)).line, box }))
    stages.hand = performance.now() - t
    return again.filter((l): l is { line: OcrLine, box: TextBox } => l.line !== null)
  }
}

/**
 * Below this share of sure letters a page is taken for handwriting and read again by the hand
 * reader (brodelbuch's HARD_SURE: from there on it offers the person's assistant too).
 */
export const HAND_BELOW = 0.75
