// @vitest-environment jsdom
import {flushPromises, mount} from '@vue/test-utils'
import {ref} from 'vue'
import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import SearchSelect from '../../src/components/SearchSelect.vue'

const buyer = '合成样例采购有限公司'
function review(initial: string, allowCustom = true) {
  const model = ref(initial)
  const wrapper = mount({
    components:{SearchSelect}, setup: () => ({model,allowCustom,options:[buyer, '合成贸易公司']}),
    template:'<form><SearchSelect label="购买方" name="buyer" :options="options" :allow-custom="allowCustom" multiline v-model="model" /></form>',
  }, {attachTo:document.body})
  return {wrapper, model, input:wrapper.get('textarea')}
}
beforeEach(() => { vi.stubGlobal('ResizeObserver', class {observe() {} unobserve() {} disconnect() {}}) })
afterEach(() => vi.unstubAllGlobals())

it('购买方在聚焦前已回显，可原值回车确认且清空不提交所属表单', async () => {
  const {wrapper,model,input} = review(buyer)
  try {
    await flushPromises()
    expect(input.element.value).toBe(buyer)
    input.element.focus()
    await flushPromises()
    await input.setValue(buyer)
    await input.trigger('keydown',{key:'Enter'})
    expect(model.value).toBe(buyer)
    expect(input.element.value).toBe(buyer)
    expect(new FormData(wrapper.get('form').element).get('buyer')).toBe(buyer)
    await wrapper.get('[aria-label="清空购买方"]').trigger('click')
    expect(model.value).toBe('')
    expect(input.element.value).toBe('')
  } finally { wrapper.unmount() }
})

it('目录外的历史值可回显，修改后回车或失焦均保留一份自定义抬头', async () => {
  const {wrapper,model,input} = review('旧档案')
  try {
    await flushPromises()
    expect(input.element.value).toBe('旧档案')
    input.element.focus()
    await input.setValue('改后公司')
    await input.trigger('keydown',{key:'Enter'})
    expect(model.value).toBe('改后公司')
    await input.setValue('第二次编辑')
    await input.trigger('keydown',{key:'Enter'})
    expect(model.value).toBe('第二次编辑')
    await input.setValue('第三家')
    input.element.blur()
    await flushPromises()
    expect(model.value).toBe('第三家')
  } finally { wrapper.unmount() }
})

it('限制档案的字段拒绝列表外的文本并恢复原选项', async () => {
  const {wrapper,model,input} = review(buyer,false)
  try {
    await flushPromises()
    input.element.focus()
    await input.setValue('未归档的购买方')
    await input.trigger('keydown',{key:'Enter'})
    expect(model.value).toBe(buyer)
    expect(input.element.value).toBe(buyer)
  } finally { wrapper.unmount() }
})
