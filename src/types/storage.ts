/** Values 是现有 Rust v1 清单的 values 字段，保留旧键及未知字段。 */
export type StoredValues = Record<string, string>
export type OriginalMode = 'replace' | 'ifMissing'

export interface StorageAdapter {
  loadValues(): Promise<StoredValues | null>
  saveValues(values: StoredValues): Promise<void>
  readOriginal(key: string): Promise<File | null>
  writeOriginal(key: string, file: File, mode: OriginalMode): Promise<boolean>
}

