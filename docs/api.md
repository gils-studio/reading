---
title: API
description: "Every export of @gils-studio/reading: reading pages, page outline and straightening, page images, hints, engine settings, PDFs and e-invoices, assets and the Vite plugin."
lead: "Everything the package exports, by what you do with it. Images go in as Blobs; boxes and corners come out as shares of the image (0 to 1) unless a function says pixels."
---

Entry points:

- `@gils-studio/reading`: everything in the browser.
- `@gils-studio/reading/assets`: Node; writes the models into your public folder.
- `@gils-studio/reading/vite`: the Vite plugin.
- `@gils-studio/reading/threads`: the thread and reader counts, without loading anything else.
- `@gils-studio/reading/outline-model.json`: which page outline model is pinned.
- `@gils-studio/reading/internal/*`: the pure steps (`letters`, `words`, `paddle`, `layout`, …), for tools and tests; no stability promise.

Everything on this page comes from `@gils-studio/reading` itself, apart from the last two sections, which name their own entry point:

```ts
import { recognize, useOcrEngine, outlinePhoto } from '@gils-studio/reading'
```

## Reading a page

### `recognize(image, onProgress?, wanted?)`

```ts
recognize(image: Blob, onProgress?: (share: number) => void, wanted?: () => boolean): Promise<PageReading>
```

Reads one page image. Calls are queued and read one after another, so progress (0..1) always belongs to one page. `wanted` is asked when the page's turn comes; when it returns false the page is skipped and the promise rejects with `UnwantedReading`.

```ts
interface PageReading {
  text: string                 // the text, its columns kept apart
  headings: string[]           // the page's large lines, top first
  cells: TextCell[]            // the text as runs with their place, size and sureness
  legibility: PageLegibility   // how well it could be read
  turn?: number                // quarter turns clockwise the page was read at (it lay turned)
}

interface TextCell {
  text: string
  box: { x: number, y: number, w: number, h: number } // shares of the image as read, turned by `turn`
  size: number        // letter height as a share of the image's height
  confidence: number  // mean confidence of its words, by letters, 0..100
  lowest: number      // confidence of its least sure word
  row: number         // cells of one row stand side by side, counted from the top
}

interface PageLegibility {
  sure: number | null  // share of letters and digits in sure words (confidence 80 or more); null: too little text
  unsure: Array<{ x: number, y: number, w: number, h: number }> // runs of unsure words, least sure first
  sharpness: number | null // edge sharpness of the image (see measureSharpness)
}
```

`PageReading` also carries `check` and `stages` (how the orientation was told, milliseconds per step) for benchmarks.

### `warmReading()`

Loads the models in their worker now, so the first page does not wait for them. Call it when your scan screen opens.

### `UnwantedReading`

The error `recognize` rejects with when `wanted()` said no.

### `pageFromLines(lines, width, height)` and `textCells(lines, width, height)`

Turn lines another reader found (an `OcrLine[]`: words with their text, confidence and pixel box per line) into a `PageReading`, or into cells only; `width` and `height` are the size of the image read. For apps that read with a native OCR on some platforms and want the same layout.

### `tidy(text)`

Collapses stray spaces and empty lines in OCR text, keeping paragraphs.

## Page outline

### `outlinePhoto(photo)`

```ts
outlinePhoto(photo: Blob): Promise<{ outline: Outline, width: number, height: number }>
```

Finds the sheet of paper in a photo. `width` and `height` are the photo's upright size in pixels, for `scaleQuad`. Rejects where the model cannot run (no WebAssembly, a build without it): go on without an outline then.

### `findOutline(source)`

```ts
findOutline(source: HTMLVideoElement | ImageBitmap): Promise<Outline>
```

The same on a live `<video>` frame or a bitmap, fast enough to draw the outline while the camera runs. When the model is unsure of the frame as it is, it looks once more with a grey margin around it, which finds pages that fill the frame or run out of it.

```ts
interface Outline {
  corners: Quad | null // top left, top right, bottom right, bottom left, as shares; null: no page found
  score: number        // mean corner certainty, 0..1
  sure: boolean        // good enough to cut without asking
  glare: number        // share of the page that is blown out white
  cutOff: boolean      // the page runs out of the frame
}
```

### Helpers

| Export | What |
| --- | --- |
| `GLARE_ABOVE` | `0.015`: glare above this share of the page is worth a warning |
| `framedCorners(corners)` | for paper that fills the photo: a corner the model put on the photo's edge (a headline running out of the frame) is replaced by the photo's own corner |
| `touchesEdge(corners, margin?)` | whether a corner touches the frame's edge |
| `outlineShift(a, b)` | the largest corner move between two outlines, as a share of the frame: for "hold still" |

## Straightening and page images

### `straightenPage(photo, corners)`

```ts
straightenPage(photo: Blob, corners: Quad): Promise<Blob>
```

The page cut out along `corners` **in pixels** of the upright photo and flattened, as a JPEG. Runs in a worker. From an `Outline`: `scaleQuad(outline.corners, width, height)`.

### `readingImage(request)`

```ts
readingImage({ photo: Blob, corners: Quad | null, clean: boolean }): Promise<Blob>
```

The page as the reader should see it: cut along `corners` (pixels; `null` keeps the whole photo), at most 2200 px on its long side, and for `clean: true` made grey with its brightness stretched from the 2nd to the 98th percentile, a calm photocopy. Use `clean` for camera shots, not for screenshots or scans. It never depends on the look a page is shown in.

