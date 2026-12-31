import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as Engine from '@paddlejs-models/ocr'
const engine=vi.hoisted(()=>({init:vi.fn<typeof Engine.init>(),recognize:vi.fn<typeof Engine.recognize>()}))
vi.mock('@paddlejs-models/ocr',()=>engine)
const remote = vi.hoisted(() => vi.fn<() => unknown>())
vi.mock('../../src/lib/local-data.ts', () => ({remoteAttachments: remote}))

const drawImage=vi.fn(), release=vi.fn()
class Canvas {
  width=0; height=0
  getContext(){return {drawImage}}
  toBlob(callback: BlobCallback, type: string){callback(new Blob(['synthetic'],{type}))}
}
class ImageFixture {
  naturalWidth=640; naturalHeight=480
  onload?:()=>void; onerror?:()=>void
  set src(url:string){
    if(url==='large') this.naturalWidth=3200
    queueMicrotask(()=>{ if(url==='broken') this.onerror?.(); else this.onload?.() })
  }
  removeAttribute=release
}
beforeEach(()=>{
  vi.resetModules();vi.clearAllMocks()
  remote.mockReturnValue(undefined)
  engine.init.mockReset().mockResolvedValue(undefined)
  engine.recognize.mockReset()
  vi.stubGlobal('location',new URL('http://localhost:4173/'))
  vi.stubGlobal('Image',ImageFixture)
  vi.stubGlobal('HTMLCanvasElement',Canvas)
  vi.stubGlobal('document',{createElement:()=>new Canvas()})
})
afterEach(()=>{vi.unstubAllGlobals()})

it('同源服务并发处理图片，传递缩放上限并保留原页号和坐标', async () => {
  remote.mockReturnValue({})
  let finish!: () => void
  const gate = new Promise<void>(resolve => {finish = resolve})
  const region = {text:'金额',x:0.1,y:0.2,width:0.3,height:0.4,score:0.97}
  const post = vi.fn<typeof fetch>(async () => {
    await gate
    return Response.json({engine:'local-onnx', lines:['金额'], regions:[region]})
  })
  vi.stubGlobal('fetch', post)
  const {recognizePages,hasFastOcr} = await import('../../src/lib/ocr')
  expect(hasFastOcr()).toBe(true)
  const regions = vi.fn()
  const jobs = Array.from({length:4}, (_, i) => recognizePages([{dataUrl:'large', pageIndex:i+2}], undefined, {onPageRegions: regions, maxEdge:1280}))
  try {
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(4))
    expect(drawImage).toHaveBeenCalledWith(expect.any(ImageFixture), 0, 0, 1280, 192)
    expect(post).toHaveBeenCalledWith('/api/v1/ocr', expect.objectContaining({
      method:'POST', headers:{'Content-Type':'image/png'}, credentials:'same-origin', redirect:'error', cache:'no-store', body:expect.any(Blob),
    }))
  } finally { finish() }
  expect(await Promise.all(jobs)).toEqual(Array(4).fill(['金额']))
  for(const page of [2,3,4,5]) expect(regions).toHaveBeenCalledWith([{...region,page}])
  expect(engine.init).not.toHaveBeenCalled()
})

it.each([404,501,503,'network'])('服务不可用时回退到串行 Paddle，临时网络故障允许重试 (%s)', async failure => {
  remote.mockReturnValue({})
  const post=vi.fn<typeof fetch>()
  if(typeof failure==='number') post.mockResolvedValueOnce(new Response(null,{status:failure}))
  else post.mockRejectedValueOnce(Error('合成网络中断'))
  post.mockResolvedValue(Response.json({lines:[],regions:[]}))
  vi.stubGlobal('fetch',post)
  const warn=vi.spyOn(console,'warn').mockImplementation(()=>{})
  const {recognizeSource,hasFastOcr}=await import('../../src/lib/ocr')
  engine.recognize.mockResolvedValue({text:['浏览器结果']})
  try {
    expect(await recognizeSource('small')).toEqual(['浏览器结果'])
    expect(hasFastOcr()).toBe(failure==='network')
    expect(await recognizeSource('small')).toEqual(failure==='network' ? [] : ['浏览器结果'])
    expect(post).toHaveBeenCalledTimes(failure==='network'?2:1)
  } finally {warn.mockRestore()}
})

