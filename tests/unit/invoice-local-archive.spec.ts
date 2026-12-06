import { afterEach, describe, expect, it, vi } from 'vitest'
import { appSettings, saveAppSettings } from '../../src/lib/app-settings.ts'
import { appStorage, installAppStorage } from '../../src/lib/app-storage.ts'
import { computeArchiveTarget, browserArchivePort, syncInvoiceArchive } from '../../src/lib/invoice-local-archive.ts'
import { checkMajorSupplierMatch } from '../../src/lib/major-supplier-check.ts'
import { emptySupplier } from '../../src/lib/supplier-directory.ts'
import * as platform from '../../src/lib/platform.ts'
import type { InvoiceFact } from '../../src/lib/invoice-domain.ts'

const fields: InvoiceFact = { seller: '甲/乙', buyer: '买方', project: '东区', number: '0001', date: '2026-05-01', total: '5000' }
const missing = () => new DOMException('未找到', 'NotFoundError')

// 运行实际浏览器归档端口，只替换浏览器提供的文件系统句柄。
class Directory {
  files = new Map<string, Blob>()
  directories = new Map<string, Directory>()
  async getDirectoryHandle(name: string, options?: { create?: boolean }) {
    if (!this.directories.has(name)) {
      if (!options?.create) throw missing()
      this.directories.set(name, new Directory())
    }
    return this.directories.get(name)!
  }
  async getFileHandle(name: string, options?: { create?: boolean }) {
    if (!this.files.has(name)) {
      if (!options?.create) throw missing()
      this.files.set(name, new Blob())
    }
    return {
      getFile: async () => this.files.get(name)!,
      createWritable: async () => ({
        write: async (blob: Blob) => { this.files.set(name, blob) },
        close: async () => {}, abort: async () => {},
      }),
    }
  }
  async removeEntry(name: string) { this.files.delete(name) }
  port(id = 'root') { return browserArchivePort({ id, handle: this as unknown as FileSystemDirectoryHandle }) }
}

function archived(result: Awaited<ReturnType<typeof syncInvoiceArchive>>) {
  expect(result.synced).toBe(true)
  return { ...fields, archiveRelativePath: result.relativePath, archiveTargetPath: result.targetPath, archiveRoot: result.root }
}

describe('发票本地归档', () => {
  it('替换六种字段并按勾选顺序生成可移植路径', () => {
    expect(computeArchiveTarget(fields, {
      sourceName: '原件.JPEG', filenameTemplate: '{销售方}-{购买方}-{工地}-{日期}-{金额}-{发票号码}',
      dims: ['project','seller','buyer','date','type'],
    })).toEqual({ fileName: '甲／乙-买方-东区-2026-05-01-5000.00-0001.jpeg',
      parts: ['东区','甲／乙','买方','2026-05-01','未识别类型'],
      relativePath: '东区/甲／乙/买方/2026-05-01/未识别类型/甲／乙-买方-东区-2026-05-01-5000.00-0001.jpeg' })
    expect(computeArchiveTarget({ seller: '..', project: 'CON' }, { dims: ['project','seller'] }).parts).toEqual(['_CON','未识别销售方'])
  })

  it('首次写入原件，修改时移动；重名后再次保存仍使用已分配的路径', async () => {
    const root = new Directory(), file = new File(['original'], '扫描.PNG')
    const getOriginal = vi.fn(async () => file)
    const options = { port: root.port(), dims: ['project'], filenameTemplate: '{销售方}', getOriginal }
    const first = archived(await syncInvoiceArchive('1', fields, file, options))
    expect(first.archiveRelativePath).toBe('东区/甲／乙.png')
    const west = await root.getDirectoryHandle('西区', { create: true })
    west.files.set('新名称.png', new Blob(['another invoice']))
    const moved = { ...first, seller: '新名称', project: '西区' }
    const result = await syncInvoiceArchive('1', moved, undefined, options)
    expect(result.relativePath).toBe('西区/新名称(2).png')
    expect(await west.files.get('新名称.png')?.text()).toBe('another invoice')
    expect(await west.files.get('新名称(2).png')?.text()).toBe('original')
    expect((await root.getDirectoryHandle('东区')).files.size).toBe(0)
    const write = vi.spyOn(west, 'removeEntry')
    const same = await syncInvoiceArchive('1', { ...archived(result), seller: '新名称', project: '西区' }, undefined, options)
    expect(same.relativePath).toBe(result.relativePath)
    expect(write).not.toHaveBeenCalled()
    expect(west.files.size).toBe(2)
    expect(getOriginal).not.toHaveBeenCalled()
  })

  it('旧文件丢失时才读取台账附件，切换目录后不会移动同名的其他文件', async () => {
    const root = new Directory(), file = new File(['ledger'], '票据.jpg')
    const getOriginal = vi.fn(async () => file)
    const options = { port: root.port(), filenameTemplate: '{发票号码}', getOriginal }
    const old = { ...fields, archiveRelativePath: '0001.jpg', archiveRoot: 'root' }
    const restored = await syncInvoiceArchive('1', old, undefined, options)
    expect(restored.relativePath).toBe('0001.jpg')
    expect(getOriginal).toHaveBeenCalledExactlyOnceWith('1')
    root.files.set('0001.jpg', new Blob(['unrelated']))
    const switched = await syncInvoiceArchive('1', { ...old, archiveRoot: 'different root' }, undefined, options)
    expect(switched.relativePath).toBe('0001(2).jpg')
    expect(await root.files.get('0001.jpg')?.text()).toBe('unrelated')
  })

  it('目录被禁用、权限错误或无法移除源文件时保留原件并返回状态', async () => {
    const root = new Directory(), port = root.port()
    const getOriginal = vi.fn()
    expect(await syncInvoiceArchive('1', fields, undefined, { getOriginal })).toEqual({ synced: false, skippedReason: 'disabled' })
    const original = new Blob(['original'])
    root.files.set('old.pdf', original)
    const entry = { ...fields, archiveRelativePath: 'old.pdf' }
    vi.spyOn(root, 'removeEntry').mockRejectedValueOnce(Error('权限已撤销'))
    expect(await syncInvoiceArchive('1', entry, undefined, { port, getOriginal })).toEqual({ synced: false, error: '权限已撤销' })
    expect([...root.files]).toEqual([['old.pdf', original]])
    expect((await syncInvoiceArchive('1', { ...entry, archiveRelativePath: '../外部.pdf' }, undefined, { port })).synced).toBe(false)
    expect(getOriginal).not.toHaveBeenCalled()
  })

  it('桌面改名只传路径，原归档文件缺失时才向 Tauri 补传原件', async () => {
    vi.spyOn(platform, 'isTauri').mockReturnValue(true)
    const invoke = vi.spyOn(platform, 'invokeTauri').mockRejectedValueOnce('找不到原归档文件且未提供新文件内容')
      .mockResolvedValueOnce('0001.jpg')
    const getOriginal = vi.fn(async () => new File(['test'], '扫描.jpg'))
    const dir = appSettings.invoiceArchiveDir
    const enabled = appSettings.invoiceArchiveAutoSync
    try {
      appSettings.invoiceArchiveDir = 'D:/模拟归档'
      const entry = { ...fields, archiveRelativePath: '旧名.jpg' }
      const options = { filenameTemplate: '{发票号码}', getOriginal }
      expect(await syncInvoiceArchive('1', entry, undefined, options)).toMatchObject({ synced: true, relativePath: '0001.jpg' })
      expect(invoke).toHaveBeenNthCalledWith(1, 'sync_archive_file', {
        root: 'D:/模拟归档', parts: [], fileName: '0001.jpg', oldRelativePath: '旧名.jpg', dataBase64: null,
      })
      expect(invoke).toHaveBeenNthCalledWith(2, 'sync_archive_file', {
        root: 'D:/模拟归档', parts: [], fileName: '0001.jpg', oldRelativePath: null, dataBase64: 'dGVzdA==',
      })
      appSettings.invoiceArchiveAutoSync = false
      expect(await syncInvoiceArchive('1', entry, undefined, options)).toEqual({ synced: false, skippedReason: 'disabled' })
      expect(invoke).toHaveBeenCalledTimes(2)
    } finally {
      appSettings.invoiceArchiveDir = dir
      appSettings.invoiceArchiveAutoSync = enabled
    }
  })
})

