import { describe, expect, it } from 'vitest'
import { ctcDecode } from './paddle'
import { ctcScore, knownWords, nearness, wordsOf } from './words'

const dict = [...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789']
const classes = dict.length + 2
const SPACE = dict.length + 1

/**
 * A reader's output for `frames`: each frame one character (or ' ', or '-' for blank), sure at
 * 0.9, or two characters with their shares (`['c', 0.55, 'e', 0.4]`); a blank between frames.
 */
function output(frames: Array<string | [string, number, string, number]>) {
  const steps = frames.length * 2
  const probs = new Float32Array(steps * classes).fill(0.0005)
  const at = (c: string) => (c === '-' ? 0 : c === ' ' ? SPACE : dict.indexOf(c) + 1)
  frames.forEach((f, i) => {
    const t = 2 * i
    if (typeof f === 'string') probs[t * classes + at(f)] = 0.9
    else {
      probs[t * classes + at(f[0])] = f[1]
      probs[t * classes + at(f[2])] = f[3]
    }
    probs[(t + 1) * classes] = 0.95
  })
  return { probs, steps }
}

const read = (frames: Parameters<typeof output>[0], counts: Record<string, number>) => {
  const { probs, steps } = output(frames)
  const chars = ctcDecode(probs, steps, classes, dict)
  return { chars, after: knownWords(chars, probs, steps, classes, dict, wordsOf(new Map(Object.entries(counts)))) }
}
const text = (chars: Array<{ char: string }>) => chars.map((c) => c.char).join('')

/** Handwriting read against known words (brodelbuch#349). */
describe('known words', () => {
  it('measures edit distance up to a bound', () => {
    expect(nearness('zucker', 'zuckcr')).toBe(1)
    expect(nearness('mehl', 'mehl')).toBe(0)
    expect(nearness('butter', 'bu')).toBe(3)
  })

  it('scores the spelling the time steps say best highest', () => {
    const { probs, steps } = output(['a', 'b'])
    const ab = ctcScore(probs, classes, 0, steps, [1, 2])
    expect(ab).toBeGreaterThan(ctcScore(probs, classes, 0, steps, [1, 3]))
    expect(ab).toBeGreaterThan(ctcScore(probs, classes, 0, steps, [1]))
  })

  it('takes a known word when the reader nearly read it, keeping its case and confidence', () => {
    const { chars, after } = read(['2', ' ', 'Z', 'u', 'c', 'k', ['c', 0.5, 'e', 0.45], 'r'], { zucker: 5000 })
    expect(text(chars)).toBe('2 Zuckcr')
    expect(text(after)).toBe('2 Zucker')
    const p = (word: typeof chars) => word.slice(2).reduce((s, c) => s + c.p, 0) / 6
    expect(p(after)).toBeCloseTo(p(chars))
  })

  it('keeps what the reader read sure, known words and numbers', () => {
    expect(text(read(['M', 'a', 'x', 'i'], { mais: 5000 }).after)).toBe('Maxi')
    expect(text(read(['m', 'e', 'h', 'l'], { mehl: 5000, mohl: 1 }).after)).toBe('mehl')
    expect(text(read(['1', '2', 'o', 'g'], { zog: 5000 }).after)).toBe('12og')
  })
})
