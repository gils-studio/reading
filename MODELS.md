# Models

Every model runs in the browser with ONNX Runtime Web and is pinned by sha256 in `scripts/paddle-models.mjs` or `src/outline-model.json`; `installReadingAssets` downloads it from the address below and checks it. All weights are under Apache-2.0. A model of ours names every data set it learned from, here and in [NOTICE](NOTICE); we train only on data that is ours, generated, in the public domain, or openly licensed for any use (CC0, CC BY, OFL fonts), never on sets for non-commercial use only.

## Sets

| Set | Detection | Recognition | Second pass | For |
| --- | --- | --- | --- | --- |
| `paddle` (default) | PP-OCRv5 mobile | PP-OCRv5 Latin mobile | none | modern print: letters, invoices, forms |
| `print` | PP-OCRv5 mobile | Gils print reader | Gils hand reader | old print and handwriting: recipe cards, cookbooks, notes (released once its open readers are trained) |

## PP-OCRv5 mobile detection and Latin recognition

PaddlePaddle's own models ([PP-OCRv5_mobile_det](https://huggingface.co/PaddlePaddle/PP-OCRv5_mobile_det_onnx), [latin_PP-OCRv5_mobile_rec](https://huggingface.co/PaddlePaddle/latin_PP-OCRv5_mobile_rec_onnx)), Apache-2.0, unchanged. Detection finds text boxes on a page scaled to 1600 px on its long side; recognition reads a line 48 px tall into 836 Latin characters.

## Page outline

A corner heatmap model in [DocAligner](https://github.com/DocsaidLab/DocAligner)'s format (lcnet100, DocsaidLab, Apache-2.0), fine-tuned by us on rendered scenes of paper on tables, floors and hands. Input 256 × 256, four 128 × 128 heatmaps out.

## Gils print reader

PP-OCRv5 Latin recognition fine-tuned on printed recipe lines: typewriter cards, cookbook pages, newspaper clippings, Fraktur, with fractions (½, 1¼, 1-1/2) and units read exactly. Same input and character list as the original.

## Gils hand reader

The print reader fine-tuned further on handwriting of many writers, read by the app's own line crops, so it learns hands rather than writers. Used only for pages the first reader is unsure of.

Learned from:

| Data | Licence |
| --- | --- |
| [GNHK](https://www.goodnotes.com/gnhk), English handwriting on camera photos, many writers | CC BY 4.0, GoodNotes |
| German handwriting lines of 15 writers ([fhswf/german_handwriting](https://huggingface.co/datasets/fhswf/german_handwriting)) | Academic Free License 3.0, FH Südwestfalen |
| [Szathmary Culinary Manuscripts and Cookbooks](https://digital.lib.uiowa.edu/), handwritten recipe books 1600–1925, transcribed in [DIY History](https://diyhistory.lib.uiowa.edu/) | images public domain; transcriptions by DIY History volunteers, used with permission of the University of Iowa Libraries |
| [University of Denver, JCRS medical records](https://doi.org/10.5281/zenodo.4243023), English letters 1900–1950 | CC BY 4.0 |
| [The Revolutionary City](https://doi.org/10.5281/zenodo.15776323), English letters and journals 1758–1805 | CC BY 4.0 |
| [FoNDUE Kunsthistorisches UZH](https://github.com/FoNDUE-HTR/FoNDUE_Kunsthistorisches-UZH_Archivdatenbank), German archive labels | CC BY 4.0 |
| Recipe lines set in about 180 handwriting fonts on generated paper | fonts under SIL Open Font License |

How well it reads (letter error rate, lower is better) is measured on writers it never saw: GNHK's own test pages and whole held-out books of the Szathmary collection. The numbers of each released version are in its release notes.
