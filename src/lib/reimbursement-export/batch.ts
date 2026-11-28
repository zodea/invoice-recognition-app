import type { Kind, ReimbursementTemplate } from '../../types/reimbursement.ts'
import { fileHash } from '../file-utils.ts'
import { batchItem, attachmentPath, planBooks, safePart } from './plan.ts'
import type { BatchItem, BusinessInput } from './plan.ts'
import { parseTemplate } from './template.ts'

export type ExportWriter = (parts: string[], filename: string, data: Blob) => Promise<string>
export interface BatchExportResult { workbooks: string[], attachments: string[] }
export interface StoredEvidence {
  blob?: Blob
  name?: string
  kind?: string
  hash?: string
  supplements?: StoredEvidence[]
}
type ReadEvidence = (key: string) => Promise<StoredEvidence | undefined>

function asFile(blob: Blob, name?: string): File {
  if (blob instanceof File && (!name || name===blob.name)) return blob
  const extension = ({'image/png':'.png','image/jpeg':'.jpg','application/pdf':'.pdf'} as Record<string,string>)[blob.type] ?? ''
  return new File([blob], name || (blob instanceof File ? blob.name : '原件'+extension), {
    type: blob.type, lastModified: blob instanceof File ? blob.lastModified : 0
  })
}

async function storedFiles(kind: Kind, raw: BusinessInput, read: ReadEvidence): Promise<File[]> {
  const files: File[] = []
  if (kind === 'payment') {
    if (!raw.id) return files
    const { paymentAttachmentItems, activePaymentAttachments } = await import('../payment-attachments.ts')
    const stored = await read('payment:' + raw.id)
    const persisted = stored && {
      ...stored,key:'payment:'+raw.id,blob:stored.blob ? asFile(stored.blob,stored.name) : undefined,
      supplements:stored.supplements?.flatMap(entry=>entry.blob?[{...entry,blob:asFile(entry.blob,entry.name)}]:[])
    }
    const items = paymentAttachmentItems(raw, persisted)
    if (Array.isArray(raw.duplicateAttachmentHashes) && raw.duplicateAttachmentHashes.length) {
      for (const entry of items) entry.hash ||= await fileHash(entry.blob)
    }
    const active: StoredEvidence[] = activePaymentAttachments(raw, items)
    active.sort((a,b)=>Number(b.kind === '付款凭证') - Number(a.kind === '付款凭证'))
    for (const entry of active) if (entry.blob) files.push(asFile(entry.blob, entry.name))
    return files
  }
  const { ledgerKey } = await import('../invoice-ledger-state.ts')
  const history = raw.history && typeof raw.history === 'object' ? raw.history : {}
  const conflict = 'needsReview' in history && history.needsReview
  const stored = conflict ? undefined : await read(ledgerKey(raw))
  if (raw.blob instanceof Blob) files.push(asFile(raw.blob, typeof raw.name === 'string' ? raw.name : undefined))
  else if (stored?.blob) files.push(asFile(stored.blob, stored.name))
  for (const extra of stored?.supplements ?? []) if (extra.blob) files.push(asFile(extra.blob,extra.name))
  return files.sort((a,b) => Number(b.type==='application/pdf' || /\.pdf$/i.test(b.name)) - Number(a.type==='application/pdf' || /\.pdf$/i.test(a.name)))
}

export async function prepareBatch(kind: Kind, records: readonly BusinessInput[], read?: ReadEvidence): Promise<BatchItem[]> {
  const readEvidence = read ?? (await import('../ledger-attachments.ts')).getLedgerAttachment
  const result: BatchItem[] = []
  for (const row of records) {
    if (kind === 'payment' && row.recordType === '合计') continue
    result.push(batchItem(kind, row, await storedFiles(kind, row, readEvidence)))
  }
  return result
}

function relativePath(path: string) {
  const normalized = path.replaceAll('\\','/')
  if (normalized.split('/').some(part=>!part || part==='.' || part==='..' || part.includes(':'))) {
    throw Error('导出驱动返回了无效的批次相对路径')
  }
  return normalized
}
function withSuffix(path: string, suffix: string) {
  const slash = path.lastIndexOf('/'), dot = path.lastIndexOf('.')
  return dot > slash ? path.slice(0,dot)+'-'+suffix+path.slice(dot) : path+'-'+suffix
}

/** 先保留原始附件，再以驱动返回的实际文件名生成关系目标。 */
export async function exportBatch(template: ReimbursementTemplate, items: readonly BatchItem[], base: string, write: ExportWriter): Promise<BatchExportResult> {
  const t = parseTemplate(template)
  if (!items.length) throw Error('没有可导出的记录')
  const paths = new Map<BatchItem,string[]>()
  const unique = new Map<string, string>()
  const taken = new Set<string>()
  const result: BatchExportResult = { workbooks: [], attachments: [] }
  for (const item of items) {
    const links: string[] = []
    paths.set(item, links)
    for (const [index, file] of item.files.entries()) {
      const digest = await fileHash(file)
      let target = attachmentPath(t,item,file,index)
      const pair = target.toLowerCase()+'\n'+digest
      let actual = unique.get(pair)
      if (!actual) {
        if (taken.has(target.toLowerCase())) {
          const number = String(item.values.number || '')
          const named = number && withSuffix(target,safePart(number))
          target = named && !taken.has(named.toLowerCase()) ? named : withSuffix(target,digest.slice(0,10))
        }
        const parts = target.split('/')
        actual = relativePath(await write(parts.slice(0,-1),parts.at(-1)!,file))
        unique.set(pair,actual)
        taken.add(target.toLowerCase())
        taken.add(actual.toLowerCase())
        result.attachments.push(actual)
      }
      if (!links.includes(actual)) links.push(actual)
    }
  }
  const { workbookBytes } = await import('./workbook.ts')
  for (const book of planBooks(t,items,base,paths)) {
    const bytes = await workbookBytes(t,book)
    const file = new Blob([bytes],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'})
    result.workbooks.push(relativePath(await write([], book.name, file)))
  }
  return result
}
