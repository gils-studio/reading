---
title: Models
description: "The models @gils-studio/reading reads with: what each learned from, its licence, its size and how well it reads print and handwriting."
# Made from MODELS.md by scripts/export-public.mjs: change that file, not this one.
---

Every model runs in the browser with ONNX Runtime Web and is pinned by sha256 in `scripts/paddle-models.mjs` or `src/outline-model.json`; `installReadingAssets` downloads it from the address below and checks it. All weights are under Apache-2.0. A model of ours names every data set it learned from, here and in [NOTICE](https://github.com/gils-studio/reading/blob/main/NOTICE); we train only on data that is ours, generated, in the public domain, openly licensed for any use (CC0, CC BY, OFL fonts, AFL), or given to us for this use, never on sets for non-commercial use only. Gils Studio's own apps may ship readers that also learned from pages we may not publish; the readers here learned only from the sets listed.

## Sets

| Set | Detection | Recognition | Second pass | For |
| --- | --- | --- | --- | --- |
| `paddle` (default) | PP-OCRv5 mobile | PP-OCRv5 Latin mobile | none | modern print: letters, invoices, forms |
| `print` | PP-OCRv5 mobile | Gils print reader | Gils hand reader | old print and handwriting: recipe cards, cookbooks, notes |

## PP-OCRv5 mobile detection and Latin recognition

PaddlePaddle's own models ([PP-OCRv5_mobile_det](https://huggingface.co/PaddlePaddle/PP-OCRv5_mobile_det_onnx), [latin_PP-OCRv5_mobile_rec](https://huggingface.co/PaddlePaddle/latin_PP-OCRv5_mobile_rec_onnx)), Apache-2.0, unchanged. Detection finds text boxes on a page scaled to 1600 px on its long side; recognition reads a line 48 px tall into 836 Latin characters.

## Page outline

`fundus-corners-1.0.0.onnx`, 4.8 MB. A corner heatmap model in [DocAligner](https://github.com/DocsaidLab/DocAligner)'s format (lcnet100, DocsaidLab, Apache-2.0), fine-tuned by us on rendered scenes only: procedural sheets of paper on tables, floors, in sleeves and binders, cut off or partly hidden, with camera faults added. No photo trained it. Input 256 × 256, four 128 × 128 heatmaps out.

## Gils print reader 1.0.0

`gils-print-1.0.0`, 8.0 MB. PP-OCRv5 Latin recognition fine-tuned to read the fraction glyphs recipes use (½ ¼ ¾ ⅓ ⅔ ⅛, also stacked fractions, which the package reads again by their halves); the stock reader drops them (`½ t cloves` comes out as `t cloves`). Same input and character list as the original.

Learned only from generated lines, never from photos:

| Data | Licence |
| --- | --- |
| 48,000 recipe lines set in print faces on generated paper: text of the DIY History recipe books (below) and recipes of our own | fonts under SIL Open Font License |
| 20,000 lines full of fraction glyphs, set the same way | fonts under SIL Open Font License |
| Handwritten lines of GNHK, the German set and DIY History (see the hand reader), used only to keep the stock reader's letter probabilities on them (distillation), so the reader stays as unsure of handwriting as before and leaves those pages to the hand reader | as below |

## Gils hand reader 1.0.0

`gils-hand-1.0.0`, 10.6 MB. PP-OCRv6 small recognition ([PP-OCRv6_small_rec](https://huggingface.co/PaddlePaddle/PP-OCRv6_small_rec_onnx), Apache-2.0) fine-tuned on handwriting of many writers, read by the package's own line crops, so it learns hands rather than writers. It keeps v6's 18,708 characters and input (3 × 48 × W); the set carries that list as `hand-dict.json`, and its output is read in the first reader's 836 classes. Weights stored as float16 and cast to float32 when the model loads. Used only for pages the first reader is less than 75 % sure of.

Learned from:

| Data | Licence |
| --- | --- |
| [GNHK](https://www.goodnotes.com/gnhk), English handwriting on camera photos, many writers | CC BY 4.0, GoodNotes |
| German handwriting lines of 15 writers ([fhswf/german_handwriting](https://huggingface.co/datasets/fhswf/german_handwriting)) | Academic Free License 3.0, FH Südwestfalen |
| [Szathmary Culinary Manuscripts and Cookbooks](https://digital.lib.uiowa.edu/), handwritten recipe books 1600–1925, transcribed in [DIY History](https://diyhistory.lib.uiowa.edu/); page transcriptions aligned to the lines by a reader, lines whose reading did not match their text left out | images public domain; transcriptions by DIY History volunteers, used with permission of the University of Iowa Libraries |
| [University of Denver, JCRS medical records](https://doi.org/10.5281/zenodo.4243023), English letters 1900–1950 | CC BY 4.0 |
| [The Revolutionary City](https://doi.org/10.5281/zenodo.15776323), English letters and journals 1758–1805 | CC BY 4.0 |
| [FoNDUE Kunsthistorisches UZH](https://github.com/FoNDUE-HTR/FoNDUE_Kunsthistorisches-UZH_Archivdatenbank), German archive labels | CC BY 4.0 |
| Recipe lines set in about 180 handwriting fonts and in print faces on generated paper | fonts under SIL Open Font License |

## How well they read

Letter error per line (edit distance over letters, lower case, lower is better) on writers and books no reader trained on, read the way an app with `useLetters` (a letter model of recipe text) and `useKnownWords` (German and English word lists) reads:

| Reader | MB | GNHK test (en) | Denver letters (en) | DIY History books (en) | German hand | Print (en) | Print (de) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| PP-OCRv5 Latin (stock) | 8.0 | 20.2 % | 36.6 % | 15.5 % | 15.0 % | 1.7 % | 3.6 % |
| PP-OCRv6 small (stock) | 21.2 | 12.9 % | 31.2 % | 13.9 % | 10.0 % | 1.6 % | 4.1 % |
| Gils hand reader 1.0.0 | 10.6 | 9.7 % | 14.4 % | 8.6 % | 4.3 % | 1.3 % | 3.6 % |

Test sets: GNHK's own test pages (1,905 lines), 1,000 lines each of held-out Denver letters and held-out DIY History books, 1,353 lines of the German set's test split, and 57 English and 29 German lines of photographed printed recipes (few, so rough). One line takes about 33 ms on one CPU core.

Whole pages: the test pages of a recipe app (public photos of recipe cards, cookbook and magazine pages and handwritten notes, plus generated printouts and screenshots), read with the `print` set and turned into recipes by the app's own rules. Share of ingredient lines that came out exactly right:

| Pages | Stock print reader + hand reader | Gils print reader + hand reader |
| --- | ---: | ---: |
| print, English (23) | 84 % | 94 % |
| print, German (10) | 97 % | 100 % |
| screenshots (6) | 95 % | 97 % |
| handwriting (33) | 21 % | 22 % |

Handwritten pages are still hard: most lines come out close, few exactly right. A person should check what the hand reader read; `legibility.unsure` says where to look.
