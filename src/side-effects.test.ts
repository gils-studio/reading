// Guards fundus#251 after the move: pdf-polyfills.ts installs its polyfills by a top-level call, and
// apps import it only for that effect. A package.json that claims "sideEffects": false lets Vite drop
// the import, and PDFs break on old WebViews again.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

describe('package side effects', () => {
  it('keeps pdf-polyfills.ts, which works by being imported', () => {
    const flag = pkg.sideEffects
    const kept = flag === undefined || flag === true || (Array.isArray(flag) && flag.some((p: string) => p.includes('pdf-polyfills')))
    expect(kept).toBe(true)
  })
})
