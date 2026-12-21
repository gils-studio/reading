// PaddleOCR's models for neural text recognition (fundus#115, fundus#133), from PaddlePaddle's own
// Hugging Face repos at pinned revisions, checked against their sha256 and cached in
// node_modules/.cache, so a build downloads them once. All Apache-2.0.
//
// A set is one detection and one recognition model, plus optionally a second recognition model that
// reads the unsure lines again (`reread`) and one that reads pages read unsure again, every line
// (`hand`, handwriting, brodelbuch#349). installPaddle writes a set into a folder the app serves
// (<public>/vendor/paddle for the app's own set, scripts/assets.mjs; other sets only into the
// corpus bench's site, fundus scripts/corpus.mjs): det.onnx, rec.onnx, reread.onnx, dict.json (the
// recognition model's character list), hand-dict.json (a hand reader's own list, when it has another) and manifest.json (the detection model's own post-processing
// settings, read from its inference.yml, and which classes the decoder may give).
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

const require = createRequire(import.meta.url)

const V5_DET = {
  repo: 'PaddlePaddle/PP-OCRv5_mobile_det_onnx',
  revision: 'e6f4fa85f00e168c862bc462aebca69eef9b3d3d',
  files: { 'inference.onnx': 'a431985659dc921974177a95adcfbb90fd9e51989a5e04d70d0b75f597b6e61d', 'inference.yml': '98069072e1b6b37d727fd9d9f11725faa46d6ea0de012f2ed26caea011c37699' },
}
const V5_LATIN_REC = {
  repo: 'PaddlePaddle/latin_PP-OCRv5_mobile_rec_onnx',
  revision: '89d3a50e2c27e2e7cceeab0e944c25c807d5db4f',
  files: { 'inference.onnx': '7888113072263cb471b93f66dd5e2ad70548dc526fa1ace760d0d973dd121498', 'inference.yml': '0bbe984570f597af3638e50bdf2e8276f3ab26a61966096538b3b0d1849f5c84' },
}
const V6_SMALL_DET = {
  repo: 'PaddlePaddle/PP-OCRv6_small_det_onnx',
  revision: '28fe5895c24fd108c19eb3e8479f4ab385fbfc62',
  files: { 'inference.onnx': 'd73e0058b7a8086bbd57f3d10b8bcd4ff95363f67e06e2762b5e814fe9c9410e', 'inference.yml': '193f435274bf9f0b5f71a929bbfbcf148282df7e633b34e7c373e8f44741b516' },
}
const V6_SMALL_REC = {
  unified: true,
  repo: 'PaddlePaddle/PP-OCRv6_small_rec_onnx',
  revision: 'b8f84f0b80c529de40b4fbb3544b84fa7233a513',
  files: { 'inference.onnx': '5435fd747c9e0efe15a96d0b378d5bd157e9492ed8fd80edf08f30d02fa24634', 'inference.yml': 'ab078671bb49f06228eadccd34f1bb501e157f7a047095ffb943ba81512c77d1' },
}
const V6_MEDIUM_REC = {
  unified: true,
  repo: 'PaddlePaddle/PP-OCRv6_medium_rec_onnx',
  revision: '50c7eacafc52fa7bcf4194e8cd08e46f8558504b',
  files: { 'inference.onnx': '9c09abf0957f7968c7586464b7397b84ad2387a0497a351af40e9acc71b673ba', 'inference.yml': '991b700facf5b50a7de193468207d5f4255b538dde0d312ae3b7c7a9b6873129' },
}

/** PP-LCNet_x1_0_doc_ori: whether a page lies turned by 0, 90, 180 or 270 degrees (224 × 224 input). */
const DOC_ORIENTATION = {
  repo: 'PaddlePaddle/PP-LCNet_x1_0_doc_ori_onnx',
  revision: '7330ab7039123e46af2dc03154b9969aa412c61d',
  files: { 'inference.onnx': 'af9a0a4f317ff0709ce752067807f819cb15d883f8ecad89f28df1c6ee2d9c92', 'inference.yml': '9e195eb729a8173588cd0e8a852c8b373aa606e79e77b4ac7d8346f5426caf26' },
}

/**
 * Our own fine-tune of the Latin recognizer for old printed recipes (brodelbuch#349): the same input
 * and character list as V5_LATIN_REC, whose inference.yml it keeps. The weights are pinned by sha256
 * and come from a package of ours (`package`, as `<revision>.onnx`) or a release address (`url`); a
 * new model is a new revision.
 */
