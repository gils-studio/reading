---
title: A recipe app
description: "Build a recipe scanner with @gils-studio/reading: cut the card out of the photo, read print and handwriting, turn the text into title, ingredients and steps, and show what to check."
lead: "A recipe scanner from start to end: a photo of a card or a cookbook page goes in, a title, ingredients and steps come out, and the person sees where to check. It is how Brodelbuch's scan works, cut down to its bones."
---

The steps:

1. Install the readers for old print and handwriting.
2. Give the hand reader what your app knows: the words and letters of recipes.
3. Cut the page out of the photo and read it.
4. Turn the text into a recipe by its layout.
5. Mend what you know about recipes, and show the person what was read unsure.

## 1. The readers for recipes

Recipe cards and old cookbooks need more than the default reader. The `print` set reads old print and fraction glyphs (½ ¼ ¾ ⅓ ⅔ ⅛) better, and a page it reads less than 75 % sure is taken for handwriting and read again, every line, by the hand reader ([Models](../models/)).

```js
// scripts/reading-assets.mjs, run from "postinstall"
import { installReadingAssets } from '@gils-studio/reading/assets'

await installReadingAssets('public', { set: 'print', tesseract: false })
```

`tesseract: false` leaves the fallback reader out: it reads handwriting poorly, and a page the neural readers cannot read is better handed to the person. The app then reads with the neural engine only:

```ts
// scan/reader.ts
import { useOcrEngine } from '@gils-studio/reading'

export const ready = useOcrEngine('paddle')
```

The hand reader (11 MB) loads only with the first page that needs it.

## 2. What your app knows about recipes

The hand reader reads letters it is unsure of better when it knows which words and letter sequences to expect. Both hints work on the hand reader's pass only; printed pages read sure are not touched.

**Known words.** A word the hand reader spelled unknown is read again against the known words within two edits of it, by the reader's own letter probabilities, so `Mchl` becomes `Mehl` only where the picture says so. Counts tell how common a word is; only their order of magnitude matters.

```ts
import { useKnownWords } from '@gils-studio/reading'

function wordCounts(texts: Iterable<string>): Map<string, number> {
  const counts = new Map<string, number>()
  for (const text of texts) {
    for (const word of text.toLowerCase().match(/\p{L}+/gu) ?? []) counts.set(word, (counts.get(word) ?? 0) + 1)
  }
  return counts
}

await ready
await useKnownWords(wordCounts([...recipesInTheBook, ...kitchenWords]))
```

A book of fifty recipes is a start. Better is a word frequency list of the languages your people cook in, from old cookbooks if they scan old ones: Brodelbuch counts the cookbooks and novels of Project Gutenberg, in English and German, so spellings like `receipt` and `daß` count as known.

**Letters.** A letter model counts which letter follows the four before it in your texts. The hand reader then reads every line of a hard page by beam search with it, so `Zucker` beats `Zuckcr` where the strokes say both nearly as well. Count it once from a large text and ship the result as JSON:

```js
// scripts/letters.mjs: npx tsx scripts/letters.mjs (letters.ts is TypeScript, tsx runs it)
import { readFileSync, writeFileSync } from 'node:fs'
import { countLetters } from '@gils-studio/reading/internal/letters'

const lines = readFileSync('corpus/cookbooks.txt', 'utf8').split('\n')
writeFileSync('public/letters.json', JSON.stringify(countLetters(lines)))
```

```ts
import { useLetters, type LetterCounts } from '@gils-studio/reading'

await useLetters(await (await fetch('/letters.json')).json() as LetterCounts)
```

On handwriting of writers the reader never saw, known words take about a tenth of the wrong letters away and read a third more lines exactly; a letter model on top read German lines exactly 47 % of the time instead of 36 %. Brodelbuch's letter model, counted from 41 old cookbooks and novels of Project Gutenberg, is 700 KB zipped and loads with the first scan.

## 3. Read the photo

```ts
// scan/scan.ts
import { framedCorners, outlinePhoto, readingImage, recognize, rotatePage, scaleQuad, warmReading, type PageReading, type Quad } from '@gils-studio/reading'
import { ready } from './reader'

/** Call when the scan screen opens: the models load while the person aims the camera. */
export function warm() {
  void ready.then(() => warmReading())
}

export async function readPhoto(photo: Blob, onProgress?: (share: number) => void) {
  await ready
  let corners: Quad | null = null
  try {
    const { outline, width, height } = await outlinePhoto(photo)
    if (outline.sure && outline.corners) corners = scaleQuad(framedCorners(outline.corners), width, height)
  } catch {
    // No outline here (the model could not run): read the whole photo.
  }
  // Cut along the page, grey, its contrast stretched: a calm photocopy for the reader.
  const image = await readingImage({ photo, corners, clean: true })
  const page = await recognize(image, onProgress)
  // A card photographed sideways is read upright: turn the picture the same way, so the boxes fit it.
  const shown = page.turn ? (await rotatePage(image, page.turn)).image : image
  return { page, image: shown }
}
```

Screenshots of a recipe (a blog, a social media post) are no photo of paper: read them with `readingImage({ photo, corners: null, clean: false })`, so nothing is cut or evened out. Brodelbuch takes a picked PNG, or one at least 1.75 times as tall as wide, for a screenshot.

