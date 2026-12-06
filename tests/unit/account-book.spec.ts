import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { inferInvoiceAccountBook, inferPaymentAccountBook, invoiceSettlementBadge } from '../../src/lib/account-book.ts'
import { appStorage, installAppStorage } from '../../src/lib/app-storage.ts'
import type { InvoiceFact } from '../../src/lib/invoice-domain.ts'
import type { PaymentRow } from '../../src/lib/payment-types.ts'
import { addReimbursementReceipt, deleteReimbursementReceipt, reimbursementReceiptStore, saveReimbursementReceipts,
  summarizeReimbursementReceipts, updateReimbursementReceipt } from '../../src/lib/reimbursement-receipts.ts'

const buyerArchive = ['建筑工程中心']
const payment: PaymentRow = { id: 'payment-1', date: '2026-05-16', seller: '五金店', total: 32 }
const receipt = { date: '2026-05-16', amount: 10.2, payer: '工程公司', receiver: '经办人', project: '', method: '转账', note: '' }

describe('账本判定优先级', () => {
  it('手工划分优先于核销关联，关联优先于报销迹象', () => {
    for (const accountBook of ['personal', 'project'] as const) {
      expect(inferInvoiceAccountBook({ accountBook, reimbursement: '已报销' }, { hasPaymentLinks: true })).toBe(accountBook)
    }
    expect(inferInvoiceAccountBook({ reimburser: '经办人' }, { hasPaymentLinks: true })).toBe('project')
  })
  it.each<InvoiceFact>([{ reimburser: '经办人' }, { reimbursementDate: '2026-05-16' }, { reimbursement: '已报销' },
    { allocation: '个人报销' }, { expenseTag: '日常报销' }])('个人报销迹象优先于工地 %o', fields => {
    expect(inferInvoiceAccountBook({ ...fields, project: '甲工地' })).toBe('personal')
  })
  it.each<InvoiceFact>([{ project: '甲工地' }, { allocation: '指定工地' }, { projectAllocations: [{ project: '乙工地' }] }])('工程归属 %o', fields => {
    expect(inferInvoiceAccountBook(fields)).toBe('project')
  })
  it('空白和未指定工地使用购方档案兜底', () => {
    expect(inferInvoiceAccountBook({ project: ' 未指定工地 ', buyer: ' 建筑 工程中心' }, { buyerArchive })).toBe('project')
    expect(inferInvoiceAccountBook({ project: ' ', buyer: '其他公司' }, { buyerArchive })).toBe('personal')
    expect(inferInvoiceAccountBook({})).toBe('personal')
  })
  it('显式个人支出优先于关联和转账方式', () => {
    for (const fields of [{ entryCategory: 'personal_expense' }, { allocation: '个人报销' }, { allocation: '个人报账' }]) {
      expect(inferPaymentAccountBook({ ...payment, ...fields, paymentMethod: '银行转账' }, { hasInvoiceLinks: true })).toBe('personal')
    }
  })
  it('识别新旧核销关联、转账及公司付款人', () => {
    expect(inferPaymentAccountBook(payment, { hasInvoiceLinks: true })).toBe('project')
    for (const fields of [{ linkedLedgerKey: '票' }, { paymentMethod: '银行转账' }, { paymentMethod: '对公转账' },
      { payer: '建筑工程中心' }, { payer: '甲有限公司' }, { payer: '施工公司 ' }]) {
      expect(inferPaymentAccountBook({ ...payment, ...fields }, { buyerArchive })).toBe('project')
    }
    expect(inferPaymentAccountBook({ ...payment, payer: '张工', paymentMethod: '微信' }, { buyerArchive })).toBe('personal')
  })
})