### `renderScan(request)`, `makePage(request)`, `keepPhoto(photo)`

For apps that store pages:

```ts
type Look = 'document' | 'color' | 'photo'
renderScan({ photo, corners, look, max? }): Promise<PreparedImage>   // the page in a look: shadows and tint taken out (document, color) or as photographed
keepPhoto(photo): Promise<KeptPhoto>                                // the photo upright, at most PHOTO_MAX (3200) px, JPEG, with its scale
makePage({ photo, corners, look, clean }): Promise<MadePage>        // all three at once: kept photo, page in its look, page for reading

interface PreparedImage { image: Blob, thumb: Blob, width: number, height: number } // WebP page and 360 px thumbnail
```

### `rotatePage(image, quarters?)`, `rotatePhoto(photo, quarters?)`

Turn a page (with a new thumbnail) or a kept photo by quarter turns clockwise; one by default. Turn a page by `reading.turn` to show it the way it was read.

### `measureSharpness(image)`, `sharpnessOf(grey, width, height)`, `BLURRY_BELOW`

```ts
measureSharpness(image: Blob): Promise<{ score: number | null, blurry: boolean }>
```

Edge strength against contrast; `blurry` below `BLURRY_BELOW` (0.3). `score` is null when the image has too little contrast to judge. `sharpnessOf` does it on a grey buffer, for workers and tests.

## Hints and engine

| Export | What |
| --- | --- |
| `useOcrEngine(engine, options?)` | who reads (`'auto'`, `'paddle'`, `'tesseract'`) and engine settings: [Customizing](../customizing/#engine-settings) |
| `useKnownWords(counts)` | known words for the hand reader: [Customizing](../customizing/#known-words) |
| `useLetters(counts)` | a letter model for the hand reader: [Customizing](../customizing/#letter-model) |
| `countLetters(lines, options?)` | counts a letter model from text lines; the result (`LetterCounts`) is JSON |
| `useOcrModels(path)` | another folder of tesseract language data, before the first page |
| `wasmThreads(device)`, `lineReaders(device)`, `isMobileDevice(navigator)` | the thread and reader counts the engine picks for a device |

## Files

### `sniffFile(file)`, `fileKind(head)`

```ts
type FileKind = 'pdf' | 'jpeg' | 'png' | 'webp' | 'heic' | 'xml' | 'unknown'
sniffFile(file: Blob): Promise<FileKind>  // by the file's first bytes, not its name or type
fileKind(head: Uint8Array): FileKind
```

### `openPdf(file)`

```ts
openPdf(file: Blob): Promise<{
  count: number
  page(index: number): Promise<PdfPage>      // index from 0
  invoiceXml(): Promise<string | null>       // the e-invoice a ZUGFeRD or Factur-X PDF carries
  close(): Promise<void>
}>

interface PdfPage extends PreparedImage {
  text: string | null // the text layer; null when the page has none (a scan): recognize(page.image)
}
```

pdf.js runs in its own worker. Browsers without iterator helpers (Chrome before 122, Safari before 18.4) get its legacy build with polyfills.

### `invoiceXmlOf(file)`

The text of an XML file that holds an e-invoice (an XRechnung or other UBL or CII invoice or credit note, up to 8 MB); `null` for any other file. For the XML inside a ZUGFeRD or Factur-X PDF use `openPdf(file)` and its `invoiceXml()`.

### `renderTypeset(page)`, `typesetMeasure()`

Set text on a page of your own, for files that have no picture (an XRechnung shown as paper): runs of text and rules in points (A4 is 595 × 842), drawn at 2.5 pixels per point in Inter Variable where the app serves it, else the system font. `typesetMeasure()` gives a function that tells the width of a run, to lay it out.

## Geometry

`Point` is `[x, y]`, `Quad` four points in page order (top left, top right, bottom right, bottom left).

| Export | What |
| --- | --- |
| `scaleQuad(quad, sx, sy?)` | corners scaled, e.g. from shares to pixels |
| `orderCorners(points)` | any four points in page order |
| `pageSize(quad)` | the flat page's size: the longer of each pair of opposite edges |
| `fullQuad(width, height)` | the whole image as an outline |
| `clampQuad(quad, width, height)` | corners pulled into the image |
| `rotateQuad(quad, height)` | corners after the photo turned a quarter clockwise |
| `isConvex(quad)`, `area(points)`, `iou(a, b)` | whether an outline is a plausible page, its area, the overlap of two |

## `@gils-studio/reading/assets` (Node)

| Export | What |
| --- | --- |
| `installReadingAssets(publicDir, options?)` | writes everything under `<publicDir>/vendor`: [Getting started](../getting-started/#2-serve-the-models-from-your-origin) |
| `installPaddle(set, out, options?)` | one PaddleOCR set into a folder; `reread: 'medium6'`, `orient: true` add models: [Customizing](../customizing/#other-paddleocr-models) |
| `installOutline(out, options?)`, `installOrt(out)`, `installTesseract(out)` | the other parts on their own |
| `PADDLE_SETS`, `APP_SET`, `PADDLE_REREAD` | the known sets, the default set's name, the known second readers |

## `@gils-studio/reading/vite`

`readingVite()`: the Vite plugin. It excludes the package and pdf.js from dependency pre-bundling, builds workers as ES modules, and loads ONNX Runtime's WebAssembly from `/vendor/embed/ort` only.
