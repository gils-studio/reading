/**
 * What pdf.js' legacy build calls without polyfilling it. Since pdfjs-dist 5 the legacy build
 * expects `Promise.withResolvers` (Chrome 119), but our build target reaches back to Chrome 111
 * (Vite's default) and the Android app runs in whatever WebView the phone has: on a WebView 116
 * (phone-1, Android 11) every PDF import failed with "Promise.withResolvers is not a function"
 * (fundus#251). Imported before pdf.js, in the page (pdf.ts) and in its worker (pdf-legacy.worker.ts),
 * which is a global scope of its own.
 */

/** `Promise.withResolvers` as the spec has it: the promise is made by `this`, so subclasses work. */
function withResolvers<T>(this: PromiseConstructor) {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new this<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/** Installs what is missing on `scope`; returns the names it installed. */
export function installPdfPolyfills(scope: { Promise: PromiseConstructor } = globalThis): string[] {
  const installed: string[] = []
  if (typeof (scope.Promise as { withResolvers?: unknown }).withResolvers !== 'function') {
    Object.defineProperty(scope.Promise, 'withResolvers', { value: withResolvers, writable: true, configurable: true })
    installed.push('Promise.withResolvers')
  }
  return installed
}

installPdfPolyfills()
