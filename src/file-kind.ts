/**
 * What a file handed to fundus really is, from its first bytes (fundus#251). A declared type and a
 * name are what the sending app claims: a mail app calls a PDF `application/octet-stream`, Android
 * often gives `.xml` no type at all, and a file named `.pdf` may hold anything. The bytes decide.
 */

/**
 * `heic` is recognised only to be refused with its own note: the browser cannot decode it, so the
 * reading could not make a page of it.
 */
export type FileKind = 'pdf' | 'jpeg' | 'png' | 'webp' | 'heic' | 'xml' | 'unknown'

/** Bytes read from the start of a file; enough for every signature below. */
export const KIND_PROBE_BYTES = 1024

/** HEIF brands of HEIC photos (iPhones, some Android cameras); `avif` is another format. */
const HEIC_BRANDS = new Set(['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'mif1', 'msf1'])

const ascii = (bytes: Uint8Array, from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to))

/** The kind of a file from its first bytes (`KIND_PROBE_BYTES` suffice). */
export function fileKind(head: Uint8Array): FileKind {
  if (head[0] === 0xFF && head[1] === 0xD8 && head[2] === 0xFF) return 'jpeg'
  if (ascii(head, 0, 8) === '\x89PNG\r\n\x1A\n') return 'png'
  if (ascii(head, 0, 4) === 'RIFF' && ascii(head, 8, 12) === 'WEBP') return 'webp'
  if (ascii(head, 4, 8) === 'ftyp' && HEIC_BRANDS.has(ascii(head, 8, 12))) return 'heic'
  // PDF readers (pdf.js too) accept a header after some junk within the first kilobyte.
  if (ascii(head, 0, KIND_PROBE_BYTES).includes('%PDF-')) return 'pdf'
  if (looksLikeXml(head)) return 'xml'
  return 'unknown'
}

/** XML starts with a declaration, a comment or an element, after an optional UTF-8 BOM and blanks. */
function looksLikeXml(head: Uint8Array): boolean {
  let i = head[0] === 0xEF && head[1] === 0xBB && head[2] === 0xBF ? 3 : 0
  while (i < head.length && (head[i] === 0x20 || head[i] === 0x09 || head[i] === 0x0A || head[i] === 0x0D)) i++
  if (head[i] !== 0x3C) return false
  const next = head[i + 1]
  if (next === undefined) return false
  // `<?xml`, `<!--`, `<!DOCTYPE` or a start tag (a letter, `_` or `:`).
  const lower = next | 0x20
  return next === 0x3F || next === 0x21 || next === 0x5F || next === 0x3A || (lower >= 0x61 && lower <= 0x7A)
}

/** The kind of a file by its bytes; see `fileKind`. */
export async function sniffFile(file: Blob): Promise<FileKind> {
  return fileKind(new Uint8Array(await file.slice(0, KIND_PROBE_BYTES).arrayBuffer()))
}
