/**
 * The main thread's side of the PaddleOCR worker (paddle.worker.ts, fundus#115): one worker for the
 * app, created on first use; pages are read one after another by the caller (ocr.ts).
 */
import type { LetterCounts } from './letters'
import type { OcrLine } from './ocr-lines'
import type { DetectionSettings, OrientationCheck, Orienting, Stages } from './paddle'
import type { CropKind, Reply, Request } from './paddle.worker'

let worker: Worker | null = null
let next = 0
/** turn: quarter turns clockwise the image was read at, upright (fundus#165). */
/** hand: the page read again by the hand reader (paddle.ts HAND_BELOW). */
export interface PaddleRead { lines: OcrLine[], crops: Map<number, Blob>, width: number, height: number, turn: number, check?: OrientationCheck, stages?: Stages, hand?: OcrLine[] }
const waiting = new Map<number, { resolve: (read: PaddleRead) => void, reject: (error: Error) => void, progress?: (share: number) => void }>()

function start(): Worker {
  if (worker) return worker
  worker = new Worker(new URL('./paddle.worker.ts', import.meta.url), { type: 'module' })
  worker.addEventListener('message', (event: MessageEvent<Reply>) => {
    const reply = event.data
    const call = waiting.get(reply.id)
    if (!call) return
    if (reply.type === 'progress') return call.progress?.(reply.share)
    waiting.delete(reply.id)
    if (reply.type === 'lines') call.resolve({ lines: reply.lines, crops: new Map(reply.crops), width: reply.width, height: reply.height, turn: reply.turn, ...(reply.check ? { check: reply.check } : {}), stages: reply.stages, ...(reply.hand ? { hand: reply.hand } : {}) })
    else call.reject(new Error(reply.message))
  })
  // A worker that cannot start (no module workers, no WebAssembly) fails every waiting page; the
  // next page starts a new one, and ocr.ts falls back to tesseract.
  worker.addEventListener('error', (event) => {
    for (const call of waiting.values()) call.reject(new Error(event.message || 'the OCR worker failed'))
    waiting.clear()
    worker?.terminate()
    worker = null
  })
  return worker
}

const send = (request: Request) => start().postMessage(request)

/** The lines on an image, read with the neural models in their worker; with crops, the images of suspect lines by index. */
export function readWithPaddle(image: Blob, onProgress?: (share: number) => void, crops?: CropKind): Promise<PaddleRead> {
  const id = next++
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject, progress: onProgress })
    send({ type: 'read', id, image, crops })
  })
}

/** How letters follow each other, for the hand reader (letters.ts): from now on, for every page it reads. */
export function lettersForPaddle(counts: LetterCounts) {
  send({ type: 'letters', counts })
}

/** Known words for the hand reader (words.ts): from now on, for every page it reads. */
export function wordsForPaddle(counts: ReadonlyMap<string, number>) {
  send({ type: 'words', counts: [...counts] })
}

/** Loads the models in their worker now, so the first page does not wait for them (fundus#246). */
export function warmPaddle() {
  send({ type: 'warm' })
}

/**
 * For the corpus bench: the detection page size, how far a line may turn before it counts as
 * another paper's (0: keep all), ONNX Runtime's threads (before the first page only), another
 * model folder under /vendor and other detection thresholds (fundus#133), how pages are turned upright (fundus#165).
 */
export function tunePaddle(options: { side?: number, skew?: number, threads?: number, readers?: number, models?: string, detection?: DetectionSettings, orienting?: Orienting }) {
  send({ type: 'tune', ...options })
}
