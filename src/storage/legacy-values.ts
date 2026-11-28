import { validateStoredValues } from '../lib/app-storage.ts'
import type { StoredValues } from './adapter.ts'

/** 仅从旧 profile 读。桌面启动器在复制附件、原生校验和首次备份成功后才提交。 */
export function readLegacyValues(source: Pick<Storage, 'length' | 'getItem' | 'key'>): StoredValues {
  const size = source.length
  const entries: Array<[string, string]> = []
  for (let index = 0; index < size; index++) {
    const key = source.key(index)
    const value = key === null ? null : source.getItem(key)
    if (key === null || value === null) throw new Error('旧数据读取中发生变化，请重试迁移')
    entries.push([key, value])
  }
  const values = Object.fromEntries(entries)
  if (Object.keys(values).length !== size || source.length !== size) throw new Error('旧数据键发生变化')
  if (entries.some(([key, raw]) => source.getItem(key) !== raw)) throw new Error('旧数据在迁移过程中被其他窗口更新')
  validateStoredValues(values)
  return values
}