const PRINT_REC = {
  base: V5_LATIN_REC,
  url: 'https://github.com/gils-studio/reading/releases/download/models-1/gils-print-1.0.0.onnx',
  revision: 'gils-print-1.0.0',
  files: { 'inference.onnx': 'da5cdaa9398cf61b701efc9ea85626f48bca1a18f200b10308db620a6428132b', 'inference.yml': V5_LATIN_REC.files['inference.yml'] },
  /** It reads stacked fractions as fractions, but mostly as ½: read them again by their halves (gils-kit#353). */
  fractions: true,
}

/**
 * Our reader for handwriting (brodelbuch#349, brodelbuch#425): PP-OCRv6 small recognition fine-tuned
 * on handwritten lines of many writers (GNHK, a German set, letters and recipe books 1758-1950, lines
 * set in handwriting fonts; its NOTICE names them), weights stored as float16. It keeps
 * v6's 18,708 characters, so the set carries hand-dict.json and the worker reads it in the first
 * reader's classes (`inClassesOf`). A set with `hand` reads every line of a page again with it when
 * the first reader is unsure of the page; the first reader's confidence still says how hard the page is.
 */
const HAND_REC = {
  base: V6_SMALL_REC,
  url: 'https://github.com/gils-studio/reading/releases/download/models-1/gils-hand-1.0.0.onnx',
  revision: 'gils-hand-1.0.0',
  files: { 'inference.onnx': '1204b380c9dc5e8355469d4c3408ab810c3a1b33ad819bea7f5ecf281c5e1582', 'inference.yml': V6_SMALL_REC.files['inference.yml'] },
}

/** The sets the corpus bench can compare (`--ocr`); APP_SET is the one an app ships unless it names another. */
export const PADDLE_SETS = {
  /** PP-OCRv5 mobile detection, Latin recognition (836 characters). */
  paddle: { det: V5_DET, rec: V5_LATIN_REC },
  /** PP-OCRv6_small detection and recognition (one model for 50 languages, 18708 characters). */
  paddle6: { det: V6_SMALL_DET, rec: V6_SMALL_REC },
  /** PP-OCRv5 mobile detection, our Latin recognizer fine-tuned on old printed recipes (`PRINT_REC`); pages it reads unsure are read again by `HAND_REC`. */
  print: { det: V5_DET, rec: PRINT_REC, hand: HAND_REC },
}
/** Second readers for unsure lines (`--reread`): a recognition model run on the same line input. */
export const PADDLE_REREAD = {
  medium6: V6_MEDIUM_REC,
}
export const APP_SET = 'paddle'

/**
 * Writes a set into `out`. Returns false when a file is missing and `offline` forbids the download
 * (the build then ships without neural OCR, and the app reads with tesseract).
 */
export async function installPaddle(name, out, { reread, orient = false, offline = false, root = '.' } = {}) {
  const set = PADDLE_SETS[name]
  if (!set) throw new Error(`unknown paddle set ${name}; known: ${Object.keys(PADDLE_SETS).join(', ')}`)
  const models = { ...set, ...(reread ? { reread: PADDLE_REREAD[reread] } : {}), ...(orient ? { orient: DOC_ORIENTATION } : {}) }
  if (reread && !models.reread) throw new Error(`unknown second reader ${reread}; known: ${Object.keys(PADDLE_REREAD).join(', ')}`)
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  const ymls = {}
  for (const [role, model] of Object.entries(models)) {
    for (const file of Object.keys(model.files)) {
      const cached = await cachedFile(model, file, { offline, root })
      if (!cached) {
        console.warn(`paddle ${role}/${file} missing; neural OCR stays off in this build`)
        writeFileSync(join(out, 'manifest.json'), JSON.stringify({ complete: false }))
        return false
      }
      if (file.endsWith('.onnx')) cpSync(cached, join(out, `${role}.onnx`))
      else ymls[role] = readFileSync(cached, 'utf8')
    }
  }
  const dict = characterDict(ymls.rec)
  if (models.reread && JSON.stringify(characterDict(ymls.reread)) !== JSON.stringify(dict)) throw new Error('the reread reader needs the same character list as the first')
  // A hand reader with another list (one fine-tuned from PP-OCRv6) brings it along; the worker reads
  // its output in the first reader's classes (inClassesOf).
  const handDict = models.hand && JSON.stringify(characterDict(ymls.hand)) !== JSON.stringify(dict) ? characterDict(ymls.hand) : null
  if (handDict) writeFileSync(join(out, 'hand-dict.json'), JSON.stringify(handDict))
  // PP-OCRv6's list is one for 50 languages; the Latin PP-OCRv5 list is ours already.
  const ownList = models.rec.unified && await cachedFile(V5_LATIN_REC, 'inference.yml', { offline, root })
  const own = ownList ? characterDict(readFileSync(ownList, 'utf8')) : null
  writeFileSync(join(out, 'dict.json'), JSON.stringify(own ? ownCharacters(dict, own) : dict))
  writeFileSync(join(out, 'manifest.json'), JSON.stringify({
    complete: true,
    set: name,
    det: models.det.revision,
    rec: models.rec.revision,
    ...(models.reread ? { reread: models.reread.revision } : {}),
    ...(models.orient ? { orient: models.orient.revision } : {}),
    // Pages read unsure are read again by this one (brodelbuch#349), loaded with the first of them.
    ...(models.hand ? { hand: models.hand.revision } : {}),
    ...(handDict ? { handDict: models.hand.revision } : {}),
    // A recognizer that reads stacked fractions, but not which (gils-kit#353): read them again by their halves.
    ...(models.rec.fractions ? { fractions: true } : {}),
    detection: detectionSettings(ymls.det),
  }))
  return true
}

