// @vitest-environment jsdom
import { mount } from '@vue/test-utils'
import { nextTick, ref } from 'vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import UiAccordion from '../../src/components/ui/UiAccordion.vue'
import UiCheckbox from '../../src/components/ui/UiCheckbox.vue'
import UiCombobox from '../../src/components/ui/UiCombobox.vue'
import UiDisclosure from '../../src/components/ui/UiDisclosure.vue'
import UiSelect from '../../src/components/ui/UiSelect.vue'
import UiSelection from '../../src/components/ui/UiSelection.vue'
import UiSwitch from '../../src/components/ui/UiSwitch.vue'
import UiTabs from '../../src/components/ui/UiTabs.vue'
import UiTag from '../../src/components/ui/UiTag.vue'
import UiToast from '../../src/components/ui/UiToast.vue'
import UiTree from '../../src/components/ui/UiTree.vue'

const options = [{ value: 1, label: '沙石' }, { value: 2, label: '水泥' }, { value: 3, label: '砂浆', disabled: true }]
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
  // jsdom 没有布局引擎，真实滚动交给浏览器验证。
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
})
afterEach(() => {
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
  vi.unstubAllGlobals()
})

it('表单控件同步数值标识和勾选状态，并保留禁用项', async () => {
  const model = ref(1)
  const checked = ref(false)
  const wrapper = mount({
    components: { UiSelect, UiCheckbox, UiSwitch },
    setup: () => ({ options, model, checked }),
    template: `<div><UiSelect v-model="model" :options="options" label="材料" name="material" />
      <UiCheckbox v-model="checked" name="approved" label="通过复核" />
      <UiSwitch v-model="checked" label="允许导出" /></div>`,
  })
  try {
    const activator = wrapper.get('[role="combobox"]')
    expect(activator.text()).toContain('沙石')
    await activator.trigger('click')
    const list = wrapper.get('[role="listbox"]')
    expect(activator.attributes('aria-controls')).toBe(list.attributes('id'))
    await list.get('[aria-disabled="true"]').trigger('click')
    expect(model.value).toBe(1)
    await list.findAll('[role="option"]')[1]?.trigger('click')
    expect(model.value).toBe(2)
    expect(activator.text()).toContain('水泥')
    await wrapper.get('[role="checkbox"]').trigger('click')
    expect(checked.value).toBe(true)
    expect(wrapper.get('[role="switch"]').attributes('aria-checked')).toBe('true')
    await wrapper.get('[role="switch"]').trigger('click')
    expect(checked.value).toBe(false)
  } finally { wrapper.unmount() }
})

it('多选筛选器保留业务键类型、禁用状态与勾选顺序', async () => {
  const model = ref<number[]>([])
  const wrapper = mount({
    components: { UiSelection }, setup: () => ({ model, options }),
    template: '<UiSelection label="导出分类" :options="options" v-model="model" />',
  })
  try {
    const [first, second, disabled] = wrapper.findAll('button')
    await second?.trigger('click')
    await first?.trigger('click')
    expect(model.value).toEqual([2, 1])
    expect(disabled?.element.disabled).toBe(true)
    await first?.trigger('keydown', { key: ' ' })
    expect(model.value).toEqual([2])
  } finally { wrapper.unmount() }
})

it('可输入中文名称筛选并通过键盘确认数值标识', async () => {
  const model = ref<number>()
  const wrapper = mount({
    components: { UiCombobox },
    setup: () => ({ model, options }),
    template: '<UiCombobox v-model="model" label="选择材料" :options="options" />',
  }, { attachTo: document.body })
  try {
    const input = wrapper.get('input[role="combobox"]')
    await input.trigger('focus')
    await input.setValue('水')
    const visible = wrapper.findAll('[role="option"]').filter(o => (o.element as HTMLElement).style.display !== 'none')
    expect(visible.map(o => o.text())).toEqual(['水泥'])
    await input.trigger('keydown', { key: 'ArrowDown' })
    await input.trigger('keydown', { key: 'Enter' })
    expect(model.value).toBe(2)
    expect((input.element as HTMLInputElement).value).toBe('水泥')
  } finally { wrapper.unmount() }
})

it('签核标签页和手风琴按业务键切换，详情展开按钮关联区域', async () => {
  const tab = ref(1)
  const panel = ref<number>()
  const wrapper = mount({
    components: { UiTabs, UiAccordion, UiDisclosure },
    setup: () => ({ options, tab, panel }),
    template: `<div><UiTabs label="账目" :items="options" v-model="tab" v-slot="{item}">{{ item.label }}明细</UiTabs>
      <UiAccordion v-model="panel" :items="options" v-slot="{item}">{{item.label}}汇总</UiAccordion>
      <UiDisclosure label="原始信息">附件</UiDisclosure></div>`,
  })
  try {
    const tabs = wrapper.findAll('[role="tab"]')
    await tabs[1]?.trigger('click')
    expect(tab.value).toBe(2)
    expect(wrapper.get('[role="tabpanel"]:not([hidden])').text()).toBe('水泥明细')
    const accordion = wrapper.findAll('button').find(b => b.text() === '沙石' && b.attributes('role') !== 'tab')
    if (!accordion) throw Error('缺少汇总标题')
    await accordion.trigger('click')
    expect(panel.value).toBe(1)
    const disclosure = wrapper.findAll('button').find(b => b.text().includes('原始信息'))
    if (!disclosure) throw Error('缺少详情标题')
    await disclosure.trigger('click')
    expect(disclosure.attributes('aria-expanded')).toBe('true')
  } finally { wrapper.unmount() }
})

it('分供方树可展开、多选，通知可撤销和关闭', async () => {
  const selected = ref<string[]>([])
  const nodes = [{ value: 'buyer', label: '分供方', children: [{ value: 'a', label: '水泥厂' }, { value: 'b', label: '砂场' }] }]
  const dismiss = vi.fn()
  const wrapper = mount({
    components: { UiTree, UiToast, UiTag },
    setup: () => ({ selected, nodes, dismiss }),
    template: `<div><UiTree label="选择分供方" :nodes="nodes" v-model="selected" />
      <UiToast urgent @dismiss="dismiss"><UiTag tone="warn">需要复核</UiTag><template #action>查看</template></UiToast></div>`,
  })
  try {
    await wrapper.get('[aria-label="展开分供方"]').trigger('click')
    await wrapper.get('[aria-label="水泥厂"]').trigger('click')
    await wrapper.get('[aria-label="砂场"]').trigger('click')
    expect(selected.value).toEqual(['a', 'b'])
    await wrapper.get('[aria-label="折叠分供方"]').trigger('click')
    await nextTick()
    expect(selected.value).toEqual(['a', 'b'])
    await wrapper.get('[aria-label="关闭通知"]').trigger('click')
    expect(dismiss).toHaveBeenCalledOnce()
    expect(wrapper.get('[role="alert"]').text()).toContain('需要复核')
  } finally { wrapper.unmount() }
})
