import { describe, expect, it } from 'vitest'
import { isMobileDevice, lineReaders, wasmThreads } from './threads'

describe('wasmThreads', () => {
  it('runs one thread without cross-origin isolation', () => {
    expect(wasmThreads({ isolated: false, cores: 8, mobile: false })).toBe(1)
  })
  it('gives phones two threads, whatever their cores (big.LITTLE)', () => {
    expect(wasmThreads({ isolated: true, cores: 8, mobile: true })).toBe(2)
    expect(wasmThreads({ isolated: true, cores: 1, mobile: true })).toBe(1)
  })
  it('gives desktops up to four', () => {
    expect(wasmThreads({ isolated: true, cores: 12, mobile: false })).toBe(4)
    expect(wasmThreads({ isolated: true, cores: 2, mobile: false })).toBe(2)
    expect(wasmThreads({ isolated: true, cores: undefined, mobile: false })).toBe(1)
  })
})

describe('isMobileDevice', () => {
  it('trusts the client hint, else the user agent', () => {
    expect(isMobileDevice({ userAgent: 'X', userAgentData: { mobile: true } })).toBe(true)
    expect(isMobileDevice({ userAgent: 'Mozilla/5.0 (Linux; Android 10; K) Mobile Safari/537.36' })).toBe(true)
    expect(isMobileDevice({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' })).toBe(true)
    expect(isMobileDevice({ userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/158.0' })).toBe(false)
  })
})

describe('lineReaders', () => {
  it('starts no readers of their own on small devices', () => {
    expect(lineReaders({ cores: 2, mobile: true, memory: 8 })).toBe(0)
    expect(lineReaders({ cores: undefined, mobile: false })).toBe(0)
  })
  it('starts none with under 4 GB, or on a phone that does not say', () => {
    expect(lineReaders({ cores: 8, mobile: true, memory: 2 })).toBe(0)
    expect(lineReaders({ cores: 8, mobile: true })).toBe(0)
  })
  it('gives one reader for every two cores, three with 4 GB and four with more', () => {
    expect(lineReaders({ cores: 8, mobile: true, memory: 4 })).toBe(3)
    expect(lineReaders({ cores: 8, mobile: true, memory: 8 })).toBe(4)
    expect(lineReaders({ cores: 12, mobile: false })).toBe(4)
    expect(lineReaders({ cores: 4, mobile: false, memory: 8 })).toBe(2)
  })
})
