import type { InvoiceFact } from './invoice-domain.ts'
import type { Supplier } from './supplier-types.ts'
import { normalizeEntityName } from './entity-resolver.ts'

function sellerKey(value?: string) {
  return normalizeEntityName(value).replace(/\p{P}/gu, '')
}

interface MajorSupplierMatch {
  status: 'below_threshold' | 'matched' | 'unmatched_major'
  needsPrompt: boolean
  seller: string
  amount: number
  threshold: number
  supplier?: Supplier
}

export function checkMajorSupplierMatch(fields: InvoiceFact, suppliers: readonly Supplier[], threshold = 5000): MajorSupplierMatch {
  const seller = (fields.seller || '').trim()
  const amount = Math.abs(Number(fields.total) || 0)
  const base = { seller, amount, threshold }
  const key = sellerKey(seller)
  if (!key || !Number.isFinite(amount) || amount < threshold) {
    return { ...base, status: 'below_threshold', needsPrompt: false }
  }
  const supplier = suppliers.find(row =>
    [row.name, row.shortName, row.invoiceName, ...(row.aliases || [])].some(name => sellerKey(name) === key))
  return supplier ? { ...base, status: 'matched', needsPrompt: false, supplier }
    : { ...base, status: 'unmatched_major', needsPrompt: true }
}
