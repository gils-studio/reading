/**
 * The scan look (fundus#175): a photographed page made to look like it came off a flatbed scanner.
 * Pure pixel work on RGBA buffers, so it runs in the scan worker and in unit tests alike.
 *
 * 1. Light: the paper's own brightness and colour is estimated on a coarse grid (the brightest
 *    pixels of every cell are paper, text is darker), spread over the page and divided out. Shadows,
 *    light falling off towards a corner and a yellow lamp's cast are gone; paper becomes 1.0.
 * 2. Look: `document` turns it grey, sharpens a little and sets paper to pure white and ink to deep
 *    black with a curve that keeps the smooth edges of letters (no hard threshold: that breaks thin
 *    strokes and reads worse). `color` does the same per colour channel and keeps the colours a
 *    little stronger. `photo` leaves the pixels as they are.
 *
 * The usual way scanner apps clean a page (background estimate and division, then levels); a
 * dilation over the grid keeps cells full of text from being mistaken for grey paper.
 */

/** How a page is shown: like a black-and-white scan, a colour scan, or the photo as it was taken. */
export type Look = 'document' | 'color' | 'photo'

/** Grid cells along the page's long side for the light estimate: big enough to hold paper around letters. */
const CELLS = 48
/** Share of a cell's pixels taken as its paper: the brightest ones. */
const PAPER_SHARE = 0.12
/**
 * The light may fall to this share of the page's paper brightness at most. Darker cells are not
 * paper in shadow but print (a black box, a photo on the page) and must stay dark, not be lifted
 * to white.
 */
const MIN_LIGHT = 0.5
/** A page whose paper is darker than this is no paper (dark mode screenshot, night shot): left as it is. */
const DARK_PAPER = 70
/** Flattened brightness from which on everything is paper, pure white (hides the paper's grain). */
const WHITE = 0.86
/** The darkest the black point may sit: on a sparse page the darkest pixels can be paper (#83). */
const MAX_BLACK = 0.32
/** Share of the page that becomes pure black at most: the darkest ink. */
const BLACK_SHARE = 0.004
/** Curve after the levels: above 1 darkens the middle tones, so faint print and letter edges get bolder. */
const DOCUMENT_GAMMA = 1.55
const COLOR_GAMMA = 1.2
/** How much stronger colours get in the colour look. */
const SATURATION = 1.25
/** Strength of the light sharpening in the document look. */
const SHARPEN = 0.55

/** Applies `look` to an RGBA buffer in place. */
export function applyLook(px: Uint8ClampedArray, width: number, height: number, look: Look): void {
  if (look === 'photo' || width < 2 || height < 2) return
  const light = estimateLight(px, width, height)
  const n = width * height
  // Flattened colour per channel, 1.0 = paper.
  const flat = new Float32Array(n * 3)
  if (light) divideLight(px, width, height, light, flat)
  else for (let i = 0, j = 0; j < n; i += 4, j++) {
    flat[j * 3] = px[i]! / 255
    flat[j * 3 + 1] = px[i + 1]! / 255
    flat[j * 3 + 2] = px[i + 2]! / 255
  }
  if (look === 'document') documentLook(px, width, height, flat)
  else colorLook(px, n, flat)
}

/** The paper's light on a coarse grid, one RGB value per cell; null for a page that is no paper. */
export interface Light {
  cols: number
  rows: number
  cell: number
  rgb: Float32Array
}

