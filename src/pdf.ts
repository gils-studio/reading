import type { PDFDocumentProxy } from 'pdfjs-dist'
import { toBlob, type PreparedImage } from './image'
import { layoutText, tidyLayout, type TextRun } from './layout'
import { decodeXml, INVOICE_ROOT, MAX_XML } from './xml'

/** One page of an imported PDF: its picture, and its text if the PDF has a text layer. */
export interface PdfPage extends PreparedImage {
  /** null when the page has no usable text layer (a scanned PDF) and needs OCR. */
  text: string | null
}

/**
 * The modern pdf.js build needs Iterator helpers (Chrome 122, Safari 18.4). Older browsers, such as
 * the Chrome 119 on our slowest test phone, get the legacy build with polyfills: with the modern one
 * every PDF import failed there ("Iterator is not defined", fundus#77). The legacy build itself
 * expects Promise.withResolvers (Chrome 119), which WebView 116 lacks (fundus#251): our polyfills go
 * in first, in the page and in the worker (pdf-polyfills.ts, pdf-legacy.worker.ts).
 */
const modern = typeof (globalThis as { Iterator?: { prototype?: { map?: unknown } } }).Iterator?.prototype?.map === 'function'

let lib: Promise<typeof import('pdfjs-dist')> | null = null
function pdfjs() {
  lib ??= (modern
    ? Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url')])
    : import('./pdf-polyfills').then(() => Promise.all([
        import('pdfjs-dist/legacy/build/pdf.mjs') as Promise<typeof import('pdfjs-dist')>,
        import('./pdf-legacy.worker?worker&url'),
      ]))
  ).then(([mod, worker]) => {
    mod.GlobalWorkerOptions.workerSrc = worker.default
    return mod
  })
  return lib
}

/** Below this many letters a page counts as an image without text layer. */
const MIN_TEXT = 25

export interface OpenPdf {
  count: number
  page: (index: number) => Promise<PdfPage>
  /** The XML of the e-invoice the PDF carries (ZUGFeRD, Factur-X; fundus#82), or null. */
  invoiceXml: () => Promise<string | null>
  close: () => Promise<void>
}

export async function openPdf(file: Blob): Promise<OpenPdf> {
  const { getDocument } = await pdfjs()
  const task = getDocument({ data: new Uint8Array(await file.arrayBuffer()) })
  const pdf: PDFDocumentProxy = await task.promise
  return {
    count: pdf.numPages,
    page: (index) => renderPage(pdf, index + 1),
    invoiceXml: () => invoiceXml(pdf).catch(() => null),
    close: () => task.destroy(),
  }
}

/** Names the standards give the invoice's file: Factur-X and ZUGFeRD 2.1+, ZUGFeRD 2.0, ZUGFeRD 1, XRechnung. */
const INVOICE_FILE = /^(?:factur-x|zugferd-invoice|ZUGFeRD-invoice|xrechnung)\.xml$/i

/**
 * The embedded file that holds the invoice: one of the standard names first, else any XML file whose
 * root is an invoice. Read from the PDF's EmbeddedFiles, as ZUGFeRD and Factur-X require.
 */
async function invoiceXml(pdf: PDFDocumentProxy): Promise<string | null> {
  const attachments = await pdf.getAttachments()
  if (!attachments) return null
  const entries = (attachments instanceof Map ? [...attachments.entries()] : Object.entries(attachments as Record<string, { filename: string, content?: Uint8Array | null }>))
    .filter(([, a]) => /\.xml$/i.test(a.filename))
    .sort(([, a], [, b]) => Number(INVOICE_FILE.test(b.filename)) - Number(INVOICE_FILE.test(a.filename)))
  for (const [id, attachment] of entries) {
    const bytes = attachment.content ?? await pdf.getAttachmentContent(id)
    if (!bytes || bytes.length > MAX_XML) continue
    const xml = decodeXml(bytes)
    // A plain XML attachment of another kind is passed over; understanding checks the root again.
    if (INVOICE_ROOT.test(xml)) return xml
  }
  return null
}

async function renderPage(pdf: PDFDocumentProxy, number: number): Promise<PdfPage> {
  const page = await pdf.getPage(number)
  try {
    const content = await page.getTextContent()
    const text = tidyLayout(layoutText(content.items.filter((item) => 'str' in item) as TextRun[]))

    const base = page.getViewport({ scale: 1 })
    const scale = Math.min(3, 2200 / Math.max(base.width, base.height))
    const viewport = page.getViewport({ scale })
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(viewport.width)
    canvas.height = Math.round(viewport.height)
    await page.render({ canvas, viewport, background: '#ffffff' }).promise
    const image = await toBlob(canvas, 'image/webp', 0.82)
    const thumbCanvas = document.createElement('canvas')
    const t = 360 / Math.max(canvas.width, canvas.height)
    thumbCanvas.width = Math.round(canvas.width * t)
    thumbCanvas.height = Math.round(canvas.height * t)
    thumbCanvas.getContext('2d')!.drawImage(canvas, 0, 0, thumbCanvas.width, thumbCanvas.height)
    const thumb = await toBlob(thumbCanvas, 'image/webp', 0.7)
    return { image, thumb, width: canvas.width, height: canvas.height, text: text.replace(/\W/g, '').length >= MIN_TEXT ? text : null }
  } finally {
    page.cleanup()
  }
}
