import { describe, expect, it } from 'vitest'
import { decodeXml, invoiceXmlOf } from './xml'

// Unit tests of recognising XML files picked from the files (fundus#162).

describe('[requirement] XML files from the files are taken when they hold an e-invoice (fundus#162)', () => {
  it('[requirement] takes a CII or UBL invoice and turns other XML away', async () => {
    const ubl = '<?xml version="1.0"?><ubl:Invoice xmlns:ubl="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"><cbc:ID>1</cbc:ID></ubl:Invoice>'
    const cii = '<rsm:CrossIndustryInvoice xmlns:rsm="x"/>'
    expect(await invoiceXmlOf(new Blob([ubl]))).toBe(ubl)
    expect(await invoiceXmlOf(new Blob([cii]))).toBe(cii)
    expect(await invoiceXmlOf(new Blob(['<rss><channel/></rss>']))).toBeNull()
    expect(await invoiceXmlOf(new Blob(['<Invoices><x/></Invoices>']))).toBeNull()
  })

  it('[pinned] decodes in the declared encoding; a byte order mark means UTF-8', () => {
    const latin = new Uint8Array([...new TextEncoder().encode('<?xml version="1.0" encoding="ISO-8859-1"?><a>'), 0xFC, ...new TextEncoder().encode('</a>')])
    expect(decodeXml(latin)).toContain('<a>ü</a>')
    const bom = new Uint8Array([0xEF, 0xBB, 0xBF, ...new TextEncoder().encode('<?xml version="1.0" encoding="ISO-8859-1"?><a>ü</a>')])
    expect(decodeXml(bom)).toContain('<a>ü</a>')
  })
})
