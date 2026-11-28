import { describe, expect, it, vi } from 'vitest'
import { decodeAttachment, decodeAttachmentMetadata, decodeFile, encodeAttachment } from '../../src/storage/binary'
import { HttpStorageAdapter } from '../../src/storage/http'
import { localApiPath } from '../../src/lib/local-data'

const file = new File([new Uint8Array([255,0,21])], '合成凭证.png', { type: 'image/png', lastModified: 102 })
const record = { key: '付款/123', kind: '转账', blob: file, supplements: [{ hash: 'duplicate', blob: file }], unknownLegacy: 7 }

it('二进制、原名称、时间与旧扩展字段无损往返，损坏数据明确报错', async () => {
  const encoded = await encodeAttachment(record)
  const decoded = decodeAttachment(encoded)
  expect(decoded).toMatchObject({ key: record.key, kind: '转账', unknownLegacy: 7, supplements: [{ hash: 'duplicate' }] })
  expect(await decoded.blob?.arrayBuffer()).toEqual(await file.arrayBuffer())
  expect(decoded.supplements?.[0]?.blob.lastModified).toBe(102)
  expect(decoded.blob?.name).toBe('合成凭证.png')
  expect(await encodeAttachment({ key: 'empty' })).toEqual({ key: 'empty', blob: undefined, supplements: undefined })
  expect(decodeAttachment({ key: 'empty' }).supplements).toEqual([])
  for (const bad of [null, { key: 3 }, { key:'a', supplements:'oops' }, { key:'a', supplements:[false] }, { key:'a', name:[] }])
    expect(() => decodeAttachment(bad)).toThrow()
  expect(decodeAttachmentMetadata([{key:'old',hasOriginal:true,supplements:[{hash:null,name:'原附件',type:null}]}])[0]?.supplements).toEqual([{name:'原附件'}])
  expect(() => decodeFile({})).toThrow()
  for (const bad of [null, [null], [{ key:'a',hasOriginal:false,supplements:[4] }]]) expect(() => decodeAttachmentMetadata(bad)).toThrow()
})

describe('本地后台迁移协议', () => {
  const manifest = { 'paymentRecords.v1': '[]' }
  it('暂存原件及补件，发布前验证记录数量并完成首次备份，回读已提交版本', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response()).mockResolvedValueOnce(new Response())
      .mockResolvedValueOnce(new Response()).mockResolvedValueOnce(Response.json(manifest, { headers: { ETag: '"ok"' } })).mockResolvedValueOnce(new Response())
    const adapter = new HttpStorageAdapter('/api/v1', fetcher)
    expect(await adapter.migrate(manifest,[record])).toEqual(manifest)
    const [start, upload, commit,, cleanup] = fetcher.mock.calls
    expect(String(start?.[0])).toMatch(/^\/api\/v1\/migrations\/[\w-]+$/)
    expect(String(upload?.[0])).toContain('attachment?key='+encodeURIComponent(record.key))
    expect(JSON.parse(String(upload?.[1]?.body)).supplements[0].hash).toBe('duplicate')
    expect(commit?.[1]?.headers).toMatchObject({ 'If-None-Match': '*' })
    expect(JSON.parse(String(commit?.[1]?.body))).toEqual({ values: manifest, records: 1 })
    expect(cleanup?.[0]).toBe(start?.[0]); expect(cleanup?.[1]?.method).toBe('DELETE')
    const retry = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response()).mockResolvedValueOnce(new Response(null,{ status: 412 }))
      .mockResolvedValueOnce(Response.json(manifest,{headers:{ETag:'"won"'}})).mockResolvedValueOnce(new Response())
    expect(await new HttpStorageAdapter('/api',retry).migrate(manifest,[])).toEqual(manifest)
  })
  it('上传中断清理暂存空间，原件不变，已有服务故障不会被当作空账套', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response())
      .mockResolvedValueOnce(new Response(null,{status:507})).mockResolvedValueOnce(new Response())
    const adapter = new HttpStorageAdapter('/api',fetcher)
    await expect(adapter.migrate(manifest,[record])).rejects.toThrow('507')
    expect(fetcher.mock.calls).toHaveLength(3)
    expect(fetcher.mock.lastCall?.[1]?.method).toBe('DELETE')
    expect(await file.arrayBuffer()).toEqual(Uint8Array.from([255,0,21]).buffer)
    fetcher.mockResolvedValueOnce(Response.json(manifest))
    await expect(adapter.loadValues()).rejects.toThrow('ETag')
    fetcher.mockResolvedValueOnce(new Response(null,{status:500}))
    await expect(adapter.loadValues()).rejects.toThrow('500')
  })
})

it('同源 HTTP 对接保留补件、删除和只写缺失原件语义', async () => {
  expect(localApiPath('/local/v1/', 'http://127.0.0.1:8000')).toBe('/local/v1')
  for (const bad of ['https://example.invalid', '/bad?query', '/bad#fragment', '//other.invalid/local'])
    expect(() => localApiPath(bad, 'http://localhost')).toThrow('同源')
  const fetcher = vi.fn<typeof fetch>(), adapter = new HttpStorageAdapter('/api',fetcher)
  fetcher.mockResolvedValueOnce(new Response(null,{status:404}))
  expect(await adapter.getAttachment('x')).toBeUndefined()
  fetcher.mockResolvedValueOnce(Response.json(await encodeAttachment(record)))
  expect((await adapter.getAttachment(record.key))?.supplements).toHaveLength(1)
  const rows = [{key:'x',hasOriginal:true,supplements:[{hash:'y'}]}]
  fetcher.mockResolvedValueOnce(Response.json(rows))
  expect(await adapter.listAttachments()).toEqual(rows)
  fetcher.mockResolvedValueOnce(new Response(null,{status:412}))
  expect(await adapter.putAttachment('x', file, 'ifMissing')).toBe(false)
  fetcher.mockResolvedValueOnce(new Response())
  expect(await adapter.putAttachment('x',file,'supplement',{hash:'y'})).toBe(true)
  expect(JSON.parse(String(fetcher.mock.lastCall?.[1]?.body)).metadata.hash).toBe('y')
  fetcher.mockResolvedValueOnce(new Response())
  await adapter.deleteAttachments(['x'])
  expect(fetcher.mock.lastCall?.[1]?.body).toBe(JSON.stringify({keys:['x']}))
})
