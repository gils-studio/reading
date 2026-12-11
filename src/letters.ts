/**
 * How likely letters follow each other in an app's texts, for the hand reader (brodelbuch#425): a
 * character n-gram model (Witten-Bell interpolation) and a CTC prefix beam search that weighs the
 * reader's letters with it, so "Mehl" beats "Mchl" where the time steps say both nearly as well.
 * Measured on handwritten lines of writers the reader never saw (a German set): a third more lines
 * read exactly (36 % to 47 %), a fifth fewer wrong letters; on English (GNHK) about as good as the
 * known words alone (words.ts), which still run after it. Weight 0.2, bonus 1, tuned on their
 * validation lines.
 *
 * The model is counted from text by the app (countLetters), which knows what its pages say. Letters
 * are counted in lower case and every digit as '0', so amounts of any number share their statistics.
 */
import type { CtcChar } from './paddle'

/** What countLetters makes and the app hands over (JSON): per context the letters after it, with counts. */
export interface LetterCounts {
  order: number
  /** [context, letters after it (one string, in order), their counts] */
  contexts: Array<[string, string, number[]]>
}

export interface Letters {
  order: number
  table: Map<string, { total: number, distinct: number, counts: Map<string, number> }>
  uniform: number
  weight: number
  bonus: number
}

/** A letter as the model counts it. */
export const letterKey = (c: string) => (/\p{N}/u.test(c) ? '0' : c.toLowerCase())

/** Line breaks mark where a line starts and ends. */
const EDGE = '\n'

/**
 * Counts the letters of these lines (one text line each) for a model of this order: contexts up to
 * order - 1 letters. Letters seen fewer than `least` times after a context are left out (the model
 * stays small; rare ones fall back to shorter contexts).
 */
export function countLetters(lines: Iterable<string>, { order = 5, least = 8 } = {}): LetterCounts {
  const counts = new Map<string, Map<string, number>>()
  for (const text of lines) {
    const line = [EDGE, ...[...text.normalize('NFC').replace(/[ \t]+/g, ' ').trim()].map(letterKey), EDGE]
    for (let i = 1; i < line.length; i++) {
      for (let n = 0; n < order && i - n >= 0; n++) {
        const context = line.slice(i - n, i).join('')
        let after = counts.get(context)
        if (!after) counts.set(context, (after = new Map()))
        after.set(line[i]!, (after.get(line[i]!) ?? 0) + 1)
      }
    }
  }
  const contexts: LetterCounts['contexts'] = []
  for (const [context, after] of counts) {
    const kept = [...after].filter(([, n]) => n >= least || context === '').sort((a, b) => (a[0] < b[0] ? -1 : 1))
    if (kept.length) contexts.push([context, kept.map(([c]) => c).join(''), kept.map(([, n]) => n)])
  }
  return { order, contexts }
}

export function lettersOf(data: LetterCounts, { weight = 0.2, bonus = 1 } = {}): Letters {
  const table: Letters['table'] = new Map()
  const vocabulary = new Set<string>()
  for (const [context, letters, numbers] of data.contexts) {
    const counts = new Map<string, number>()
    ;[...letters].forEach((c, i) => {
      counts.set(c, numbers[i]!)
      vocabulary.add(c)
    })
    table.set(context, { total: numbers.reduce((s, n) => s + n, 0), distinct: numbers.length, counts })
  }
  return { order: data.order, table, uniform: 1 / (vocabulary.size + 1), weight, bonus }
}

/** P(letter | the letters before it), both as letterKey makes them. */
export function letterChance(model: Letters, before: string, letter: string): number {
  const context = [...before].slice(-(model.order - 1))
  let p = model.uniform
  for (let n = 0; n <= context.length; n++) {
    const entry = model.table.get(context.slice(context.length - n).join(''))
    if (!entry) break
    const keep = entry.total / (entry.total + entry.distinct)
    p = keep * ((entry.counts.get(letter) ?? 0) / entry.total) + (1 - keep) * p
  }
  return p
}

const logAdd = (a: number, b: number) => (a === -Infinity ? b : b === -Infinity ? a : Math.max(a, b) + Math.log1p(Math.exp(-Math.abs(a - b))))

interface Beam { blank: number, letter: number, model: number, before: string }

/**
 * The line read by CTC prefix beam search with the letter model: a reading scores log P(CTC) +
 * weight · log P(letters) + bonus per letter (the model alone would favour short readings). Classes
 * below `least` on a time step are not followed. The characters come back as ctcDecode gives them:
 * time steps from an alignment of the reading, `p` the highest probability of its class there.
 */
