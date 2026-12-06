import { appSettings, saveAppSettings } from './app-settings.ts'
import { bytesToBase64 } from './file-utils.ts'
import type { InvoiceFact } from './invoice-domain.ts'
import { invoiceExportFileName, invoiceFolderParts, pickTauriExportDir } from './invoice-export-package.ts'
import { getLedgerAttachment } from './ledger-attachments.ts'
import { invokeTauri, isTauri } from './platform.ts'

interface NamingOptions { filenameTemplate?: string; dims?: string[]; sourceName?: string; mimeType?: string }
interface ArchiveTarget { parts: string[]; fileName: string; relativePath: string }
export interface ArchivePort {
  root: string
  sync(target: ArchiveTarget, oldPath?: string, blob?: Blob): Promise<string>
}
interface SyncOptions extends NamingOptions {
  port?: ArchivePort
  getOriginal?: (key: string) => Promise<Blob | undefined>
}
interface ArchiveResult {
  synced: boolean
  relativePath?: string
  targetPath?: string
  root?: string
  skippedReason?: string
  error?: string
}
const MISSING = '找不到原归档文件且未提供新文件内容'
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error)

function archivePart(value: string) {
  const part = value.replace(/^\.+|[. ]+$/g, '') || '未识别'
  return /^(con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³])(?:\.|$)/i.test(part) ? '_' + part : part
}

export function computeArchiveTarget(entry: InvoiceFact, options: NamingOptions = {}): ArchiveTarget {
  const invoice = { fields: entry, name: options.sourceName || entry.archiveRelativePath || entry.sourcePath, blob: { type: options.mimeType || '' } }
  const parts = invoiceFolderParts(invoice, options.dims).map(archivePart)
  const fileName = archivePart(invoiceExportFileName(invoice, options.filenameTemplate))
  return { parts, fileName, relativePath: [...parts, fileName].join('/') }
}

interface DirectoryBinding { id: string; handle: FileSystemDirectoryHandle }
let binding: DirectoryBinding | undefined

