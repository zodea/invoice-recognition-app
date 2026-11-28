import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h, KeepAlive, nextTick, ref } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
import EvidenceThumbnail from '../../src/components/EvidenceThumbnail.vue'
import QuickEntryForm from '../../src/components/bookkeeping/QuickEntryForm.vue'
import { recognizePaymentEvidenceFile } from '../../src/lib/payment-evidence-import'

vi.mock('../../src/lib/payment-evidence-import',()=>({recognizePaymentEvidenceFile:vi.fn()}))
vi.mock('../../src/lib/toast',()=>({toastInfo:vi.fn(),toastWarn:vi.fn()}))
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals()})

it('缩略图仅在预加载区域内解码，离开或卸载后释放，PDF 不走图片解码',async()=>{
  let publish: ((entries:{time:number,isIntersecting:boolean}[])=>void)|undefined
  const observe=vi.fn(),disconnect=vi.fn()
  vi.stubGlobal('IntersectionObserver',class {
    observe=observe
    disconnect=disconnect
    constructor(callback:NonNullable<typeof publish>,options:IntersectionObserverInit) {
      publish=callback
      expect(options.rootMargin).toBe('160px')
    }
  })
  const create=vi.fn((_:Blob)=>'blob:缩略图'), revoke=vi.fn((_:string)=>{})
  vi.stubGlobal('URL',class extends URL { static createObjectURL=create; static revokeObjectURL=revoke })
  const decode=vi.fn().mockRejectedValue(Error('合成环境回退原图'))
  vi.stubGlobal('createImageBitmap',decode)
  const file=new File(['synthetic'],'测试.png',{type:'image/png'})
  const view=mount(EvidenceThumbnail,{props:{file}})
  try {
    await flushPromises()
    expect(observe).toHaveBeenCalledWith(view.element)
    expect(decode).not.toHaveBeenCalled()
    publish?.([{time:1,isIntersecting:true}])
    await flushPromises()
    expect(view.get('img').attributes('src')).toBe('blob:缩略图')
    publish?.([{time:2,isIntersecting:false}])
    await flushPromises()
    expect(view.find('img').exists()).toBe(false)
    expect(revoke).toHaveBeenCalledOnce()
    await view.setProps({file:new File(['pdf'],'测试.pdf',{type:'application/pdf'})})
    publish?.([{time:3,isIntersecting:true}])
    await flushPromises()
    expect(view.text()).toBe('PDF')
    expect(decode).toHaveBeenCalledOnce()
    await view.setProps({file})
    await flushPromises()
    expect(view.find('img').exists()).toBe(true)
  } finally {view.unmount()}
  expect(revoke).toHaveBeenCalledTimes(2)
  expect(disconnect).toHaveBeenCalled()
})

it('仅当前快速记账表接收粘贴截图，缓存失活、显式隐藏、保存中及卸载均保留浏览器默认行为',async()=>{
  const show=ref(true),active=ref(true),saving=ref(false)
  const off=defineComponent(()=>()=>h('div','其他页面'))
  const app=defineComponent(()=>()=>h(KeepAlive,null,()=>show.value?h(QuickEntryForm,{active:active.value,saving:saving.value}):h(off)))
  const recognize=vi.mocked(recognizePaymentEvidenceFile)
  recognize.mockImplementation(async file=>({file,fields:{},warnings:[],pages:[],transactions:[]}))
  const wrapper=mount(app,{global:{stubs:{EvidenceThumbnail:true,EvidenceDocument:true}}})
  function paste(type='image/png'){
    const file=new File(['样例'],'复制图.png',{type})
    const event=new Event('paste',{cancelable:true})
    Object.defineProperty(event,'clipboardData',{value:{items:[{type,getAsFile:()=>file}]}})
    window.dispatchEvent(event)
    return event.defaultPrevented
  }
  try {
    await nextTick()
    expect(paste('text/plain')).toBe(false)
    expect(paste()).toBe(true)
    await flushPromises()
    expect(recognize).toHaveBeenCalledOnce()
    show.value=false;await nextTick()
    expect(paste()).toBe(false)
    show.value=true;await nextTick()
    active.value=false;await nextTick()
    expect(paste()).toBe(false)
    active.value=true;saving.value=true;await nextTick()
    expect(paste()).toBe(false)
    saving.value=false;await nextTick()
    expect(paste()).toBe(true)
    await flushPromises()
    expect(recognize).toHaveBeenCalledTimes(2)
  } finally {wrapper.unmount()}
  expect(paste()).toBe(false)
})
