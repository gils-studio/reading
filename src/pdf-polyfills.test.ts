import { describe, expect, test } from 'vitest'
import { installPdfPolyfills } from './pdf-polyfills'

/** A Promise constructor of its own, without withResolvers, as in Chrome before 119. */
function oldPromise() {
  class OldPromise<T> extends Promise<T> {}
  Object.defineProperty(OldPromise, 'withResolvers', { value: undefined, configurable: true, writable: true })
  return OldPromise as unknown as PromiseConstructor
}

describe('pdf polyfills', () => {
  /**
   * Regression 2026-12-03: pdf.js' legacy build calls Promise.withResolvers, which WebView 116 lacks,
   * so every PDF import failed on phone-1 (fundus#251; the engine itself: tests/e2e/oldest-engine.spec.ts).
   */
  test('[regression] gives an engine without it Promise.withResolvers', async () => {
    const scope = { Promise: oldPromise() }
    expect(installPdfPolyfills(scope)).toEqual(['Promise.withResolvers'])
    const { promise, resolve } = (scope.Promise as unknown as { withResolvers: <T>() => PromiseWithResolvers<T> }).withResolvers<number>()
    expect(promise).toBeInstanceOf(scope.Promise)
    resolve(7)
    expect(await promise).toBe(7)
    const rejected = (scope.Promise as unknown as { withResolvers: <T>() => PromiseWithResolvers<T> }).withResolvers<number>()
    rejected.reject(new Error('no'))
    await expect(rejected.promise).rejects.toThrow('no')
  })

  test('[pinned] leaves a native one alone', () => {
    const native = Promise.withResolvers
    expect(installPdfPolyfills({ Promise })).toEqual([])
    expect(Promise.withResolvers).toBe(native)
  })
})