/** Estimates the light on the paper; null when the page is too dark to be paper. */
export function estimateLight(px: Uint8ClampedArray, width: number, height: number): Light | null {
  const cell = Math.max(4, Math.ceil(Math.max(width, height) / CELLS))
  const cols = Math.ceil(width / cell)
  const rows = Math.ceil(height / cell)
  const raw = new Float32Array(cols * rows * 3)
  const histogram = new Uint32Array(256)
  for (let gy = 0; gy < rows; gy++) {
    const y0 = gy * cell
    const y1 = Math.min(height, y0 + cell)
    for (let gx = 0; gx < cols; gx++) {
      const x0 = gx * cell
      const x1 = Math.min(width, x0 + cell)
      histogram.fill(0)
      for (let y = y0; y < y1; y++) {
        for (let x = x0, i = (y * width + x0) * 4; x < x1; x++, i += 4) histogram[luma(px, i) | 0]!++
      }
      // The brightness from which on the brightest PAPER_SHARE of the cell lies.
      let left = Math.max(1, Math.round((x1 - x0) * (y1 - y0) * PAPER_SHARE))
      let from = 255
      for (; from > 0; from--) {
        left -= histogram[from]!
        if (left <= 0) break
      }
      let r = 0
      let g = 0
      let b = 0
      let count = 0
      for (let y = y0; y < y1; y++) {
        for (let x = x0, i = (y * width + x0) * 4; x < x1; x++, i += 4) {
          if (luma(px, i) < from) continue
          r += px[i]!
          g += px[i + 1]!
          b += px[i + 2]!
          count++
        }
      }
      const c = (gy * cols + gx) * 3
      raw[c] = r / count
      raw[c + 1] = g / count
      raw[c + 2] = b / count
    }
  }
  // A cell crowded with print shows paper only in its neighbours: a closing takes the brightest
  // around it, then gives a shadow's edge back its place.
  const rgb = smooth(smooth(morph(morph(raw, cols, rows, 1), cols, rows, -1), cols, rows), cols, rows)
  const lumas = Array.from({ length: cols * rows }, (_, k) => lumaOf(rgb, k * 3)).sort((a, b) => a - b)
  const paper = lumas[Math.floor(lumas.length * 0.9)] ?? 0
  if (paper < DARK_PAPER) return null
  const floor = paper * MIN_LIGHT
  for (let k = 0; k < cols * rows; k++) {
    const l = lumaOf(rgb, k * 3)
    if (l >= floor) continue
    // Print, not shade: lift the light to the floor, keeping its colour.
    const lift = l > 1 ? floor / l : 1
    for (let c = 0; c < 3; c++) rgb[k * 3 + c] = l > 1 ? rgb[k * 3 + c]! * lift : floor
  }
  return { cols, rows, cell, rgb }
}

/** Divides every pixel by the light at its place (bilinear between cell centres): paper becomes 1.0. */
function divideLight(px: Uint8ClampedArray, width: number, height: number, light: Light, out: Float32Array) {
  const { cols, rows, cell, rgb } = light
  const x0s = new Int32Array(width)
  const axs = new Float32Array(width)
  for (let x = 0; x < width && cols > 1; x++) {
    const gx = Math.min(cols - 1, Math.max(0, (x + 0.5) / cell - 0.5))
    x0s[x] = Math.min(cols - 2, Math.floor(gx))
    axs[x] = gx - x0s[x]!
  }
  for (let y = 0; y < height; y++) {
    const gy = Math.min(rows - 1, Math.max(0, (y + 0.5) / cell - 0.5))
    const y0 = rows > 1 ? Math.min(rows - 2, Math.floor(gy)) : 0
    const ay = rows > 1 ? gy - y0 : 0
    const y1 = rows > 1 ? y0 + 1 : 0
    for (let x = 0; x < width; x++) {
      const x0 = x0s[x]!
      const x1 = cols > 1 ? x0 + 1 : 0
      const ax = axs[x]!
      const i = (y * width + x) * 4
      const o = (y * width + x) * 3
      for (let c = 0; c < 3; c++) {
        const top = rgb[(y0 * cols + x0) * 3 + c]! * (1 - ax) + rgb[(y0 * cols + x1) * 3 + c]! * ax
        const bottom = rgb[(y1 * cols + x0) * 3 + c]! * (1 - ax) + rgb[(y1 * cols + x1) * 3 + c]! * ax
        const l = top * (1 - ay) + bottom * ay
        out[o + c] = px[i + c]! / Math.max(1, l)
      }
    }
  }
}

function documentLook(px: Uint8ClampedArray, width: number, height: number, flat: Float32Array) {
  const n = width * height
  const grey = new Float32Array(n)
  for (let j = 0; j < n; j++) grey[j] = 0.299 * flat[j * 3]! + 0.587 * flat[j * 3 + 1]! + 0.114 * flat[j * 3 + 2]!
  const sharp = sharpen(grey, width, height)
  const black = blackPoint(sharp)
  const span = WHITE - black
  for (let j = 0, i = 0; j < n; j++, i += 4) {
    const v = curve((sharp[j]! - black) / span, DOCUMENT_GAMMA)
    px[i] = px[i + 1] = px[i + 2] = v * 255
  }
}

