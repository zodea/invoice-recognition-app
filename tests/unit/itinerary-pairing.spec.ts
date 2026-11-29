import { describe, expect, it } from 'vitest'
import { canPairWithItinerary, supplementInvoiceCandidates } from '../../src/lib/invoice-supplements'

const trip = { name: '2026-10-29-行程单.pdf', fields: { docType: '行程单', date: '2026-10-29', total: 52.2 } }

describe('行程单只与出行类发票配对', () => {
  it('识别出行类发票', () => {
    expect(canPairWithItinerary({ seller: '滴滴出行科技有限公司', service: '*运输服务*客运服务费' })).toBe(true)
    expect(canPairWithItinerary({ seller: '乐清市欣博塑料件厂', service: '波纹管接头 AD' })).toBe(false)
    expect(canPairWithItinerary({ docType: '医疗票据', service: '门诊交通' })).toBe(false)
  })
  it('同日同额的材料发票不作为行程单候选', () => {
    const ledger = {
      a: { number: 'a', date: '2026-10-29', total: 52.2, seller: '乐清市欣博塑料件厂', service: '波纹管接头 AD' },
      b: { number: 'b', date: '2026-10-29', total: 52.2, seller: '南京领行科技股份有限公司', service: '*运输服务*客运服务费' },
    }
    const keys = supplementInvoiceCandidates(trip, ledger).map(c => c.entry.key)
    expect(keys).toEqual(['b'])
  })
  it('明确关联票号时仍允许配对', () => {
    const ledger = { a: { number: '26332000000938120671', date: '2026-10-29', total: 52.2, seller: '乐清市欣博塑料件厂' } }
    const doc = { ...trip, fields: { ...trip.fields, relatedInvoiceNumber: '26332000000938120671' } }
    expect(supplementInvoiceCandidates(doc, ledger)).toHaveLength(1)
  })
})
