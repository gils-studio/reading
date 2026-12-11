import { describe, expect, it } from 'vitest'
import { countLetters, ctcAlign, letterBeam, letterChance, lettersOf } from './letters'
import { ctcDecode } from './paddle'

const dict = [...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789']
const classes = dict.length + 2
const SPACE = dict.length + 1
const at = (c: string) => (c === '-' ? 0 : c === ' ' ? SPACE : dict.indexOf(c) + 1)

/** A reader's output: each frame one character sure at 0.9, or two with their shares; a blank between frames. */
function output(frames: Array<string | [string, number, string, number]>) {
  const steps = frames.length * 2
  const probs = new Float32Array(steps * classes).fill(0.0005)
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

const text = (chars: Array<{ char: string }>) => chars.map((c) => c.char).join('')
const recipes = lettersOf(countLetters(Array.from({ length: 20 }, () => ['200 g Mehl', '2 Eier', 'Mehl sieben', '100 g Zucker']).flat(), { order: 4, least: 2 }))

describe('the letter model', () => {
  it('counts letters in lower case and digits as one class', () => {
    const counts = countLetters(['Mehl 250', 'mehl 100'], { order: 3, least: 1 })
    const after = counts.contexts.find(([context]) => context === 'me')!
    expect(after[1]).toBe('h')
    expect(after[2]).toEqual([2])
    expect(counts.contexts.find(([context]) => context === '00')![1]).toContain('0')
  })

  it('makes a letter it saw after a context likelier than one it did not', () => {
    expect(letterChance(recipes, '\nme', 'h')).toBeGreaterThan(10 * letterChance(recipes, '\nme', 'c'))
  })
})

describe('letterBeam', () => {
  it('reads what the time steps say clearly, as greedy decoding does', () => {
    const { probs, steps } = output([...'Mehl'])
    expect(text(letterBeam(probs, steps, classes, dict, recipes))).toBe(text(ctcDecode(probs, steps, classes, dict)))
  })

  it('takes the spelling the texts know where the time steps waver', () => {
    const { probs, steps } = output(['M', 'e', ['c', 0.5, 'h', 0.4], 'l'])
    expect(text(ctcDecode(probs, steps, classes, dict))).toBe('Mecl')
    expect(text(letterBeam(probs, steps, classes, dict, recipes))).toBe('Mehl')
  })

  it('keeps the reading where the time steps are sure, known or not', () => {
    const { probs, steps } = output([...'Mecl'])
    expect(text(letterBeam(probs, steps, classes, dict, recipes))).toBe('Mecl')
  })

  it('places each letter on its time steps', () => {
    const { probs, steps } = output(['M', 'e', ['c', 0.5, 'h', 0.4], 'l'])
    const chars = letterBeam(probs, steps, classes, dict, recipes)
    expect(chars.map((c) => c.from)).toEqual([0, 2, 4, 6])
    expect(chars[2]!.p).toBeCloseTo(0.4)
  })

  it('keeps a doubled letter that has a blank between', () => {
    const { probs, steps } = output([...'Kaffee'])
    expect(text(letterBeam(probs, steps, classes, dict, recipes))).toBe('Kaffee')
  })
})

describe('ctcAlign', () => {
  it('finds the frames of each letter', () => {
    const { probs, steps } = output([...'ab'])
    expect(ctcAlign(probs, steps, classes, [at('a'), at('b')])).toEqual([[0, 0], [2, 2]])
  })
})
