import { PAGE_MAX, THUMB_MAX, canvas2d, cleanForReading, draw, toBlob, type PreparedImage } from './image'
import { applyLook, type Look } from './look'
import { pageSize, scaleQuad, type Quad } from './quad'
import { warp } from './straighten'

/**
 * A page from its photo (fundus#175): cut along its corners, straightened, scaled to the stored size
 * and shown in a look. Canvas work only (OffscreenCanvas where there is one), so it runs in the scan
 * worker; scan-engine.ts calls it there.
 */

/** Long side of a kept photo: enough to cut a page of PAGE_MAX out of it again later. */
export const PHOTO_MAX = 3200

/** The photo kept with a page: upright, at most PHOTO_MAX, as JPEG (photos compress best so). */
export interface KeptPhoto {
  photo: Blob
  width: number
  height: number
  /** Kept size over the size taken: corners found on the taken photo are multiplied by it. */
  scale: number
}

export async function keepPhotoHere(source: Blob): Promise<KeptPhoto> {
  const bitmap = await createImageBitmap(source, { imageOrientation: 'from-image' })
  try {
    const kept = draw(bitmap, PHOTO_MAX)
    return { photo: await toBlob(kept.canvas, 'image/jpeg', 0.88), width: kept.width, height: kept.height, scale: kept.width / bitmap.width }
  } finally {
    bitmap.close()
  }
}

/** What a page is rendered from: its photo, the corners it is cut along (null: whole) and its look. */
export interface ScanRequest {
  photo: Blob
  corners: Quad | null
  look: Look
  /** Long side of the result; a preview asks for less than the stored page. */
  max?: number
}

/** Warps no bigger than this before scaling down; more pixels only cost time. */
const WARP_MAX = 3200

export async function renderScanHere({ photo, corners, look, max = PAGE_MAX }: ScanRequest): Promise<PreparedImage> {
  const page = await pageOf(photo, corners, max)
  const data = page.ctx.getImageData(0, 0, page.width, page.height)
  applyLook(data.data, page.width, page.height, look)
  page.ctx.putImageData(data, 0, 0)
  // The photo look stays a photo; the scan looks are flat tones that WebP keeps small and crisp.
  const image = await toBlob(page.canvas, 'image/webp', look === 'photo' ? 0.82 : 0.8)
  const small = draw(page.canvas, THUMB_MAX)
  const thumb = await toBlob(small.canvas, 'image/webp', 0.7)
  return { image, thumb, width: page.width, height: page.height }
}

/** What reading needs of a page from a photo: the photo, the corners it is cut along, and whether to clean it. */
export interface ReadingRequest extends Pick<ScanRequest, 'photo' | 'corners'> {
  /** Camera shots are cleaned for reading; picked images (screenshots, saved scans) are read as they are. */
  clean: boolean
}

/**
 * The page as reading sees it (fundus#185): cut like the stored page, at its size, and for a camera
 * shot cleaned for reading (cleanForReading), whatever look the page is shown in. Lives only for one
 * reading.
 */
export async function readingImageHere({ photo, corners, clean }: ReadingRequest): Promise<Blob> {
  const page = await pageOf(photo, corners, PAGE_MAX)
  if (clean) {
    const data = page.ctx.getImageData(0, 0, page.width, page.height)
    cleanForReading(data.data, page.width, page.height)
    page.ctx.putImageData(data, 0, 0)
  }
  return toBlob(page.canvas, 'image/webp', 0.82)
}

/** A new page from a photo as taken (fundus#246): the corners are pixels of the photo as taken. */
export interface PageRequest {
  photo: Blob
  corners: Quad | null
  look: Look
  /** Clean the page reading sees (readingImage): camera shots, not picked images. */
  clean: boolean
}

/** What a new page is made of: the photo kept with it, the page in its look, and the page as reading sees it. */
export interface MadePage {
  kept: KeptPhoto
  /** The kept photo's corners. */
  corners: Quad | null
  page: PreparedImage
  reading: Blob
}

/**
 * keepPhoto, renderScan and readingImage of a new page in one go (fundus#246): the kept photo is
 * decoded and cut along its corners once, where the three steps did it twice. The same pixels as
 * the three steps one by one, so the page reads the same.
 */
export async function makePageHere({ photo, corners, look, clean }: PageRequest): Promise<MadePage> {
  const kept = await keepPhotoHere(photo)
  const scaled = corners && scaleQuad(corners, kept.scale)
  const page = await pageOf(kept.photo, scaled, PAGE_MAX)
  const data = page.ctx.getImageData(0, 0, page.width, page.height)
  // Reading sees the cut page itself, cleaned for a camera shot; the look is painted on a copy.
  const read = canvas2d(page.width, page.height)
  const readData = new ImageData(new Uint8ClampedArray(data.data), page.width, page.height)
  if (clean) cleanForReading(readData.data, page.width, page.height)
  read.ctx.putImageData(readData, 0, 0)
  const reading = toBlob(read.canvas, 'image/webp', 0.82)
  applyLook(data.data, page.width, page.height, look)
  page.ctx.putImageData(data, 0, 0)
  const image = await toBlob(page.canvas, 'image/webp', look === 'photo' ? 0.82 : 0.8)
  const small = draw(page.canvas, THUMB_MAX)
  const thumb = await toBlob(small.canvas, 'image/webp', 0.7)
  return { kept, corners: scaled, page: { image, thumb, width: page.width, height: page.height }, reading: await reading }
}

/** The photo upright, cut along `corners` (null: whole) and scaled to `max`, on a canvas. */
async function pageOf(photo: Blob, corners: Quad | null, max: number) {
  const bitmap = await createImageBitmap(photo, { imageOrientation: 'from-image' })
  try {
    return corners ? draw(cut(bitmap, corners), max) : draw(bitmap, max)
  } finally {
    bitmap.close()
  }
}

/** The quad of the photo mapped onto a flat page, as a canvas. */
function cut(bitmap: ImageBitmap, corners: Quad) {
  const { width: sw, height: sh } = bitmap
  const input = canvas2d(sw, sh)
  input.ctx.drawImage(bitmap, 0, 0)
  const src = input.ctx.getImageData(0, 0, sw, sh).data
  const size = pageSize(corners)
  const scale = Math.min(1, WARP_MAX / Math.max(size.width, size.height))
  const width = Math.max(1, Math.round(size.width * scale))
  const height = Math.max(1, Math.round(size.height * scale))
  const output = canvas2d(width, height)
  const image = output.ctx.createImageData(width, height)
  warp(src, sw, sh, image.data, width, height, corners)
  output.ctx.putImageData(image, 0, 0)
  return output.canvas
}
