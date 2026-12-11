/// <reference lib="webworker" />
/**
 * The page-outline model in its own thread (fundus#5), so the live outline never stalls the camera
 * preview. ONNX Runtime and the model come from our origin (public/vendor/outline,
 * public/vendor/embed/ort); the steps around the model are in outline.ts.
 */
import * as ort from 'onnxruntime-web/wasm'
import { MARGIN_GREY, OUTLINE_SIDE, outlineFrom, outlineInput, type InputFrame, type Outline } from './outline'
import model from './outline-model.json'

/** `image` is the photo at its size in the input; `frame` places it there, the margin around it grey. */
export type Request = { id: number, image: ImageBitmap, frame: InputFrame }
export type Reply = { id: number, outline: Outline } | { id: number, error: string }

const scope = self as unknown as DedicatedWorkerGlobalScope

let session: Promise<ort.InferenceSession> | null = null

async function load(): Promise<ort.InferenceSession> {
  const origin = scope.location.origin
  // The model's name in the query: the service worker keeps /vendor/ files, and a new model must not
  // be read through an old manifest.
  const manifest = await (await fetch(`${origin}/vendor/outline/manifest.json?${model.file}`)).json() as { complete: boolean }
  if (!manifest.complete) throw new Error('the page outline model is not part of this build')
  ort.env.wasm.wasmPaths = { mjs: `${origin}/vendor/embed/ort/ort-wasm-simd-threaded.mjs`, wasm: `${origin}/vendor/embed/ort/ort-wasm-simd-threaded.wasm` }
  // Two threads at most: the OCR worker may be reading at the same time.
  ort.env.wasm.numThreads = scope.crossOriginIsolated ? Math.min(2, navigator.hardwareConcurrency || 1) : 1
  return ort.InferenceSession.create(`${origin}/vendor/outline/${model.file}`, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' })
}

const canvas = new OffscreenCanvas(OUTLINE_SIDE, OUTLINE_SIDE)
const ctx = canvas.getContext('2d', { willReadFrequently: true })!

async function find(image: ImageBitmap, frame: InputFrame): Promise<Outline> {
  session ??= load().catch((error) => {
    session = null
    throw error
  })
  const s = await session
  ctx.fillStyle = `rgb(${MARGIN_GREY}, ${MARGIN_GREY}, ${MARGIN_GREY})`
  ctx.fillRect(0, 0, OUTLINE_SIDE, OUTLINE_SIDE)
  ctx.drawImage(image, frame.x * OUTLINE_SIDE, frame.y * OUTLINE_SIDE, frame.width * OUTLINE_SIDE, frame.height * OUTLINE_SIDE)
  image.close()
  const rgba = ctx.getImageData(0, 0, OUTLINE_SIDE, OUTLINE_SIDE).data
  const out = await s.run({ [s.inputNames[0]!]: new ort.Tensor('float32', outlineInput(rgba), [1, 3, OUTLINE_SIDE, OUTLINE_SIDE]) })
  const heat = out[s.outputNames[0]!]!
  return outlineFrom(heat.data as Float32Array, heat.dims[2]!, rgba, OUTLINE_SIDE, frame)
}

scope.addEventListener('message', (event: MessageEvent<Request>) => {
  const { id, image, frame } = event.data
  find(image, frame).then(
    (outline) => scope.postMessage({ id, outline } satisfies Reply),
    (error: unknown) => scope.postMessage({ id, error: error instanceof Error ? error.message : String(error) } satisfies Reply),
  )
})
