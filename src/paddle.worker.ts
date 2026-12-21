/// <reference lib="webworker" />
/**
 * PaddleOCR's models in their own thread (fundus#115), so reading a page never blocks the screen.
 * ONNX Runtime, models and character list come from our origin (public/vendor/paddle,
 * public/vendor/embed/ort); the service worker keeps them for offline use. The steps around the
 * models are in paddle.ts; the page's lines go back as tesseract-shaped OcrLine[].
 */
import * as ort from 'onnxruntime-web/wasm'
import type { OcrLine } from './ocr-lines'
import { DETECTION_SIDE, inClassesOf, lineImage, PAGE_SKEW, readBoxedLines, type DetectionSettings, type Orienting, type OrientationCheck, type PaddleModels, type Stages } from './paddle'
import { suspectLine } from './reread'
import { lettersOf, type LetterCounts, type Letters } from './letters'
import { wordsOf, type Words } from './words'
import { isMobileDevice, lineReaders, wasmThreads } from './threads'
import { recPool, type RecPool } from './rec-pool'

/**
 * Crops of the suspect lines for a second reader on the device (reread.ts): `box` the upright box
 * around the line on the page (Gemini Nano), `line` the line straightened as recognition saw it
 * (tesseract, fundus#133).
 */
export type CropKind = 'box' | 'line'

export type Request =
  | { type: 'read', id: number, image: Blob, crops?: CropKind }
  /**
   * For the corpus bench: the detection page size, the skew limit, ONNX Runtime's threads, another
   * model folder under /vendor (fundus#133; all must be sent before the first read), how pages are
   * turned upright (fundus#165).
   */
  /** Loads the models now, before the first page (the scan screen opened, fundus#246). */
  | { type: 'warm' }
  /** Known words for the hand reader (words.ts, brodelbuch#349), lower case with their counts. */
  | { type: 'words', counts: Array<[string, number]> }
  /** How letters follow each other, for the hand reader (letters.ts, brodelbuch#425). */
  | { type: 'letters', counts: LetterCounts }
  | { type: 'tune', side?: number, skew?: number, threads?: number, readers?: number, models?: string, detection?: DetectionSettings, orienting?: Orienting }

export type Reply =
  | { type: 'progress', id: number, share: number }
  /** width, height: the size of the image the lines' boxes are in; turn: quarter turns clockwise it was read at (fundus#165). */
  | { type: 'lines', id: number, lines: OcrLine[], crops: Array<[number, Blob]>, width: number, height: number, turn: number, check?: OrientationCheck, stages: Stages, hand?: OcrLine[] }
  | { type: 'error', id: number, message: string }

const scope = self as unknown as DedicatedWorkerGlobalScope
const post = (reply: Reply) => scope.postMessage(reply)

let models: Promise<PaddleModels> | null = null
let side = DETECTION_SIDE
let skew = PAGE_SKEW
let folder = 'paddle'
let detection: DetectionSettings | undefined
let threads: number | undefined
let readers: number | undefined
let orienting: Orienting = 'lines'
let words: Words | undefined
let letters: Letters | undefined