describe('大额分供方判断', () => {
  const supplier = { ...emptySupplier(), name: '盛源（建材）', shortName: '盛源', invoiceName: 'ＳＹ开票', aliases: ['东区-建材'] }
  it.each(['盛源 建材','盛源','sy开票','东区（建材）'])('匹配资料库名称 %s', seller => {
    expect(checkMajorSupplierMatch({ seller, total: -5000 }, [supplier])).toMatchObject({ status: 'matched', needsPrompt: false, amount: 5000, supplier })
  })
  it('达到门槛才提示，销售方缺失或金额不是有限数时跳过', () => {
    expect(checkMajorSupplierMatch({ seller: '新公司', total: 4999.99 }, [])).toMatchObject({ status: 'below_threshold', needsPrompt: false })
    expect(checkMajorSupplierMatch({ seller: '盛源建', total: -6000 }, [supplier], 6000)).toEqual({
      seller: '盛源建', amount: 6000, threshold: 6000, status: 'unmatched_major', needsPrompt: true,
    })
    expect(checkMajorSupplierMatch({ total: 9000 }, []).needsPrompt).toBe(false)
    expect(checkMajorSupplierMatch({ seller: '新公司', total: Infinity }, []).needsPrompt).toBe(false)
  })
})

describe('归档模板设置', () => {
  afterEach(() => {
    appSettings.invoiceFilenameTemplate = '{销售方}：{日期}={金额}元'
    saveAppSettings()
    installAppStorage()
  })
  it('从打印导出的共享键读取并将设置写回同一个键', () => {
    const values = new Map<string, string>()
    installAppStorage({ getItem: key => values.get(key) ?? null, setItem: (k,v) => { values.set(k,v) }, removeItem: k => { values.delete(k) } })
    appStorage.setItem('invoiceFilenameTemplate', '{金额}')
    expect(appSettings.invoiceFilenameTemplate).toBe('{金额}')
    appSettings.invoiceFilenameTemplate = '{工地}'
    saveAppSettings()
    expect(values.get('invoiceFilenameTemplate')).toBe('{工地}')
    expect(JSON.parse(values.get('appSettings.v1')!)).toMatchObject({ invoiceArchiveDir: '', invoiceArchiveAutoSync: true,
      majorSupplierThreshold: 5000, invoiceFilenameTemplate: '{工地}', invoiceArchiveDims: [] })
  })
})