export function letterBeam(probs: Float32Array, steps: number, classes: number, dict: ReadonlyArray<string | null>, model: Letters, { width = 16, least = 1e-3 } = {}): CtcChar[] {
  const charOf = (c: number) => (c <= dict.length ? dict[c - 1] : ' ')
  let beams = new Map<string, Beam>([['', { blank: 0, letter: -Infinity, model: 0, before: EDGE }]])
  const memo = new Map<string, number>()
  const chance = (before: string, letter: string) => {
    const key = `${before}\u0000${letter}`
    let v = memo.get(key)
    if (v === undefined) memo.set(key, (v = Math.log(letterChance(model, before, letter))))
    return v
  }
  // Readings are strings of class ids (one UTF-16 unit each), so a dictionary character of two units stays one.
  const classesOf = (reading: string) => [...reading].map((u) => u.charCodeAt(0))
  for (let t = 0; t < steps; t++) {
    const row = t * classes
    const candidates: number[] = []
    for (let c = 0; c < classes; c++) if (probs[row + c]! > least && (c === 0 || charOf(c) !== null)) candidates.push(c)
    const next = new Map<string, Beam>()
    const at = (reading: string, from: Beam) => {
      let b = next.get(reading)
      if (!b) next.set(reading, (b = { blank: -Infinity, letter: -Infinity, model: from.model, before: from.before }))
      return b
    }
    for (const [reading, beam] of beams) {
      const total = logAdd(beam.blank, beam.letter)
      const last = reading ? reading.charCodeAt(reading.length - 1) : -1
      for (const c of candidates) {
        const lp = Math.log(probs[row + c]!)
        if (c === 0) {
          const b = at(reading, beam)
          b.blank = logAdd(b.blank, total + lp)
          continue
        }
        const longer = reading + String.fromCharCode(c)
        let b = next.get(longer)
        if (!b) {
          const key = letterKey(charOf(c)!)
          b = { blank: -Infinity, letter: -Infinity, model: beam.model + model.weight * chance(beam.before, key) + model.bonus, before: (beam.before + key).slice(-(model.order - 1)) }
          next.set(longer, b)
        }
        if (c === last) {
          // The same class again is the same letter unless a blank stood between.
          b.letter = logAdd(b.letter, beam.blank + lp)
          const same = at(reading, beam)
          same.letter = logAdd(same.letter, beam.letter + lp)
        } else b.letter = logAdd(b.letter, total + lp)
      }
    }
    beams = new Map([...next].sort((a, b) => logAdd(b[1].blank, b[1].letter) + b[1].model - (logAdd(a[1].blank, a[1].letter) + a[1].model)).slice(0, width))
  }
  let best = ''
  let bestScore = -Infinity
  for (const [reading, beam] of beams) {
    const score = logAdd(beam.blank, beam.letter) + beam.model + model.weight * chance(beam.before, EDGE)
    if (score > bestScore) {
      bestScore = score
      best = reading
    }
  }
  const sequence = classesOf(best)
  const spans = ctcAlign(probs, steps, classes, sequence)
  return sequence.map((c, i) => {
    const [from, to] = spans[i]!
    let p = 0
    for (let t = from; t <= to; t++) p = Math.max(p, probs[t * classes + c]!)
    return { char: charOf(c)!, p, from, to }
  })
}

/** CTC Viterbi alignment: for each class of the sequence its first and last time step. */
export function ctcAlign(probs: Float32Array, steps: number, classes: number, sequence: readonly number[]): Array<[number, number]> {
  if (!sequence.length) return []
  const L = 2 * sequence.length + 1
  const ext = new Array<number>(L).fill(0)
  sequence.forEach((c, i) => (ext[2 * i + 1] = c))
  const lp = (t: number, c: number) => Math.log(Math.max(probs[t * classes + c]!, 1e-12))
  let a = new Array<number>(L).fill(-Infinity)
  a[0] = lp(0, 0)
  a[1] = lp(0, ext[1]!)
  const back = new Uint8Array(steps * L)
  for (let t = 1; t < steps; t++) {
    const n = new Array<number>(L).fill(-Infinity)
    for (let s = 0; s < L; s++) {
      let best = a[s]!
      let k = 0
      if (s > 0 && a[s - 1]! > best) [best, k] = [a[s - 1]!, 1]
      if (s > 1 && ext[s] !== 0 && ext[s] !== ext[s - 2] && a[s - 2]! > best) [best, k] = [a[s - 2]!, 2]
      n[s] = best + lp(t, ext[s]!)
      back[t * L + s] = k
    }
    a = n
  }
  const spans = sequence.map((): [number, number] => [steps, -1])
  let s = a[L - 1]! >= a[L - 2]! ? L - 1 : L - 2
  for (let t = steps - 1; t >= 0; t--) {
    if (s % 2 === 1) {
      const span = spans[(s - 1) / 2]!
      span[0] = Math.min(span[0], t)
      span[1] = Math.max(span[1], t)
    }
    s -= back[t * L + s]!
  }
  // A letter the alignment could not place (more letters than time steps) sits where the one before ended.
  spans.forEach((span, i) => {
    if (span[1] < 0) span[0] = span[1] = i ? spans[i - 1]![1] : 0
  })
  return spans
}
