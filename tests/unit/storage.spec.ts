import { beforeEach, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { decodeValues } from '../../src/storage/adapter'
import { FileStorageAdapter } from '../../src/storage/file'
import { HttpStorageAdapter } from '../../src/storage/http'
import { readLegacyValues } from '../../src/storage/legacy-values'
import { MemoryAdapter } from '../../src/storage/memory'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
beforeEach(() => vi.mocked(invoke).mockReset())

it('缺清单、空账套、损坏值分别处理', () => {
  expect(decodeValues({})).toEqual({})
  for (const value of [null, [], { entry: 42 }]) expect(() => decodeValues(value)).toThrow()
})
it('旧值逐字保留，拒绝损坏或中途消失的键', () => {
  const source = { length: 1, key: () => 'invoiceLedger.v1', getItem: () => '{ "a": {} }' }
  expect(readLegacyValues(source)).toEqual({ 'invoiceLedger.v1': '{ "a": {} }' })
  for (const raw of ['[1]', '{', null]) expect(() => readLegacyValues({ ...source, getItem: () => raw })).toThrow()
})
it('内存驱动隔离快照与条件写原件', async () => {
  const store = new MemoryAdapter()
  expect(await store.loadValues()).toBeNull()
  const data = { rows: '[]' }
  await store.saveValues(data)
  data.rows = 'lost'
  expect(await store.loadValues()).toEqual({ rows: '[]' })
  const file = new File(['1'], '票据.txt')
  expect(await store.readOriginal('a')).toBeNull()
  expect(await store.writeOriginal('a', file, 'ifMissing')).toBe(true)
  expect(await store.writeOriginal('a', new File([], '重复'), 'ifMissing')).toBe(false)
  expect(await (await store.readOriginal('a'))?.text()).toBe('1')
})
it('文件驱动沿用已注册 Rust 命令，保留名称、字节、时间', async () => {
  const api = vi.mocked(invoke)
  const store = new FileStorageAdapter()
  api.mockResolvedValueOnce({ snapshot: null })
  expect(await store.loadValues()).toBeNull()
  api.mockResolvedValueOnce({ loadError: '损坏' })
  await expect(store.loadValues()).rejects.toThrow('损坏')
  api.mockResolvedValueOnce({ snapshot: { values: { legacy: '[]' } } })
  expect(await store.loadValues()).toEqual({ legacy: '[]' })
  await store.saveValues({ x: 'x' })
  expect(api).toHaveBeenCalledWith('local_data_save_values', { values: { x: 'x' } })
  const blob = { name: '测试.txt', type: 'text/plain', lastModified: 3, dataBase64: 'eA==' }
  api.mockResolvedValueOnce(true)
  expect(await store.writeOriginal('key', new File(['x'], blob.name, blob), 'ifMissing')).toBe(true)
  expect(api).toHaveBeenCalledWith('local_data_put_attachment', expect.objectContaining({ blob, mode: 'ifMissing' }))
  api.mockResolvedValueOnce({ blob })
  const file = await store.readOriginal('key')
  expect(file?.lastModified).toBe(3)
  expect(await file?.text()).toBe('x')
  api.mockResolvedValueOnce(null)
  expect(await store.readOriginal('absent')).toBeNull()
})
it('HTTP 同一快照的条件写入遇到 412 会保留冲突', async () => {
  const request = vi.fn<typeof fetch>()
  const store = new HttpStorageAdapter('/api/v1', request)
  await expect(store.saveValues({})).rejects.toThrow('先载入')
  request.mockResolvedValueOnce(new Response(null, { status: 404 }))
  expect(await store.loadValues()).toBeNull()
  request.mockResolvedValueOnce(new Response(null, { headers: { ETag: '"r1"' } }))
  await store.saveValues({})
  expect(request.mock.lastCall?.[1]?.headers).toMatchObject({ 'If-None-Match': '*' })
  request.mockResolvedValueOnce(Response.json({ old: '[]' }, { headers: { ETag: '"r2"' } }))
  expect(await store.loadValues()).toEqual({ old: '[]' })
  request.mockResolvedValueOnce(new Response(null, { status: 412 }))
  await expect(store.saveValues({ next: '[]' })).rejects.toThrow('重新载入')
  expect(request.mock.lastCall?.[1]?.headers).toMatchObject({ 'If-Match': '"r2"' })
})
it('HTTP 原件往返使用二进制，保留同名文件的条件语义', async () => {
  const request = vi.fn<typeof fetch>()
  const store = new HttpStorageAdapter('/api/v1', request)
  const file = new File(['test'], '原件.pdf', { type: 'application/pdf', lastModified: 100 })
  request.mockResolvedValueOnce(new Response())
  expect(await store.writeOriginal('a/b', file, 'replace')).toBe(true)
  expect(request.mock.lastCall?.[1]?.body).toBe(file)
  request.mockResolvedValueOnce(new Response(null, { status: 412 }))
  expect(await store.writeOriginal('a/b', file, 'ifMissing')).toBe(false)
  request.mockResolvedValueOnce(new Response(file, { headers: { 'X-File-Name': encodeURIComponent(file.name), 'X-Last-Modified': '100' } }))
  const copy = await store.readOriginal('a/b')
  expect(await copy?.text()).toBe('test')
  expect(copy?.name).toBe(file.name)
  request.mockResolvedValueOnce(new Response(null, { status: 404 }))
  expect(await store.readOriginal('missing')).toBeNull()
})
