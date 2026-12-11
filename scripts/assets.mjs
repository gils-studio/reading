// The files @gils-studio/reading loads at run time, written into the app's public folder so the app serves
// them from its own origin: no CDN sees a request, and they work offline once the service worker has
// them. The app calls installReadingAssets from its postinstall (or build) and git-ignores the
// output. Where the code fetches them (fixed paths under /vendor):
//
//   /vendor/tesseract   tesseract.js worker, core and German + English language data (ocr.ts)
//   /vendor/embed/ort   ONNX Runtime's wasm (paddle, rec and outline workers); the path fundus served
//                       it from, which its embedding model shares
//   /vendor/paddle      the app's PaddleOCR set (paddle-models.mjs)
//   /vendor/outline     the page outline model, pinned in src/outline-model.json
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { APP_SET, installPaddle } from './paddle-models.mjs'

const require = createRequire(import.meta.url)

/**
 * Writes every reading asset under `<publicDir>/vendor`. `offline`: a model file missing from the
 * cache is not downloaded; that engine stays off in this build (tesseract still reads). `root`: the
 * folder whose node_modules/.cache keeps downloaded models (the app's root). `tesseract: false`
 * leaves out the fallback reader (about 16 MB) for an app that reads with the neural models only;
 * it then calls `useOcrEngine('paddle')`, so a page the models cannot read fails instead of
 * fetching tesseract files that are not there. `set`: the PaddleOCR set (paddle-models.mjs), APP_SET
 * unless the app reads something the stock models read worse (`print`: old printed recipes).
 */
export async function installReadingAssets(publicDir, { offline = false, root = '.', tesseract = true, set = APP_SET } = {}) {
  const vendor = join(publicDir, 'vendor')
  if (tesseract) installTesseract(join(vendor, 'tesseract'))
  else rmSync(join(vendor, 'tesseract'), { recursive: true, force: true })
  installOrt(join(vendor, 'embed', 'ort'))
  await installPaddle(set, join(vendor, 'paddle'), { offline, root })
  await installOutline(join(vendor, 'outline'), { offline, root })
}

/** tesseract.js's worker, its cores and the German and English language data (the fallback reader). */
export function installTesseract(out) {
  rmSync(out, { recursive: true, force: true })
  mkdirSync(join(out, 'core'), { recursive: true })
  mkdirSync(join(out, 'lang'), { recursive: true })
  const tesseract = dirname(require.resolve('tesseract.js/package.json'))
  cpSync(join(tesseract, 'dist/worker.min.js'), join(out, 'worker.min.js'))
  const core = dirname(require.resolve('tesseract.js-core/package.json'))
  for (const name of ['tesseract-core-lstm', 'tesseract-core-simd-lstm', 'tesseract-core-relaxedsimd-lstm']) {
    cpSync(join(core, `${name}.wasm.js`), join(out, 'core', `${name}.wasm.js`))
  }
  for (const lang of ['deu', 'eng']) {
    const data = dirname(require.resolve(`@tesseract.js-data/${lang}/package.json`))
    cpSync(join(data, '4.0.0_best_int', `${lang}.traineddata.gz`), join(out, 'lang', `${lang}.traineddata.gz`))
  }
}

/** ONNX Runtime's threaded wasm build, the one onnxruntime-web/wasm loads (see vite.mjs). */
export function installOrt(out) {
  mkdirSync(out, { recursive: true })
  const dist = dirname(require.resolve('onnxruntime-web'))
  for (const name of ['ort-wasm-simd-threaded.wasm', 'ort-wasm-simd-threaded.mjs']) cpSync(join(dist, name), join(out, name))
}

/**
 * The page outline (fundus#5, fundus#147): a corner heatmap model in DocAligner's format, pinned by
 * sha256 in src/outline-model.json. It comes from a `url` (DocAligner's lcnet100, DocsaidLab,
 * Apache-2.0; cached like the others) or from a `package` in our registry, then a dependency of this
 * package. The file name carries the model's version: a service worker keeps /vendor/ files once cached.
 */
export async function installOutline(out, { offline = false, root = '.' } = {}) {
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  const model = JSON.parse(readFileSync(new URL('../src/outline-model.json', import.meta.url), 'utf8'))
  let complete = true
  const source = model.package
    ? join(dirname(require.resolve(`${model.package}/package.json`)), model.file)
    : join(root, 'node_modules/.cache/gils-reading/outline', model.sha256, model.file)
  if (model.package) {
    if (!existsSync(source)) throw new Error(`page outline model: ${source} missing`)
  } else if (!existsSync(source) || hash(readFileSync(source)) !== model.sha256) {
    if (offline) {
      console.warn('page outline model missing; scans keep the whole photo in this build')
      complete = false
    } else {
      const response = await fetch(model.url)
      if (!response.ok) throw new Error(`download of the page outline model failed: ${response.status}`)
      mkdirSync(dirname(source), { recursive: true })
      writeFileSync(source, Buffer.from(await response.arrayBuffer()))
    }
  }
  if (complete && hash(readFileSync(source)) !== model.sha256) throw new Error('page outline model: sha256 does not match the pinned one')
  if (complete) cpSync(source, join(out, model.file))
  writeFileSync(join(out, 'manifest.json'), JSON.stringify({ complete, model: model.sha256, file: model.file }))
  return complete
}

export { APP_SET, characterDict, installPaddle, ownCharacters, PADDLE_REREAD, PADDLE_SETS } from './paddle-models.mjs'

function hash(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}
