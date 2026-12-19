import { getLedgerAttachment, listLedgerAttachmentMetadata, snapshotAttachments } from './legacy-ledger-attachments.ts'
import { reactive } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { isTauri } from './platform.ts'
import { createDiskStorage, installAppStorage, validateStoredValues, validateStoredValuesWithCache } from './app-storage.ts'
import { decodeValues, isRecord } from '../storage/adapter.ts'
import { BrowserStorageAdapter } from '../storage/browser.ts'
import { FileStorageAdapter } from '../storage/file.ts'
import { HttpStorageAdapter } from '../storage/http.ts'
import { readLegacyValues } from '../storage/legacy-values.ts'
import { encodeAttachment } from '../storage/binary.ts'
import type { StoredValues } from '../types/storage.ts'

export const localDataState = reactive({ desktop: isTauri(), root: '', pending: false, error: '', busy: false, fileWrites: 0, migration: '', notice: '', ready: false })
let disk: ReturnType<typeof createDiskStorage> | undefined
let remote: HttpStorageAdapter | undefined
let opening: Promise<void> | undefined
const fileWaiters = new Set<() => void>()
export function remoteAttachments() { return remote }

export function beginFileWrite() {
  if (localDataState.busy) throw new Error('正在备份或恢复，请稍后操作')
  localDataState.fileWrites++
  let finished = false
  return () => {
    if (finished) return
    finished = true
    localDataState.fileWrites--
    if (!localDataState.fileWrites) { fileWaiters.forEach(resolve => resolve()); fileWaiters.clear() }
  }
}
function waitForWrites() { return new Promise<void>(resolve => fileWaiters.add(resolve)) }
export async function flushLocalData() { await disk?.flush() }

const templateKey = 'reimbursementTemplates.v1'
function openedDisk() {
  if (!disk) throw new Error('本地账套尚未打开')
  return disk
}
export function readTemplateCatalog() { return openedDisk().getItem(templateKey) }
export async function updateTemplateCatalog(previous: string | null, next: string) {
  const store = openedDisk()
  const current = store.getItem(templateKey)
  if (current !== previous && current !== next) throw new Error('模板已更新，请重新打开面板')
  if (current !== next) store.setItem(templateKey, next)
  await store.flush()
}

type Progress = (message: string) => void

async function nativeValues(onProgress: Progress) {
  const boot = await invoke<unknown>('local_data_init', { boot: true })
  if (!isRecord(boot) || typeof boot.root !== 'string') throw Error('本地数据初始化响应无效')
  localDataState.root = boot.root
  if (boot.loadError) throw Error(String(boot.loadError) + '，请从完整备份恢复')
  if (isRecord(boot.snapshot)) return decodeValues(boot.snapshot.values)
  if (boot.snapshot !== null) throw Error('本地账套清单无效')

  onProgress('正在读取旧台账、档案和设置…')
  const values = readLegacyValues(window.localStorage)
  const records = await listLedgerAttachmentMetadata()
  let index = 0
  for (const { key } of records) {
    onProgress('正在迁移原件及附件 '+ ++index +' / '+records.length+'，请勿关闭软件…')
    const record = await getLedgerAttachment(key)
    if (!record) throw Error('旧原件读取失败，迁移已停止')
    await invoke('local_data_migrate_record', { record: await encodeAttachment(record) })
  }
  onProgress('正在逐个校验原件并创建首次完整备份…')
  await invoke('local_data_finish_migration', { values, records: records.length })
  const saved = await new FileStorageAdapter().loadValues()
  if (saved === null) throw Error('迁移后找不到本地清单')
  localDataState.migration = '已迁移旧清单与 '+records.length+' 组原件，首次完整备份已保存。'
  return saved
}

async function webValues(adapter: BrowserStorageAdapter | HttpStorageAdapter, onProgress: Progress) {
  const existing = await adapter.loadValues()
  if (existing !== null) return existing
  onProgress('正在读取旧清单并备份台账与附件…')
  // When moving a Web profile to a local backend, the current IndexedDB revision
  // takes precedence over the read-only legacy copy from the original migration.
  const browser = adapter instanceof HttpStorageAdapter ? await new BrowserStorageAdapter().loadValues() : null
  const values = browser === null ? readLegacyValues(window.localStorage) : validateStoredValues(browser)
  const attachments = await snapshotAttachments()
  const saved = adapter instanceof BrowserStorageAdapter
    ? await adapter.migrate({ schemaVersion: 1, createdAt: new Date().toISOString(), values, attachments })
    : await adapter.migrate(values, attachments)
  localDataState.migration = '已备份并迁移旧清单与 '+attachments.length+' 组原件。'
  return saved
}

export function localApiPath(value: string, origin: string) {
  const base = new URL(value, origin)
  if (base.origin !== new URL(origin).origin || base.username || base.password || base.hash || base.search)
    throw Error('本地后台必须使用同源 API 路径')
  return base.pathname.replace(/\/$/, '')
}

async function initialize(onProgress: Progress) {
  let values: StoredValues
  let adapter: FileStorageAdapter | BrowserStorageAdapter | HttpStorageAdapter
  const windowModule = isTauri() ? import('@tauri-apps/api/window').catch(() => undefined) : undefined
  if (isTauri()) {
    adapter = new FileStorageAdapter()
    values = await nativeValues(onProgress)
  } else {
    const api: unknown = import.meta.env?.VITE_STORAGE_API_BASE
    const webAdapter = typeof api === 'string' && api ? new HttpStorageAdapter(localApiPath(api, window.location.origin)) : new BrowserStorageAdapter()
    values = await webValues(webAdapter, onProgress)
    adapter = webAdapter
    if (webAdapter instanceof HttpStorageAdapter) remote = webAdapter
  }
  const { values: validated, parsed } = validateStoredValuesWithCache(values)
  const store = createDiskStorage(validated, snapshot => adapter.saveValues(snapshot), state => {
    localDataState.pending = state.pending
    localDataState.error = state.error
  }, parsed)
  disk = store
  installAppStorage(store)
  const hasPending = () => Boolean(store.pending || store.error || localDataState.fileWrites || localDataState.busy)
  window.addEventListener('beforeunload', event => {
    if (hasPending()) { event.preventDefault(); event.returnValue = '' }
  })
  if (windowModule) {
    const mod = await windowModule
    if (mod) {
      const { getCurrentWindow } = mod
      void Promise.resolve(getCurrentWindow().onCloseRequested(async event => {
        if (!hasPending()) return
        event.preventDefault()
        if (localDataState.busy) return
        try {
          if (localDataState.fileWrites) await waitForWrites()
          await store.flush()
          await getCurrentWindow().destroy()
        } catch { localDataState.notice = '数据保存失败，已阻止关闭。请重试保存或检查磁盘空间。' }
      })).catch(() => {})
    }
  }
  localDataState.ready = true
}

export function initializeLocalData(onProgress: Progress = () => {}) {
  opening ??= initialize(onProgress).catch(error => { opening = undefined; throw error })
  return opening
}

export async function withLocalDataPaused<T>(operation: () => T | Promise<T>) {
  if (localDataState.busy) throw new Error('已有数据操作正在进行')
  localDataState.busy = true
  try {
    if (localDataState.fileWrites) await waitForWrites()
    await new Promise<void>(resolve => setTimeout(resolve, 0))
    disk?.freeze(true)
    await flushLocalData()
    return await operation()
  } finally { disk?.freeze(false); localDataState.busy = false }
}