it('同时回退的四页共用串行推理队列', async () => {
  remote.mockReturnValue({})
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null,{status:503})))
  let finish!: () => void, active=0,peak=0
  const gate = new Promise<void>(resolve => {finish=resolve})
  engine.recognize.mockImplementation(async () => {
    peak=Math.max(peak,++active)
    await gate
    active--
    return {text:['本地结果']}
  })
  const {recognizeSource}=await import('../../src/lib/ocr')
  const jobs=Array.from({length:4},()=>recognizeSource('small'))
  try { await vi.waitFor(()=>expect(engine.recognize).toHaveBeenCalledOnce()) }
  finally {finish()}
  expect(await Promise.all(jobs)).toEqual(Array(4).fill(['本地结果']))
  expect(peak).toBe(1)
})

it('付款图片按字段完整度选择分辨率，高分辨率失败时保留第一次的原文', async () => {
  const {recognizePaymentEvidenceFile} = await import('../../src/lib/payment-evidence-import')
  const file = new File(['sample'],'sample.png')
  const run = (low: string[], high: string[] | Error) => {
    const recognize = vi.fn().mockResolvedValueOnce(low)
    if(high instanceof Error) recognize.mockRejectedValueOnce(high)
    else recognize.mockResolvedValueOnce(high)
    return {recognize, result:recognizePaymentEvidenceFile(file, {recognizePages:recognize})}
  }
  const rich = ['支付成功','收款人：测试商行','交易单号：TEST123']
  const retry=run(['支付'],rich)
  expect((await retry.result).fields.seller).toBe('测试商行')
  expect(retry.recognize.mock.calls.map(call=>call[2]?.maxEdge)).toEqual([1280,1800])
  expect((await run(rich,['支付']).result).pages[0]?.text).toBe(rich.join('\n'))
  const failed = await run(rich,Error('复核失败')).result
  expect(failed.pages[0]?.text).toBe(rich.join('\n'))
  expect(failed.warnings.join(' ')).toContain('保留首次')
  const zero=run(['支付成功','付款金额：0.00'],rich)
  expect((await zero.result).fields.total).toBe(0)
  expect(zero.recognize).toHaveBeenCalledOnce()
})

it.each([
  ['户 名 合成付款公司 户名 合成收款公司'],
  ['合成付款公司 合成收款公司','户 名 户名'],
])('按工行双栏行序提取收款方、金额和日期，保存原始识别行', async (...accounts) => {
  const {recognizePaymentEvidenceFile} = await import('../../src/lib/payment-evidence-import')
  const lines=['中国工商银行','网上银行电子回单',...accounts,'金额 ￥1,234.56元 金额 (大写) 人民币壹仟贰佰叁拾肆元伍角陆分','2026年11月12日']
  const result = await recognizePaymentEvidenceFile(new File(['sample'],'bank.png'),{recognizePages:async()=>lines})
  expect(result.fields).toMatchObject({seller:'合成收款公司',total:1234.56,date:'2026-11-12'})
  expect(result.pages[0]?.text).toBe(lines.join('\n'))
})

it('本地 OCR 初始化失败后可重试，多个调用共享已初始化的本地检测与识别模型',async()=>{
  engine.init.mockRejectedValueOnce(Error('合成加载错误'))
  const {initOcr}=await import('../../src/lib/ocr')
  const progress=vi.fn()
  await expect(initOcr(progress)).rejects.toMatchObject({name:'OcrInitializationError'})
  await Promise.all([initOcr(progress),initOcr(progress)])
  expect(progress).toHaveBeenCalledTimes(2)
  expect(engine.init.mock.calls).toEqual(Array(2).fill(['http://localhost:4173/ocr-models/det/model.json','http://localhost:4173/ocr-models/rec/model.json']))
})

