import type { InvoiceFact } from '../lib/invoice-domain'
import type { DirectoryKind } from '../lib/expense-types'
import type { expenseSummary } from '../lib/expense-summary'
export type SummaryGroup = ReturnType<typeof expenseSummary>[number]
export type SummaryEntry = Pick<InvoiceFact,'number'|'date'|'buyer'|'seller'|'project'|'payer'|'allocation'|'purpose'|'category'|'service'|'remark'|'total'|'reimbursement'>
export interface ExpenseSource {kind:'invoice'|'payment'|'journal';key:string;entry:SummaryEntry;groupedCents:number;reimbursedCents:number}
export type ArchiveStats = Partial<Record<DirectoryKind|'aliases', Map<string,{count:number;cents:number;total:string}>>>
export type RecordsMode='archives'|'trash'|'rules'
export interface ArchiveGroup {kind:DirectoryKind; label:string; names:string[]}
