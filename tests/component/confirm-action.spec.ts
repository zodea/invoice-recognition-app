// @vitest-environment jsdom
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import ConfirmAction from '../../src/components/ConfirmAction.vue'

// jsdom 没有实现对话框的原生方法。焦点和真实 Escape 行为另由 Chromium 检查。
beforeAll(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true,
    value(this: HTMLDialogElement) { this.open = true } })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true,
    value(this: HTMLDialogElement) { this.open = false } })
})
afterAll(() => {
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
  vi.unstubAllGlobals()
})
it('复核确认弹窗关联标题、描述，取消与确认分别返回布尔值', async () => {
  const wrapper = mount(ConfirmAction, { attachTo: document.body,
    props: { request: { title: '移入回收站', message: '此发票仍可恢复。' } } })
  try {
    await nextTick()
    const dialog = wrapper.get('dialog')
    expect(dialog.attributes('role')).toBe('alertdialog')
    expect(dialog.attributes('aria-labelledby')).toBe(wrapper.get('h2').attributes('id'))
    expect(dialog.attributes('aria-describedby')).toBe(wrapper.get('p').attributes('id'))
    const [cancel, confirm] = wrapper.findAll('button')
    if (!cancel || !confirm) throw new Error('操作按钮缺失')
    await cancel.trigger('click')
    await confirm.trigger('click')
    await dialog.trigger('cancel')
    expect(wrapper.emitted('answer')).toEqual([[false], [true], [false]])
    await wrapper.setProps({ request: null })
    expect(wrapper.get('dialog').element.open).toBe(false)
  } finally { wrapper.unmount() }
})
