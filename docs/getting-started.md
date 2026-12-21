---
title: Getting started
description: "Install @gils-studio/reading in a Vite app, serve its models from your own origin and read your first page, in about ten minutes."
lead: "From an empty Vite app to the text of a photo, in four steps. About ten minutes, most of it the first model download."
---

You need a web app built by a bundler. The package ships TypeScript source, and its workers are compiled by your bundler. It is made for [Vite](https://vite.dev) 7 or newer (Nuxt and SvelteKit use Vite too); other bundlers have not been tried.

## 1. Install

```sh
echo "allow-git=root" >> .npmrc
npm install github:gils-studio/reading
```

Until the package is on npm it installs from its GitHub repository. npm 12 and newer install nothing from a git repository unless the project allows it, and the line in `.npmrc` allows it for the packages your own `package.json` names, so later installs work too. Older npm versions install from git without it.

It brings ONNX Runtime Web, pdf.js and tesseract.js with it. Nothing else is needed at run time.

## 2. Serve the models from your origin

The code loads its models and WebAssembly from fixed paths under `/vendor` of your site, never from a CDN. Write them into your public folder after every install:

```js
// scripts/reading-assets.mjs
import { installReadingAssets } from '@gils-studio/reading/assets'

await installReadingAssets('public')
```

```json
{
  "scripts": {
    "postinstall": "node scripts/reading-assets.mjs"
  }
}
```

and keep the output out of git:

```gitignore
public/vendor/
```

The first run downloads the models from their pinned addresses, checks each against its sha256 and keeps it in `node_modules/.cache/gils-reading`, so later installs copy from there. What lands in `public/vendor`:

| Path | What | Size |
| --- | --- | ---: |
| `/vendor/paddle` | detection and recognition models, character list, `manifest.json` | about 13 MB |
| `/vendor/outline` | the page outline model | about 5 MB |
| `/vendor/embed/ort` | ONNX Runtime's threaded WebAssembly | about 14 MB |
| `/vendor/tesseract` | tesseract.js and its German and English data (the fallback) | about 16 MB |

The options of `installReadingAssets(publicDir, options)`:

| Option | Default | What it does |
| --- | --- | --- |
| `set` | `'paddle'` | Which reader to install. `'print'` adds the readers for old print and handwriting ([Models](../models/)). |
| `tesseract` | `true` | `false` leaves the tesseract.js fallback out (16 MB less). Then call `useOcrEngine('paddle')` from `@gils-studio/reading` in the app, before the first page ([engine settings](../customizing/#engine-settings)). |
| `offline` | `false` | Never download; a model missing from the cache leaves that engine off in this build. For builds without network. |
| `root` | `'.'` | The folder whose `node_modules/.cache` keeps the downloads. |

> The paths are absolute: the files must be served at `/vendor/…` of your origin, even when the app itself lives under a sub-path.

## 3. Add the Vite plugin

```ts
// vite.config.ts
import { defineConfig } from 'vite'
import { readingVite } from '@gils-studio/reading/vite'

export default defineConfig({
  plugins: [readingVite()],
})
```

In Nuxt: `vite: { plugins: [readingVite()] }` in `nuxt.config.ts`.

The plugin keeps Vite from pre-bundling the package (which would move its workers away from their files), builds workers as ES modules, and makes ONNX Runtime load its WebAssembly from `/vendor/embed/ort` only, so your build carries no second 14 MB copy of it.

## 4. Read a page

```html
<input type="file" accept="image/*" capture="environment" id="photo">
<pre id="text"></pre>
<script type="module" src="/src/main.ts"></script>
```

```ts
// src/main.ts
import { recognize, warmReading } from '@gils-studio/reading'

const input = document.querySelector<HTMLInputElement>('#photo')!
const out = document.querySelector<HTMLPreElement>('#text')!

warmReading() // the models load now, not when the first page arrives

input.addEventListener('change', async () => {
  const photo = input.files?.[0]
  if (!photo) return
  out.textContent = 'Reading…'
  const page = await recognize(photo, (share) => {
    out.textContent = `Reading… ${Math.round(share * 100)} %`
  })
  out.textContent = page.text
})
```

Run `npm run dev`, open the page and pick a photo of a printed page. The first page waits for the models (about 30 MB over your dev server); later pages take a few seconds on a laptop.

What `recognize` gives back:

```ts
page.text                 // the text, its columns kept apart
page.headings             // the large lines, top first
page.cells                // [{ text, box: { x, y, w, h }, size, confidence, lowest, row }]
page.legibility.sure      // share of letters read in sure words, 0..1 (null: too little text)
page.legibility.unsure    // boxes of the text read unsure, to show a person where to look
page.turn                 // the page lay turned: quarter turns clockwise it was read at
```

Boxes are shares of the page (0..1), so they fit the image at any size. Pages are read one after another; call `recognize` as often as you like, and pass a third argument `wanted: () => boolean` to drop a page nobody waits for any more (it then rejects with `UnwantedReading`).

## Find and straighten the page

A photo of paper usually shows the table around it. The outline model finds the sheet's corners; cut it out before reading and the text reads better:

```ts
import { framedCorners, outlinePhoto, readingImage, recognize, scaleQuad, straightenPage } from '@gils-studio/reading'

const { outline, width, height } = await outlinePhoto(photo)
// The outline is in shares of the photo; cutting needs pixels.
const corners = outline.sure && outline.corners ? scaleQuad(framedCorners(outline.corners), width, height) : null

const forReading = await readingImage({ photo, corners, clean: true }) // cut out, grey, contrast stretched
const page = await recognize(forReading)
const shown = corners ? await straightenPage(photo, corners) : photo // a JPEG of the flat page, to show
```

`outline.sure` says the corners are good enough to cut without asking; when it is false, show the photo with `outline.corners` (or the whole frame) and let the person drag them. `findOutline(video)` does the same on a live `<video>` element, fast enough to draw the outline while the camera runs. The [API](../api/#page-outline) has the rest: glare, a page cut off by the frame, sharpness.

## Make it work offline

Everything the package loads sits under `/vendor/`. A service worker that keeps those files makes reading work without a network after the first use. Two rules:

- Fetch `/vendor/paddle/manifest.json` network first. Model files carry their revision in their address (`rec.onnx?gils-print-1.0.0`), so a new model is a new address, but only a fresh manifest asks for it.
- Keep the rest of `/vendor/` cache first, and do not precache it on install unless every visitor reads: it is about 30 to 50 MB.

With [vite-plugin-pwa](https://vite-pwa-org.netlify.app), for example:

```ts
VitePWA({
  workbox: {
    globIgnores: ['vendor/**'],
    runtimeCaching: [
      { urlPattern: ({ url }) => url.pathname.startsWith('/vendor/') && url.pathname.endsWith('manifest.json'), handler: 'NetworkFirst' },
      { urlPattern: ({ url }) => url.pathname.startsWith('/vendor/'), handler: 'CacheFirst', options: { cacheName: 'reading' } },
    ],
  },
})
```

## Faster on more cores

With the headers

```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

the page is cross-origin isolated and ONNX Runtime runs each model on several threads (two on phones, up to four on desktops). Without them everything works on one thread per worker. Isolation also blocks images and scripts from other origins that do not allow it (`Cross-Origin-Resource-Policy`), so check your other embeds before you turn it on.

## When something does not work

| You see | Why, and what to do |
| --- | --- |
| `the neural OCR models are not part of this build` in the console, and reading falls back to tesseract | `/vendor/paddle/manifest.json` says `complete: false`: the install ran with `offline: true` or a download failed. Run the assets script again with network. |
| 404s for `/vendor/…` | The assets script did not run, or wrote into another folder than the one Vite serves (`public` by default), or the app is served under a sub-path. |
| The build carries a 14 MB `.wasm` of its own | `readingVite()` is missing from the Vite config. |
| Workers fail to load in dev after an update | Vite pre-bundled the package: add `readingVite()`, then delete `node_modules/.vite`. |
| Every page reads as one thread, slowly | The page is not cross-origin isolated (`self.crossOriginIsolated` is false). See above. |
| A page reads badly | Cut it out first (above), make sure the photo is sharp (`measureSharpness`) and without glare. For old print or handwriting, install the `print` set and give it [hints](../customizing/). |

Next: [a whole recipe scanner](../recipe-app/), built from these pieces.
