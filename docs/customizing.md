---
title: Customizing
description: "Adapt @gils-studio/reading to your papers: model sets, known words and letter models for handwriting, engine settings, and your own fine-tuned recognizer."
lead: "The readers are general: they read any print and handwriting in Latin script. Your app makes them better at its own papers, from a word list up to a model of its own."
---

From least to most work:

| You want | Use |
| --- | --- |
| old print, fractions, handwriting | the `print` set |
| handwriting that reads more like your texts | known words and a letter model |
| domain fixes (units, product codes, names) | your own rules after reading |
| other speed, threads, detection settings | `useOcrEngine` options |
| other PaddleOCR models | `installPaddle` into another folder |
| a reader trained on your own pages | a model folder of your own |

## Model sets

`installReadingAssets(publicDir, { set })` installs one set into `/vendor/paddle`:

| Set | Detection | Recognition | Pages read unsure | Good for |
| --- | --- | --- | --- | --- |
| `paddle` (default) | PP-OCRv5 mobile | PP-OCRv5 Latin mobile, 836 characters | – | modern print: letters, invoices, forms |
| `print` | PP-OCRv5 mobile | Gils print reader | read again by the Gils hand reader | old print, recipe cards, handwriting |
| `paddle6` | PP-OCRv6 small | PP-OCRv6 small | – | comparison; reads print a little better, about a third slower, 8 MB more |

With the `print` set, a page whose share of surely read letters is below 0.75 is read again, every line, by the hand reader. `reading.legibility` still tells how sure the first reader was, so a hard page stays marked as hard. Its lines are also read with stacked fractions (a numerator over a bar over a denominator, as old cookbooks print them) cut at the bar and read by their halves. [Models](../models/) says what each reader learned from and how well it reads.

## Hints for handwriting

Both hints change how the hand reader decodes its letter probabilities. They apply to the hand reader's pass only (with the `print` set, on pages read less than 75 % sure); the first reader and printed pages are not touched. Each call replaces the previous hint and holds for every page read after it. `useKnownWords`, `useLetters` and `countLetters` come from `@gils-studio/reading`; [A recipe app](../recipe-app/) builds both hints from a word list.

### Known words

```ts
useKnownWords(counts: ReadonlyMap<string, number>): Promise<void>
```

Words in any case, with how common each is (only the log10 of the count matters). A word the hand reader spelled unknown is scored again in every known spelling within two edits of it, by the reader's own probabilities over the time steps it was read from (CTC). The known word wins when

```
log P(known word) + alpha · log10(count)  >  log P(reader's spelling) − beta
```

with alpha 1 and beta 4, tuned on validation lines of GNHK and a German set. On writers the reader never saw it took about a tenth of the wrong letters away and read a third more lines exactly. It never puts in a word the strokes do not back: a word too far from every known one stays as read.

### Letter model

```ts
countLetters(lines: Iterable<string>, options?: { order?: number, least?: number }): LetterCounts
useLetters(counts: LetterCounts): Promise<void>
```

A character n-gram model with Witten-Bell smoothing. `countLetters` counts, for each context of up to `order − 1` letters (default 5, so four letters of context), which letters follow; letters seen fewer than `least` times (default 8) after a context are dropped, so the model stays small and rare ones fall back to shorter contexts. Letters are counted in lower case and every digit as `0`, so amounts of any number share their statistics.

With a model, the hand reader decodes each line by a CTC prefix beam search (width 16) that adds the model's letter probabilities with weight 0.2, plus a bonus of 1 per letter so the search does not favour short readings. Known words then run on its result. On German handwriting of unseen writers it read 47 % of lines exactly instead of 36 %, with a fifth fewer wrong letters; on English (GNHK) about as well as known words alone.

