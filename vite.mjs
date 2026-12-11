// Vite settings an app needs for @gils-studio/reading: add `readingVite()` to its Vite plugins (Nuxt:
// `vite: { plugins: [readingVite()] }`).
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

const require = createRequire(import.meta.url)

/** @returns {import('vite').Plugin} */
export function readingVite() {
  return {
    name: 'gils-reading',
    config: () => ({
      resolve: {
        // The OCR and outline workers set ONNX Runtime's wasmPaths to the copy in /vendor/embed/ort
        // (scripts/assets.mjs). Its default "bundle" build also points at its wasm with
        // `new URL(…, import.meta.url)`, so Vite emitted a second, never fetched 14 MB copy (fundus#253).
        // The extern-wasm build loads both files from wasmPaths only.
        alias: { 'onnxruntime-web/wasm': join(dirname(require.resolve('onnxruntime-web')), 'ort.wasm.min.mjs') },
      },
      optimizeDeps: {
        // Pre-bundling would move the package's workers (`new URL('./x.worker.ts', import.meta.url)`)
        // away from their files; its CommonJS dependency still needs it.
        exclude: ['@gils-studio/reading', 'pdfjs-dist'],
        include: ['@gils-studio/reading > tesseract.js'],
      },
      worker: { format: 'es' },
    }),
  }
}
