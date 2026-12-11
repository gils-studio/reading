# @gils-studio/reading

Read paper in the browser, on the device. A photo, a camera frame or a PDF goes in; a straightened page and its text come out, with the text's layout (columns, rows, headings, how sure each word is). Nothing leaves the device: every model and every file is served from your own origin, so reading works offline once loaded.

It reads print and handwriting in Latin script (English, German and the other languages Latin script covers), and it was built for the paper people keep at home: letters, invoices, payslips, recipe cards and old cookbooks.

- **Page outline:** a small corner model finds the sheet in a photo or a live camera frame; `straightenPage` cuts it out upright. `measureSharpness` and `GLARE_ABOVE` tell whether a shot is worth keeping.
- **Text:** PaddleOCR's PP-OCRv5 mobile models (detection, Latin recognition) run in Web Workers with ONNX Runtime Web, with a pool of line readers. A page the reader is unsure of can be read again, line by line, by a handwriting reader, optionally with a letter model and known words from your app. tesseract.js reads where the neural models cannot run.
- **Layout:** `text` keeps the page's columns; `cells` gives every run of text with its box, letter size, row and confidence, for apps that read structure from the layout (an ingredient column, a large title, a total at the bottom).
- **Files:** PDFs through pdf.js (the text layer where there is one, else the pages are read), XRechnung and ZUGFeRD invoice XML, and a file's kind by its bytes.

Used in production by Gils Studio's [Brodelbuch](https://brodelbuch.com) (recipe scan) and fundus (a paper archive).

## Install

```sh
npm install @gils-studio/reading
```

The package ships TypeScript source and is compiled by your bundler; it is made for [Vite](https://vite.dev) (7 or newer).

### 1. Serve the models from your origin

The code loads its models and wasm from fixed paths under `/vendor` of your site. Write them into your public folder once after install, and keep the output out of git:

```js
// scripts/reading-assets.mjs, run from "postinstall"
import { installReadingAssets } from '@gils-studio/reading/assets'
await installReadingAssets('public')
```

| Path | What | Size |
| --- | --- | --- |
| `/vendor/paddle` | detection and recognition models, character list | about 13 MB |
| `/vendor/outline` | the page outline model | about 5 MB |
| `/vendor/embed/ort` | ONNX Runtime's threaded wasm | about 14 MB |
| `/vendor/tesseract` | tesseract.js and German and English data (fallback) | about 16 MB |

Models are downloaded once per machine from their pinned sources, checked against their sha256 and cached in `node_modules/.cache/gils-reading`. Options: `{ tesseract: false }` leaves the fallback out (then call `useOcrEngine('paddle')`); `{ set: 'print' }` picks the reader for old print with the handwriting pass (see [MODELS.md](MODELS.md)); `{ offline: true }` never downloads, for builds without network.

A service worker should keep `/vendor/` for offline use. Fetch `/vendor/paddle/manifest.json` network first: model file addresses carry their revision, so a new model version is a new address.

### 2. Add the Vite plugin

```ts
// vite.config.ts
import { readingVite } from '@gils-studio/reading/vite'
export default defineConfig({ plugins: [readingVite()] })
```

It loads ONNX Runtime's wasm from `/vendor/embed/ort` only and keeps Vite from pre-bundling the workers.

### 3. Optional: cross-origin isolation

With the headers `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`, ONNX Runtime uses several threads. Without them everything still works, on one thread per worker.

## Read a page

```ts
import { recognize, warmReading } from '@gils-studio/reading'

warmReading() // when the scan screen opens: the models load while the person aims the camera

const reading = await recognize(photoBlob, (share) => progress.value = share)
reading.text                 // the text, columns kept
reading.headings             // the large lines, top first
reading.cells                // [{ text, box: { x, y, w, h }, size, confidence, lowest, row }], boxes as shares of the page
reading.legibility.sure      // share of letters read in sure words, 0..1 (null: too little text)
reading.legibility.unsure    // regions read unsure, to show the person where
```

Pages are read one after another in workers; `recognize` never blocks the main thread. Pass a third argument `wanted: () => boolean` to drop a reading nobody waits for any more (it rejects with `UnwantedReading`).

### Find and straighten the sheet

```ts
import { findOutline, outlinePhoto, straightenPage, measureSharpness } from '@gils-studio/reading'

const { outline } = await outlinePhoto(photoBlob)     // { corners, score, sure }; corners null when no sheet was found
if (outline.corners) {
  const page = await straightenPage(photoBlob, outline.corners)
  const reading = await recognize(page)
}
```

`findOutline(video)` does the same on a live `<video>` element or an `ImageBitmap`, fast enough to draw the outline while the camera runs.

### Handwriting

With the `print` set, a page read less than 75 % sure is taken for handwriting and read again, every line, by the handwriting reader. Two hints from your app make it better:

```ts
import { countLetters, useKnownWords, useLetters } from '@gils-studio/reading'

useLetters(countLetters(textsOfYourApp))   // how letters follow each other in your texts: beam search with it
useKnownWords(new Map([['flour', 120], ['sugar', 95]]))   // unknown words are read against these
```

### PDFs and invoices

```ts
import { openPdf, invoiceXmlOf, sniffFile } from '@gils-studio/reading'

const kind = await sniffFile(file)        // 'pdf' | 'jpeg' | 'png' | 'webp' | 'heic' | 'xml' | 'unknown'
const pdf = await openPdf(file)           // pages with their text layer, or images to recognize()
const xml = await invoiceXmlOf(file)      // an XRechnung, or the ZUGFeRD XML inside a PDF; null if none
```

## Models

[MODELS.md](MODELS.md) lists every model, what it learned from, how well it reads and where it comes from. All weights are under Apache-2.0; the data sets they learned from are credited in [NOTICE](NOTICE).

## Train your own reader

The line reader can be fine-tuned for your own paper with the tools in Brodelbuch's `corpus/rec-model` (PyTorch, one consumer GPU): synthetic lines from fonts, real line crops from openly licensed handwriting sets, and line crops cut by this package's own detection, so training sees what the app feeds the reader. The result is an ONNX file with the same input and character list, which `installReadingAssets` can serve in place of ours.

## Develop

```sh
npm install
npm test          # the pure steps (layout, decoding, outline, words, letters, ...)
npm run typecheck
```

The engines themselves run only in a browser. This repository is published from Gils Studio's internal monorepo; issues and pull requests are welcome here and are carried over. Issue numbers in code comments (`fundus#115`, `brodelbuch#425`) point to our internal trackers.

## Licence

Apache-2.0, see [LICENSE](LICENSE) and [NOTICE](NOTICE). © Gils Studio (Gerrit Weiermann, Nils Stegemann).
