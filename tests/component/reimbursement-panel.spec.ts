import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readTemplateCatalog, updateTemplateCatalog } from '../../src/lib/local-data'
import { preset } from '../../src/lib/reimbursement-export/template'
import ReimbursementPanel from '../../src/components/reimbursement/ReimbursementPanel.vue'

vi.mock('../../src/lib/local-data',()=>({readTemplateCatalog:vi.fn(),updateTemplateCatalog:vi.fn()}))
vi.mock('../../src/lib/ledger-attachments',()=>({getLedgerAttachment:vi.fn(async()=>null)}))
let persisted:string|null
beforeEach(()=>{
  persisted=null
  vi.mocked(readTemplateCatalog).mockImplementation(()=>persisted)
  vi.mocked(updateTemplateCatalog).mockImplementation(async (before,after)=>{
    if(before!==persisted) throw Error('版本冲突')
    persisted=after
  })
  vi.spyOn(window,'confirm').mockReturnValue(true)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
  Object.defineProperty(HTMLDialogElement.prototype,'showModal',{configurable:true,value(this:HTMLDialogElement){this.open=true}})
  Object.defineProperty(HTMLDialogElement.prototype,'close',{configurable:true,value(this:HTMLDialogElement){this.open=false}})
})
afterEach(()=>{
  Reflect.deleteProperty(HTMLDialogElement.prototype,'close')
  Reflect.deleteProperty(HTMLDialogElement.prototype,'showModal')
  vi.unstubAllGlobals()
})
it('从当前批次预览调整列宽，另存、改名、重置与删除模板',async()=>{
  const wrapper=mount(ReimbursementPanel,{attachTo:document.body,props:{kind:'invoice',records:[{
    buyer:'广东瑞航建设工程有限公司', seller:'合成材料商', date:'2026-11-01', total:321, number:'12345678901234567890'
  }]}})
  const click=async(name:string)=>{
    const button=wrapper.findAll('button').find(el=>el.text()===name)
    if(!button) throw Error('未找到按钮 '+name)
    await button.trigger('click'); await flushPromises()
  }
  const name=()=>wrapper.get('label:has(>input.ui-input)').find('input')
  try{
    await vi.waitFor(()=>expect(wrapper.text()).toContain('合成材料商'),{timeout:10_000})
    const separator=wrapper.get('[role=separator]')
    const width=Number(separator.attributes('aria-valuenow'))
    await separator.trigger('keydown',{key:'ArrowRight'})
    expect(Number(separator.attributes('aria-valuenow'))).toBe(width+1)
    vi.mocked(window.confirm).mockReturnValueOnce(false)
    const canceled=new Event('cancel',{cancelable:true})
    wrapper.get('dialog').element.dispatchEvent(canceled)
    expect(canceled.defaultPrevented).toBe(true)
    expect(wrapper.emitted('close')).toBeUndefined()
    await click('另存为新模板')
    expect(wrapper.get('select').findAll('option')).toHaveLength(3)
    await name().setValue('分部试行规范')
    await click('保存更新')
    expect(persisted).toContain('分部试行规范')
    await click('删除模板')
    expect(wrapper.get('select').findAll('option')).toHaveLength(2)
    await name().setValue('内部规范')
    await click('保存更新')
    await click('重置预设')
    expect(name().element.value).toBe(preset('batch').name)
    await wrapper.get('select').setValue('finance'); await flushPromises()
    expect(name().element.value).toBe(preset('finance').name)
    await click('关闭')
    expect(wrapper.emitted('close')).toHaveLength(1)
  }finally{wrapper.unmount()}
})
