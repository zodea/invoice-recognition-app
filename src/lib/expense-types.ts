import type { InputAmount } from '../types/domain.ts'
import type { InvoiceFact, ProjectShare } from './invoice-domain.ts'
import type { PaymentRow } from './payment-types.ts'
export type AssignmentKind = 'invoice'|'payment'
export interface AssignmentRow {
  id:string
  date:string
  total:InputAmount
  allocation:string
  project:string
  seller:string
  matchId:string
  buyer?:string
  payer?:string
  owner?:string
  note?:string
  number?:string
  numberUnsafe?:boolean
  code?:string
  legacy?:boolean
  fromInvoiceList?:boolean
  sourceFile?:string
  sourceSheet?:string
  sourceRow?:string
}
export interface AssignmentPart { kind:string,matchId:string,project:string,total:InputAmount,remark:string }
export interface AssignmentSource {invoices:AssignmentRow[], payments:AssignmentRow[], allocations:AssignmentPart[]}
export interface AssignmentPatch { allocation:string,project:string,expenseOwner:string,assignmentNote:string,projectAllocations?:ProjectShare[],buyer?:string }
export interface AssignmentReview { id:string,kind:AssignmentKind,row:AssignmentRow,targetKey:string,previous:InvoiceFact|PaymentRow|null,fingerprint:string,patch:AssignmentPatch|null,issues:string[],status:string,canApply:boolean }
export type DirectoryKind = 'buyers' | 'projects' | 'allocations' | 'people' | 'tags' | 'purposes' | 'paymentMethods'
export interface ArchiveAlias { kind: 'buyers' | 'projects', name: string, target: string }
export interface AllocationRule { buyer: string, project: string, seller: string, allocation?: string, payer?: string, purpose?: string }
export interface DeletedArchive { kind: DirectoryKind | 'aliases', value: string, deletedAt: string, alias?: ArchiveAlias }
export interface ProjectArchiveMeta {
  status?: '在建' | '收尾' | '已完工'
  startDate?: string
  defaultBuyer?: string
  leader?: string
  address?: string
}
export interface BuyerArchiveMeta {
  taxNo?: string
  shortName?: string
  accountBook?: 'project' | 'personal'
  sheetName?: string
}
export interface PersonArchiveMeta {
  role?: '报销人' | '经办人'
  defaultMethod?: string
  defaultProject?: string
  account?: string
  active?: boolean
}
export interface ExpenseDirectory extends Record<DirectoryKind, string[]> {
  rules: AllocationRule[]
  aliases: ArchiveAlias[]
  deletedArchives: DeletedArchive[]
  projectMeta?: Record<string, ProjectArchiveMeta>
  buyerMeta?: Record<string, BuyerArchiveMeta>
  peopleMeta?: Record<string, PersonArchiveMeta>
}
