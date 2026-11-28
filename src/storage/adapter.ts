import type { StoredValues } from '../types/storage.ts'
export type { StoredValues, OriginalMode, StorageAdapter } from '../types/storage.ts'
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function decodeValues(value: unknown): StoredValues {
  if (!isRecord(value)) throw new Error('业务数据清单格式错误')
  return Object.fromEntries(Object.entries(value).map(([key, raw]) => {
    if (typeof raw !== 'string') throw new Error('无效的业务数据值：' + key)
    return [key, raw]
  }))
}