`LetterCounts` is plain JSON. Count it once from a large text of your domain and ship it as a file, as the [recipe example](../recipe-app/#2-what-your-app-knows-about-recipes) does.

### Corrections after reading

The package corrects only where the picture backs the change: both hints choose among spellings the reader nearly read. Rules that need meaning belong in your app, applied to `reading.cells` or `reading.text` afterwards: units after an amount, a lone `l` that is a `1`, run-together words, invoice numbers that must match a pattern. Keep the two apart: a text rule cannot see that a stroke was a clear `e`, and the reader cannot know that `tap` after `1` is a unit.

## Engine settings

`useOcrEngine(engine, options?)` comes from the package's main entry. Call it once at start, before the first page; without it the package reads with `'auto'` and the defaults below.

```ts
import { useOcrEngine } from '@gils-studio/reading'

await useOcrEngine('paddle', { side: 2400 })
```

`engine` picks who reads: `auto` (default) reads with the neural models and falls back to tesseract.js where they cannot run; `paddle` uses the neural models only and fails instead; `tesseract` uses tesseract.js only. Settings marked "first page" take effect only when the call comes before the first page is read.

| Option | Default | What it does |
| --- | --- | --- |
| `side` | 1600 | Long side, in pixels, the page is scaled to for text detection. Larger finds smaller print and costs time. |
| `skew` | 6 | Lines turned more than this many degrees against the page's own lines are taken for another paper lying beside it, and dropped. `0` keeps every line. |
| `detection` | from the model | `{ threshold, boxThreshold, unclip }` of the detection's post-processing: text pixel probability, least mean probability of a region, how far a region is grown. PP-OCRv5: 0.3, 0.6, 1.5. First page. |
| `orienting` | `'lines'` | How a page lying sideways or upside down is turned upright: `'lines'` from its lines (free), `'model'` with PaddleOCR's page orientation classifier (install it with `orient: true`, below), `'off'`. |
| `threads` | by device | ONNX Runtime threads per worker: 1 without cross-origin isolation, else up to 2 on phones and 4 on desktops. First page. |
| `readers` | by device | Line reader workers next to the page worker: up to 4 on devices with 4 cores and 4 GB of memory or more, none on smaller ones. `0` reads lines in the page worker. First page. |
| `models` | `'paddle'` | The folder under `/vendor` the models are loaded from. First page. |
| `reread` | `'nano'` | Who reads unsure lines a second time: `'nano'` uses Gemini Nano where Chrome has it ready on the device (never downloads it), `'tesseract'` tesseract.js on the line. |

The second reading of unsure lines is taken only when it keeps the same characters give or take a few letters and the very same digits, so it can split run-together words but neither invent text nor change a number. It runs on the device too. With the `print` set, the hand reader's reading wins over it on pages it reads.

## Other PaddleOCR models

`installPaddle` from `@gils-studio/reading/assets` writes any known set into any folder, with two extras:

```js
import { installPaddle } from '@gils-studio/reading/assets'

// PP-OCRv6 small, with PP-OCRv6 medium as a second reader of unsure lines and the page orientation classifier.
await installPaddle('paddle6', 'public/vendor/paddle6', { reread: 'medium6', orient: true })
```

```ts
import { useOcrEngine } from '@gils-studio/reading'

await useOcrEngine('paddle', { models: 'paddle6', orienting: 'model' })
```

Keep the default set at `/vendor/paddle` as well if any other part of the app reads with it.

## A model folder of your own

A reader is a folder under `/vendor` with this layout; `useOcrEngine('paddle', { models: '<folder>' })` loads it.

| File | What |
| --- | --- |
| `manifest.json` | which models the folder has, and their revisions |
| `det.onnx` | text detection: DB, a 1 × 3 × H × W input (sides multiples of 32, ImageNet normalised, BGR), a 1 × 1 × H × W text probability map out |
| `rec.onnx` | line recognition: a 1 × 3 × 48 × W input (`(v / 255 − 0.5) / 0.5`, BGR), a 1 × T × C softmax out (CTC: class 0 blank, 1 … n the characters of `dict.json`, n + 1 a space) |
| `dict.json` | the recognizer's characters, one string each, in class order; `null` for a class never to be read |
| `hand.onnx` | optional: the reader for pages read unsure, same input and output as `rec.onnx` |
| `hand-dict.json` | optional: the hand reader's own characters, when they differ from `dict.json`; its output is mapped onto `dict.json`'s classes |
| `reread.onnx`, `orient.onnx` | optional: a second reader of unsure lines, and PaddleOCR's page orientation classifier |

```json
{
  "complete": true,
  "det": "my-det-1",
  "rec": "my-rec-1",
  "hand": "my-hand-1",
  "handDict": "my-hand-1",
  "fractions": false,
  "detection": { "threshold": 0.3, "boxThreshold": 0.6, "unclip": 1.5 }
}
```

The revision of each model is added to its address (`rec.onnx?my-rec-1`): give a changed model a new revision, or service workers and browser caches keep serving the old one. `complete: false` makes the engine refuse the folder (and `auto` fall back to tesseract.js).

Models exported from PaddleOCR (PP-OCRv5 or v6 detection and recognition, `paddle2onnx`) fit as they are. The easiest own reader is a fine-tune of PaddleOCR's recognizer on line crops of your pages: keep its character list and input, train on crops cut the way this package cuts them (so the reader sees what it will be fed), and export to ONNX with softmax output. Our readers were trained that way, with PyTorch on one consumer GPU; [Models](../models/) lists their data. The training tools are not published yet.

Fine-tune only on data you may use for it. Weights trained on private pages can give parts of them back; keep such a reader out of anything you publish.

## The tesseract.js fallback

With `engine: 'auto'`, tesseract.js reads a page when the neural models cannot run here (no WebAssembly or module workers, models missing while offline). It reads German and English data from `/vendor/tesseract/lang`; `useOcrModels(path)` points it at another folder of `.traineddata.gz` files before the first page. Leave it out with `installReadingAssets(dir, { tesseract: false })` and `useOcrEngine('paddle')`.
