import type { InvoiceFields, InputAmount } from '../types/domain.ts'

export interface ProjectShare { project?: string; total?: InputAmount; remark?: string }
export interface BatchReference { id?:string; name?: string; date?: string; type?: string }
type MetadataField = 'docType' | 'taxKind' | 'type' | 'typeLabel' | 'dateText' | 'paymentDate' |
  'category' | 'service' | 'remark' | 'expenseTag' | 'status' | 'attachmentType' | 'direction' |
  'project' | 'allocation' | 'expenseOwner' | 'reimburser' | 'reimbursement' | 'purpose' | 'payment' |
  'tags' | 'payer' | 'inputType' | 'invoiceStatus' | 'officialSelection' | 'selectionTime' | 'verifiedAt' |
  'printedAt' | 'firstSeen' | 'reviewedAt' | 'lastUsed' | 'redBlue' | 'reimbursementDate' |
  'reimbursementPeriod' | 'specification' | 'unit' | 'rate' | 'relatedInvoiceNumber' | 'invoiceNumber' |
  'sourcePath' | 'archiveRelativePath' | 'archiveRoot' | 'archiveTargetPath' |
  'key' | 'buyerTaxId' | 'sellerTaxId' | 'assignmentNote' |
  'invoiceSource' | 'redLockFlag' | 'redOffsetTargetNumber' | 'redConfirmNo'
export interface InvoiceFact extends Partial<InvoiceFields>, Partial<Record<MetadataField,string>> {
  accountBook?: import('./account-book.ts').AccountBook
  rotation?: number
  verified?: boolean
  printed?: boolean
  expenseTagSet?: boolean
  unitPrice?: InputAmount
  quantity?: InputAmount
  validTax?: InputAmount
  addDeductTax?: InputAmount
  importSources?: BatchReference[]
  batches?: BatchReference[]
  projectAllocations?: ProjectShare[]
  supplementHashes?: string[]
  details?: InvoiceFact[]
}
export interface History { entry?: InvoiceFact | null; needsReview?: boolean; usedBefore?: boolean; verified?: boolean; printed?: boolean }
export interface InvoiceDocument extends InvoiceFact {
  id: string
  name: string
  fields: InvoiceFact
  blob?: File
  sourcePath?: string
  sha256Short?: string
  assignmentDraft?: InvoiceFact
  history?: History
  linkedLedgerKey?: string
  supplementHash?: string
  paymentId?: string
  paymentMatchNote?: string
  error?: string
  systemNote?: string
  duplicateReason?: string
  duplicateOfId?: string
  historyAutoExcluded?: boolean
  manualEditPending?: boolean
  otherReceiptTag?: string
  otherReceiptConfirmed?: boolean
  rendering?: boolean
  savedFingerprint?: string
  rawText?: string
  include?: boolean
}
export type FieldsInput = InvoiceFact & { fields?: InvoiceFact }
export type Ledger = Record<string,InvoiceFact>
export interface TrashItem { id:string; key:string; entry:InvoiceFact; deletedAt?:string }
export interface LedgerTransition { ledger:Ledger; trash:TrashItem[]; changed:number; conflicts:number }
export type ExcelRow = unknown[]
export interface CheckedRow {
  id:string; sourcePath:string; sheet:string; rowIndex:number; number:string; numberUnsafe:boolean
  date:string; seller:string; buyer:string; total:InputAmount; headerIndex:number; paymentSplits:{rowIndex:number;amount:unknown}[]; prior?:{hash:string;path:string;rule:string}
}
export interface InvoiceMatch {row:CheckedRow; invoice:InvoiceDocument; rule:string; supplements:InvoiceDocument[]}
export interface SupplementInput { fields:InvoiceFact; rawText?:string; name?:string; file?:File }
export interface InvoiceSupplement extends SupplementInput {
  hash:string; name:string; relativePath?:string; ledgerKey?:string; ledgerKeys?:string[]; previousLedgerKeys?:string[]
  manualUnlinked?:boolean; matchedBy?:string; linkedAt?:string; savedAt?:string
}
export interface SupplementPorts {
  getRecords():InvoiceSupplement[]
  saveRecords(records:InvoiceSupplement[]):void
  getMatchLedger?():Ledger
  getLedger():Ledger
  saveLedger(ledger:Ledger):void
  getOriginal(key:string):Promise<File | null | undefined>
  append(key:string,file:File,metadata:{hash:string;type:string;date:string;total?:InputAmount}):Promise<unknown>
  saveOriginal(key:string,file:File):Promise<unknown>
  hashFile(file:File):Promise<string>
}
