/**
 * Is a shot sharp enough to read? Measured on the device in a few milliseconds, so the quick scan can
 * say "blurry, take it again" while the paper is still in front of the camera (fundus#108).
 *
 * The score is the strength of the page's sharpest edges against its contrast: the 99.8th percentile
 * of the absolute second difference, the weaker of across and along, over the grey range from ink
 * (darkest 0.2 %) to paper (the median). Text printed sharp has steep ink edges (score about 1); a shaken or out-of-focus shot spreads every
 * edge over several pixels and the score drops below BLURRY_BELOW. Dividing by the contrast keeps
 * dim shots and grey paper comparable. A page with hardly any contrast (an empty back side) cannot be
 * judged and is never called blurry.
 */

/** Long side the shot is measured at: fine enough that blur which would hurt OCR still shows. */
export const SHARPNESS_SIZE = 1600
/**
 * Scores below this are blurry. On the test page (sharpness.test.ts) sharp print measures about 1,
 * a slight 1 px softness 0.44, an 8 px shake 0.26 and a shot out of focus below 0.1. Tuned on
 * synthetic pages; a false alarm costs one tap (the shot is kept unless retaken).
 */
export const BLURRY_BELOW = 0.3
/** Below this grey range (of 255) a page has too little on it to judge. */
const MIN_CONTRAST = 40

export interface Sharpness {
  /** Edge strength against contrast; null when the page has too little contrast to judge. */
  score: number | null
  blurry: boolean
}

/** Sharpness of a grey image (one byte per pixel, row by row). Pure, for tests and workers. */
export function sharpnessOf(grey: ArrayLike<number>, width: number, height: number): Sharpness {
  if (width < 3 || height < 3) return { score: null, blurry: false }
  const levels = new Uint32Array(256)
  for (let i = 0; i < width * height; i++) levels[grey[i]! | 0]!++
  const total = width * height
  // Paper (the median) against ink (the darkest 0.2 %), so a page with a few lines counts like a full one.
  const span = percentile(levels, total * 0.5) - percentile(levels, total * 0.002)
  if (span < MIN_CONTRAST) return { score: null, blurry: false }

  // Second differences across (|2c - w - e|) and along (|2c - n - s|), each 0..510. Measured apart,
  // because a shake smears edges in one direction only and leaves the others sharp.
  const across = new Uint32Array(511)
  const along = new Uint32Array(511)
  let counted = 0
  for (let y = 1; y < height - 1; y++) {
    const row = y * width
    for (let x = 1; x < width - 1; x++) {
      const i = row + x
      const c = 2 * grey[i]!
      across[Math.abs(c - grey[i - 1]! - grey[i + 1]!) | 0]!++
      along[Math.abs(c - grey[i - width]! - grey[i + width]!) | 0]!++
      counted++
    }
  }
  const rank = counted * 0.998
  const edge = Math.min(percentile(across, rank), percentile(along, rank))
  const score = Math.round((edge / span) * 100) / 100
  return { score, blurry: score < BLURRY_BELOW }
}

/** Measures a shot (any image the browser decodes). */
export async function measureSharpness(image: Blob): Promise<Sharpness> {
  const bitmap = await createImageBitmap(image)
  try {
    const scale = Math.min(1, SHARPNESS_SIZE / Math.max(bitmap.width, bitmap.height))
    const width = Math.max(3, Math.round(bitmap.width * scale))
    const height = Math.max(3, Math.round(bitmap.height * scale))
    const canvas = typeof OffscreenCanvas === 'undefined'
      ? Object.assign(document.createElement('canvas'), { width, height })
      : new OffscreenCanvas(width, height)
    const ctx = canvas.getContext('2d', { willReadFrequently: true }) as OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null
    if (!ctx) return { score: null, blurry: false }
    ctx.drawImage(bitmap, 0, 0, width, height)
    const px = ctx.getImageData(0, 0, width, height).data
    const grey = new Uint8Array(width * height)
    for (let i = 0, j = 0; j < grey.length; i += 4, j++) grey[j] = (px[i]! * 299 + px[i + 1]! * 587 + px[i + 2]! * 114) / 1000
    return sharpnessOf(grey, width, height)
  } finally {
    bitmap.close()
  }
}

function percentile(histogram: Uint32Array, rank: number): number {
  let seen = 0
  for (let v = 0; v < histogram.length; v++) {
    seen += histogram[v]!
    if (seen >= rank) return v
  }
  return histogram.length - 1
}
