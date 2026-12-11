import { removeRules } from './rules'

/** A page image ready to store: the page, a small thumbnail and its size. */
export interface PreparedImage {
  image: Blob
  thumb: Blob
  width: number
  height: number
}

/** Long side of a stored page. Enough for OCR and zooming in on small print, small enough to keep. */
export const PAGE_MAX = 2200
export const THUMB_MAX = 360

/**
 * A page whose ruled lines cover at least this share of it is a form: values on underlines and in
 * framed boxes. Measured on the corpora (fundus#94): a form page paints 11 per mille, letters,
 * invoices and receipts (dashed separators included) stay below 6.
 */
const FORM_SHARE = 0.008

/** What OCR reads for one page, and whether that page is a form (read as sparse text, see ocr.ts). */
export interface OcrPage {
  image: Blob | AnyCanvas
  form: boolean
}

/**
 * The page as OCR should see it (fundus#94). A form gets its ruled lines painted out
 * (removeRules): tesseract reads a value on an underline as part of the line, or drops it. Any
 * other page goes as it is: on receipts and letters the cleaned copy read worse. The stored page
 * never changes; the copy lives only for one recognize().
 */
export async function imageForOcr(image: Blob): Promise<OcrPage> {
  const bitmap = await createImageBitmap(image)
  try {
    const { width, height } = bitmap
    const { canvas, ctx } = canvas2d(width, height)
    ctx.drawImage(bitmap, 0, 0)
    const data = ctx.getImageData(0, 0, width, height)
    const px = data.data
    const grey = new Uint8ClampedArray(width * height)
    for (let i = 0, j = 0; j < grey.length; i += 4, j++) grey[j] = (px[i]! * 299 + px[i + 1]! * 587 + px[i + 2]! * 114) / 1000
    const painted = removeRules({ grey, width, height })
    if (painted < width * height * FORM_SHARE) return { image, form: false }
    for (let i = 0, j = 0; j < grey.length; i += 4, j++) px[i] = px[i + 1] = px[i + 2] = grey[j]!
    ctx.putImageData(data, 0, 0)
    return { image: canvas, form: true }
  } finally {
    bitmap.close()
  }
}

/** Rotates a stored page by `quarters` quarter turns clockwise (one: the rotate button; more: a page read turned, fundus#165). */
export async function rotatePage(image: Blob, quarters = 1): Promise<PreparedImage> {
  const { canvas, width, height } = await turned(image, quarters)
  const out = await toBlob(canvas, 'image/webp', 0.86)
  const small = draw(canvas, THUMB_MAX)
  return { image: out, thumb: await toBlob(small.canvas, 'image/webp', 0.7), width, height }
}

/** Rotates a kept photo (fundus#175) by `quarters` quarter turns clockwise; a photo stays a JPEG. */
export async function rotatePhoto(photo: Blob, quarters = 1): Promise<Blob> {
  return toBlob((await turned(photo, quarters)).canvas, 'image/jpeg', 0.88)
}

/** The image drawn turned clockwise by `quarters` quarter turns, in one step (one encoding, however many). */
async function turned(image: Blob, quarters: number): Promise<{ canvas: AnyCanvas, width: number, height: number }> {
  const q = ((quarters % 4) + 4) % 4
  const bitmap = await createImageBitmap(image)
  try {
    const width = q % 2 ? bitmap.height : bitmap.width
    const height = q % 2 ? bitmap.width : bitmap.height
    const { canvas, ctx } = canvas2d(width, height)
    ctx.translate(width / 2, height / 2)
    ctx.rotate((q * Math.PI) / 2)
    ctx.drawImage(bitmap, -bitmap.width / 2, -bitmap.height / 2)
    return { canvas, width, height }
  } finally {
    bitmap.close()
  }
}

export type AnyCanvas = OffscreenCanvas | HTMLCanvasElement
export type AnyContext = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D

export function canvas2d(width: number, height: number): { canvas: AnyCanvas, ctx: AnyContext } {
  const canvas: AnyCanvas = typeof OffscreenCanvas === 'undefined'
    ? Object.assign(document.createElement('canvas'), { width, height })
    : new OffscreenCanvas(width, height)
  const ctx = canvas.getContext('2d', { willReadFrequently: true }) as AnyContext | null
  if (!ctx) throw new Error('2d canvas unavailable')
  return { canvas, ctx }
}

export function draw(source: CanvasImageSource & { width: number, height: number }, max: number) {
  const scale = Math.min(1, max / Math.max(source.width, source.height))
  const width = Math.max(1, Math.round(source.width * scale))
  const height = Math.max(1, Math.round(source.height * scale))
  const { canvas, ctx } = canvas2d(width, height)
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(source, 0, 0, width, height)
  return { canvas, ctx, width, height }
}

/**
 * The page as reading sees it (fundus#185): grey, then the 2nd..98th percentile of brightness
 * stretched to full range, a calm photocopy. Reading looks at this, never at the scan look the
 * person picked: the look's flattening, sharpening and gamma read worse (three values wrong on
 * private papers that read right before), and reading must not change when the look does.
 */
export function cleanForReading(px: Uint8ClampedArray, width: number, height: number) {
  const histogram = new Uint32Array(256)
  for (let i = 0; i < px.length; i += 4) {
    const grey = (px[i]! * 299 + px[i + 1]! * 587 + px[i + 2]! * 114) / 1000
    px[i] = grey
    histogram[grey | 0]!++
  }
  const { lo, span } = contrastLevels(histogram, width * height)
  for (let i = 0; i < px.length; i += 4) {
    const v = Math.min(255, Math.max(0, ((px[i]! - lo) * 255) / span))
    px[i] = px[i + 1] = px[i + 2] = v
  }
}

/** How far below the paper grey the stretch starts at least, so a sparse page keeps its ink. */
const MIN_SPAN = 64

/**
 * The darkest grey that may become black. In a whole photo the darkest 2 % are the table around the
 * page (a grey of 10 to 60); a page cut out along its corners has no table, so they are its shaded
 * paper and faint ink (90 to 140 on rough synthetic photos), and black from there on erased the
 * text in every shadow (#150). Capped here, a cut page is cleaned like the photo it came from.
 */
const MAX_BLACK = 64

/**
 * The grey range a photographed page is stretched to: its darkest 2 % become black (at most
 * MAX_BLACK), its brightest 2 % white. On a page with less than 2 % ink both ends fall on the paper,
 * and stretching that would turn the whole page black (#83), so the range always spans at least
 * MIN_SPAN below the paper.
 */
export function contrastLevels(histogram: Uint32Array, total: number): { lo: number, span: number } {
  const hi = percentile(histogram, total * 0.98)
  const lo = Math.max(0, Math.min(percentile(histogram, total * 0.02), hi - MIN_SPAN, MAX_BLACK))
  return { lo, span: Math.max(1, hi - lo) }
}

function percentile(histogram: Uint32Array, rank: number): number {
  let seen = 0
  for (let v = 0; v < 256; v++) {
    seen += histogram[v]!
    if (seen >= rank) return v
  }
  return 255
}

export async function toBlob(canvas: AnyCanvas, type: string, quality: number): Promise<Blob> {
  if ('convertToBlob' in canvas) return canvas.convertToBlob({ type, quality })
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('encode failed'))), type, quality))
}
