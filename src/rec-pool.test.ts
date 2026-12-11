import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RecReply, RecRequest } from './rec.worker'
import { recPool } from './rec-pool'

/** The line reader pool (fundus#246): every line read once, by a reader that can, in the order asked. */

/** A stand-in for rec.worker.ts: `broken` readers cannot load the model, as with too little memory. */
function fakeWorkers(broken: number) {
  let made = 0
  const terminated: number[] = []
  class FakeWorker extends EventTarget {
    n = made++
    postMessage(request: RecRequest) {
      if (request.type === 'load') return
      const reply: RecReply = this.n < broken
        ? { id: request.id, error: 'failed to allocate', fatal: true }
        : { id: request.id, probs: new Float32Array([request.width, this.n]), steps: 1, classes: 2 }
      setTimeout(() => this.dispatchEvent(new MessageEvent('message', { data: reply })), 1)
    }

    terminate() {
      terminated.push(this.n)
    }
  }
  vi.stubGlobal('Worker', FakeWorker)
  return { terminated }
}

afterEach(() => vi.unstubAllGlobals())

const load = { model: 'rec.onnx', mjs: 'ort.mjs', wasm: 'ort.wasm' }

describe('recPool', () => {
  it('reads every line, each answer with its own line', async () => {
    fakeWorkers(0)
    const pool = recPool(3, load)
    const out = await Promise.all([10, 20, 30, 40, 50].map((w) => pool.recognize(new Float32Array(1), w)))
    expect(out.map((o) => o.probs[0])).toEqual([10, 20, 30, 40, 50])
  })

  it('lets a reader that cannot load go and gives its line to another', async () => {
    const { terminated } = fakeWorkers(2)
    const pool = recPool(3, load)
    const out = await Promise.all([10, 20, 30].map((w) => pool.recognize(new Float32Array(1), w)))
    expect(out.map((o) => o.probs[0])).toEqual([10, 20, 30])
    expect(out.every((o) => o.probs[1] === 2)).toBe(true)
    expect(terminated.sort()).toEqual([0, 1])
  })

  it('fails the lines when no reader can load, so the OCR worker reads them', async () => {
    fakeWorkers(2)
    const pool = recPool(2, load)
    await expect(pool.recognize(new Float32Array(1), 10)).rejects.toThrow('failed to allocate')
    await expect(pool.recognize(new Float32Array(1), 10)).rejects.toThrow('no line reader runs')
  })
})