`framedCorners` handles a clipping photographed so close that it fills the photo: the model sometimes takes the end of a headline at the photo's edge for a corner, and the page would come out leaning.

## 4. From text to a recipe

`page.cells` are the runs of text with their place: a cell ends where a wide gap splits a line into columns, and cells of one `row` stand side by side. That is enough for a first recipe: the title is the largest line at the top, ingredients start with an amount, and the rest is method.

```ts
// scan/recipe.ts
import type { PageReading } from '@gils-studio/reading'

export interface Recipe {
  title: string
  ingredients: string[]
  steps: string[]
  /** Read less than 75 % sure: probably handwriting, a person should check every line. */
  hard: boolean
}

/** An amount at the start of a line: 250 g, 1/2 cup, 1.5 l, 2-3, ½ tsp, 1½. */
const AMOUNT = /^(?:\d+(?:[.,/]\d+)?(?:\s*[-–]\s*\d+)?|\d*\s?[½⅓⅔¼¾⅛])(?=\s|\p{L}|$)/u

export function toRecipe(page: PageReading): Recipe {
  // Reading order: row by row, left to right in a row.
  const cells = [...page.cells].sort((a, b) => a.row - b.row || a.box.x - b.box.x)
  const title = page.headings[0] ?? cells[0]?.text ?? ''
  const ingredients: string[] = []
  const steps: string[] = []
  for (const cell of cells) {
    const text = cell.text.trim()
    if (!text || text === title) continue
    if (AMOUNT.test(text)) {
      ingredients.push(text)
      continue
    }
    const last = steps.at(-1)
    if (last !== undefined && !/[.!?:]$/.test(last)) {
      // The sentence runs on into this line; a word broken at the line's end is joined.
      steps[steps.length - 1] = last.endsWith('-') ? last.slice(0, -1) + text : `${last} ${text}`
    } else {
      steps.push(text)
    }
  }
  const sure = page.legibility.sure
  return { title, ingredients, steps, hard: sure !== null && sure < 0.75 }
}
```

This takes most printed cards and cookbook pages apart well. Real pages need more: ingredients without an amount (`salt`, `pepper`), lists of ingredients in two columns, a step number read as a stray amount, servings, a title in capitals that is no heading. Look at `cell.size` (letter height) and `cell.box.x` (columns) for those; Brodelbuch's rules for them run to nearly two thousand lines and are measured against a corpus of real pages.

## 5. Mend what you know, show what is unsure

The package corrects letters only where the picture backs it: known words and letters choose among spellings the reader nearly read. What only a recipe app knows belongs in the app, after reading. Brodelbuch mends, among other things, units read as their lookalikes right after an amount, and words a reader ran together:

```ts
/** Units a reader misspells after an amount, by their lookalikes. */
const UNITS: Record<string, string> = { tap: 'tsp', tbs: 'tbsp', cop: 'cup', cvp: 'cup' }

export function mendIngredient(line: string): string {
  return line
    .replace(/^([lI])(?=\s+(?:tsp|tbsp|cup|egg)s?\b)/, '1') // "l egg" is "1 egg"
    .replace(/^(\d\S*|[½⅓⅔¼¾⅛])\s+([a-z]+)\b/i, (all, amount: string, unit: string) => {
      const right = UNITS[unit.toLowerCase()]
      return right ? `${amount} ${right}` : all
    })
}
```

Both kinds of correction work together. The package's sees the strokes but not the meaning; the app's sees recipes but not the strokes. Keep each rule where its evidence is.

Then show the page with the unsure places marked, so the person checks there and nowhere else:

```ts
/** Marks the places read unsure on the page shown in `figure` (position: relative, the image fills it). */
export function markUnsure(page: PageReading, figure: HTMLElement) {
  for (const { x, y, w, h } of page.legibility.unsure) {
    const mark = document.createElement('div')
    mark.className = 'unsure'
    mark.style.cssText = `position:absolute;left:${x * 100}%;top:${y * 100}%;width:${w * 100}%;height:${h * 100}%`
    figure.append(mark)
  }
}
```

A cell's `lowest` is the confidence of its least sure word (0 to 100); below 80 it is unsure, and an ingredient line with such a word deserves a mark in the form too.

When `recipe.hard` is true, the page was probably handwritten. Most lines then come out close but few exactly right, so ask the person to go through every line, with the photo beside the text. Brodelbuch also offers to hand such a page to the person's own AI assistant instead.

## Putting it together

```ts
import { readPhoto } from './scan/scan'
import { toRecipe, mendIngredient, markUnsure } from './scan/recipe'

const { page, image } = await readPhoto(photo, (share) => progress.value = share)
const recipe = toRecipe(page)
recipe.ingredients = recipe.ingredients.map(mendIngredient)

pageImage.src = URL.createObjectURL(image)
markUnsure(page, pageFigure)
showForm(recipe) // the person checks, changes and saves
```

Cookbooks also come as PDFs. `openPdf(file)` gives each page as an image (and its text layer, when it has one); read each image with `recognize` as above, so the cells keep their layout.
