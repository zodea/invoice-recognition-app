import { describe, expect, it } from 'vitest'
import type { Ledger } from '../../src/lib/invoice-domain'
import type { PaymentInvoiceLink } from '../../src/lib/payment-invoice-links'
import type { PaymentRow } from '../../src/lib/payment-types'
import { collectSupplierLedgerActivity, summarizeBuyerReconciliation, summarizeSiteReconciliation } from '../../src/lib/site-reconciliation'

const payment = (id: string, total: number, fields: Partial<PaymentRow> = {}): PaymentRow =>
  ({ id, total, date: '2026-11-01', seller: '材料公司', buyer: '建设公司', project: '北区', ...fields })
const link = (paymentId: string, ledgerKey: string, allocatedAmount: number): PaymentInvoiceLink =>
  ({ id: [paymentId, ledgerKey].join('/'), paymentId, ledgerKey, allocatedAmount, createdAt: '' })

describe('工地、分供方与购买方对账', () => {
  it('逐分拆分跨工地发票和多票付款，余款按流水归属，按主键去重计数', () => {
    const ledger: Ledger = {
      A: { total: '10.00', validTax: 0.56, seller: '金属厂', buyer: '甲方', allocation: '多工地分配',
        projectAllocations: [{ project: '东区', total: 3.33 }, { project: '西区', total: 3.33 }] },
      B: { total: '4.000', validTax: 0.22, seller: '材料公司', buyer: '甲方', project: '东区' },
    }
    const payments = [payment('p', 11.01), payment('q', 0.01)]
    const links = [link('p', 'A', 5), link('q', 'A', 0.01), link('p', 'B', 4)]
    const { totals, sites } = summarizeSiteReconciliation(ledger, payments, links)
    expect(totals).toMatchObject({ invoiced: 14, paid: 11.02, unpaid: 2.98, siteCount: 4, supplierCount: 2, invoiceCount: 2, paymentCount: 2 })
    expect(sites.find(row => row.project === '东区')).toMatchObject({ invoiced: 7.33, paid: 5.67, unpaid: 1.66, invoiceCount: 2 })
    const east = sites.find(row => row.project === '东区')!
    expect(east.suppliers.find(row => row.supplier === '金属厂')).toMatchObject({
      invoiced: 3.33, paid: 1.67, invoices: [{ key: 'A', invoiced: 3.33, paid: 1.67 }],
    })
    for (const site of sites) {
      const detailPaid = site.suppliers.flatMap(row => row.payments).reduce((sum, part) => sum + Math.round(part.paid * 100), 0)
      expect(detailPaid).toBe(Math.round(site.paid * 100))
    }
    expect(sites.find(row => row.project === '待分配')).toMatchObject({ invoiced: 3.34, paid: 1.67 })
    expect(sites.find(row => row.project === '北区')).toMatchObject({ invoiced: 0, paid: 2.01, unpaid: 0, netBalance: -2.01 })
    expect(summarizeBuyerReconciliation(ledger, payments, links)).toMatchObject([
      { buyer: '甲方', invoiceCount: 2, invoiced: 14, validTax: 0.78, paid: 9.01, unpaid: 4.99 },
      { buyer: '建设公司', invoiceCount: 0, paid: 2.01, unpaid: 0, netBalance: -2.01 },
    ])
  })

  it('连续小额核销最终逐工地结清，别名归并后同一张票在同工地只计一次', () => {
    const ledger: Ledger = { tiny: { total: 0.03, buyer: '旧购买方', allocation: '多工地分配',
      projectAllocations: ['一期', '旧一期', '二期'].map(project => ({ project, total: 0.01 })) } }
    const payments = ['p1', 'p2', 'p3'].map(id => payment(id, 0.01, { linkedLedgerKey: 'tiny' }))
    const options = { resolveProject: (name: string) => name === '旧一期' ? '一期' : name, resolveBuyer: () => '新购买方' }
    const result = summarizeSiteReconciliation(ledger, payments, [], options)
    expect(result.totals).toMatchObject({ invoiced: 0.03, paid: 0.03, unpaid: 0, invoiceCount: 1, paymentCount: 3 })
    expect(result.sites).toMatchObject([
      { project: '一期', invoiced: 0.02, paid: 0.02, progressPct: 100, invoiceCount: 1 },
      { project: '二期', invoiced: 0.01, paid: 0.01, progressPct: 100, invoiceCount: 1 },
    ])
    expect(summarizeBuyerReconciliation(ledger, payments, [], options)[0]).toMatchObject({ buyer: '新购买方', paid: 0.03 })
  })

  it('排除已全额红冲蓝票、配对红票和作废票，部分红冲按有符号金额入账', () => {
    const ledger: Ledger = {
      blue: { number: '12345678', total: 150, validTax: 12, invoiceStatus: '全额红冲' },
      red: { total: -150, redOffsetTargetNumber: '12345678' },
      void: { total: 999, invoiceStatus: '已作废' },
      abnormal: { total: 500, invoiceStatus: '异常' },
      partial: { total: 100, validTax: 6.01, project: '二期', invoiceStatus: '部分红冲' },
      credit: { total: -35.12, validTax: -2.06, project: '二期' },
    }
    const payments = [payment('paid', 25.01, { project: '预付工地', buyer: '' })]
    const links = [link('paid', 'blue', 25.01)]
    const site = summarizeSiteReconciliation(ledger, payments, links)
    expect(site.totals).toMatchObject({ invoiced: 64.88, paid: 25.01, unpaid: 39.87, invoiceCount: 2 })
    expect(site.sites.map(row => row.project)).toEqual(['二期', '预付工地'])
    expect(summarizeBuyerReconciliation(ledger, payments, links)).toMatchObject([
      { buyer: '未归属公司', invoiced: 64.88, validTax: 3.95, paid: 25.01, unpaid: 39.87 },
    ])
  })

  it('按全称、简称、开票名和别名精确匹配，跨厂家核销只计本户份额', () => {
    const supplier = { name: 'ＡＢ 材料公司', shortName: '材料', invoiceName: '材料开票', aliases: ['一号厂家'] }
    const ledger: Ledger = Object.fromEntries(['AB材料公司', '材　料', '材料 开票', '一 号厂家', '材料二厂'].map((seller, index) =>
      [String(index), { seller, total: 10.01, project: '东区' }]))
    ledger.void = { seller: '材料', total: 88, invoiceStatus: '作废' }
    const payments = [payment('merge', 20, { seller: '材 料' }), payment('other', 3, { seller: '代理收款方' })]
    const links = [link('merge', '0', 7.01), link('merge', '4', 10.01), link('other', '3', 3)]
    const activity = collectSupplierLedgerActivity(supplier, ledger, payments, links)
    expect(activity).toMatchObject({ totalInvoiced: 40.04, totalPaid: 12.99, unpaidBalance: 27.05 })
    expect(activity.invoices.map(row => row.key)).toEqual(['0', '1', '2', '3', 'void'])
    expect(activity.invoices.at(-1)?.excludedReason).toBeTruthy()
    expect(activity.payments).toEqual(payments)
    expect(activity.paymentAmounts.get('merge')).toBe(9.99)
    expect(summarizeSiteReconciliation(ledger, payments, links, { suppliers: [supplier] }).totals.supplierCount).toBe(2)
  })

  it('旧关联和已核销速记可读，重复流水、附件、流入、合计和已转入速记不重复计款', () => {
    const ledger = { A: { total: 9.99 } }
    const payments = [
      payment('real', 10, { linkedLedgerKey: 'A' }), payment('copy', 20, { duplicateOf: 'real' }),
      payment('in', 40, { entryCategory: 'inflow' }), payment('total', 90, { recordType: '合计' }),
      payment('file', 30, { supplementOnly: true }),
    ]
    const journals = [payment('j', 0.03, { linkedLedgerKey: 'A' }), payment('real', 10, { transferredPaymentId: 'real' }), payment('仅速记', 100)]
    const { totals } = summarizeSiteReconciliation(ledger, payments, [link('file', 'A', 30), link('orphan', 'A', 100)], { journals })
    expect(totals).toMatchObject({ invoiced: 9.99, paid: 10.03, unpaid: 0, netBalance: -0.04, paymentCount: 2, progressPct: 100.4 })
  })

  it('共用简称保留台账原名，代付可查看原流水并区分实际归入本户的金额', () => {
    const suppliers = [{ name: '甲材料厂', shortName: '供货组' }, { name: '乙材料厂', aliases: ['供货组'] }]
    const ledger = { ambiguous: { seller: '供货组', total: 12 }, bill: { seller: '乙材料厂', total: 15 } }
    const payments = [payment('proxy', 15, { seller: '甲材料厂', linkedLedgerKey: 'bill' })]
    const overview = summarizeSiteReconciliation(ledger, payments, [], { suppliers })
    expect(overview.sites[0]?.suppliers.map(row => row.supplier)).toEqual(['乙材料厂', '供货组'])
    const first = collectSupplierLedgerActivity(suppliers[0]!, ledger, payments, [], { suppliers })
    expect(first).toMatchObject({ totalInvoiced: 0, totalPaid: 0, payments })
    const second = collectSupplierLedgerActivity(suppliers[1]!, ledger, payments, [], { suppliers })
    expect(second).toMatchObject({ totalInvoiced: 15, totalPaid: 15, payments })
  })

  it('历史错误分摊及零元多工地票的实付保留在待分配，负数分摊逐分相等', () => {
    const ledger: Ledger = {
      bad: { total: 10, allocation: '多工地分配', projectAllocations: [{ project: '甲', total: 11 }] },
      zero: { total: 0, allocation: '多工地分配', projectAllocations: [{ project: '甲', total: 0 }, { project: '乙', total: 0 }] },
      refund: { total: -0.03, allocation: '多工地分配', projectAllocations: [{ project: '甲', total: -0.01 }, { project: '乙', total: -0.02 }] },
    }
    const payments = [payment('p', 2, { linkedLedgerKey: 'zero' }), payment('r', -0.03, { linkedLedgerKey: 'refund' })]
    const { sites, totals } = summarizeSiteReconciliation(ledger, payments, [])
    expect(totals).toMatchObject({ invoiced: 9.97, paid: 1.97, unpaid: 8 })
    expect(sites.find(row => row.project === '待分配')).toMatchObject({ invoiced: 10, paid: 2 })
    expect(sites.find(row => row.project === '甲')).toMatchObject({ invoiced: -0.01, paid: -0.01 })
  })
})
