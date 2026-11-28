import { invoke } from '@tauri-apps/api/core'
import * as legacy from './legacy-ledger-attachments.ts'
import type { FileMetadata } from './legacy-ledger-attachments.ts'
import { isTauri } from './platform.ts'
import { beginFileWrite, flushLocalData, remoteAttachments } from './local-data.ts'
import { readInvoiceSupplements, visibleInvoiceSupplements } from './invoice-supplements.ts'
import { decodeAttachment, decodeAttachmentMetadata, encodeFile } from '../storage/binary.ts'
import type { OriginalMode } from '../types/storage.ts'

export { encodeAttachment, encodeFile, decodeFile } from '../storage/binary.ts'

export async function getLedgerAttachment(key: string) {
  const remote = remoteAttachments()
  const row = remote ? await remote.getAttachment(key)
    : isTauri() ? await invoke<unknown>('local_data_get_attachment', { key }).then(v => v == null ? undefined : decodeAttachment(v))
    : await legacy.getLedgerAttachment(key)
  if (!row?.supplements?.length) return row
  return { ...row, supplements:visibleInvoiceSupplements(row.supplements,key,readInvoiceSupplements()) }
}
export async function listLedgerAttachmentMetadata() {
  const records = readInvoiceSupplements(), remote = remoteAttachments()
  const rows = remote ? await remote.listAttachments()
    : isTauri() ? decodeAttachmentMetadata(await invoke('local_data_list_attachments'))
    : await legacy.listLedgerAttachmentMetadata()
  return rows.map(row => ({ ...row, supplements:visibleInvoiceSupplements<FileMetadata>(row.supplements,row.key,records) }))
}
export const listLedgerAttachmentKeys = async () => (await listLedgerAttachmentMetadata()).filter(item=>item.hasOriginal).map(item=>item.key)

async function put(key:string, file:File, mode:OriginalMode|'supplement', metadata:FileMetadata = {}) {
  if (!key || !file) throw new Error('缺少原件标识或文件')
  const finish = beginFileWrite()
  try {
    const remote = remoteAttachments()
    const stamp = new Date().toISOString()
    const attributes = { ...metadata, name:file.name || '原件', savedAt:stamp, linkedAt:stamp }
    if (remote) return await remote.putAttachment(key,file,mode,attributes)
    if (isTauri()) return await invoke<boolean>('local_data_put_attachment',{ key,blob:await encodeFile(file),mode,metadata:attributes })
    if (mode==='supplement') return await legacy.appendInvoiceSupplement(key,file,metadata)
    if (mode==='ifMissing') return await legacy.saveLedgerAttachmentIfMissing(key,file,metadata)
    return await legacy.saveLedgerAttachment(key,file)
  } finally { finish() }
}
export const saveLedgerAttachment = (key:string,file:File) => put(key,file,'replace')
export const saveLedgerAttachmentIfMissing = (key:string,file:File,metadata:FileMetadata={}) => put(key,file,'ifMissing',metadata)
export const appendInvoiceSupplement = (key:string,file:File,metadata:FileMetadata) => put(key,file,'supplement',metadata)

export async function deleteUnusedLedgerAttachments(keys:string[], isReferenced:(key:string)=>boolean) {
  const remote = remoteAttachments()
  if (!remote && !isTauri()) return legacy.deleteUnusedLedgerAttachments(keys,isReferenced)
  const finish = beginFileWrite()
  try {
    await flushLocalData()
    const unused = [...new Set(keys)].filter(key => !isReferenced(key))
    if (!unused.length) return
    if (remote) await remote.deleteAttachments(unused)
    else await invoke('local_data_delete_attachments',{keys:unused})
  } finally { finish() }
}
