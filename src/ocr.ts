import type { Worker as OcrWorker } from 'tesseract.js'
import { imageForOcr, type OcrPage } from './image'
import { legibilityOf, type PageLegibility } from './legibility'
import type { LetterCounts } from './letters'
import { headingsOf, linesToText, textCells, type OcrLine, type TextCell } from './ocr-lines'
import type { DetectionSettings, OrientationCheck, Orienting, Stages } from './paddle'
import { rereadLines, type LineReader } from './reread'
import { measureSharpness } from './sharpness'

/**
 * A page read: its text, and how well it could be read (legibility.ts). `turn`: the page lay turned
 * and was read after this many quarter turns clockwise (fundus#165); legibility's spots are on the
 * page turned so, and the stored page should be turned the same.
 */
export interface PageReading {
  text: string
  legibility: PageLegibility
  /** The page's large lines, top first (headingsOf, fundus#225): what a person sees first on it. */
  headings: string[]
  /**
   * The text as cells with their place, size and sureness (textCells), for an app that reads the
   * layout; boxes are shares of the page as read, turned by `turn`.
   */
  cells: TextCell[]
  turn?: number
  /** How the way it lay was told, for the corpus bench. */
  check?: OrientationCheck
  /** Milliseconds per step of the neural reading, for the corpus bench. */
  stages?: Stages
}

/**
 * Text recognition on the device. PaddleOCR's neural models read first (paddle-engine.ts,
 * fundus#115: far better on phone photos), and where Chrome has Gemini Nano on the device it reads
 * unsure lines once more (reread.ts); tesseract.js (German + English) reads when they cannot
 * run here (no module worker or WebAssembly, models not loaded while offline). Engines, models and
 * language data are served from our own origin (installReadingAssets, scripts/assets.mjs) and cached by the service
 * worker, so no image or request ever reaches a third party, and OCR works offline once loaded.
 *
 * One worker per engine for the whole app, created on first use; pages are read one after another.
 */
let worker: Promise<{ engine: OcrWorker, PSM: typeof import('tesseract.js').PSM, mode: string | null }> | null = null
let langPath = '/vendor/tesseract/lang'

/**
 * Other language models, for the corpus bench to compare (fundus#77). Only before the first
 * recognize(); the app itself uses the served default.
 */
export function useOcrModels(path: string) {
  if (worker) throw new Error('OCR already started')
  langPath = path
}
let progress: ((share: number) => void) | null = null

/** Which engine reads: neural first with tesseract as fallback, or one of them only (the corpus bench compares). */
export type OcrEngine = 'auto' | 'tesseract' | 'paddle'
let engine: OcrEngine = 'auto'
/** Who reads unsure lines again: Gemini Nano where the browser has it (the app), or tesseract on the straightened line (bench, fundus#133). */
let rereader: 'nano' | 'tesseract' = 'nano'
export async function useOcrEngine(name: OcrEngine, options: { side?: number, skew?: number, threads?: number, readers?: number, models?: string, detection?: DetectionSettings, reread?: 'nano' | 'tesseract', orienting?: Orienting } = {}) {
  engine = name
  if (options.reread) rereader = options.reread
  const { side, skew, threads, readers, models, detection, orienting } = options
  if (name !== 'tesseract' && (side || skew !== undefined || threads || readers !== undefined || models || detection || orienting)) (await import('./paddle-engine')).tunePaddle({ side, skew, threads, readers, models, detection, orienting })
}

/**
 * Known words for handwriting (brodelbuch#349): a model set with a hand reader reads the unknown
 * words of a page read unsure against these (words.ts). Lower case or not, with how common each is.
 */
export async function useKnownWords(counts: ReadonlyMap<string, number>) {
  if (engine !== 'tesseract') (await import('./paddle-engine')).wordsForPaddle(counts)
}

/**
 * How letters follow each other in the app's texts (countLetters, brodelbuch#425): a model set with a
 * hand reader reads the lines of a page read unsure by beam search with these (letters.ts).
 */
export async function useLetters(counts: LetterCounts) {
  if (engine !== 'tesseract') (await import('./paddle-engine')).lettersForPaddle(counts)
}

/** The second reader of unsure lines and the crops it reads: Gemini Nano where the browser has it ready on the device (nano.ts). */
async function secondReader(): Promise<{ reader: LineReader, crops: 'box' | 'line' } | null> {
  if (rereader === 'tesseract') return { reader: tesseractLineReader, crops: 'line' }
  const nano = await (await import('./nano')).deviceReader()
  return nano && { reader: nano, crops: 'box' }
}

/** tesseract on one straightened line (fundus#133: a second reader that runs on every device). */
const tesseractLineReader: LineReader = {
  async read(crop) {
    const w = await ocr()
    await pageMode(w, w.PSM.SINGLE_LINE)
    const { data } = await w.engine.recognize(crop)
    return data.text.trim() || null
  },
}

async function pageMode(w: Awaited<ReturnType<typeof ocr>>, mode: string) {
  if (w.mode === mode) return
  await w.engine.setParameters({ tessedit_pageseg_mode: mode as never })
  w.mode = mode
}

