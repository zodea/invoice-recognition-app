import type { InputAmount, PaymentRecord } from '../types/domain.ts'
import type { FileMetadata } from './legacy-ledger-attachments.ts'

export interface PaymentLine {
  purpose?: string
  unit?: string
  quantity?: InputAmount
  unitPrice?: InputAmount
  lineAmount?: InputAmount
}
export interface PaymentSelection {
  hash: string
  name?: string
  kind?: string
  omit?: number[]
}
export interface PaymentRow extends PaymentRecord, PaymentLine {
  direction?: string
  entryCategory?: string
  duplicateOf?: string
  /** 首个核销发票键，供旧账套和旧版调用方读取。 */
  linkedLedgerKey?: string
  supplementOnly?: boolean
  cashWithoutEvidence?: boolean
  evidenceConfirmed?: boolean
  evidenceHash?: string
  evidenceOriginalHash?: string
  evidenceKind?: string
  evidenceName?: string
  evidenceSelection?: PaymentSelection[]
  duplicateAttachmentHashes?: string[]
  pendingCopies?: PaymentSelection[]
  importWarnings?: string[]
  sourceIssues?: string[]
  attachmentRefs?: string[]
  firstRow?: number
  lastRow?: number
  sourceFile?: string
  sourceSheet?: string
  source?: string
  rawRows?: Record<string, unknown>[]
  status?: string
  originalStatus?:string
  recordType?: string
  dateRange?: string
  paymentMethod?: string
  payer?: string
  buyer?: string
  team?: string
  deliveryNumber?: string
  note?: string
  refund?: InputAmount
  lines?: PaymentLine[]
  allocation?: string
  expenseOwner?: string
  assignmentNote?: string
  reimbursementPeriod?: string
  invoiceState?: string
  inflowKind?: string
  transferredPaymentId?: string
  tags?: string
  manualTotal?: boolean
  lineTotal?: InputAmount
  voucherType?: 'payment' | 'invoice'
  voucherSubType?: string
  invoiceNumber?: string
  invoiceTax?: InputAmount
  invoiceRate?: string
  projectAllocations?: import('./invoice-domain.ts').ProjectShare[]
}
export interface EvidenceFields {
  date?: string
  seller?: string
  total?: InputAmount
  direction?: string
  counterparty?: string
  kind?: string
  paymentStatus?: string
  transactionId?: string
  orderId?: string
  message?: string
  complete?: boolean
  sourceGroup?: string
  text?: string
}
export interface PaymentTransaction extends EvidenceFields { page?: number, index?: number, fields?: EvidenceFields }
export interface PaymentCandidate {
  file: File
  fields?: EvidenceFields
  pages?: { page:number, text:string, fields?: EvidenceFields }[]
  transactions?: PaymentTransaction[]
  normalized?: string
  hash?: string
  paths?: string[]
  warnings?:string[]
}
export interface PaymentEvidenceItem extends FileMetadata {
  blob: File
  name: string
  hash?: string
  kind: string
  fields?: EvidenceFields
  transactions?: PaymentTransaction[]
}
export interface QuickEntrySubmission {
  draft: Partial<PaymentRow> & {kind:string, amount:InputAmount}
  evidenceCandidate: PaymentCandidate|null
  extraEvidenceCandidates?: PaymentCandidate[]
  onSuccess:()=>void
}
export type PaymentExportWriter = (parts: string[], fileName: string, blob: Blob) => Promise<string>
