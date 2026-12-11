/**
 * Several line readers (rec.worker.ts, fundus#246), started by the OCR worker: each line goes to the
 * first reader that is free. On a phone ONNX Runtime's own threads wait for the slowest core at
 * every step, so two threads were the most that paid (threads.ts); readers of their own each go at
 * their core's pace, and a page's lines spread over all of them.
 */
import type { PaddleModels } from './paddle'
import type { RecReply, RecRequest } from './rec.worker'

export interface RecPool {
  recognize: PaddleModels['recognize']
  /** How many lines can be read at once. */
  size: number
}

interface Task {
  input: Float32Array
  width: number
  resolve: (out: { probs: Float32Array, steps: number, classes: number }) => void
  reject: (error: Error) => void
}

/** `size` readers of the recognition model at `model`, with ONNX Runtime from `mjs` and `wasm`. */
export function recPool(size: number, load: { model: string, mjs: string, wasm: string }): RecPool {
  const tasks: Task[] = []
  const readers = Array.from({ length: size }, () => {
    const worker = new Worker(new URL('./rec.worker.ts', import.meta.url), { type: 'module' })
    worker.postMessage({ type: 'load', ...load } satisfies RecRequest)
    return { worker, busy: null as Task | null, dead: false }
  })
  let next = 0
  const pump = () => {
    for (const reader of readers) {
      if (reader.busy || reader.dead || !tasks.length) continue
      const task = tasks.shift()!
      reader.busy = task
      const id = next++
      const done = (event: MessageEvent<RecReply>) => {
        if (event.data.id !== id) return
        reader.worker.removeEventListener('message', done)
        reader.busy = null
        const reply = event.data
        if ('error' in reply && reply.fatal) {
          // It could not load the model (memory): it goes, freeing what it holds, and the line
          // goes to another reader, or fails when none is left (the OCR worker reads it then).
          kill(reader, new Error(reply.error), task)
          return
        }
        if ('error' in reply) task.reject(new Error(reply.error))
        else task.resolve({ probs: reply.probs, steps: reply.steps, classes: reply.classes })
        pump()
      }
      reader.worker.addEventListener('message', done)
      // Copied, not handed over: a line its reader fails on is read again by the OCR worker itself.
      reader.worker.postMessage({ type: 'run', id, input: task.input, width: task.width } satisfies RecRequest)
    }
  }
  type Reader = (typeof readers)[number]
  /**
   * A reader that cannot start (no module workers in workers, no WebAssembly, no memory) reads no
   * more; its line goes to another. When none is left, every line waiting fails, and the OCR worker
   * reads them itself.
   */
  const kill = (reader: Reader, error: Error, task: Task | null) => {
    reader.dead = true
    reader.worker.terminate()
    reader.busy = null
    if (task) tasks.unshift(task)
    if (readers.every((r) => r.dead)) for (const waiting of tasks.splice(0)) waiting.reject(error)
    else pump()
  }
  for (const reader of readers) {
    reader.worker.addEventListener('error', (event) => kill(reader, new Error(event.message || 'a line reader failed'), reader.busy))
  }
  return {
    size,
    recognize: (input, width) => new Promise((resolve, reject) => {
      if (readers.every((r) => r.dead)) return reject(new Error('no line reader runs'))
      tasks.push({ input, width, resolve, reject })
      pump()
    }),
  }
}
