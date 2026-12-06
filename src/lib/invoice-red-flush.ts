import type { InvoiceFact, Ledger } from './invoice-domain.ts'
import type { LedgerTotals } from './invoice-ui-types.ts'

export type InvoiceRedCategory = 'normal' | 'red_credit' | 'flushed_full' | 'flushed_partial' | 'abnormal'

const invalidStatus = /作废|异常|失控/

export function extractRedFlushRefs(remark: string) {
  const text = remark.normalize('NFKC')
  return {
    redOffsetTargetNumber: text.match(/(?:被红冲蓝字(?:数电)?发票号码|被冲红蓝字(?:数电)?发票号码|对应正数发票(?:代码\s*\d+\s*)?号码)\s*:?\s*(\d{8,25})(?!\d)/)?.[1] ?? '',
    redConfirmNo: text.match(/(?:红字发票信息确认单编号|红字信息表编号|信息表编号)\s*:?\s*([0-9A-Za-z-]{8,40})(?![0-9A-Za-z-])/)?.[1] ?? '',
  }
}

export function invoiceRedCategory(entry: InvoiceFact = {}): InvoiceRedCategory {
  const status = String(entry.invoiceStatus || '').trim()
  const color = String(entry.redBlue || '').trim()
  const lock = String(entry.redLockFlag || '').trim()
  if (invalidStatus.test(status)) return 'abnormal'
  if (/部分.*(?:冲红|红冲)|(?:冲红|红冲).*部分/.test(status)) return 'flushed_partial'
  if (/冲红|红冲/.test(status)) return 'flushed_full'
  if (/红字|负数/.test(color) || color === '否') return 'red_credit'
  if (/锁定/.test(lock) && !/未锁定/.test(lock)) return 'abnormal'
  if (Number(entry.total) < 0) return 'red_credit'
  if (!/^(是|蓝字|正数)$/.test(color) && [entry.amount, entry.tax].some(v => Number(v) < 0)) return 'red_credit'
  return 'normal'
}

export function redCategoryLabel(entry: InvoiceFact, category = invoiceRedCategory(entry)) {
  switch (category) {
    case 'normal': return '正常蓝票'
    case 'red_credit': return '红字冲红'
    case 'flushed_full': return '已红冲-全额'
    case 'flushed_partial': return '已红冲-部分'
    case 'abnormal':
      if (/作废/.test(entry.invoiceStatus || '')) return '已作废'
      return invalidStatus.test(entry.invoiceStatus || '') ? '异常' : '红字锁定'
  }
}

export function matchesRedFilter(category: InvoiceRedCategory, filter: string) {
  const flushed = category === 'flushed_full' || category === 'flushed_partial'
  if (filter === 'red') return flushed || category === 'red_credit'
  return filter === 'all' || filter === category || (filter === 'flushed' && flushed)
}

const normalizeNumber = (number?: string) => String(number || '').normalize('NFKC').replace(/\s/g, '')

function targetNumber(entry: InvoiceFact) {
  return normalizeNumber(entry.redOffsetTargetNumber) || extractRedFlushRefs(entry.remark || '').redOffsetTargetNumber
}

function blueTarget(entry: InvoiceFact, ledger: Ledger) {
  const target = targetNumber(entry)
  if (!target) return null
  const key = Object.hasOwn(ledger, target) ? target
    : Object.keys(ledger).find(key => normalizeNumber(ledger[key]?.number) === target)
  const blue = key && ledger[key]
  return blue && invoiceRedCategory(blue) !== 'red_credit' ? { ...blue, key } : null
}

export function findRedBlueCounterparts(entry: InvoiceFact, ledger: Ledger) {
  const number = normalizeNumber(entry.number || entry.key)
  const redOffsets = number && invoiceRedCategory(entry) !== 'red_credit'
    ? Object.entries(ledger).filter(([, red]) => invoiceRedCategory(red) === 'red_credit' && targetNumber(red) === number)
      .map(([key, red]) => ({ ...red, key }))
    : []
  return { blueTarget: blueTarget(entry, ledger), redOffsets }
}

function cents(value: InvoiceFact['total']) {
  return value == null || String(value).trim() === '' ? NaN : Math.round(Number(value) * 100)
}

export function isExcludedFromEffectiveTotals(entry: InvoiceFact, fullLedger: Ledger) {
  const category = invoiceRedCategory(entry)
  if (category === 'flushed_full') return { excluded: true, reason: '已全额红冲' }
  if (invalidStatus.test(entry.invoiceStatus || '')) return { excluded: true, reason: '作废/异常发票' }
  if (category === 'red_credit') {
    const blue = blueTarget(entry, fullLedger)
    if (blue && invoiceRedCategory(blue) === 'flushed_full' &&
      Math.abs(Math.abs(cents(entry.total)) - Math.abs(cents(blue.total))) <= 1) {
      return { excluded: true, reason: '与已全额红冲蓝票配对抵消' }
    }
  }
  return { excluded: false, reason: '' }
}

export function computeEffectiveLedgerTotals(entries: InvoiceFact[], fullLedger: Ledger) {
  const fields = ['amount', 'tax', 'total', 'validTax'] as const
  const gross: LedgerTotals = { amount: 0, tax: 0, total: 0, validTax: 0, amountCount: 0, taxCount: 0, totalCount: 0, validTaxCount: 0 }
  const effective = { ...gross }
  let excludedCount = 0
  for (const entry of entries) {
    const { excluded } = isExcludedFromEffectiveTotals(entry, fullLedger)
    if (excluded) excludedCount++
    for (const field of fields) {
      const value = cents(entry[field])
      if (!Number.isFinite(value)) continue
      gross[field] += value
      gross[`${field}Count`]++
      if (!excluded) {
        effective[field] += value
        effective[`${field}Count`]++
      }
    }
  }
  for (const field of fields) {
    gross[field] /= 100
    effective[field] /= 100
  }
  return { effective, gross, excludedCount, hasDifference: fields.some(field => gross[field] !== effective[field]) }
}