function colorLook(px: Uint8ClampedArray, n: number, flat: Float32Array) {
  const grey = new Float32Array(n)
  for (let j = 0; j < n; j++) grey[j] = 0.299 * flat[j * 3]! + 0.587 * flat[j * 3 + 1]! + 0.114 * flat[j * 3 + 2]!
  const black = blackPoint(grey)
  const span = WHITE - black
  for (let j = 0, i = 0; j < n; j++, i += 4) {
    const r = curve((flat[j * 3]! - black) / span, COLOR_GAMMA)
    const g = curve((flat[j * 3 + 1]! - black) / span, COLOR_GAMMA)
    const b = curve((flat[j * 3 + 2]! - black) / span, COLOR_GAMMA)
    const l = 0.299 * r + 0.587 * g + 0.114 * b
    px[i] = (l + (r - l) * SATURATION) * 255
    px[i + 1] = (l + (g - l) * SATURATION) * 255
    px[i + 2] = (l + (b - l) * SATURATION) * 255
  }
}

/** Levels, clamped to 0..1, then the curve. */
function curve(v: number, gamma: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v ** gamma
}

/** The darkest BLACK_SHARE of the page becomes black, but never paper (MAX_BLACK). */
function blackPoint(values: Float32Array): number {
  const histogram = new Uint32Array(256)
  for (const v of values) histogram[Math.min(255, Math.max(0, Math.round(v * 255)))]!++
  let left = values.length * BLACK_SHARE
  let v = 0
  for (; v < 255; v++) {
    left -= histogram[v]!
    if (left <= 0) break
  }
  return Math.min(MAX_BLACK, v / 255)
}

/** Unsharp mask with a 3x3 box: letters get a crisper edge, as a scanner's optics give them. */
function sharpen(grey: Float32Array, width: number, height: number): Float32Array {
  const out = new Float32Array(grey.length)
  for (let y = 0; y < height; y++) {
    const up = (y > 0 ? y - 1 : y) * width
    const row = y * width
    const down = (y < height - 1 ? y + 1 : y) * width
    for (let x = 0; x < width; x++) {
      const l = x > 0 ? x - 1 : x
      const r = x < width - 1 ? x + 1 : x
      const blur = (grey[up + l]! + grey[up + x]! + grey[up + r]! + grey[row + l]! + grey[row + x]! + grey[row + r]! + grey[down + l]! + grey[down + x]! + grey[down + r]!) / 9
      out[row + x] = grey[row + x]! + SHARPEN * (grey[row + x]! - blur)
    }
  }
  return out
}

/** Each cell takes the brightest (`way` 1) or darkest (-1) light of itself and its eight neighbours. */
function morph(rgb: Float32Array, cols: number, rows: number, way: 1 | -1): Float32Array {
  const out = new Float32Array(rgb.length)
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      let best = (y * cols + x) * 3
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx
          const ny = y + dy
          if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue
          const k = (ny * cols + nx) * 3
          if ((lumaOf(rgb, k) - lumaOf(rgb, best)) * way > 0) best = k
        }
      }
      out.set(rgb.subarray(best, best + 3), (y * cols + x) * 3)
    }
  }
  return out
}

/** 3x3 mean over the grid, edges clamped: the light changes gently, never in steps. */
function smooth(rgb: Float32Array, cols: number, rows: number): Float32Array {
  const out = new Float32Array(rgb.length)
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      for (let c = 0; c < 3; c++) {
        let sum = 0
        let count = 0
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx
            const ny = y + dy
            if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue
            sum += rgb[(ny * cols + nx) * 3 + c]!
            count++
          }
        }
        out[(y * cols + x) * 3 + c] = sum / count
      }
    }
  }
  return out
}

function luma(px: Uint8ClampedArray, i: number): number {
  return (px[i]! * 299 + px[i + 1]! * 587 + px[i + 2]! * 114) / 1000
}

function lumaOf(rgb: Float32Array, k: number): number {
  return 0.299 * rgb[k]! + 0.587 * rgb[k + 1]! + 0.114 * rgb[k + 2]!
}