async function load(): Promise<PaddleModels> {
  const origin = scope.location.origin
  const base = `${origin}/vendor/${folder}`
  const manifest = await (await fetch(`${base}/manifest.json`)).json() as { complete: boolean, det?: string, rec?: string, reread?: string, orient?: string, hand?: string, handDict?: string, detection?: DetectionSettings, fractions?: boolean }
  if (!manifest.complete) throw new Error('the neural OCR models are not part of this build')
  // Each file carries its model's revision: an app's service worker keeps /vendor/ files once fetched,
  // so a build with another model must ask for other addresses, or phones keep reading with the old one.
  const file = (name: string, revision?: string) => `${base}/${name}${revision ? `?${revision}` : ''}`
  const wasm = { mjs: `${origin}/vendor/embed/ort/ort-wasm-simd-threaded.mjs`, wasm: `${origin}/vendor/embed/ort/ort-wasm-simd-threaded.wasm` }
  ort.env.wasm.wasmPaths = wasm
  const mobile = isMobileDevice(navigator)
  ort.env.wasm.numThreads = threads ?? wasmThreads({ isolated: scope.crossOriginIsolated, cores: navigator.hardwareConcurrency, mobile })
  const options: ort.InferenceSession.SessionOptions = { executionProviders: ['wasm'], graphOptimizationLevel: 'all' }
  // The lines go to readers of their own (fundus#246) where there are cores for them.
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory
  const size = readers ?? lineReaders({ cores: navigator.hardwareConcurrency, mobile, memory })
  const pool = size > 0 ? recPool(size, { model: file('rec.onnx', manifest.rec), ...wasm }) : null
  const [det, rec, reread, orient, dict] = await Promise.all([
    ort.InferenceSession.create(file('det.onnx', manifest.det), options),
    pool ? null : ort.InferenceSession.create(file('rec.onnx', manifest.rec), options),
    manifest.reread ? ort.InferenceSession.create(file('reread.onnx', manifest.reread), options) : null,
    manifest.orient ? ort.InferenceSession.create(file('orient.onnx', manifest.orient), options) : null,
    fetch(file('dict.json', manifest.rec)).then((r) => r.json() as Promise<Array<string | null>>),
  ])
  const recognizer = (session: ort.InferenceSession): PaddleModels['recognize'] => async (input, width) => {
    const out = (await session.run({ [session.inputNames[0]!]: new ort.Tensor('float32', input, [1, 3, 48, width]) }))[session.outputNames[0]!]!
    return { probs: out.data as Float32Array, steps: out.dims[1]!, classes: out.dims[2]! }
  }
  // A line the readers fail on (one ran out of memory, a browser without workers in workers) is read
  // here by the same model, so it reads the same, never by tesseract instead.
  let own: Promise<PaddleModels['recognize']> | null = null
  const pooled = (p: RecPool): PaddleModels['recognize'] => (input, width) => p.recognize(input, width).catch(async (error: unknown) => {
    console.warn('a line reader failed, reading the line here', error)
    own ??= ort.InferenceSession.create(file('rec.onnx', manifest.rec), options).then(recognizer)
    return (await own)(input, width)
  })
  // The hand reader (hand.onnx, its revision in the manifest) loads with the first page read unsure.
  let hand: Promise<PaddleModels['recognize']> | null = null
  const handRevision = manifest.hand
  return {
    dict,
    ...(handRevision
      ? {
          hand: () => (hand ??= ort.InferenceSession.create(file('hand.onnx', handRevision), options).then(recognizer).then(async (read) => {
            // A hand reader with its own character list (hand-dict.json) is read in the first reader's classes.
            if (!manifest.handDict) return read
            const own = await (await fetch(file('hand-dict.json', manifest.handDict))).json() as Array<string | null>
            return inClassesOf(read, own, dict)
          }).catch((error: unknown) => {
            hand = null
            throw error
          })),
        }
      : {}),
    ...(detection ?? manifest.detection ? { detection: detection ?? manifest.detection } : {}),
    ...(manifest.fractions ? { fractions: true } : {}),
    async detect(input, width, height) {
      const out = await det.run({ [det.inputNames[0]!]: new ort.Tensor('float32', input, [1, 3, height, width]) })
      return out[det.outputNames[0]!]!.data as Float32Array
    },
    ...(pool ? { recognize: pooled(pool), parallel: pool.size } : { recognize: recognizer(rec!) }),
    ...(reread ? { reread: recognizer(reread) } : {}),
    ...(orient
      ? {
          async orient(input: Float32Array) {
            const out = await orient.run({ [orient.inputNames[0]!]: new ort.Tensor('float32', input, [1, 3, 224, 224]) })
            return out[orient.outputNames[0]!]!.data as Float32Array
          },
        }
      : {}),
  }
}