describe('发票结算状态', () => {
  it.each([
    [100, 0, '未支付'], [100, 99.99, '部分支付'], [100, 100, '已支付'], [100, 110, '已支付'],
    [-50, 0, '未支付'], [-50, -1, '部分支付'], [-50, -50, '已支付'],
  ] as const)('票面 %s，核销 %s', (invoiceTotal, paidAllocatedTotal, label) => {
    const stats = { invoiceTotal, paidAllocatedTotal, unpaidBalance: invoiceTotal - paidAllocatedTotal }
    expect(invoiceSettlementBadge({ reimbursement: '已报销' }, stats, 'project').label).toBe(label)
  })
  it('个人票仅按报销核对结果展示', () => {
    const stats = { invoiceTotal: 100, paidAllocatedTotal: 100, unpaidBalance: 0 }
    for (const status of ['已报销', '未报销', '未核对']) expect(invoiceSettlementBadge({ reimbursement: status }, stats, 'personal').label).toBe(status)
    expect(invoiceSettlementBadge({}, stats, 'personal').label).toBe('未核对')
  })
})

describe('收款登记', () => {
  const key = 'reimbursementReceipts.v1'
  beforeEach(() => {
    const values = new Map<string,string>()
    installAppStorage({ getItem: k => values.get(k) ?? null, setItem: (k,v) => { values.set(k,v) }, removeItem: k => { values.delete(k) } })
    saveReimbursementReceipts([])
  })
  afterEach(() => { reimbursementReceiptStore.rows = []; installAppStorage(); vi.restoreAllMocks() })
  it('新增、编辑、删除同步持久化，编辑保留来源记录及创建时间', () => {
    const first = addReimbursementReceipt({ ...receipt, linkedPaymentIds: ['pay'] })
    const second = addReimbursementReceipt(receipt)
    expect(second.id).not.toBe(first.id)
    const edited = updateReimbursementReceipt(first.id, { amount: 20.12, note: '补记' })
    expect(edited).toEqual({ ...first, amount: 20.12, note: '补记' })
    expect(JSON.parse(appStorage.getItem(key)!)).toEqual([second, edited])
    deleteReimbursementReceipt(second.id)
    expect(JSON.parse(appStorage.getItem(key)!)).toEqual([edited])
    expect(reimbursementReceiptStore.rows).toEqual([edited])
    expect(() => updateReimbursementReceipt(second.id, { note: '已移除' })).toThrow()
  })
  it('拒绝无效金额、日期、重复编号和存储失败，保留原记录', () => {
    const row = addReimbursementReceipt(receipt)
    for (const amount of [0, -1, 1.001, Infinity, NaN]) expect(() => updateReimbursementReceipt(row.id, { amount })).toThrow()
    expect(() => addReimbursementReceipt({ ...receipt, date: '2026-02-30' })).toThrow()
    expect(() => saveReimbursementReceipts([row, row])).toThrow()
    vi.spyOn(appStorage, 'setItem').mockImplementationOnce(() => { throw Error('写入失败') })
    expect(() => deleteReimbursementReceipt(row.id)).toThrow('写入失败')
    expect(reimbursementReceiptStore.rows).toEqual([row])
    expect(JSON.parse(appStorage.getItem(key)!)).toEqual([row])
  })
  it('逐笔按分累计，排除转入副本、收入、仅附件、重复与合计行，并保留超收差额', () => {
    const rows = [
      { ...payment, total: '0.10', reimbursement: '已报销' }, { ...payment, id: 'two', total: '0.20' },
      { ...payment, transferredPaymentId: 'two' }, { ...payment, direction: 'inflow' }, { ...payment, duplicateOf: 'two' },
      { ...payment, supplementOnly: true }, { ...payment, recordType: '合计' },
    ]
    const received = [addReimbursementReceipt({ ...receipt, amount: 0.31 })]
    expect(summarizeReimbursementReceipts(received, rows)).toEqual({
      totalPersonalExpense: 0.3, totalReimbursed: 0.1, totalReceived: 0.31, unreceivedBalance: -0.01,
    })
  })
})
