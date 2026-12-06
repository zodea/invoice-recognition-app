import { normalizeEntityName } from './entity-resolver.ts'
import { projectExpenseRows } from './invoice-allocation.ts'
import type { InvoiceFact, Ledger } from './invoice-domain.ts'
import { isExcludedFromEffectiveTotals } from './invoice-red-flush.ts'
import { effectivePaymentInvoiceLinks, type PaymentInvoiceLink } from './payment-invoice-links.ts'
import type { PaymentRow } from './payment-types.ts'
import type { SupplierName } from './supplier-types.ts'

interface ReconciliationOptions {
  resolveProject?: (name: string) => string
  resolveBuyer?: (name: string) => string
  suppliers?: readonly SupplierName[]
  journals?: PaymentRow[]
}

interface Amounts {
  invoiced: number
  paid: number
  unpaid: number
  netBalance: number
  progressPct: number
}

export interface SupplierInvoiceRow extends Amounts {
  key: string
  entry: InvoiceFact
  excludedReason: string
}

interface PaymentShare { payment: PaymentRow; paid: number }

export interface SupplierReconciliationRow extends Amounts {
  supplier: string
  invoiceCount: number
  paymentCount: number
  invoices: SupplierInvoiceRow[]
  payments: PaymentShare[]
}

export interface SiteReconciliationRow extends Amounts {
  project: string
  invoiceCount: number
  paymentCount: number
  suppliers: SupplierReconciliationRow[]
}

export interface BuyerReconciliationRow extends Amounts {
  buyer: string
  invoiceCount: number
  validTax: number
}

// 历史票面可能是带尾零的文本。只在输入和输出边界换算元、分。
function cents(value: unknown) {
  const result = Math.round(Number(value) * 100)
  return Number.isSafeInteger(result) ? result : 0
}

function amounts(face: number, cash: number): Amounts {
  return {
    invoiced: face / 100, paid: cash / 100,
    unpaid: Math.max(0, face - cash) / 100, netBalance: (face - cash) / 100,
    progressPct: face > 0 ? Math.round(cash / face * 1000) / 10 : 0,
  }
}

interface CashPart { payment: PaymentRow; cents: number }
interface Source {
  entry: InvoiceFact
  invoiceKey: string | null
  cash: CashPart[]
  excludedReason: string
}

function sources(ledger: Ledger, payments: PaymentRow[], links: PaymentInvoiceLink[], journals: PaymentRow[] = []): Source[] {
  const active = new Map<string, PaymentRow>()
  const linkedIds = new Set(links.map(link => link.paymentId))
  const linkedJournals = journals.filter(row => row.linkedLedgerKey || linkedIds.has(row.id))
  for (const row of [...payments, ...linkedJournals]) {
    if (row.duplicateOf || row.supplementOnly || row.transferredPaymentId || row.recordType === '合计'
      || row.direction === 'inflow' || row.entryCategory === 'inflow' || active.has(row.id)) continue
    active.set(row.id, row)
  }
  const byInvoice = new Map<string, CashPart[]>()
  for (const link of effectivePaymentInvoiceLinks([...active.values()], [], links, ledger)) {
    const payment = active.get(link.paymentId)
    if (!payment) continue
    const parts = byInvoice.get(link.ledgerKey) ?? []
    parts.push({ payment, cents: cents(link.allocatedAmount) })
    byInvoice.set(link.ledgerKey, parts)
  }
  const allocated = new Map<string, number>()
  const result: Source[] = Object.entries(ledger).map(([invoiceKey, entry]) => {
    const excludedReason = isExcludedFromEffectiveTotals(entry, ledger).reason
    const cash = byInvoice.get(invoiceKey) ?? []
    if (!excludedReason) {
      for (const part of cash) {
        const id = part.payment.id
        allocated.set(id, (allocated.get(id) ?? 0) + part.cents)
      }
    }
    return { entry, invoiceKey, cash, excludedReason }
  })
  // 未核销余额（含指向失效票的付款）仍是实付，按付款本身的归属计一次。
  for (const payment of active.values()) {
    const remaining = cents(payment.total) - (allocated.get(payment.id) ?? 0)
    if (remaining || !allocated.has(payment.id))
      result.push({ entry: payment, invoiceKey: null, cash: [{ payment, cents: remaining }], excludedReason: '' })
  }
  return result
}

function archiveName(name: string | undefined, resolve: ReconciliationOptions['resolveProject'], fallback: string) {
  const raw = name?.trim()
  return raw ? resolve?.(raw) || raw : fallback
}

