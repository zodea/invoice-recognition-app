import type { OriginalMode, StorageAdapter, StoredValues } from './adapter.ts'

export class MemoryStorageAdapter implements StorageAdapter {
  private values: StoredValues | null = null
  private originals = new Map<string, File>()

  async loadValues() { return this.values && { ...this.values } }
  async saveValues(values: StoredValues) { this.values = { ...values } }
  async readOriginal(key: string) { return this.originals.get(key) ?? null }
  async writeOriginal(key: string, file: File, mode: OriginalMode) {
    if (mode === 'ifMissing' && this.originals.has(key)) return false
    this.originals.set(key, file)
    return true
  }
}

export { MemoryStorageAdapter as MemoryAdapter }