/** Room around a line's box in its crop, in line heights. */
const CROP_MARGIN = 0.25
/** Height of a straightened line crop: tesseract reads best with letters about 30 px high. */
const LINE_CROP_HEIGHT = 64

function loaded(): Promise<PaddleModels> {
  models ??= load().catch((error) => {
    models = null
    throw error
  })
  return models
}

async function read(id: number, image: Blob, wantCrops: CropKind | undefined): Promise<{ lines: OcrLine[], crops: Array<[number, Blob]>, width: number, height: number, turn: number, check?: OrientationCheck, stages: Stages, hand?: OcrLine[] }> {
  const started = performance.now()
  const [ready, bitmap] = await Promise.all([loaded(), createImageBitmap(image)])
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  ctx.drawImage(bitmap, 0, 0)
  bitmap.close()
  const original = ctx.getImageData(0, 0, canvas.width, canvas.height)
  const decoded = performance.now() - started
  const { page, lines: boxed, turn, check, stages, hand } = await readBoxedLines(original, { ...ready, ...(words ? { words } : {}), ...(letters ? { letters } : {}) }, side, (share) => post({ type: 'progress', id, share }), skew, orienting)
  const lines = boxed.map((l) => l.line)
  const crops: Array<[number, Blob]> = []
  if (wantCrops === 'line') {
    for (const [index, { line, box }] of boxed.entries()) {
      if (!suspectLine(line)) continue
      const straight = lineImage(page, box, LINE_CROP_HEIGHT)
      const crop = new OffscreenCanvas(straight.width, straight.height)
      crop.getContext('2d')!.putImageData(new ImageData(straight.data, straight.width, straight.height), 0, 0)
      crops.push([index, await crop.convertToBlob({ type: 'image/png' })])
    }
  } else if (wantCrops === 'box') {
    // The lines' boxes are on the page as read: turned upright, if it lay turned.
    const source = page === original ? canvas : new OffscreenCanvas(page.width, page.height)
    if (source !== canvas) source.getContext('2d')!.putImageData(new ImageData(page.data, page.width, page.height), 0, 0)
    for (const [index, line] of lines.entries()) {
      if (!suspectLine(line)) continue
      const { x0, y0, x1, y1 } = line.bbox
      const margin = CROP_MARGIN * (y1 - y0)
      const left = Math.max(0, Math.floor(x0 - margin))
      const top = Math.max(0, Math.floor(y0 - margin))
      const width = Math.min(source.width, Math.ceil(x1 + margin)) - left
      const height = Math.min(source.height, Math.ceil(y1 + margin)) - top
      if (width < 2 || height < 2) continue
      const crop = new OffscreenCanvas(width, height)
      crop.getContext('2d')!.drawImage(source, left, top, width, height, 0, 0, width, height)
      crops.push([index, await crop.convertToBlob({ type: 'image/png' })])
    }
  }
  return { lines, crops, width: page.width, height: page.height, turn, ...(check ? { check } : {}), stages: { ...stages, decode: decoded }, ...(hand ? { hand: hand.map((l) => l.line) } : {}) }
}

scope.addEventListener('message', async (event: MessageEvent<Request>) => {
  const request = event.data
  if (request.type === 'tune') {
    if (request.side) side = request.side
    if (request.skew !== undefined) skew = request.skew
    if (request.models) folder = request.models
    if (request.detection) detection = request.detection
    if (request.threads) threads = request.threads
    if (request.readers !== undefined) readers = request.readers
    if (request.orienting) orienting = request.orienting
    return
  }
  if (request.type === 'words') {
    words = wordsOf(new Map(request.counts))
    return
  }
  if (request.type === 'letters') {
    letters = lettersOf(request.counts)
    return
  }
  if (request.type === 'warm') {
    // A failure is met again by the first page, which falls back as before.
    loaded().catch(() => undefined)
    return
  }
  try {
    post({ type: 'lines', id: request.id, ...await read(request.id, request.image, request.crops) })
  } catch (error) {
    post({ type: 'error', id: request.id, message: error instanceof Error ? error.message : String(error) })
  }
})
