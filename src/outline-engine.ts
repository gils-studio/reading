/**
 * The main thread's side of the outline worker (outline.worker.ts, fundus#5): one worker for the
 * app, started on first use. The source is squeezed to its place in the model's input here (the
 * whole input, or inside a margin: OUTLINE_MARGIN; createImageBitmap does it off the main thread in
 * most browsers), and handed over without a copy.
 */
import { FULL_FRAME, lookTwice, OUTLINE_SIDE, type InputFrame, type Outline } from './outline'
import type { Reply, Request } from './outline.worker'

let worker: Worker | null = null
let next = 0
const waiting = new Map<number, { resolve: (outline: Outline) => void, reject: (error: Error) => void }>()

function start(): Worker {
  if (worker) return worker
  worker = new Worker(new URL('./outline.worker.ts', import.meta.url), { type: 'module' })
  worker.addEventListener('message', (event: MessageEvent<Reply>) => {
    const reply = event.data
    const call = waiting.get(reply.id)
    if (!call) return
    waiting.delete(reply.id)
    if ('outline' in reply) call.resolve(reply.outline)
    else call.reject(new Error(reply.error))
  })
  worker.addEventListener('error', (event) => {
    for (const call of waiting.values()) call.reject(new Error(event.message || 'the outline worker failed'))
    waiting.clear()
    worker?.terminate()
    worker = null
  })
  return worker
}

/** Live video only: the last sure look needed the margin, so the next frame tries it first. */
let marginFirst = false

/**
 * The page's outline in an image, a video frame or a photo, in shares of its upright width and
 * height: the model's two looks (lookTwice: plain, then inside a margin when unsure).
 * Rejects when the model cannot run here (no WebAssembly, a build without the model); callers then
 * go on without an outline.
 */
export async function findOutline(source: HTMLVideoElement | ImageBitmap): Promise<Outline> {
  const live = !(source instanceof ImageBitmap)
  const [width, height] = live ? [source.videoWidth, source.videoHeight] : [source.width, source.height]
  const { outline, frame } = await lookTwice(width, height, (frame) => look(source, frame), live && marginFirst)
  if (live && outline.sure) marginFirst = frame !== FULL_FRAME
  return outline
}

/** One look of the model at the source, placed at `frame` in its input. */
async function look(source: HTMLVideoElement | ImageBitmap, frame: InputFrame): Promise<Outline> {
  const image = await createImageBitmap(source, {
    resizeWidth: Math.max(1, Math.round(frame.width * OUTLINE_SIDE)),
    resizeHeight: Math.max(1, Math.round(frame.height * OUTLINE_SIDE)),
    resizeQuality: 'medium',
    imageOrientation: 'from-image',
  })
  const id = next++
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject })
    start().postMessage({ id, image, frame } satisfies Request, [image])
  })
}

/** A photo's outline and its upright size in pixels: what a shot needs to be cut along its page. */
export async function outlinePhoto(photo: Blob): Promise<{ outline: Outline, width: number, height: number }> {
  const bitmap = await createImageBitmap(photo, { imageOrientation: 'from-image' })
  const { width, height } = bitmap
  try {
    return { outline: await findOutline(bitmap), width, height }
  } finally {
    bitmap.close()
  }
}
