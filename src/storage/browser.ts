import { decodeValues, isRecord } from './adapter.ts'
import type { OriginalMode, StorageAdapter, StoredValues } from './adapter.ts'
import { getLedgerAttachment, saveLedgerAttachment, saveLedgerAttachmentIfMissing } from '../lib/legacy-ledger-attachments.ts'
import type { Attachment } from '../lib/legacy-ledger-attachments.ts'

interface Entry { revision: number, values: StoredValues }
export interface MigrationBackup {
  schemaVersion: 1
  createdAt: string
  values: StoredValues
  attachments: Attachment[]
}

function entry(value: unknown): Entry | null {
  if (value === undefined) return null
  if (!isRecord(value) || typeof value.revision !== 'number' || !Number.isSafeInteger(value.revision) || value.revision < 1)
    throw Error('浏览器数据清单版本损坏')
  return { revision: value.revision, values: decodeValues(value.values) }
}

/** All writers compare the current revision inside the IndexedDB write transaction. */
export class BrowserStorageAdapter implements StorageAdapter {
  private version: number | null | undefined

  private async access<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore, current: Entry | null) => T) {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('songhuodan-local-data', 1)
      open.onupgradeneeded = () => open.result.createObjectStore('state')
      open.onerror = () => reject(open.error)
      open.onsuccess = () => resolve(open.result)
    })
    try {
      return await new Promise<T>((resolve, reject) => {
        const tx = db.transaction('state', mode)
        const store = tx.objectStore('state')
        const read = store.get('current')
        let result: T
        let error: unknown
        read.onsuccess = () => {
          try { result = action(store, entry(read.result)) }
          catch (cause) { error = cause; tx.abort() }
        }
        tx.oncomplete = () => resolve(result)
        tx.onabort = () => reject(error ?? tx.error ?? Error('浏览器数据写入中断'))
      })
    } finally { db.close() }
  }

  async loadValues() {
    const current = await this.access('readonly', (_store, value) => value)
    this.version = current?.revision ?? null
    return current?.values ?? null
  }

  async migrate(backup: MigrationBackup) {
    const saved = await this.access('readwrite', (store, current) => {
      if (current) return current // A second tab completed the same import.
      const first: Entry = { revision: 1, values: backup.values }
      store.add(backup, 'initialBackup')
      store.add(first, 'current')
      return first
    })
    this.version = saved.revision
    return saved.values
  }

  async saveValues(values: StoredValues) {
    if (this.version === undefined) throw Error('请先载入账套')
    this.version = await this.access('readwrite', (store, current) => {
      if ((current?.revision ?? null) !== this.version) throw Error('另一窗口已保存，请重新载入并核对未保存修改')
      const revision = (current?.revision ?? 0) + 1
      store.put({ revision, values }, 'current')
      return revision
    })
  }

  async readOriginal(key: string) { return (await getLedgerAttachment(key))?.blob ?? null }
  async writeOriginal(key: string, file: File, mode: OriginalMode) {
    if (mode === 'ifMissing') return saveLedgerAttachmentIfMissing(key, file)
    await saveLedgerAttachment(key, file)
    return true
  }
}
