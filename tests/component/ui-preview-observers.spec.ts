// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick, ref } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
import DocumentImage from '../../src/components/DocumentImage.vue'
import PreviewMinimap from '../../src/components/PreviewMinimap.vue'

function observers() {
  const sizes = new Set<Element>(), visibility = new Set<Element>()
  function tracked(targets: Set<Element>) {
    return class {
      own = new Set<Element>()
      observe(target: Element) { this.own.add(target); targets.add(target) }
      disconnect() { this.own.forEach(el => targets.delete(el)); this.own.clear() }
    }
  }
  vi.stubGlobal('ResizeObserver', tracked(sizes))
  vi.stubGlobal('IntersectionObserver', tracked(visibility))
  return { sizes, visibility }
}
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

it('缓存页失活时取消票面尺寸和可视区监听，重新进入恢复，卸载释放窗口事件', async () => {
  const { sizes, visibility } = observers()
  const active = ref(true)
  const wrapper = mount({
    components:{DocumentImage}, setup:()=>({active}),
    template:'<KeepAlive><DocumentImage v-if="active" alt="原件" /></KeepAlive>',
  }, {attachTo:document.body})
  const image = wrapper.get('img').element
  const size = vi.spyOn(image,'getBoundingClientRect')
  try {
    await flushPromises()
    expect(sizes.has(image)).toBe(true)
    expect(visibility.has(image)).toBe(true)
    window.dispatchEvent(new Event('resize'))
    expect(size).toHaveBeenCalled()
    active.value = false
    await nextTick()
    size.mockClear()
    expect(sizes.has(image)).toBe(false)
    expect(visibility.has(image)).toBe(false)
    window.dispatchEvent(new Event('resize'))
    expect(size).not.toHaveBeenCalled()
    active.value = true
    await nextTick()
    expect(wrapper.get('img').element).toBe(image)
    expect(sizes.has(image)).toBe(true)
    expect(visibility.has(image)).toBe(true)
  } finally { wrapper.unmount() }
  size.mockClear()
  window.dispatchEvent(new Event('resize'))
  expect(size).not.toHaveBeenCalled()
  expect(sizes.size + visibility.size).toBe(0)
})

it('切换鸟瞰图父画布或关闭鸟瞰后释放旧元素监听', async () => {
  const {sizes} = observers()
  const first = document.createElement('section'), next = document.createElement('section'), page = document.createElement('div')
  const frames = new Map<number, FrameRequestCallback>()
  let frameId = 0
  vi.stubGlobal('requestAnimationFrame',(callback:FrameRequestCallback) => { frames.set(++frameId,callback); return frameId })
  vi.stubGlobal('cancelAnimationFrame',(id:number) => {frames.delete(id)})
  function renderFrames() {
    const queued = [...frames.values()]
    frames.clear()
    queued.forEach(callback=>callback(0))
  }
  const wrapper = mount(PreviewMinimap,{props:{viewport:first,page,src:'data:image/png;base64,AA==',enabled:true}})
  try {
    await nextTick()
    renderFrames()
    expect(sizes.has(first)).toBe(true)
    expect(sizes.has(page)).toBe(true)
    first.dispatchEvent(new Event('scroll'))
    expect(frames.size).toBe(1)
    await wrapper.setProps({viewport:next})
    renderFrames()
    first.dispatchEvent(new Event('scroll'))
    expect(frames.size).toBe(0)
    next.dispatchEvent(new Event('scroll'))
    expect(frames.size).toBe(1)
    await wrapper.setProps({enabled:false})
    expect(sizes.size).toBe(0)
    expect(frames.size).toBe(0)
    next.dispatchEvent(new Event('scroll'))
    expect(frames.size).toBe(0)
  } finally { wrapper.unmount() }
})
