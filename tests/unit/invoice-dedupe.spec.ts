import { expect, it } from 'vitest'
import { confirmedDuplicateInvoices, isDuplicateInvoice, markInvoiceDuplicates } from '../../src/lib/invoice-dedupe.ts'

const fields = { number: '26000000000000000001', date: '2026-11-01', docType: '普通发票',
  seller: '测试建材', buyer: '测试采购', amount: 100, tax: 6, total: 106 }
const invoice = (id: string, overrides = {}) => ({ id, name:id+'.pdf', fields: { ...fields, ...overrides }, status: 'done', include: true })

it('同号、同日、票面相同才自动去重，保留异号、改额或缺字段的票', () => {
  const first = invoice('a')
  const copy = invoice('b', { total: '￥106.00' })
  const other = invoice('c', { number: '26000000000000000002' })
  const short = invoice('d', { date: '' })
  const rows = [first, copy, other, short]
  expect(confirmedDuplicateInvoices(rows)).toEqual([copy])
  expect(markInvoiceDuplicates(rows)).toBe(1)
  expect(copy.include).toBe(false)
  expect(other.include).toBe(true)
  expect(isDuplicateInvoice(first, copy)).toBe(true)
  for (const entry of [other, short, invoice('e', { total: 105 }), invoice('f', { date: '2026-11-02' })]) {
    expect(isDuplicateInvoice(first, entry)).toBe(false)
  }
})
