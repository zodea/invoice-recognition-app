import { normalizeEntityName } from './entity-resolver.ts'
import type { InvoiceFact } from './invoice-domain.ts'
import type { PaymentRow } from './payment-types.ts'

export type AccountBook = 'project' | 'personal'
export const accountBookLabels = { project: '工程公账', personal: '个人报销' } as const

const archiveSetCache = new WeakMap<readonly string[], { snapshot: string[]; set: Set<string> }>()

function normalizedArchiveSet(buyers: readonly string[]): Set<string> {
  const cached = archiveSetCache.get(buyers)
  if (cached && cached.snapshot.length === buyers.length) {
    let same = true
    for (let i = 0; i < buyers.length; i++) {
      if (cached.snapshot[i] !== buyers[i]) { same = false; break }
    }
    if (same) return cached.set
  }
  const snapshot = buyers.slice()
  const set = new Set<string>()
  for (const buyer of snapshot) {
    const normalized = normalizeEntityName(buyer)
    if (normalized) set.add(normalized)
  }
  archiveSetCache.set(buyers, { snapshot, set })
  return set
}

function matchesArchive(value?: string, buyers?: readonly string[] | ReadonlySet<string>) {
  if (!buyers) return false
  const name = normalizeEntityName(value)
  if (!name) return false
  if (!Array.isArray(buyers)) return (buyers as ReadonlySet<string>).has(name)
  return buyers.length > 0 && normalizedArchiveSet(buyers).has(name)
}

export function inferInvoiceAccountBook(entry: InvoiceFact, options: { hasPaymentLinks?: boolean; buyerArchive?: readonly string[] | ReadonlySet<string> } = {}): AccountBook {
  if (entry.accountBook === 'project' || entry.accountBook === 'personal') return entry.accountBook
  if (options.hasPaymentLinks) return 'project'
  if (entry.reimburser?.trim() || entry.reimbursementDate?.trim() || entry.reimbursement === '已报销' ||
      entry.allocation === '个人报销' || entry.expenseTag === '日常报销') return 'personal'
  const project = entry.project?.trim()
  if ((project && project !== '未指定工地') || entry.allocation === '指定工地' || entry.projectAllocations?.length) return 'project'
  return matchesArchive(entry.buyer, options.buyerArchive) ? 'project' : 'personal'
}

export function inferPaymentAccountBook(row: PaymentRow, options: { hasInvoiceLinks?: boolean; buyerArchive?: readonly string[] | ReadonlySet<string> } = {}): AccountBook {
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
