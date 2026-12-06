import { describe, expect, it } from 'vitest'
import { checkReimbursementEligibility, paymentSettlementStatus, recordStatusCapsule } from '../../src/lib/bookkeeping.ts'
import { invoicePaymentStats, paymentInvoiceLinkStore, type PaymentInvoiceLink } from '../../src/lib/payment-invoice-links.ts'
import type { PaymentRow } from '../../src/lib/payment-types.ts'

const payment: PaymentRow = {id:'payment',date:'2026-11-10',seller:'测试供方',total:100}
function allocation(key: string, allocatedAmount: number): PaymentInvoiceLink {
  return {id:key,paymentId:payment.id,ledgerKey:key,allocatedAmount,createdAt:payment.date}
}

describe('付款核销状态', () => {
  it('仅计算本笔实付分配，已存原件和兼容关联键不能覆盖部分核销', () => {
    const record = {...payment,linkedLedgerKey:'a',evidenceName:'回单.pdf'}
    const links = [allocation('a',40),allocation('b',59.98)]
    expect(paymentSettlementStatus(record,links)).toEqual({key:'partial',label:'部分支付',tone:'brand'})
    expect(paymentSettlementStatus(record,[allocation('a',0)])?.key).toBe('linked_unpaid')
    expect(paymentSettlementStatus(record,[allocation('a',99.99)])?.key).toBe('paid')
    expect(paymentSettlementStatus(record,[])?.key).toBe('paid')
    expect(paymentSettlementStatus(payment,[{...links[0]!,paymentId:'other'}])).toBeNull()
  })
  it('付款与发票按各自余额显示状态，个人报销继续校验必填项', () => {
    const previous = paymentInvoiceLinkStore.rows
    try {
      paymentInvoiceLinkStore.rows = [allocation('a',60),allocation('b',40)]
      expect(recordStatusCapsule(payment)?.label).toBe('已支付')
      expect(checkReimbursementEligibility(payment)).toMatchObject({ok:false,missingFields:[],reason:expect.stringContaining('核销')})
      expect(invoicePaymentStats('a',{total:150},paymentInvoiceLinkStore.rows,[payment],[]))
        .toMatchObject({paidAllocatedTotal:60,unpaidBalance:90})
      paymentInvoiceLinkStore.rows = []
      expect(paymentSettlementStatus(payment)).toBeNull()
      expect(checkReimbursementEligibility(payment).missingFields).toEqual(['payer','project'])
    } finally { paymentInvoiceLinkStore.rows = previous }
  })
})
