import { toBlob } from './image'
import { homography, pageSize, type Quad } from './quad'

/** Long side of a straightened page at most; prepareImage scales it to the stored size later. */
const MAX_SIDE = 3200

/**
 * Cuts the page out of a photo along its four corners and maps it onto a flat rectangle
 * (fundus#5): a perspective warp with bilinear sampling. Runs only after the person confirmed the
 * corners; the original photo stays, so it can be undone. Returns a JPEG of the flat page.
 */
export async function straightenPage(source: Blob, corners: Quad): Promise<Blob> {
  const bitmap = await createImageBitmap(source, { imageOrientation: 'from-image' })
  try {
    const { width: sw, height: sh } = bitmap
    const input = canvas2d(sw, sh)
    input.ctx.drawImage(bitmap, 0, 0)
    const src = input.ctx.getImageData(0, 0, sw, sh).data
    const size = pageSize(corners)
    const scale = Math.min(1, MAX_SIDE / Math.max(size.width, size.height))
    const width = Math.max(1, Math.round(size.width * scale))
    const height = Math.max(1, Math.round(size.height * scale))
    const output = canvas2d(width, height)
    const image = output.ctx.createImageData(width, height)
    warp(src, sw, sh, image.data, width, height, corners)
    output.ctx.putImageData(image, 0, 0)
    return await toBlob(output.canvas, 'image/jpeg', 0.92)
  } finally {
    bitmap.close()
  }
}

/** Fills `out` (width x height RGBA) with the quad of `src`, sampled bilinearly. */
export function warp(src: Uint8ClampedArray, sw: number, sh: number, out: Uint8ClampedArray, width: number, height: number, corners: Quad) {
  const h = homography([[0, 0], [width, 0], [width, height], [0, height]], corners)
  // applyHomography written out (fundus#246): the same products and sums in the same order, so the
  // same pixels, without two arrays per pixel; what depends only on the row is taken out of the loop.
  const [h0, h1, h2, h3, h4, h5, h6, h7, h8] = h as [number, number, number, number, number, number, number, number, number]
  const maxX = sw - 1.001
  const maxY = sh - 1.001
  for (let y = 0; y < height; y++) {
    const cy = y + 0.5
    const ry = h1 * cy
    const ryy = h4 * cy
    const ryw = h7 * cy
    for (let x = 0; x < width; x++) {
      const cx = x + 0.5
      const w = h6 * cx + ryw + h8
      const fx = (h0 * cx + ry + h2) / w
      const fy = (h3 * cx + ryy + h5) / w
      const px = Math.min(maxX, Math.max(0, fx - 0.5))
      const py = Math.min(maxY, Math.max(0, fy - 0.5))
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

type AnyCanvas = OffscreenCanvas | HTMLCanvasElement
type AnyContext = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D

function canvas2d(width: number, height: number): { canvas: AnyCanvas, ctx: AnyContext } {
  const canvas: AnyCanvas = typeof OffscreenCanvas === 'undefined'
    ? Object.assign(document.createElement('canvas'), { width, height })
    : new OffscreenCanvas(width, height)
  const ctx = canvas.getContext('2d', { willReadFrequently: true }) as AnyContext | null
  if (!ctx) throw new Error('2d canvas unavailable')
  return { canvas, ctx }
}
