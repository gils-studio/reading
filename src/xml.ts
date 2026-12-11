/**
 * XML files on the device: the e-invoice a PDF carries (pdf.ts) and a bare XRechnung `.xml` picked
 * from the files (fundus#162). This only decodes the bytes and looks for an invoice's root element;
 * the understanding layer parses it.
 */

/** The root element of a CII or UBL invoice. */
export const INVOICE_ROOT = /<(?:[\w.-]+:)?(?:CrossIndustryInvoice|CrossIndustryDocument|Invoice|CreditNote)[\s>]/
/** An invoice's XML is some kilobytes; anything far larger is no invoice we read. */
export const MAX_XML = 8 * 1024 * 1024

/** XML bytes as text, in the encoding its declaration names (UTF-8 when none; a BOM wins). */
export function decodeXml(bytes: Uint8Array): string {
  const bom = bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF
  const declared = bom ? 'utf-8' : /^\s*<\?xml[^>]*encoding=["']([\w.:-]+)["']/.exec(new TextDecoder('latin1').decode(bytes.subarray(0, 200)))?.[1]
  try {
    return new TextDecoder(declared ?? 'utf-8').decode(bytes)
  } catch {
    return new TextDecoder('utf-8').decode(bytes)
  }
}

/**
 * The text of an XML file that holds an e-invoice's root, or null: too large, or no invoice (any
 * other XML). Understanding parses and checks it properly.
 */
export async function invoiceXmlOf(file: Blob): Promise<string | null> {
  if (file.size > MAX_XML) return null
  const xml = decodeXml(new Uint8Array(await file.arrayBuffer()))
  return INVOICE_ROOT.test(xml) ? xml : null
}
