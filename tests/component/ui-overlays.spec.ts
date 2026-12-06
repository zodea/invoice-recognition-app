// @vitest-environment jsdom
import { mount } from '@vue/test-utils'
import { nextTick, ref } from 'vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import UiDrawer from '../../src/components/ui/UiDrawer.vue'
import UiPopover from '../../src/components/ui/UiPopover.vue'
import UiTooltip from '../../src/components/ui/UiTooltip.vue'

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
})
afterEach(() => vi.unstubAllGlobals())

it('金额提示以输入框本身为锚点，空值时仍可编辑金额', async () => {
  const amount = ref<string | number>('')
  const wrapper = mount({
    components: { UiTooltip }, setup: () => ({ amount }),
    template: '<UiTooltip v-model:input="amount" label="价税合计" :text="amount ? \'壹元整\' : \'\'" activator="input" inputmode="decimal" />',
  })
  try {
    const input = wrapper.get('input')
    expect(input.attributes('aria-label')).toBe('价税合计')
    expect(input.attributes('inputmode')).toBe('decimal')
    expect(wrapper.find('button').exists()).toBe(false)
    await input.setValue('1.00')
    expect(amount.value).toBe('1.00')
    expect(wrapper.get('input').element).toBe(input.element)
    expect(input.attributes('aria-describedby')).toBeTruthy()
  } finally { wrapper.unmount() }
})

it('抽屉关联标题和说明，关闭按钮同步父组件，可重新打开', async () => {
  const prototype = HTMLDialogElement.prototype
  const originalShow = Object.getOwnPropertyDescriptor(prototype, 'showModal')
  const originalClose = Object.getOwnPropertyDescriptor(prototype, 'close')
  Object.defineProperty(prototype, 'showModal', { configurable: true, value(this: HTMLDialogElement) { this.open = true } })
  Object.defineProperty(prototype, 'close', { configurable: true, value(this: HTMLDialogElement) { this.open = false } })
  const open = ref(false)
  const wrapper = mount({
    components: { UiDrawer },
    setup: () => ({ open }),
    template: `<UiDrawer v-model:open="open" title="付款凭证" description="核对付款金额" close-label="返回台账">
      付款截图<template #footer>合计</template></UiDrawer>`,
  }, { attachTo: document.body })
  try {
    const dialog = wrapper.get('dialog')
    open.value = true
    await nextTick()
    expect(dialog.element.open).toBe(true)
    expect(dialog.attributes('aria-labelledby')).toBe(wrapper.get('h2').attributes('id'))
    expect(dialog.attributes('aria-describedby')).toBe(wrapper.get('p').attributes('id'))
    expect(wrapper.get('footer').text()).toContain('合计')
    await wrapper.get('[aria-label="返回台账"]').trigger('click')
    expect(open.value).toBe(false)
    expect(dialog.element.open).toBe(false)
    open.value = true
    await nextTick()
    await dialog.trigger('cancel')
    expect(open.value).toBe(false)
  } finally {
    wrapper.unmount()
    if (originalShow) Object.defineProperty(prototype, 'showModal', originalShow)
    else Reflect.deleteProperty(prototype, 'showModal')
    if (originalClose) Object.defineProperty(prototype, 'close', originalClose)
    else Reflect.deleteProperty(prototype, 'close')
  }
})

it('浮层触发器指向对应内容，禁用状态可切换，提示操作只提交一次', async () => {
  const open = ref(false)
  const disabled = ref(false)
  const activate = vi.fn()
  const wrapper = mount({
    components: { UiPopover, UiTooltip },
    setup: () => ({ open, disabled, activate }),
    template: `<div><UiPopover v-model:open="open" label="筛选条件" :disabled="disabled">
        <template #trigger>筛选</template>仅看异常</UiPopover>
      <UiTooltip label="附件" text="预览发票原件" :disabled="disabled" @activate="activate" /></div>`,
  }, { attachTo: document.body })
  try {
    const trigger = wrapper.get('[aria-label="筛选条件"]')
    const panel = document.getElementById(trigger.attributes('aria-controls') ?? '')
    expect(panel).not.toBeNull()
    expect(panel?.textContent).toBe('')
    open.value = true
    await nextTick()
    expect(trigger.attributes('aria-expanded')).toBe('true')
    expect(panel?.textContent).toBe('仅看异常')
    const tip = wrapper.get('[aria-label="附件"]')
    expect(tip.attributes('aria-describedby')).toBe(wrapper.get('[role="tooltip"]').attributes('id'))
    await tip.trigger('click')
    expect(activate).toHaveBeenCalledOnce()
    disabled.value = true
    await nextTick()
    expect((trigger.element as HTMLButtonElement).disabled).toBe(true)
    expect((tip.element as HTMLButtonElement).disabled).toBe(true)
  } finally { wrapper.unmount() }
})