function names(supplier: SupplierName) {
  return [supplier.name, supplier.shortName, supplier.invoiceName, ...(supplier.aliases ?? [])].map(normalizeEntityName).filter(Boolean)
}

function supplierResolver(directory: readonly SupplierName[]) {
  const owners = new Map<string, string | null>()
  for (const supplier of directory) {
    for (const name of new Set(names(supplier)))
      owners.set(name, owners.has(name) ? null : supplier.name)
  }
  // 无档案或别名有歧义时，按原名称归组，保留第一个可读写法。
  const labels = new Map<string, string>()
  return (seller = '') => {
    const key = normalizeEntityName(seller)
    if (!labels.has(key)) labels.set(key, owners.get(key) || seller.trim() || '未知分供方')
    return labels.get(key)!
  }
}

// 按剩余权重逐行四舍五入。每步余数交给下一行，累付越多时各行份额单调增加。
function distribute(total: number, weights: number[], weightSum: number) {
  let remaining = BigInt(Math.abs(total))
  let base = BigInt(weightSum)
  return weights.map(weight => {
    const w = BigInt(weight)
    const share = base ? (2n * remaining * w + base) / (2n * base) : 0n
    remaining -= share
    base -= w
    return Math.sign(total) * Number(share)
  })
}

function projectParts(source: Source, resolve: ReconciliationOptions['resolveProject']) {
  const grouped = new Map<string, number>()
  for (const row of projectExpenseRows(source.entry)) {
    const name = row.project === '待分配' ? row.project : archiveName(row.project, resolve, '未指定工地')
    grouped.set(name, (grouped.get(name) ?? 0) + cents(row.total))
  }
  const parts = [...grouped].map(([project, face]) => ({ project, face, cash: [] as CashPart[] }))
  if (parts.length === 1) {
    parts[0]!.cash = source.cash
    return parts
  }
  const weights = parts.map(part => Math.abs(part.face))
  let weightSum = weights.reduce((sum, weight) => sum + weight, 0)
  if (!weightSum && source.cash.length) {
    // 零元多工地票没有可用比例，实付进入待分配。
    if (!grouped.has('待分配')) {
      parts.push({ project: '待分配', face: 0, cash: [] })
      weights.push(0)
    }
    weights[parts.findIndex(part => part.project === '待分配')] = 1
    weightSum = 1
  }
  let cumulative = 0
  let previous = weights.map(() => 0)
  for (const part of source.cash) {
    cumulative += part.cents
    const next = distribute(cumulative, weights, weightSum)
    next.forEach((share, index) => {
      const delta = share - previous[index]!
      if (delta) parts[index]!.cash.push({ payment: part.payment, cents: delta })
    })
    previous = next
  }
  return parts
}

function sumCash(parts: CashPart[]) {
  return parts.reduce((sum, part) => sum + part.cents, 0)
}

function addCash(map: Map<string, CashPart>, part: CashPart) {
  const prior = map.get(part.payment.id)
  map.set(part.payment.id, { payment: part.payment, cents: (prior?.cents ?? 0) + part.cents })
}

interface SupplierGroup {
  face: number
  paid: Map<string, CashPart>
  invoices: SupplierInvoiceRow[]
}

