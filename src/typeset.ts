import { canvas2d, toBlob, THUMB_MAX, type AnyContext, type PreparedImage } from './image'

/**
 * Pages set from text on the device (fundus#162): a file without a picture, such as a bare
 * XRechnung `.xml`, becomes a page that looks like printed paper. Whoever lays it out places runs
 * of text and rules on a page in points (`Measure` tells widths); this draws them, sharp enough to
 * zoom into small print, in the app's own font (served from our origin, never a third party).
 */

/** A run of text; `y` is its baseline. Right-aligned runs end at `x`. */
export interface TypesetText {
  kind: 'text'
  x: number
  y: number
  text: string
  size: number
  bold?: boolean
  align?: 'left' | 'right'
  /** Muted ink for labels and small print. */
  muted?: boolean
}

/** A horizontal line. */
export interface TypesetRule {
  kind: 'rule'
  x: number
  y: number
  width: number
  weight?: number
}

/** A page in points (A4 is 595 x 842). */
export interface TypesetPage {
  width: number
  height: number
  items: Array<TypesetText | TypesetRule>
}

/** The width of a run in points. */
export type Measure = (text: string, size: number, bold?: boolean) => number

const FAMILY = '"Inter Variable", system-ui, sans-serif'
const font = (size: number, bold?: boolean) => `${bold ? 700 : 400} ${size}px ${FAMILY}`
/** Pixels per point: 2.5 makes an A4 page 1488 x 2105, like a scan at 180 dpi. */
const SCALE = 2.5
const INK = '#1d1a1f'
const MUTED = '#5f5866'

/** Loads the font before anything is measured or drawn, so widths and pixels agree. */
async function fontsReady(): Promise<void> {
  if (typeof document === 'undefined' || !document.fonts) return
  await Promise.all([document.fonts.load(font(12)), document.fonts.load(font(12, true))]).catch(() => undefined)
}

/** Measures runs in the font the pages are drawn with. */
export async function typesetMeasure(): Promise<Measure> {
  await fontsReady()
  const { ctx } = canvas2d(1, 1)
  // Measured at the size it is drawn: hinting makes small sizes wider or narrower than scaled.
  return (text, size, bold) => {
    ctx.font = font(size * SCALE, bold)
    return ctx.measureText(text).width / SCALE
  }
}

function paint(ctx: AnyContext, page: TypesetPage, scale: number) {
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, page.width * scale, page.height * scale)
  ctx.textBaseline = 'alphabetic'
  for (const item of page.items) {
    if (item.kind === 'rule') {
      ctx.fillStyle = INK
      ctx.fillRect(item.x * scale, item.y * scale, item.width * scale, Math.max(1, (item.weight ?? 0.6) * scale))
      continue
    }
    ctx.font = font(item.size * scale, item.bold)
    ctx.fillStyle = item.muted ? MUTED : INK
    ctx.textAlign = item.align ?? 'left'
    ctx.fillText(item.text, item.x * scale, item.y * scale)
  }
}

/** Draws a page as a stored page image with its thumbnail. */
export async function renderTypeset(page: TypesetPage): Promise<PreparedImage> {
  await fontsReady()
  const width = Math.round(page.width * SCALE)
  const height = Math.round(page.height * SCALE)
  const { canvas, ctx } = canvas2d(width, height)
  paint(ctx, page, SCALE)
  const image = await toBlob(canvas, 'image/webp', 0.85)
  const t = THUMB_MAX / Math.max(page.width, page.height)
  const small = canvas2d(Math.round(page.width * t), Math.round(page.height * t))
  small.ctx.imageSmoothingQuality = 'high'
  small.ctx.drawImage(canvas, 0, 0, small.canvas.width, small.canvas.height)
  const thumb = await toBlob(small.canvas, 'image/webp', 0.7)
  return { image, thumb, width, height }
}
