import { invoke } from '@tauri-apps/api/core'
import { decodeFile, encodeFile } from './binary.ts'
import { decodeValues, isRecord } from './adapter.ts'
import type { OriginalMode, StorageAdapter, StoredValues } from './adapter.ts'

export class TauriFileStorageAdapter implements StorageAdapter {
  async loadValues() {
    const boot = await invoke<unknown>('local_data_init')
    if (!isRecord(boot)) throw new Error('本地数据初始化响应无效')
    if (boot.loadError) throw new Error(String(boot.loadError))
    if (boot.snapshot === null) return null
    if (!isRecord(boot.snapshot)) throw new Error('本地数据清单缺失')
    return decodeValues(boot.snapshot.values)
  }
  saveValues(values: StoredValues) {
    return invoke<void>('local_data_save_values', { values })
  }
  async readOriginal(key: string) {
    const record = await invoke<unknown>('local_data_get_attachment', { key })
    if (record === null) return null
    if (!isRecord(record)) throw new Error('附件记录损坏')
    const blob = record.blob
    if (blob == null) return null
    return decodeFile(blob)
  }
  async writeOriginalsBatch(items: { key: string; file: File }[]) {
    const savedAt = new Date().toISOString()
    const encoded = await Promise.all(items.map(async ({ key, file }) => ({
      key, blob: await encodeFile(file), mode: 'ifMissing', metadata: { name: file.name, savedAt },
    })))
    const written = await invoke<boolean[]>('local_data_put_attachments_batch', { items: encoded })
    if (written.length !== items.length) throw new Error('批量原件写入结果不完整')
    return written
  }
  async writeOriginal(key: string, file: File, mode: OriginalMode) {
    const blob = await encodeFile(file)
    return invoke<boolean>('local_data_put_attachment', { key, blob, mode,
      metadata: { name: file.name, savedAt: new Date().toISOString() } })
  }
}

export { TauriFileStorageAdapter as FileStorageAdapter }