export function summarizeSiteReconciliation(ledger: Ledger, payments: PaymentRow[], links: PaymentInvoiceLink[], options: ReconciliationOptions = {}) {
  const groups = new Map<string, Map<string, SupplierGroup>>()
  const resolveSupplier = supplierResolver(options.suppliers ?? [])
  const suppliers = new Set<string>(), paymentIds = new Set<string>()
  let face = 0, paid = 0, invoiceCount = 0
  for (const source of sources(ledger, payments, links, options.journals)) {
    if (source.excludedReason) continue
    const supplier = resolveSupplier(source.entry.seller)
    suppliers.add(supplier)
    if (source.invoiceKey !== null) invoiceCount++
    for (const part of projectParts(source, options.resolveProject)) {
      const site = groups.get(part.project) ?? new Map<string, SupplierGroup>()
      groups.set(part.project, site)
      const group = site.get(supplier) ?? { face: 0, paid: new Map<string, CashPart>(), invoices: [] }
      site.set(supplier, group)
      const paymentCents = sumCash(part.cash)
      for (const cash of part.cash) {
        paymentIds.add(cash.payment.id)
        addCash(group.paid, cash)
      }
      paid += paymentCents
      if (source.invoiceKey !== null) {
        group.invoices.push({ key: source.invoiceKey, entry: source.entry, excludedReason: '', ...amounts(part.face, paymentCents) })
        group.face += part.face
        face += part.face
      }
    }
  }
  const sites: SiteReconciliationRow[] = Array.from(groups, ([project, groupsBySupplier]) => {
    const ids = new Set<string>()
    let siteFace = 0, sitePaid = 0, count = 0
    const rows = Array.from(groupsBySupplier, ([supplier, group]) => {
      const shares = [...group.paid.values()]
      const paid = sumCash(shares)
      group.paid.forEach((_, id) => ids.add(id))
      siteFace += group.face
      sitePaid += paid
      count += group.invoices.length
      return { supplier, ...amounts(group.face, paid), invoiceCount: group.invoices.length, paymentCount: shares.length,
        invoices: group.invoices, payments: shares.map(({ payment, cents }) => ({ payment, paid: cents / 100 })) }
    }).sort((a, b) => b.invoiced - a.invoiced || a.supplier.localeCompare(b.supplier, 'zh-CN'))
    return { project, ...amounts(siteFace, sitePaid), invoiceCount: count, paymentCount: ids.size, suppliers: rows }
  }).sort((a, b) => b.invoiced - a.invoiced || b.paid - a.paid || a.project.localeCompare(b.project, 'zh-CN'))
  return { totals: { ...amounts(face, paid), siteCount: sites.length, supplierCount: suppliers.size, invoiceCount, paymentCount: paymentIds.size }, sites }
}

export function summarizeBuyerReconciliation(ledger: Ledger, payments: PaymentRow[], links: PaymentInvoiceLink[], options: ReconciliationOptions = {}): BuyerReconciliationRow[] {
  const groups = new Map<string, { face: number; paid: number; tax: number; invoiceCount: number }>()
  for (const source of sources(ledger, payments, links, options.journals)) {
    if (source.excludedReason) continue
    const buyer = archiveName(source.entry.buyer, options.resolveBuyer, '未归属公司')
    const row = groups.get(buyer) ?? { face: 0, paid: 0, tax: 0, invoiceCount: 0 }
    if (source.invoiceKey !== null) {
      row.face += cents(source.entry.total)
      row.tax += cents(source.entry.validTax)
      row.invoiceCount++
    }
    row.paid += sumCash(source.cash)
    groups.set(buyer, row)
  }
  return Array.from(groups, ([buyer, row]) => ({ buyer, invoiceCount: row.invoiceCount, validTax: row.tax / 100, ...amounts(row.face, row.paid) }))
    .sort((a, b) => b.invoiced - a.invoiced || a.buyer.localeCompare(b.buyer, 'zh-CN'))
}

export function collectSupplierLedgerActivity(supplier: SupplierName, ledger: Ledger, payments: PaymentRow[], links: PaymentInvoiceLink[], options: ReconciliationOptions = {}) {
  const aliases = new Set(names(supplier))
  const resolve = options.suppliers?.some(row => row.name === supplier.name) ? supplierResolver(options.suppliers) : null
  const matches = (seller?: string) => resolve ? resolve(seller) === supplier.name : aliases.has(normalizeEntityName(seller))
  const invoices: SupplierInvoiceRow[] = []
  const paid = new Map<string, CashPart>()
  let faceCents = 0
  for (const source of sources(ledger, payments, links, options.journals)) {
    if (!matches(source.entry.seller)) {
      // 代付或跨厂家核销也保留原始流水；本户金额只累计实际归入本户的份额。
      for (const { payment } of source.cash) {
        if (matches(payment.seller) && !paid.has(payment.id)) addCash(paid, { payment, cents: 0 })
      }
      continue
    }
    if (source.invoiceKey !== null) {
      const face = cents(source.entry.total)
      invoices.push({ key: source.invoiceKey, entry: source.entry, excludedReason: source.excludedReason, ...amounts(face, sumCash(source.cash)) })
      if (!source.excludedReason) faceCents += face
    }
    if (!source.excludedReason) for (const part of source.cash) addCash(paid, part)
  }
  const shares = [...paid.values()].sort((a, b) => (b.payment.date ?? '').localeCompare(a.payment.date ?? ''))
  const totals = amounts(faceCents, sumCash(shares))
  return {
    invoices: invoices.sort((a, b) => (b.entry.date ?? '').localeCompare(a.entry.date ?? '')),
    payments: shares.map(part => part.payment), paymentAmounts: new Map(shares.map(part => [part.payment.id, part.cents / 100])),
    totalInvoiced: totals.invoiced, totalPaid: totals.paid, unpaidBalance: totals.unpaid, netBalance: totals.netBalance,
  }
}