it('逐页识别并记录失败页，较大的页另行缩放，全部失败会提示对应页号',async()=>{
  const {recognizePages}=await import('../../src/lib/ocr')
  const regions=vi.fn(), progress=vi.fn()
  engine.recognize.mockResolvedValueOnce({text:['付款凭证',' '],points:[[[64,48],[320,192]],[]]})
    .mockResolvedValueOnce({words:[{text:'明细'},'合计']})
  const lines=await recognizePages([{dataUrl:'small',pageIndex:3},{dataUrl:'broken'},{dataUrl:'large'}],progress,{onPageRegions:regions})
  expect(lines).toEqual(['付款凭证','明细','合计'])
  expect(regions).toHaveBeenCalledWith([{x:0.1,y:0.1,width:0.4,height:expect.closeTo(0.3),page:3,text:'付款凭证'}])
  expect(recognizePages.lastFailedPages).toEqual([{page:2,reason:expect.stringContaining('图片加载失败')}])
  expect(drawImage).toHaveBeenCalledWith(expect.any(ImageFixture),0,0,1600,240)
  expect(progress).toHaveBeenCalledTimes(3)
  await expect(recognizePages([{dataUrl:'broken'}])).rejects.toThrow('第1页')
})

it('裁剪结果按原图坐标与原始页码映回，推理失败也会清空临时画布与图像来源',async()=>{
  const {recognizePageRegion}=await import('../../src/lib/ocr')
  const regions=vi.fn()
  engine.recognize.mockResolvedValueOnce({text:['票号'],points:[[[0,0],[320,120]]]})
  const crop={x:0.25,y:0.5,width:0.5,height:0.25}
  expect(await recognizePageRegion({dataUrl:'small',pageIndex:4},crop,regions)).toEqual(['票号'])
  expect(drawImage).toHaveBeenCalledWith(expect.any(ImageFixture),160,240,320,120,0,0,320,120)
  expect(regions).toHaveBeenCalledWith([{...crop,page:4,text:'票号'}])
  engine.recognize.mockRejectedValueOnce(Error('设备忙'))
  await expect(recognizePageRegion({dataUrl:'small'},crop)).rejects.toThrow('设备忙')
  expect(engine.recognize.mock.calls.map(([input])=>[input.width,input.height])).toEqual([[0,0],[0,0]])
  expect(release).toHaveBeenCalledTimes(2)
})

it('局部框选重识默认向服务端透传放宽阈值请求头', async () => {
  remote.mockReturnValue({})
  const post = vi.fn<typeof fetch>(async () => Response.json({
    engine: 'local-onnx-ppocrv5',
    lines: ['税号 91440101'],
    regions: [{ text: '税号 91440101', x: 0.1, y: 0.1, width: 0.8, height: 0.8, score: 0.96 }],
  }))
  vi.stubGlobal('fetch', post)
  const { recognizePageRegion } = await import('../../src/lib/ocr')
  const crop = { x: 0.1, y: 0.2, width: 0.4, height: 0.2 }
  expect(await recognizePageRegion({ dataUrl: 'small', pageIndex: 1 }, crop, undefined, { enhance: 'red_stamp_suppress' })).toEqual(['税号 91440101'])
  expect(post).toHaveBeenCalledWith('/api/v1/ocr', expect.objectContaining({
    method: 'POST',
    headers: {
      'Content-Type': 'image/png',
      'X-OCR-Enhance': 'red_stamp_suppress',
      'X-OCR-Auto-Rotate': 'false',
      'X-OCR-Frames': 'false',
      'X-OCR-Box-Thresh': '0.45',
      'X-OCR-Unclip-Ratio': '1.8',
    },
  }))
})
