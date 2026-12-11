import { describe, expect, test } from 'vitest'
import { fileKind, sniffFile } from './file-kind'

const bytes = (...parts: Array<string | number[]>) => new Uint8Array(parts.flatMap((p) => (typeof p === 'string' ? [...p].map((c) => c.charCodeAt(0)) : p)))

describe('fileKind', () => {
  /**
   * Requirement: a file shared or picked into fundus is taken by what its bytes are, never by its
   * declared type or name alone. Source: fundus#251 (share to fundus, 2026-12-03). Checks: every
   * kind the capture takes, HEIC told apart for its own note, anything else unknown.
   */
  test('[requirement] tells the kinds fundus takes by their first bytes', () => {
    expect(fileKind(bytes('%PDF-1.7\n'))).toBe('pdf')
    expect(fileKind(bytes([0xFF, 0xD8, 0xFF, 0xE0], 'JFIF'))).toBe('jpeg')
    expect(fileKind(bytes([0x89], 'PNG\r\n', [0x1A], '\n'))).toBe('png')
    expect(fileKind(bytes('RIFF', [0x10, 0, 0, 0], 'WEBPVP8 '))).toBe('webp')
    expect(fileKind(bytes([0, 0, 0, 0x18], 'ftypheic', [0, 0, 0, 0], 'mif1heic'))).toBe('heic')
    expect(fileKind(bytes('<?xml version="1.0" encoding="UTF-8"?><rsm:CrossIndustryInvoice'))).toBe('xml')
    expect(fileKind(bytes('Hello, this is plain text.'))).toBe('unknown')
    expect(fileKind(bytes('PK', [3, 4], 'zip'))).toBe('unknown')
    expect(fileKind(new Uint8Array())).toBe('unknown')
  })

  test('[pinned] a PDF header after some leading bytes is still a PDF, as pdf.js reads it', () => {
    expect(fileKind(bytes('\r\n\r\n%PDF-1.4'))).toBe('pdf')
  })

  test('[pinned] XML after a BOM and blanks, or starting with a comment or an element, is XML', () => {
    expect(fileKind(bytes([0xEF, 0xBB, 0xBF], '<?xml version="1.0"?>'))).toBe('xml')
    expect(fileKind(bytes('\n  <Invoice xmlns="urn:oasis">'))).toBe('xml')
    expect(fileKind(bytes('<!-- XRechnung -->'))).toBe('xml')
    expect(fileKind(bytes('< not a tag'))).toBe('unknown')
    expect(fileKind(bytes('<'))).toBe('unknown')
  })

  test('[pinned] AVIF is not taken for HEIC', () => {
    expect(fileKind(bytes([0, 0, 0, 0x1C], 'ftypavif'))).toBe('unknown')
  })
})

describe('sniffFile', () => {
  /**
   * Requirement: an e-invoice's XML is known as XML without a name or type, which Android often
   * leaves out. Source: fundus#162 (Nils 2026-12-03); checked by name and type until fundus#251.
   */
  test('[requirement] knows an XML file with neither name nor type', async () => {
    expect(await sniffFile(new File(['<?xml version="1.0"?><Invoice/>'], 'download', { type: '' }))).toBe('xml')
    expect(await sniffFile(new File(['<?xml version="1.0"?><Invoice/>'], 'rechnung.XML', { type: 'application/octet-stream' }))).toBe('xml')
  })

  /**
   * Requirement: a file whose bytes are not what it claims is not taken for what it claims.
   * Source: fundus#251. Checks: a text file named and typed as PDF, a PDF typed as octet-stream.
   */
  test('[requirement] decides by the bytes, not by the declared type or name', async () => {
    expect(await sniffFile(new File(['just some text'], 'invoice.pdf', { type: 'application/pdf' }))).toBe('unknown')
    expect(await sniffFile(new File(['%PDF-1.7 ...'], 'attachment', { type: 'application/octet-stream' }))).toBe('pdf')
    expect(await sniffFile(new File([bytes([0xFF, 0xD8, 0xFF, 0xDB])], 'photo.png', { type: 'image/png' }))).toBe('jpeg')
  })
})
