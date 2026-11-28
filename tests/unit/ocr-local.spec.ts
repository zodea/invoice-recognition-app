import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as Engine from '@paddlejs-models/ocr'
const engine=vi.hoisted(()=>({init:vi.fn<typeof Engine.init>(),recognize:vi.fn<typeof Engine.recognize>()}))
vi.mock('@paddlejs-models/ocr',()=>engine)

const drawImage=vi.fn(), release=vi.fn()
class Canvas {
  width=0; height=0
  getContext(){return {drawImage}}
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
  engine.init.mockReset().mockResolvedValue(undefined)
  engine.recognize.mockReset()
  vi.stubGlobal('location',new URL('http://localhost:4173/'))
  vi.stubGlobal('Image',ImageFixture)
  vi.stubGlobal('HTMLCanvasElement',Canvas)
  vi.stubGlobal('document',{createElement:()=>new Canvas()})
})
afterEach(()=>{vi.unstubAllGlobals()})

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
