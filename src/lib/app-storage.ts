import type { StoredValues } from '../types/storage.ts'

export type AppStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> & {
  takeParsedItem?(key: string): unknown
}
interface State { pending: boolean, error: string, frozen: boolean }

let installed: AppStorage | undefined
// App modules are dynamically imported only after initialization. Pure logic tests
// can read defaults without a browser and inject their own writable repository.
export const appStorage: AppStorage = {
  getItem(key) { return installed?.getItem(key) ?? null },
  setItem(key, value) {
    if (!installed) throw new Error('本地存储尚未初始化')
    installed.setItem(key, value)
  },
  removeItem(key) {
    if (!installed) throw new Error('本地存储尚未初始化')
    installed.removeItem(key)
  },
  takeParsedItem(key) { return installed?.takeParsedItem?.(key) },
}

export function takeStoredJson<T = unknown>(key: string, storage: AppStorage = appStorage): T | undefined {
  const cached = storage.takeParsedItem?.(key)
  if (cached !== undefined) return cached as T
  const raw = storage.getItem(key)
  if (raw === null) return undefined
  return JSON.parse(raw) as T
}

export function installAppStorage(storage?: AppStorage) { installed = storage }

export function createDiskStorage(
  initial: StoredValues,
  write: (values: StoredValues) => Promise<void>,
  onState: (state: State) => void = () => {},
  initialParsed?: Map<string, unknown>,
) {
  const values = new Map(Object.entries(initial))
  const parsedCache = initialParsed ? new Map(initialParsed) : undefined
  let revision = 0
  let saved = 0
  let running: Promise<void> | undefined
  let error = ''
  let frozen = false
  const notify = () => onState({ pending: revision !== saved, error, frozen })
  function writable() {
    if (frozen) throw new Error('正在备份或恢复，请稍后操作')
    if (error) throw new Error('数据尚未保存，请先重试保存：' + error)
  }
  async function drain() {
    try {
      while (saved !== revision) {
        const version = revision
        await write(Object.fromEntries(values))
        saved = version
        error = ''
        notify()
      }
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause)
      notify()
      throw cause
    } finally {
      running = undefined
    }
  }
  function start() {
    if (!running) {
      running = Promise.resolve().then(drain)
      running.catch(() => {}) // The error is visible through state and retryable via flush.
    }
    return running
  }
  return {
    getItem(key: string) { return values.get(key) ?? null },
    takeParsedItem(key: string) {
      if (!parsedCache?.has(key)) return undefined
      const value = parsedCache.get(key)
      parsedCache.delete(key)
      return value
    },
    setItem(key: string, value: string) {
      writable()
      parsedCache?.delete(key)
      const text = String(value)
      if (values.get(key) === text) return
      values.set(key, text)
      revision++
      notify()
      start()
    },
    removeItem(key: string) {
      writable()
      parsedCache?.delete(key)
      if (values.delete(key)) { revision++; notify(); start() }
    },
    async flush() { while (revision !== saved) await start() },
    freeze(value: boolean) { frozen = value; notify() },
    get pending() { return revision !== saved },
    get error() { return error },
  }
}

const objectKeys = new Set(['invoiceLedger.v1', 'expenseDirectory.v1', 'priceCompareManualGroups', 'expenseAssignmentBackup.v1', 'appSettings.v1', 'bookkeepingPrefs.v1', 'reimbursementTemplates.v1'])
const arrayKeys = new Set(['paymentInvoiceLinks.v1', 'paymentRecords.v1', 'dailyJournal.v1', 'supplierDb.v1', 'invoiceLedgerTrash.v1', 'invoiceSupplements.v1', 'invoiceLedgerTrashCleanup.v1', 'deliveryPartitions.v1', 'reimbursementBatches.v1', 'reimbursementReceipts.v1'])

const uncachedValidationKeys = new Set(['expenseAssignmentBackup.v1', 'invoiceLedgerTrashCleanup.v1'])

export function validateStoredValuesWithCache(values: StoredValues) {
  const parsed = new Map<string, unknown>()
  for (const [key, raw] of Object.entries(values)) {
    if (!objectKeys.has(key) && !arrayKeys.has(key)) continue
    let value: unknown
    try { value = JSON.parse(raw) } catch { throw new Error(key + ' 数据格式损坏，旧数据已保留') }
    if (!value || typeof value !== 'object' || Array.isArray(value) !== arrayKeys.has(key))
      throw new Error(key + ' 数据结构异常，旧数据已保留')
    if (!uncachedValidationKeys.has(key)) parsed.set(key, value)
  }
  return { values, parsed }
}

export function validateStoredValues(values: StoredValues) {
  return validateStoredValuesWithCache(values).values
}

export interface StoreChange {
  key: string;
  write(): void;
  restoreState?(): void;
}

// 各仓库先写存储，再发布响应式状态。失败时按相反顺序恢复原值，包括原本不存在的键。
export function commitChanges(changes: StoreChange[]) {
  const written: { change: StoreChange; previous: string | null }[] = [];
  try {
    for (const change of changes) {
      const previous = appStorage.getItem(change.key);
      change.write();
      written.push({ change, previous });
    }
  } catch (error) {
    const errors = [error];
    for (const { change, previous } of written.reverse()) {
      try {
        if (previous === null) appStorage.removeItem(change.key);
        else appStorage.setItem(change.key, previous);
      } catch (rollbackError) { errors.push(rollbackError); }
      change.restoreState?.();
    }
    if (errors.length > 1) throw new AggregateError(errors, '保存和回滚均失败，请检查本地存储并核对备份。');
    throw error;
  }
}
