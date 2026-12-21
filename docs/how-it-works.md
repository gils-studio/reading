---
title: How it works
description: "What happens between a photo and its text in @gils-studio/reading: page outline, straightening, text detection, line recognition, the handwriting pass and the layout, all on the device."
lead: "What happens between a photo and its text, step by step, and what stays on the device: everything."
---

## On the device

Every file the package loads comes from your own origin: the models, ONNX Runtime's WebAssembly, pdf.js, tesseract.js and its language data. It makes no request to anyone else, sends no image or text anywhere, and keeps nothing; what is stored is your app's decision. Once a service worker holds `/vendor/`, reading works without a network.

The one second opinion it may ask for also stays on the device: in Chrome with Gemini Nano already downloaded, unsure lines are shown to that model through Chrome's built-in Prompt API. The package never starts that download, and where Nano is missing reading goes on without it.

All heavy work runs in Web Workers: the outline model, the page reader, a pool of line readers, pdf.js and the image work of cutting and scaling. The screen never waits for a page.

## From photo to page

1. **Outline.** A corner model in [DocAligner](https://github.com/DocsaidLab/DocAligner)'s format sees the photo squeezed to 256 × 256 and answers one heatmap per corner. A page counts as found when the mean of the four peaks reaches 0.5; whole pages on a table score about 0.8 to 1. When it is unsure, it looks once more with a grey margin around the photo, which finds pages that fill the frame. It also measures how much of the page is blown out by glare and whether the page runs out of the frame.
2. **Straightening.** The four corners are mapped onto a flat rectangle as long as the longer of each pair of opposite edges (a homography), and the photo is resampled along it.
3. **For reading,** a camera shot becomes grey with its brightness stretched from the 2nd to the 98th percentile: a calm photocopy. The reader never sees the look a page is shown in, so a person's choice of look cannot change what is read.

## From page to lines

4. **Detection.** The page is scaled to 1600 px on its long side (more than PaddleOCR's own 960, which melts small print into its neighbours) and PP-OCRv5's detection marks how likely each pixel is text. Every connected region above the threshold is one line. Its pixels give its direction, so a line on a tilted photo is cut out along itself, and its centre line is followed where the page curves.
5. **Other papers.** Lines turned more than 6° against the page's own are taken for a paper lying beside the photographed one and dropped, so their text does not end up in yours.
6. **Upright.** A page lying sideways or upside down is told by reading samples of its longest lines both ways; the page is turned, and `reading.turn` says by how much.

## From lines to text

7. **Recognition.** Each line is cut out along its box at 48 px high and read by the recognizer into one letter guess per time step (CTC). Lines go to a pool of line readers, one thread each, as many as the device has cores and memory for. Where each letter was seen gives its position, so every word gets a real box.
8. **Fractions.** With the `print` set, a fraction glyph is cut at its bar and its two halves are read as digits: at 48 px, ¼ and ⅓ look alike, single digits do not.
9. **The handwriting pass.** With the `print` set, a page whose share of letters read sure (word confidence 80 or more) is below 0.75 is read again, every line, by the hand reader. It decodes with your [letter model and known words](../customizing/#hints-for-handwriting) when you gave them. The hand reader loads with the first page that needs it.
10. **A second look at single lines.** Lines the reader was unsure of, or that run words together, can be read once more by Gemini Nano (above). Its reading is taken only when it keeps the very same digits and changes few letters, so it can split `Rechnungsnummer123456` but cannot invent text or change an amount.
11. **Fallback.** Where the neural models cannot run (no WebAssembly, models missing while offline), tesseract.js reads the page, unless you left it out.

## From text to layout

12. **Runs and columns.** A gap wider than 1.5 line heights splits a line into runs. Runs whose words are mostly unsure are dropped as scraps (a smudge, the texture of a table), unless a sure word vouches for them. Gutters that run down the whole page are found at the slant of its columns, so a photographed page that bulges still splits into the right columns.
13. **Rows and text.** Runs side by side form a row; `text` keeps columns apart and the rows in order, `cells` gives each run with its box, letter height and confidence.
14. **Headings.** A run whose letters stand at least 1.5 times as tall as the page's usual line, in the upper part of its text, is a heading; a heading set on two lines comes back as one.
15. **Legibility.** The share of letters read in sure words, and the places of unsure words, merged per line so a garbled amount is one mark and not three.

## Speed

A printed page takes 4 to 7 seconds on a mid-range laptop; a phone from 2019 needs about twice that. The hand reader adds about 33 ms per line and core. The first page also waits for the models: about 30 MB for the default set, 11 MB more for the hand reader. Cross-origin isolation lets ONNX Runtime use several threads per model ([Getting started](../getting-started/#faster-on-more-cores)).

## Limits

- Latin script only: English, German and the other languages written in Latin letters.
- Handwriting reads close but rarely exact: on handwritten recipes about one ingredient line in five comes out exactly right. Let a person check, guided by `legibility.unsure`.
- Tables come back as rows and cells, not as a table with its columns named.
- Very small print on a large page needs a larger detection size (`useOcrEngine('paddle', { side: 2400 })`), at the cost of time.

## Where it comes from

Gils Studio wrote it for fundus, a paper archive for letters and invoices, and uses it for the recipe scan of [Brodelbuch](https://brodelbuch.com). Changes to how it reads are measured against corpora of real papers in both apps before they ship.
