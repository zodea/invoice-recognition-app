// @vitest-environment jsdom
import {flushPromises, mount} from '@vue/test-utils'
import {afterEach, expect, it, vi} from 'vitest'
import UiDocumentViewport from '../../src/components/ui/UiDocumentViewport.vue'

afterEach(() => vi.restoreAllMocks())

it('票据缩放限定上下界；Ctrl/Meta 滚轮和复位使用同一比例', async () => {
  const wrapper = mount(UiDocumentViewport, { props:{ready:true,label:'原件',minZoom:75,maxZoom:150}, slots:{default:'<img alt="票面" />'} })
  try {
    const viewport = wrapper.get('[aria-label="原件"]')
    const scroll = vi.fn()
    Object.defineProperty(viewport.element, 'scrollTo', {value:scroll})
    await wrapper.get('[aria-label="缩小原件"]').trigger('click')
    expect(wrapper.get('[aria-label="重置原件缩放"]').text()).toBe('75%')
    expect(wrapper.get('[aria-label="缩小原件"]').attributes('disabled')).toBeDefined()
    await viewport.trigger('wheel', { deltaY:-1 })
    expect(wrapper.get('[aria-label="重置原件缩放"]').text()).toBe('75%')
    await viewport.trigger('wheel', { deltaY:-1, ctrlKey:true })
    await viewport.trigger('wheel', { deltaY:-1, metaKey:true })
    await wrapper.get('[aria-label="放大原件"]').trigger('click')
    expect(wrapper.get('[aria-label="重置原件缩放"]').text()).toBe('150%')
    await wrapper.setProps({resetKey:2})
    await flushPromises()
    expect(scroll).toHaveBeenCalledWith(0,0)
    expect(wrapper.get('[aria-label="重置原件缩放"]').text()).toBe('150%')
    await wrapper.setProps({resetZoomKey:'另一原件'})
    await flushPromises()
    expect(wrapper.get('[aria-label="重置原件缩放"]').text()).toBe('100%')
    await wrapper.setProps({ready:false})
    expect(wrapper.find('img').exists()).toBe(false)
    expect(wrapper.find('button').exists()).toBe(false)
  } finally { wrapper.unmount() }
})

it('票面指针捕获处理平移和取消，忽略第二个指针', async () => {
  const wrapper = mount(UiDocumentViewport, {props:{ready:true,label:'票面'}, slots:{default:'<p>原件</p>'}})
  try {
    const viewport = wrapper.get('[aria-label="票面"]')
    const node = viewport.element
    const capture = vi.fn(), release = vi.fn()
    Object.defineProperties(node, {
      setPointerCapture:{value:capture}, hasPointerCapture:{value:() => true}, releasePointerCapture:{value:release},
    })
    await viewport.trigger('pointerdown', {button:0,pointerId:2,clientX:30,clientY:20})
    await viewport.trigger('pointerdown', {button:0,pointerId:7,clientX:0,clientY:0})
    await viewport.trigger('pointermove', {pointerId:2,clientX:20,clientY:15})
    expect(capture).toHaveBeenCalledTimes(1)
    expect(node.scrollLeft).toBe(10)
    expect(node.scrollTop).toBe(5)
    await viewport.trigger('pointercancel', {pointerId:2})
    expect(release).toHaveBeenCalledWith(2)
    expect(viewport.classes()).not.toContain('dragging')
  } finally { wrapper.unmount() }
})
