/// <reference lib="webworker" />
/**
 * One reader of text lines (fundus#246): the recognition model on one thread. The OCR worker
 * (paddle.worker.ts) starts several and hands each a line as soon as it is free, so a phone's slow
 * cores read fewer lines instead of holding the fast ones up, as ONNX Runtime's own threads do
 * (threads.ts). A line reads the same on one thread as on several: the
 * corpus bench's texts are byte for byte the same at 1, 2, 4 and 8 threads.
 */
import * as ort from 'onnxruntime-web/wasm'

export type RecRequest =
  /** Where the model and ONNX Runtime are; sent once, before the first line. */
  | { type: 'load', model: string, mjs: string, wasm: string }
  /** One line's input, 1×3×48×width. */
  | { type: 'run', id: number, input: Float32Array, width: number }

export type RecReply =
  | { id: number, probs: Float32Array, steps: number, classes: number }
  /** fatal: the model could not be loaded here (out of memory): this reader reads nothing. */
  | { id: number, error: string, fatal?: true }

const scope = self as unknown as DedicatedWorkerGlobalScope
let session: Promise<ort.InferenceSession> | null = null

scope.addEventListener('message', async (event: MessageEvent<RecRequest>) => {
  const request = event.data
  if (request.type === 'load') {
    ort.env.wasm.wasmPaths = { mjs: request.mjs, wasm: request.wasm }
    ort.env.wasm.numThreads = 1
    session = ort.InferenceSession.create(request.model, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' })
    // A failure is told with the first line.
    session.catch(() => undefined)
    return
  }
  let s: ort.InferenceSession
  try {
    if (!session) throw new Error('the line reader was not loaded')
    s = await session
  } catch (error) {
    scope.postMessage({ id: request.id, error: error instanceof Error ? error.message : String(error), fatal: true } satisfies RecReply)
    return
  }
  try {
    const out = (await s.run({ [s.inputNames[0]!]: new ort.Tensor('float32', request.input, [1, 3, 48, request.width]) }))[s.outputNames[0]!]!
    // A copy of its own, handed over without another.
    const probs = (out.data as Float32Array).slice()
    scope.postMessage({ id: request.id, probs, steps: out.dims[1]!, classes: out.dims[2]! } satisfies RecReply, [probs.buffer])
  } catch (error) {
    scope.postMessage({ id: request.id, error: error instanceof Error ? error.message : String(error) } satisfies RecReply)
  }
})