/**
 * The characters the app reads (fundus#133): the Latin PP-OCRv5 list it read with first, plus the
 * dashes. PP-OCRv6's one list for 50 languages also holds Chinese, Japanese and Korean script,
 * IPA, emoji, arrows and box drawing; in German small print a model would now and then give one of
 * them. Each entry of such a list becomes its own character (fullwidth forms their ASCII ones) or
 * null, a class ctcDecode never chooses.
 */
export function ownCharacters(dict, own) {
  const allowed = new Set([...own, ...'‐‑‒–—―'])
  return dict.map((char) => {
    // A character of our own list stays as it is: NFKC would spell ½ as 1⁄2 and drop it.
    if (allowed.has(char)) return char
    const c = char.normalize('NFKC')
    return allowed.has(c) ? c : null
  })
}

/** A model file from the cache, downloaded first when missing; null when missing and offline. */
async function cachedFile(model, file, { offline, root }) {
  if (model.package) return packagedFile(model, file, { offline, root })
  // A model of ours at a plain address (`url`, a release asset): its weights from there, its
  // inference.yml (character list) from the model it was fine-tuned from.
  if (model.url && file !== 'inference.onnx') return cachedFile(model.base, file, { offline, root })
  const sha256 = model.files[file]
  const cached = join(root, 'node_modules/.cache/gils-reading/paddle', model.revision, file)
  if (existsSync(cached) && hash(readFileSync(cached)) === sha256) return cached
  if (offline) return null
  const from = model.url ?? `https://huggingface.co/${model.repo}/resolve/${model.revision}/${file}`
  const response = await fetch(from)
  if (!response.ok) throw new Error(`download of ${from} failed: ${response.status}`)
  const bytes = Buffer.from(await response.arrayBuffer())
  if (hash(bytes) !== sha256) throw new Error(`${from}: sha256 does not match the pinned one`)
  mkdirSync(dirname(cached), { recursive: true })
  writeFileSync(cached, bytes)
  return cached
}

/**
 * A file of one of our own models: its weights from the registry package, checked against the pin;
 * its inference.yml (character list) from the model it was fine-tuned from.
 */
function packagedFile(model, file, options) {
  if (file !== 'inference.onnx') return cachedFile(model.base, file, options)
  const path = join(dirname(require.resolve(`${model.package}/package.json`)), `${model.revision}.onnx`)
  if (!existsSync(path) || hash(readFileSync(path)) !== model.files[file]) throw new Error(`${model.package}: ${model.revision}.onnx missing or not the pinned one`)
  return path
}

/** The detection model's DBPostProcess settings: text threshold, region threshold, unclip ratio. */
function detectionSettings(yml) {
  const value = (key) => {
    const m = new RegExp(`^  ${key}: ([0-9.]+)$`, 'm').exec(yml.slice(yml.indexOf('PostProcess:')))
    if (!m) throw new Error(`detection inference.yml has no ${key}`)
    return Number(m[1])
  }
  return { threshold: value('thresh'), boxThreshold: value('box_thresh'), unclip: value('unclip_ratio') }
}

/** The `character_dict:` list of a PaddleOCR inference.yml: one `  - x` line per character. */
export function characterDict(yml) {
  const lines = yml.split('\n')
  const start = lines.findIndex((l) => l.trim() === 'character_dict:')
  if (start < 0) throw new Error('recognition inference.yml has no character_dict')
  const dict = []
  for (const line of lines.slice(start + 1)) {
    const m = /^  - (.*)$/.exec(line)
    if (!m) break
    const v = m[1]
    dict.push(v.startsWith("'") && v.endsWith("'") ? v.slice(1, -1).replaceAll("''", "'") : v.startsWith('"') ? JSON.parse(v) : v)
  }
  if (dict.length < 50) throw new Error(`paddle character list has only ${dict.length} entries`)
  return dict
}

function hash(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}
