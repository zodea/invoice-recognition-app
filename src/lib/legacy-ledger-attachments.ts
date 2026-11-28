import { isRecord } from '../storage/adapter.ts'

const DB_NAME = 'invoice-ledger-files'
const STORE = 'attachments'
export interface FileMetadata {
  [key: string]: unknown
  hash?: string
  kind?: string
  type?: string
  name?: string
}
export interface Supplement extends FileMetadata { blob: File }
export interface Attachment extends FileMetadata {
  key: string
  blob?: File
  supplements?: Supplement[]
}

function attachment(raw: unknown): Attachment {
  if (!isRecord(raw) || typeof raw.key !== 'string' || !raw.key) throw Error('旧原件记录缺少标识')
  if (raw.blob != null && !(raw.blob instanceof Blob)) throw Error('旧原件内容损坏：'+raw.key)
  if (raw.supplements != null && (!Array.isArray(raw.supplements) || raw.supplements.some(
    (item: unknown) => !isRecord(item) || !(item.blob instanceof Blob)))) throw Error('旧附件内容损坏：'+raw.key)
  return raw as Attachment
}

async function transact<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore, result: (v: T) => void, abort: (error: unknown) => void) => void): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(DB_NAME, 1)
    open.onupgradeneeded = () => open.result.createObjectStore(STORE, { keyPath: 'key' })
    open.onsuccess = () => resolve(open.result)
    open.onerror = () => reject(open.error)
  })
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode)
      let result: T
      let cause: unknown
      const abort = (error: unknown) => { cause = error; tx.abort() }
      tx.oncomplete = () => resolve(result)
      tx.onabort = () => reject(cause ?? tx.error ?? Error('原件操作已中断'))
      try { action(tx.objectStore(STORE), value => { result = value }, abort) }
      catch (error) { abort(error) }
    })
  } finally { db.close() }
}

export const getLedgerAttachment = (key: string) => transact<Attachment | undefined>('readonly', (store, done, abort) => {
  const request = store.get(key)
  request.onsuccess = () => {
    try { done(request.result === undefined ? undefined : attachment(request.result)) }
    catch (error) { abort(error) }
  }
})

function scan<T>(project: (item: Attachment) => T) {
  return transact<T[]>('readonly', (store, done, abort) => {
    const rows: T[] = []
    const request = store.openCursor()
    request.onsuccess = () => {
      const cursor = request.result
      if (!cursor) { done(rows); return }
      try { rows.push(project(attachment(cursor.value))); cursor.continue() }
      catch (error) { abort(error) }
    }
  })
}

// A single readonly transaction keeps all originals and supplements at the same
// point in time. IndexedDB returns Blob handles without loading file bytes into JS.
export const snapshotAttachments = () => scan(item => item)
export const listLedgerAttachmentMetadata = () => scan(item => ({
  key: item.key,
  hasOriginal: Boolean(item.blob),
  supplements: (item.supplements ?? []).map(({ hash, name, type }) => ({ hash, name, type })),
}))
export const listLedgerAttachmentKeys = async () => (await listLedgerAttachmentMetadata()).filter(row => row.hasOriginal).map(row => row.key)

export async function deleteUnusedLedgerAttachments(keys: readonly string[], isReferenced: (key: string) => boolean) {
  if (!keys.length) return
  await transact<void>('readwrite', (store) => {
    for (const key of new Set(keys)) if (!isReferenced(key)) store.delete(key)
  })
}

function updateAttachment(key: string, change: (previous: Attachment) => Attachment | null) {
  return transact<Attachment | null>('readwrite', (store, done, abort) => {
    const get = store.get(key)
    get.onsuccess = () => {
      try {
        const next = change(get.result === undefined ? { key } : attachment(get.result))
        if (next) store.put(next)
        done(next)
      } catch (error) { abort(error) }
    }
  })
}

export function saveLedgerAttachment(key: string, file: File) {
  if (!key || !file) throw Error('缺少发票号码或原件')
  return updateAttachment(key, previous => ({ ...previous, key, name: file.name || '发票原件', blob: file, savedAt: new Date().toISOString() }))
}

export function appendInvoiceSupplement(key: string, file: File, metadata: FileMetadata) {
  if (!key || !file || !metadata.hash) throw Error('缺少主发票、附件或内容标识')
  return updateAttachment(key, previous => {
    const supplements = previous.supplements ?? []
    if (supplements.some(item => item.hash === metadata.hash)) return previous
    return { ...previous, supplements: [...supplements, { ...metadata, name: file.name || '行程单附件', blob: file, linkedAt: new Date().toISOString() }] }
  })
}

export async function saveLedgerAttachmentIfMissing(key: string, file: File, metadata: FileMetadata = {}) {
  if (!key || !file) throw Error('缺少发票号码或原件')
  const saved = await updateAttachment(key, previous => previous.blob ? null : {
    ...previous, ...metadata, key, name: file.name || '发票原件', blob: file, savedAt: new Date().toISOString(),
  })
  return saved !== null
}