// 句柄只能由 IndexedDB 结构化克隆，不能保存在 JSON 设置或备份中。
async function storedBinding(update?: DirectoryBinding | null): Promise<DirectoryBinding | undefined> {
  if (typeof indexedDB === 'undefined') return binding
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('invoice-local-archive', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('directory')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  try {
    return await new Promise<DirectoryBinding | undefined>((resolve, reject) => {
      const tx = db.transaction('directory', update === undefined ? 'readonly' : 'readwrite')
      const store = tx.objectStore('directory')
      const read = update === undefined ? store.get('selected') : undefined
      if (update === null) store.delete('selected')
      else if (update) store.put(update, 'selected')
      tx.oncomplete = () => resolve(read?.result ?? update ?? undefined)
      tx.onabort = () => reject(tx.error || Error('浏览器保存归档目录失败'))
    })
  } finally { db.close() }
}

export async function pickInvoiceArchiveDirectory() {
  try {
    if (isTauri()) {
      const path = await pickTauriExportDir()
      if (!path) return
      appSettings.invoiceArchiveDir = path
    } else {
      if (!window.showDirectoryPicker) throw Error('当前浏览器不支持选择归档目录')
      const handle = await window.showDirectoryPicker({ mode: 'readwrite' })
      const previous = binding || await storedBinding()
      const id = previous && await handle.isSameEntry(previous.handle) ? previous.id : crypto.randomUUID()
      await storedBinding({ id, handle })
      binding = { id, handle }
      appSettings.invoiceArchiveDir = handle.name
    }
    saveAppSettings()
  } catch (error) {
    if (!(error instanceof Error && error.name === 'AbortError')) throw error
  }
}

export async function clearInvoiceArchiveDirectory() {
  if (!isTauri()) await storedBinding(null)
  binding = undefined
  appSettings.invoiceArchiveDir = ''
  saveAppSettings()
}

function tauriPort(root: string): ArchivePort {
  return { root, async sync({ parts, fileName }, oldPath, blob) {
    return invokeTauri<string>('sync_archive_file', { root, parts, fileName, oldRelativePath: oldPath ?? null,
      dataBase64: blob ? bytesToBase64(await blob.arrayBuffer()) : null })
  } }
}

function errorNamed(error: unknown, name: string) {
  return error instanceof Error && error.name === name
}

async function browserDir(root: FileSystemDirectoryHandle, parts: string[], create: boolean) {
  let dir = root
  for (const part of parts) dir = await dir.getDirectoryHandle(part, { create })
  return dir
}

async function browserSource(root: FileSystemDirectoryHandle, path: string) {
  const parts = path.split('/')
  if (parts.some(part => !part || part === '.' || part === '..' || /[\\:]/.test(part))) throw Error('无效的原归档路径')
  const name = parts.pop()!
  try {
    const parent = await browserDir(root, parts, false)
    return { parent, name, handle: await parent.getFileHandle(name) }
  } catch (error) {
    if (!errorNamed(error, 'NotFoundError')) throw error
  }
}

async function availableName(dir: FileSystemDirectoryHandle, preferred: string) {
  const dot = preferred.lastIndexOf('.')
  const stem = dot < 0 ? preferred : preferred.slice(0, dot)
  const ext = preferred.slice(stem.length)
  for (let index = 1; ; index++) {
    const name = index === 1 ? preferred : stem + '(' + index + ')' + ext
    try { await dir.getFileHandle(name) } catch (error) {
      if (errorNamed(error, 'NotFoundError')) return name
      if (!errorNamed(error, 'TypeMismatchError')) throw error
    }
  }
}

export function browserArchivePort({ id, handle }: DirectoryBinding): ArchivePort {
  async function sync(target: ArchiveTarget, oldPath?: string, blob?: Blob) {
    const old = oldPath ? await browserSource(handle, oldPath) : undefined
    if (old && oldPath === target.relativePath) return oldPath
    const data = old ? await old.handle.getFile() : blob
    if (!data) throw Error(MISSING)
    const dir = await browserDir(handle, target.parts, true)
    const name = await availableName(dir, target.fileName)
    const file = await dir.getFileHandle(name, { create: true })
    try {
      const writable = await file.createWritable()
      try { await writable.write(data); await writable.close() }
      catch (error) { await writable.abort().catch(() => {}); throw error }
      if (old) await old.parent.removeEntry(old.name)
    } catch (error) {
      await dir.removeEntry(name).catch(() => {})
      throw error
    }
    return [...target.parts, name].join('/')
  }
  return { root: id, sync: (...args) => globalThis.navigator?.locks
    ? navigator.locks.request('invoice-local-archive', () => sync(...args)) : sync(...args) }
}

async function archivePort(): Promise<ArchivePort> {
  if (isTauri()) return tauriPort(appSettings.invoiceArchiveDir)
  binding ??= await storedBinding()
  if (!binding || binding.handle.name !== appSettings.invoiceArchiveDir) throw Error('请在设置中重新选择归档目录')
  return browserArchivePort(binding)
}

export async function syncInvoiceArchive(key: string, entry: InvoiceFact, blob?: Blob, options: SyncOptions = {}): Promise<ArchiveResult> {
  try {
    if (!appSettings.invoiceArchiveAutoSync || (!options.port && !appSettings.invoiceArchiveDir)) {
      return { synced: false, skippedReason: 'disabled' }
    }
    const port = options.port || await archivePort()
    // 切换根目录后，旧相对路径在新目录里可能属于另一张发票。
    const old = !entry.archiveRoot || entry.archiveRoot === port.root ? entry.archiveRelativePath : undefined
    const getOriginal = options.getOriginal ?? (async key => (await getLedgerAttachment(key))?.blob)
    const naming = { filenameTemplate: appSettings.invoiceFilenameTemplate, dims: appSettings.invoiceArchiveDims, ...options }
    function targetFor(file?: Blob) {
      const name = file && 'name' in file && typeof file.name === 'string' ? file.name : undefined
      return computeArchiveTarget(entry, { ...naming, sourceName: naming.sourceName || name, mimeType: file?.type })
    }
    let target = targetFor(old ? undefined : blob)
    if (old) {
      // 命名冲突可能已分配 (2) 等后缀。模板输出未变时保留已分配的文件名。
      let desired = target
      if (entry.archiveTargetPath === target.relativePath) {
        const parts = old.split('/')
        desired = { fileName: parts.pop()!, parts, relativePath: old }
      }
      try {
        const path = await port.sync(desired, old)
        return { synced: true, relativePath: path, targetPath: target.relativePath, root: port.root }
      } catch (error) { if (errorText(error) !== MISSING) throw error }
    }
    const data = blob ?? await getOriginal(key)
    if (!data) throw Error(MISSING)
    target = targetFor(data)
    const path = await port.sync(target, undefined, data)
    return { synced: true, relativePath: path, targetPath: target.relativePath, root: port.root }
  } catch (error) { return { synced: false, error: errorText(error) } }
}
