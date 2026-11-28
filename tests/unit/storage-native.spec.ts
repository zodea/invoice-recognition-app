import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
const nativeWindow = vi.hoisted(() => ({ onCloseRequested: vi.fn(), destroy: vi.fn() }))
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => nativeWindow }))

beforeEach(() => {
  vi.resetModules()
  vi.mocked(invoke).mockReset()
  nativeWindow.onCloseRequested.mockReset()
  nativeWindow.destroy.mockReset()
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('window', Object.assign(new EventTarget(), { __TAURI_INTERNALS__: {},
    localStorage: { length:1, key: () => 'invoiceLedger.v1', getItem: () => '{}' } }))
})
afterEach(() => vi.unstubAllGlobals())

it('桌面首次启动按原件迁移，原生校验、备份并回读成功后才发布同步数据', async () => {
  const { saveLedgerAttachment } = await import('../../src/lib/legacy-ledger-attachments')
  await saveLedgerAttachment('key', new File(['ticket'],'原件.pdf'))
  const api = vi.mocked(invoke), values = { 'invoiceLedger.v1':'{}' }
  api.mockResolvedValueOnce({ root: '测试账套', snapshot: null })
    .mockResolvedValueOnce(undefined).mockResolvedValueOnce({ backup:'initial.sdbak' })
    .mockResolvedValueOnce({ snapshot: { values } })
  const { initializeLocalData, localDataState, beginFileWrite } = await import('../../src/lib/local-data')
  const progress = vi.fn()
  await initializeLocalData(progress)
  expect(api.mock.calls.map(([command]) => command)).toEqual([
    'local_data_init','local_data_migrate_record','local_data_finish_migration','local_data_init',
  ])
  expect(api.mock.calls[1]?.[1]).toMatchObject({record:{key:'key',blob:{name:'原件.pdf',dataBase64:'dGlja2V0'}}})
  expect(api.mock.calls[2]?.[1]).toEqual({ values,records:1 })
  expect(localDataState.ready).toBe(true)
  expect(progress).toHaveBeenCalledTimes(3)
  const [close] = nativeWindow.onCloseRequested.mock.calls[0] ?? []
  const done = beginFileWrite(), preventDefault = vi.fn()
  const closing = close({preventDefault})
  expect(preventDefault).toHaveBeenCalledOnce()
  done()
  await closing
  expect(nativeWindow.destroy).toHaveBeenCalledOnce()
})

it('损坏的已存在账套阻止进入应用，重试后只载入当前清单', async () => {
  const api = vi.mocked(invoke)
  api.mockResolvedValueOnce({ root:'disk', snapshot:null, loadError:'校验失败' })
    .mockResolvedValueOnce({ root:'disk', snapshot:{ values:{'invoiceLedger.v1':'{}'} } })
  const { initializeLocalData, localDataState } = await import('../../src/lib/local-data')
  await expect(initializeLocalData()).rejects.toThrow('完整备份')
  expect(localDataState.ready).toBe(false)
  await initializeLocalData()
  await initializeLocalData()
  expect(api.mock.calls.map(([cmd])=>cmd)).toEqual(['local_data_init','local_data_init'])
  expect(localDataState.ready).toBe(true)
})
