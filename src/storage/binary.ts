import { bytesToBase64 } from '../lib/file-utils.ts'
import type { Attachment, FileMetadata, Supplement } from '../lib/legacy-ledger-attachments.ts'
import { isRecord } from './adapter.ts'

export async function encodeFile(file: File) {
  return { name: file.name || '原件', type: file.type || '', lastModified: file.lastModified || 0,
    dataBase64: bytesToBase64(await file.arrayBuffer()) }
}

export function decodeFile(value: unknown): File {
  if (!isRecord(value) || typeof value.dataBase64 !== 'string' || typeof value.name !== 'string'
    || typeof value.type !== 'string' || typeof value.lastModified !== 'number') throw Error('原件格式损坏')
  const bytes = Uint8Array.from(atob(value.dataBase64), c => c.charCodeAt(0))
  return new File([bytes], value.name, { type: value.type, lastModified: value.lastModified })
}

export async function encodeAttachment(record: Attachment) {
  return {
    ...record,
    blob: record.blob ? await encodeFile(record.blob) : undefined,
    supplements: record.supplements ? await Promise.all(record.supplements.map(async item => ({
      ...item, blob: await encodeFile(item.blob),
    }))) : undefined,
  }
}

function metadata(v: Record<string, unknown>): FileMetadata {
  const result = { ...v }
  for (const key of ['hash', 'name', 'kind', 'type']) {
    if (result[key] == null) delete result[key]
    else if (typeof result[key] !== 'string') throw Error('附件元数据损坏：'+key)
  }
  return result
}

export function decodeAttachment(value: unknown): Attachment {
  if (!isRecord(value) || typeof value.key !== 'string') throw Error('原件记录标识无效')
  if (value.supplements != null && !Array.isArray(value.supplements)) throw Error('补充附件清单无效')
  const supplements = (value.supplements ?? []).map((item: unknown): Supplement => {
    if (!isRecord(item)) throw Error('补充附件无效')
    return { ...metadata(item), blob: decodeFile(item.blob) }
  })
  return { ...metadata(value), key: value.key, blob: value.blob ? decodeFile(value.blob) : undefined, supplements }
}

export function decodeAttachmentMetadata(value: unknown) {
  if (!Array.isArray(value)) throw Error('原件索引无效')
  return value.map((row: unknown) => {
    if (!isRecord(row) || typeof row.key !== 'string' || typeof row.hasOriginal !== 'boolean' || !Array.isArray(row.supplements)) throw Error('原件索引项无效')
    return { key: row.key, hasOriginal: row.hasOriginal, supplements: row.supplements.map((item: unknown) => {
      if (!isRecord(item)) throw Error('补充附件索引无效')
      return metadata(item)
    }) }
  })
}
