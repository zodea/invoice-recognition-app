import { describe, expect, it } from 'vitest'
import { parseInvoice } from '../../src/lib/invoice-parse.ts'
import { invoiceTypes } from '../../src/lib/invoice-workspace-fields.ts'
import { loadLedger, markPrintedInvoices, recordInvoices } from '../../src/lib/invoice-ledger-state.ts'
import { installAppStorage } from '../../src/lib/app-storage.ts'
import { invoiceActions, invoiceStore } from '../../src/invoiceStore.ts'

const special = '电子发票（增值税专用发票）'
const ordinary = '电子发票（普通发票）'
const fields = { number: '26000000000000000001', date: '2026-01-01', buyer: '购方甲', seller: '销方乙', total: 106 }

describe('票面票种识别', () => {
  it.each([
    [special + '\n备注：原普通发票已退回', special, '专用发票'],
    [ordinary + '\n备注：另附' + special, ordinary, '普通发票'],
    [[...special].join(' '), special, '专用发票'],
    [[...ordinary].join('\n') + '\n备 注：参见增值税电子专用发票', ordinary, '普通发票'],
    ['数电发票\n( 增值税普通发票 )', ordinary, '普通发票'],
    ['电子发票\n增 值 税 普 票\n备注：上期专用发票', ordinary, '普通发票'],
    ['数电发票 增 值 税 专 票', special, '专用发票'],
    ['数电 增值税普票', ordinary, '普通发票'],
    ['电子发票\n备注：增值税普票', ordinary, '普通发票'],
    ['电子发票', '电子发票', ''],
    ['数电', '数电', ''],
    ['专用发票', '专用发票', '专用发票'],
    ['普通发票', '普通发票', '普通发票'],
    ['医疗门诊收费票据\n备注：普通发票', '医疗票据', ''],
    ['无票种信息', '', ''],
  ])('%s', (text, type, taxKind) => {
    expect(parseInvoice(text)).toMatchObject({ type, taxKind })
  })

  it.each(invoiceTypes.slice(0, 8))('逐字排版仍输出标准票种 %s', type => {
    expect(parseInvoice([...type].join(' '))).toMatchObject({
      type, taxKind: type.includes('专用') ? '专用发票' : type.includes('普通') ? '普通发票' : '',
    })
  })
})

describe('台账票种', () => {
  it.each([
    [special, '专用发票', special],
    ['增值税电子普通发票', '普通发票', '增值税电子普通发票'],
    ['电子发票', '普通发票', ordinary],
    ['数电', '专用发票', special],
    ['电子发票', '', '电子发票'],
    ['', '普通发票', '普通发票'],
    ['', '', '增值税发票'],
  ])('打印及批次登记保留 %s / %s', (type, taxKind, expected) => {
    const invoice = { id: '1', name: '样票.pdf', fields: { ...fields, type, taxKind, docType: '增值税发票' } }
    for (const record of [markPrintedInvoices, recordInvoices]) {
      expect(record({}, [invoice]).ledger[fields.number]).toMatchObject({ type: expected, taxKind })
    }
    const reviewed = { ...fields, type: ordinary, taxKind: '普通发票', reviewedAt: fields.date }
    expect(markPrintedInvoices({ [fields.number]: reviewed }, [invoice]).ledger[fields.number])
      .toMatchObject({ type: ordinary, taxKind: '普通发票' })
  })

  it('复核票种同步到持久化台账与同号票据，其他编辑保留税类', async () => {
    const values = new Map<string, string>()
    installAppStorage({ getItem: key => values.get(key) ?? null, setItem: (k, v) => values.set(k, v), removeItem: k => values.delete(k) })
    try {
      await invoiceActions.addFiles(['同号甲', '同号乙', '其他'].map(name => new File([], name + '.png')))
      const original = { ...fields, type: '电子发票', taxKind: '普通发票' }
      invoiceStore.ledger = { [fields.number]: { ...original } }
      for (const inv of invoiceStore.invoices) inv.fields = { ...original }
      invoiceStore.invoices[2]!.fields.number = '26000000000000000002'
      expect(invoiceActions.saveReviewedInvoice(fields.number, { remark: '核对金额' }).ok).toBe(true)
      expect(loadLedger()[fields.number]?.taxKind).toBe('普通发票')
      for (const [type, taxKind] of [[special, '专用发票'], [ordinary, '普通发票'], ['铁路电子客票', '']] as const) {
        expect(invoiceActions.saveReviewedInvoice(fields.number, { type }).ok).toBe(true)
        expect(loadLedger()[fields.number]).toMatchObject({ type, taxKind })
        for (const inv of invoiceStore.invoices.slice(0, 2)) expect(inv.fields).toMatchObject({ type, taxKind })
        expect(invoiceStore.invoices[2]!.fields).toMatchObject({ type: '电子发票', taxKind: '普通发票' })
      }
    } finally {
      invoiceActions.clearAll()
      invoiceStore.ledger = {}
      installAppStorage()
    }
  })
})
