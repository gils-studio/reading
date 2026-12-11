import { describe, expect, it } from 'vitest'
import { ownCharacters } from '../scripts/assets.mjs'

describe('ownCharacters', () => {
  it('keeps the characters of our own list, fractions included', () => {
    expect(ownCharacters(['½', '¼', 'ä', '°'], ['½', '¼', 'ä', '°'])).toEqual(['½', '¼', 'ä', '°'])
  })
  it('folds fullwidth forms to their own character and drops scripts we do not read', () => {
    expect(ownCharacters(['Ａ', '漢', '—'], ['A'])).toEqual(['A', null, '—'])
  })
})
