import type { OcrRegionRulesConfig } from '../lib/ocr-region-rules.ts'

/** 旧票面的金额和数量可能是空字符串，Excel 单元格也可能是数字。 */
export type InputAmount = string | number

export interface DeliveryItem {
  id: string
  name: string
  specification: string
  quantity: InputAmount
  unit: string
  unitPrice: InputAmount
  total: InputAmount
}
export interface DeliveryNote {
  id: string
  date: string | null
  dateText: string
  orderNo: string
  statedTotal: InputAmount
  items: DeliveryItem[]
}
export interface InvoiceFields {
  number: string
  code?: string
  date: string
  buyer: string
  seller: string
  amount: InputAmount
  tax: InputAmount
  total: InputAmount
}
export interface LedgerEntry extends Partial<InvoiceFields> {
  key: string
  verified?: boolean
  printed?: boolean
  project?: string
  reimbursement?: string
}
export type InvoiceLedger = Record<string, LedgerEntry>
export interface SupplierIdentity {
  id: string
  name: string
  shortName?: string
  aliases: string[]
  taxNo?: string
  bankAccount?: string
}
export interface PaymentRecord {
  id: string
  date: string
  total: InputAmount
  seller: string
  project?: string
  reimbursement?: string
}
export interface JournalEntry extends PaymentRecord {
  direction?: 'inflow' | 'outflow'
  transferredPaymentId?: string
}
export interface AppSettings {
  vlApiUrl: string
  vlToken: string
  hoverZoom: boolean
  invoiceArchiveDir?: string
  invoiceArchiveAutoSync?: boolean
  invoiceFilenameTemplate?: string
  invoiceArchiveDims?: string[]
  majorSupplierThreshold?: number
  ocrRegionRules?: OcrRegionRulesConfig
}
export interface ImportedRow<T> {
  sheet: string
  row: number
  data: T
  warnings: string[]
}
export interface ExportFile {
  name: string
  mime: string
  bytes: Uint8Array
}
export interface ConfirmationRequest {
  title: string
  message: string
  confirmLabel?: string
}