function ocr() {
  worker ??= (async () => {
    const { createWorker, PSM } = await import('tesseract.js')
    const engine = await createWorker(['deu', 'eng'], 1, {
      workerPath: '/vendor/tesseract/worker.min.js',
      corePath: '/vendor/tesseract/core',
      langPath,
      gzip: true,
      cacheMethod: 'none', // the service worker caches the files; no second copy in IndexedDB
      logger: (m) => {
        if (m.status === 'recognizing text') progress?.(m.progress)
      },
    })
    return { engine, PSM, mode: null }
  })().catch((error) => {
    worker = null
    throw error
  })
  return worker
}

/**
 * A page another reader found the lines of (the native spike's readers, fundus#134), made into text
 * and legibility as recognize() makes them; `width` and `height` are the size of the image read.
 */
export function pageFromLines(lines: readonly OcrLine[], width: number, height: number): PageReading {
  return { text: linesToText(lines), legibility: legibilityOf(lines, width, height), headings: headingsOf(lines), cells: textCells(lines, width, height) }
}

let queue: Promise<unknown> = Promise.resolve()

/**
 * Gets the reader ready before the first page (the scan screen opened, fundus#246): the neural
 * models load while the person shoots instead of when the first page is read.
 */
export function warmReading() {
  if (engine === 'tesseract') return
  void import('./paddle-engine').then(({ warmPaddle }) => warmPaddle(), () => undefined)
}

/** A reading no longer wanted when its turn comes (`recognize`'s `wanted`). */
export class UnwantedReading extends Error {
  constructor() {
    super('the page is no longer wanted')
    this.name = 'UnwantedReading'
  }
}

/**
 * Reads the text of one page image, and how well. Calls are queued, so progress always belongs to one
 * page. `wanted` is asked when its turn comes: a page read ahead and thrown away since is skipped
 * (fails with UnwantedReading).
 */
export function recognize(image: Blob, onProgress?: (share: number) => void, wanted?: () => boolean): Promise<PageReading> {
  const run = queue.then(async () => {
    if (wanted && !wanted()) throw new UnwantedReading()
    const sharpness = measureSharpness(image).then((s) => s.score, () => null)
    if (engine === 'tesseract') return readWithTesseract(image, sharpness, onProgress)
    try {
      const [{ readWithPaddle }, second] = await Promise.all([import('./paddle-engine'), secondReader()])
      const { lines, crops, width, height, turn, check, stages, hand } = await readWithPaddle(image, onProgress, second?.crops)
      // Legibility from the first reading: a second reader only re-spells, it does not make a spot
      // sure. The hand reader's reading of a page read unsure is what it says; the page stays as unsure.
      const legibility = legibilityOf(lines, width, height, await sharpness)
      const read = hand ?? (second && crops.size ? await rereadLines(lines, crops, second.reader) : lines)
      const by = { hand: !!hand }
      return { text: linesToText(read, by), legibility, headings: headingsOf(read, by), cells: textCells(read, width, height, by), ...(turn ? { turn } : {}), ...(check ? { check } : {}), ...(stages ? { stages } : {}) }
    } catch (error) {
      if (engine === 'paddle') throw error
      console.warn('neural OCR unavailable, reading with tesseract', error)
      return readWithTesseract(image, sharpness, onProgress)
    }
  })
  queue = run.catch(() => undefined)
  return run
}

async function readWithTesseract(image: Blob, sharpness: Promise<number | null>, onProgress?: (share: number) => void): Promise<PageReading> {
  const [w, page] = await Promise.all([ocr(), imageForOcr(image)])
  // A form is pieces of text, not blocks: read in blocks, tesseract dropped or garbled whole
  // form fields (fundus#94). The rows are rebuilt from where the pieces stand (mergeRows).
  // Everything else reads better as one block, tesseract.js's default.
  await pageMode(w, page.form ? w.PSM.SPARSE_TEXT : w.PSM.SINGLE_BLOCK)
  progress = onProgress ?? null
  try {
    const { data } = await w.engine.recognize(page.image as Parameters<OcrWorker['recognize']>[0], {}, { text: true, blocks: true })
    const lines: OcrLine[] = (data.blocks ?? []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines))
    const { width, height } = await sizeOf(page.image)
    // tesseract's plain text when it gave no lines.
    return { text: lines.length ? linesToText(lines) : tidy(data.text), legibility: legibilityOf(lines, width, height, await sharpness), headings: headingsOf(lines), cells: textCells(lines, width, height) }
  } finally {
    progress = null
  }
}

/** The size of the image tesseract read (the page itself, or its copy with the form rules painted out). */
async function sizeOf(image: OcrPage['image']): Promise<{ width: number, height: number }> {
  if (!(image instanceof Blob)) return { width: image.width, height: image.height }
  const bitmap = await createImageBitmap(image)
  const size = { width: bitmap.width, height: bitmap.height }
  bitmap.close()
  return size
}

/** OCR leaves stray whitespace and empty lines; keep paragraphs, drop the noise. */
export function tidy(text: string): string {
  return text
    .replace(/[ \t]+/g, ' ')
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
