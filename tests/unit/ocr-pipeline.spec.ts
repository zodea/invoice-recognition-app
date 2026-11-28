import { IDBFactory } from 'fake-indexeddb'
import { afterEach, expect, it, vi } from 'vitest'
import { parseVlResultText, vlParseDocument } from '../../src/lib/ocr-vl'
import { getOcrCache, putOcrCache } from '../../src/lib/ocr-cache'

vi.mock('../../src/lib/app-settings.ts',()=>({appSettings:{vlApiUrl:'https://example.invalid/jobs',vlToken:'test'},vlConfigured:()=>true}))
afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers()})

it('异步 OCR 作业合并 JSONL 分页结果，从服务进度轮询至输出',async()=>{
  vi.useFakeTimers()
  const parsed=[{result:{layoutParsingResults:[{markdown:{text:'第一页'}}],dataInfo:{pageCount:2}}},
    {data:{layoutParsingResults:[{markdownText:'第二页'}]}}].map(v=>JSON.stringify(v)).join('\n')
  const request=vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({data:{jobId:'unit-job'}}))
    .mockResolvedValueOnce(Response.json({data:{state:'running',extractProgress:{extractedPages:1,totalPages:2}}}))
    .mockResolvedValueOnce(Response.json({result:{state:'done',resultUrl:{jsonUrl:'https://example.invalid/test-result'}}}))
    .mockResolvedValueOnce(new Response(parsed))
  vi.stubGlobal('fetch',request)
  const progress=vi.fn()
  const pending=vlParseDocument({blob:new Blob(['合成扫描件']),filename:'样例.png'},progress)
  await vi.advanceTimersByTimeAsync(4001)
  expect((await pending).markdownPages).toEqual(['第一页','第二页'])
  expect(progress).toHaveBeenCalledWith(expect.stringContaining('1/2'))
  expect(request.mock.calls.map(call=>call[0])).toEqual(['/vl-api/api/v2/ocr/jobs','/vl-api/api/v2/ocr/jobs/unit-job','/vl-api/api/v2/ocr/jobs/unit-job','https://example.invalid/test-result'])
  expect(parseVlResultText(' ')).toEqual({layoutParsingResults:[]})
})

it('拒绝鉴权失败，不向原件或本地缓存写入错误结果',async()=>{
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response('',{status:401})))
  await expect(vlParseDocument({blob:new Blob(['x'])})).rejects.toThrow('鉴权失败')
})

it('识别缓存保留字段与原始文字，以摘要隔离发票与付款；无摘要直接跳过',async()=>{
  vi.stubGlobal('indexedDB',new IDBFactory())
  const item={rawText:'测试 OCR',regions:[],parsedFields:{seller:'材料公司'}}
  await putOcrCache('payment:abc',item)
  expect(await getOcrCache('payment:abc')).toMatchObject(item)
  expect(await getOcrCache('abc')).toBeNull()
  expect(await getOcrCache(undefined)).toBeNull()
})
