import type { CurrentInvoice, sortedInvoices } from '../invoiceStore.ts'
import type { readInvoiceSourceWorkbook } from './invoiceExcelImport.ts'
import type { matchInvoiceFiles } from './invoiceFileMatcher.ts'
import type { InvoiceFact } from './invoice-domain.ts'

export type { CurrentInvoice }
export type KeyedInvoice = InvoiceFact & {key:string}
export type InvoiceSourceWorkbook = ReturnType<typeof readInvoiceSourceWorkbook>
export type FileMatches = ReturnType<typeof matchInvoiceFiles>
export interface WorkspaceStatus { tone:'danger'|'warn'|'brand'|'ok'|'neutral';label:string;reason?:string;group:string;netDifference?:boolean }
export type InvoiceItem = ReturnType<typeof sortedInvoices>[number] & {status:WorkspaceStatus}
export interface LedgerFilters {
  accountBook: 'all' | import('./account-book.ts').AccountBook
  preset:string;query:string;project:string;buyer:string;startDate:string;endDate:string;selection:string
  reimbursement:string;red:string;attachment:string;amountQuery:string;amountField:'amount'|'tax'|'total'|'validTax'
  supplementOnly:boolean;min:string;max:string;buyerCheck:string
}
export interface LedgerPreset {key:string;label:string;test:(entry:KeyedInvoice & {settlement:ReturnType<typeof import('../invoiceStore.ts').invoiceBookState>})=>boolean}
export type LedgerTotals = Record<'amount'|'tax'|'total'|'validTax'|'amountCount'|'taxCount'|'totalCount'|'validTaxCount',number>
export const errorText = (e:unknown) => e instanceof Error ? e.message : String(e)
