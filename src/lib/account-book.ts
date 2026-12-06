import { normalizeEntityName } from './entity-resolver.ts'
import type { InvoiceFact } from './invoice-domain.ts'
import type { PaymentRow } from './payment-types.ts'

export type AccountBook = 'project' | 'personal'
export const accountBookLabels = { project: '工程公账', personal: '个人报销' } as const

function matchesArchive(value?: string, buyers: readonly string[] = []) {
  const name = normalizeEntityName(value)
  return !!name && buyers.some(buyer => normalizeEntityName(buyer) === name)
}

export function inferInvoiceAccountBook(entry: InvoiceFact, options: { hasPaymentLinks?: boolean; buyerArchive?: string[] } = {}): AccountBook {
  if (entry.accountBook === 'project' || entry.accountBook === 'personal') return entry.accountBook
  if (options.hasPaymentLinks) return 'project'
  if (entry.reimburser?.trim() || entry.reimbursementDate?.trim() || entry.reimbursement === '已报销' ||
      entry.allocation === '个人报销' || entry.expenseTag === '日常报销') return 'personal'
  const project = entry.project?.trim()
  if ((project && project !== '未指定工地') || entry.allocation === '指定工地' || entry.projectAllocations?.length) return 'project'
  return matchesArchive(entry.buyer, options.buyerArchive) ? 'project' : 'personal'
}

export function inferPaymentAccountBook(row: PaymentRow, options: { hasInvoiceLinks?: boolean; buyerArchive?: string[] } = {}): AccountBook {
  if (row.entryCategory === 'personal_expense' || row.allocation === '个人报销' || row.allocation === '个人报账') return 'personal'
  if (options.hasInvoiceLinks || row.linkedLedgerKey) return 'project'
  if (row.paymentMethod === '银行转账' || row.paymentMethod === '对公转账' ||
      matchesArchive(row.payer, options.buyerArchive) || row.payer?.trim().endsWith('公司')) return 'project'
  return 'personal'
}

export function invoiceSettlementBadge(entry: InvoiceFact, stats: { paidAllocatedTotal: number; unpaidBalance: number; invoiceTotal: number }, book: AccountBook) {
  if (book === 'personal') {
    if (entry.reimbursement === '已报销') return { label: '已报销', tone: 'success' } as const
    return { label: entry.reimbursement === '未报销' ? '未报销' : '未核对', tone: 'neutral' } as const
  }
  // 红字票和负数核销沿票面方向计算，超额付款也视为票面已付清。
  const direction = stats.invoiceTotal < 0 ? -1 : 1
  if (stats.paidAllocatedTotal * direction <= 0) return { label: '未支付', tone: 'neutral' } as const
  if (stats.unpaidBalance * direction <= 0) return { label: '已支付', tone: 'success' } as const
  return { label: '部分支付', tone: 'warning' } as const
}
