import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BrowserStorageAdapter } from '../../src/storage/browser'
import type { MigrationBackup } from '../../src/storage/browser'
import { appendInvoiceSupplement, deleteUnusedLedgerAttachments, getLedgerAttachment, listLedgerAttachmentKeys,
  listLedgerAttachmentMetadata, saveLedgerAttachment, saveLedgerAttachmentIfMissing, snapshotAttachments } from '../../src/lib/legacy-ledger-attachments'

beforeEach(() => vi.stubGlobal('indexedDB', new IDBFactory()))
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

const file = new File(['invoice'], '发票.pdf', { type: 'application/pdf', lastModified: 99 })
const backup = (values = { 'paymentRecords.v1':'[]' }): MigrationBackup => ({
  schemaVersion: 1, createdAt: '2026-11-11T00:00:00Z', values, attachments: [],
})

it('并发迁移只允许一次发布，正常更新依修订号提交，陈旧写被拒绝', async () => {
  const first = new BrowserStorageAdapter(), second = new BrowserStorageAdapter()
  await expect(first.saveValues({})).rejects.toThrow('先载入')
  expect(await first.loadValues()).toBeNull()
  expect(await second.loadValues()).toBeNull()
  const source = backup()
  const [a,b] = await Promise.all([first.migrate(source),second.migrate(backup({ 'paymentRecords.v1':'[1]' }))])
  expect(a).toEqual(b)
  const sourceValues = { ...a, item:'new' }
  await first.saveValues(sourceValues)
  await expect(second.saveValues({ item:'stale' })).rejects.toThrow('另一窗口')
  expect(await second.loadValues()).toEqual(sourceValues)
  await second.saveValues({ item:'again' })
  expect(await first.loadValues()).toEqual({ item:'again' })
})

it('备份失败整笔回滚，修复数据后重新迁移', async () => {
  const store = new BrowserStorageAdapter(), broken = backup()
  broken.attachments.push({ key:'oops', callback: () => 1 })
  await expect(store.migrate(broken)).rejects.toThrow()
  expect(await store.loadValues()).toBeNull()
  expect(await store.migrate(backup())).toEqual(backup().values)
})

it('原件及补件共用旧数据库，去重、删除与冻结时快照保留正确的资料', async () => {
  const store = new BrowserStorageAdapter()
  expect(await store.readOriginal('a')).toBeNull()
  expect(await store.writeOriginal('a',file,'replace')).toBe(true)
  expect(await store.writeOriginal('a',file,'ifMissing')).toBe(false)
  expect(await saveLedgerAttachmentIfMissing('b',file,{kind:'转账'})).toBe(true)
  expect(await (await store.readOriginal('a'))?.text()).toBe('invoice')
  await appendInvoiceSupplement('a', file, { hash:'a1', type:'票据', kind:'行程单' })
  await appendInvoiceSupplement('a', file, { hash:'a1' })
  const snapshot = await snapshotAttachments()
  expect(snapshot.find(r => r.key === 'a')?.supplements).toHaveLength(1)
  expect(await listLedgerAttachmentMetadata()).toContainEqual({ key:'a',hasOriginal:true,supplements:[{ hash:'a1',type:'票据',name:'发票.pdf' }] })
  expect(await listLedgerAttachmentKeys()).toEqual(['a','b'])
  await deleteUnusedLedgerAttachments(['a','b','b'], key => key === 'a')
  expect(await getLedgerAttachment('b')).toBeUndefined()
  expect(await (await getLedgerAttachment('a'))?.blob?.text()).toBe('invoice')
  expect(() => saveLedgerAttachment('',file)).toThrow()
  expect(() => appendInvoiceSupplement('a',file,{})).toThrow()
  await expect(saveLedgerAttachmentIfMissing('',file)).rejects.toThrow()
})

it('Web 启动仅首次读取旧库，模板随当前账套保存、重开、比较版本', async () => {
  vi.resetModules()
  const source = new Map([['paymentRecords.v1','[]']])
  const legacy = { length: 1, key: (index:number) => [...source.keys()][index] ?? null,
    getItem: vi.fn((key:string) => source.get(key) ?? null) }
  vi.stubGlobal('window', Object.assign(new EventTarget(), { localStorage: legacy }))
  const { initializeLocalData, localDataState, beginFileWrite, withLocalDataPaused } = await import('../../src/lib/local-data')
  await Promise.all([initializeLocalData(),initializeLocalData()])
  expect(localDataState.ready).toBe(true)
  const { openTemplates } = await import('../../src/storage/template-repository')
  const first = await openTemplates(), second = await openTemplates()
  await first.save({ ...first.initial, active:'finance' })
  await expect(second.save(second.initial)).rejects.toThrow('模板已更新')
  const stored = await new BrowserStorageAdapter().loadValues()
  expect(stored?.['paymentRecords.v1']).toBe('[]')
  expect(JSON.parse(stored?.['reimbursementTemplates.v1'] ?? '{}').active).toBe('finance')
  const done = beginFileWrite(), operation = vi.fn()
  const paused = withLocalDataPaused(operation)
  expect(() => beginFileWrite()).toThrow('备份或恢复')
  await expect(withLocalDataPaused(operation)).rejects.toThrow('已有数据操作')
  done(); done()
  await paused
  expect(operation).toHaveBeenCalledOnce()
  legacy.getItem.mockImplementation(() => { throw Error('旧库已停用') })
  vi.resetModules()
  await (await import('../../src/lib/local-data')).initializeLocalData()
  expect((await (await import('../../src/storage/template-repository')).openTemplates()).initial.active).toBe('finance')
})
