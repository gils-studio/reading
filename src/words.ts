/**
 * Known words for a line reader's output (brodelbuch#349): a word the reader spelled unknown is
 * read again against the known words within two edits of it, by the time steps it was read from.
 * A known word wins when those steps say it nearly as well: the CTC probability of the known
 * spelling, plus `alpha` times how common it is (log10 of its count), against the reader's own
 * spelling minus `beta`. Measured on handwritten lines of writers the reader never saw (GNHK, a
 * German set): about a tenth fewer wrong letters and a third more lines read exactly; tuned on
 * their validation lines (alpha 1, beta 4).
 */
import type { CtcChar } from './paddle'

/** Words in lower case with how common each is (any count; only its log10 counts). */
export type WordCounts = ReadonlyMap<string, number>

export interface Words {
  counts: WordCounts
  byLength: Map<number, string[]>
  alpha: number
  beta: number
}

export function wordsOf(counts: WordCounts, { alpha = 1, beta = 4 } = {}): Words {
  const byLength = new Map<number, string[]>()
  const lower = new Map<string, number>()
  for (const [word, n] of counts) {
    const w = word.toLowerCase()
    lower.set(w, Math.max(lower.get(w) ?? 0, n))
  }
  for (const w of lower.keys()) {
    const list = byLength.get(w.length)
    if (list) list.push(w)
    else byLength.set(w.length, [w])
  }
  return { counts: lower, byLength, alpha, beta }
}

/** Edit distance of a and b when it is at most `most`, else most + 1. */
export function nearness(a: string, b: string, most = 2): number {
  if (Math.abs(a.length - b.length) > most) return most + 1
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    let low = i
    for (let j = 1; j <= b.length; j++) {
      const v = Math.min(previous[j]! + 1, row[j - 1]! + 1, previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1))
      row.push(v)
      if (v < low) low = v
    }
    if (low > most) return most + 1
    previous = row
  }
  return Math.min(previous[b.length]!, most + 1)
}

const logAdd = (a: number, b: number) => (a === -Infinity ? b : b === -Infinity ? a : Math.max(a, b) + Math.log1p(Math.exp(-Math.abs(a - b))))

/**
 * log P(classes | steps from..to) under CTC with blank 0: the probability that the reader, on these
 * time steps, meant exactly this sequence.
 */
export function ctcScore(probs: Float32Array, classes: number, from: number, to: number, sequence: readonly number[]): number {
  const L = 2 * sequence.length + 1
  const ext = new Array<number>(L).fill(0)
  sequence.forEach((c, i) => (ext[2 * i + 1] = c))
  const lp = (t: number, c: number) => Math.log(Math.max(probs[t * classes + c]!, 1e-9))
  let a = new Array<number>(L).fill(-Infinity)
  a[0] = lp(from, 0)
  if (L > 1) a[1] = lp(from, ext[1]!)
  for (let t = from + 1; t < to; t++) {
    const next = new Array<number>(L).fill(-Infinity)
    for (let s = 0; s < L; s++) {
      let v = a[s]!
      if (s > 0) v = logAdd(v, a[s - 1]!)
      if (s > 1 && ext[s] !== 0 && ext[s] !== ext[s - 2]) v = logAdd(v, a[s - 2]!)
      next[s] = v === -Infinity ? v : v + lp(t, ext[s]!)
    }
    a = next
  }
  return L > 1 ? logAdd(a[L - 1]!, a[L - 2]!) : a[0]!
}

const WORD = /^(\P{L}*)(\p{L}{3,})(\P{L}*)$/u

/**
 * The line's characters with each unknown word of three letters or more replaced by the known
 * word the time steps say best, if one beats the reader's own spelling. A replaced word keeps the
 * reader's confidence: knowing the word does not make the page any easier to read.
 */
export function knownWords(chars: readonly CtcChar[], probs: Float32Array, steps: number, classes: number, dict: ReadonlyArray<string | null>, words: Words): CtcChar[] {
  const index = new Map<string, number>()
  dict.forEach((c, i) => {
    if (c !== null && !index.has(c)) index.set(c, i + 1)
  })
  const out: CtcChar[] = []
  let word: CtcChar[] = []
  const flush = () => {
    if (word.length) out.push(...better(word))
    word = []
  }
  const better = (read: CtcChar[]): CtcChar[] => {
    const text = read.map((c) => c.char).join('')
    const parts = WORD.exec(text)
    if (!parts || /\p{N}/u.test(text)) return read
    const [, lead, core, tail] = parts as unknown as [string, string, string, string]
    const lower = core.toLowerCase()
    if (words.counts.has(lower)) return read
    const sequence = (t: string) => [...t].map((c) => index.get(c)).filter((c): c is number => c !== undefined)
    const from = Math.max(0, read[0]!.from - 2)
    const to = Math.min(steps, read.at(-1)!.to + 3)
    let best = ctcScore(probs, classes, from, to, sequence(text)) - words.beta
    let pick: string | null = null
    for (let n = lower.length - 2; n <= lower.length + 2; n++) {
      for (const candidate of words.byLength.get(n) ?? []) {
        if (nearness(candidate, lower) > 2) continue
        const spelled = lead + (core[0] === core[0]!.toLowerCase() ? candidate : candidate[0]!.toUpperCase() + candidate.slice(1)) + tail
        const score = ctcScore(probs, classes, from, to, sequence(spelled)) + words.alpha * Math.log10(words.counts.get(candidate)! + 1)
        if (score > best) {
          best = score
          pick = spelled
        }
      }
    }
    if (pick === null) return read
    const p = read.reduce((s, c) => s + c.p, 0) / read.length
    const first = read[0]!.from
    const span = read.at(-1)!.to + 1 - first
    const letters = [...pick]
    return letters.map((char, i) => ({ char, p, from: first + Math.floor((i * span) / letters.length), to: first + Math.max(0, Math.floor(((i + 1) * span) / letters.length) - 1) }))
  }
  for (const c of chars) {
    if (c.char === ' ') {
      flush()
      out.push(c)
    } else word.push(c)
  }
  flush()
  return out
}
