// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import UiFileDropzone from '../../src/components/ui/UiFileDropzone.vue'
import UiDisclosure from '../../src/components/ui/UiDisclosure.vue'

afterEach(() => vi.restoreAllMocks())

it('文件选择重复导入、匹配 MIME 和扩展名，拒绝多件及不支持的文件', async () => {
  const wrapper = mount(UiFileDropzone, { props: {accept: '.pdf,image/*,text/plain'} })
  try {
    const input = wrapper.get('input')
    const open = vi.spyOn(input.element, 'click').mockImplementation(() => {})
    await wrapper.get('button').trigger('click')
    expect(open).toHaveBeenCalledOnce()
    const pdf = new File(['a'], '发票.PDF')
    const png = new File(['b'], '原图', {type:'image/png'})
    for (const files of [[pdf], [pdf], [png], [new File(['x'], '备注', {type:'text/plain'})], [pdf, png], [new File([], 'bad.exe')], []]) {
      Object.defineProperty(input.element, 'files', {value: files, configurable:true})
      await input.trigger('change')
    }
    expect(wrapper.emitted('files')).toEqual([[[pdf]], [[pdf]], [[png]], [[expect.objectContaining({name:'备注'})]]])
    expect(wrapper.emitted('invalid')).toEqual([['此处请一次导入一个文件。'], ['请选择支持的文件：.pdf,image/*,text/plain']])
  } finally { wrapper.unmount() }
})

it('拖入递归目录时遍历所有分页，保留相对路径并忽略系统文件', async () => {
  const first = new File(['a'], '一.pdf'), second = new File(['b'], '二.pdf')
  const fileEntry = (file: File) => ({
    isFile: true, fullPath: '/甲工地/砂场/' + file.name, file(onFile: (f: File) => void) { onFile(file) },
  })
  const batches = [[fileEntry(first)], [fileEntry(second), fileEntry(new File([], 'Thumbs.db'))], []]
  const folder = { isDirectory: true, createReader: () => ({
    readEntries(onBatch: (items: ReturnType<typeof fileEntry>[]) => void) { onBatch(batches.shift() ?? []) },
  }) }
  const data = {types:['Files'], items:[{webkitGetAsEntry:() => folder}], files:[], dropEffect:'none'}
  const wrapper = mount(UiFileDropzone, {props:{multiple:true,folders:true,accept:'.pdf',canDrop:() => true}})
  try {
    expect(wrapper.find('input[webkitdirectory]').exists()).toBe(true)
    await wrapper.trigger('dragover', {dataTransfer:data})
    expect(data.dropEffect).toBe('copy')
    expect(wrapper.attributes('data-over')).toBe('true')
    await wrapper.trigger('dragleave', {relatedTarget: wrapper.get('button').element})
    expect(wrapper.attributes('data-over')).toBe('true')
    await wrapper.trigger('drop', {dataTransfer:data})
    await flushPromises()
    expect(wrapper.emitted('files')).toEqual([[[first, second]]])
    expect([first.webkitRelativePath, second.webkitRelativePath]).toEqual(['甲工地/砂场/一.pdf', '甲工地/砂场/二.pdf'])
    expect(wrapper.attributes('data-over')).toBeUndefined()
    await wrapper.setProps({disabled:true})
    await wrapper.trigger('dragover', {dataTransfer:data})
    expect(data.dropEffect).toBe('none')
    await wrapper.trigger('dragleave')
    expect(wrapper.attributes('data-rejected')).toBeUndefined()
    await wrapper.trigger('drop', {dataTransfer:data})
    expect(wrapper.emitted('files')).toHaveLength(1)
  } finally { wrapper.unmount() }
})

it('桌面目录选择支持取消、读取失败与重试，读取期间锁定重复请求', async () => {
  const file = new File(['a'], 'scan.bin')
  let finish: ((files: File[]) => void) | undefined
  const pickFolder = vi.fn<() => Promise<File[] | null>>()
    .mockResolvedValueOnce(null).mockRejectedValueOnce(Error('无权限'))
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const wrapper = mount(UiFileDropzone, {props: {accept:'.pdf', folders:true, filterAccept:false, pickFolder}})
  try {
    const button = wrapper.get('button:last-child')
    await button.trigger('click')
    await flushPromises()
    expect(wrapper.emitted('invalid')).toBeUndefined()
    await button.trigger('click')
    await flushPromises()
    expect(wrapper.emitted('invalid')).toEqual([['读取文件失败：无权限']])
    await button.trigger('click')
    await button.trigger('click')
    expect(pickFolder).toHaveBeenCalledTimes(3)
    expect(button.element.hasAttribute('disabled')).toBe(true)
    finish?.([file])
    await flushPromises()
    expect(wrapper.emitted('files')).toEqual([[[file]]])
    expect(button.element.hasAttribute('disabled')).toBe(false)
  } finally { wrapper.unmount() }
})

it('折叠旧表单后保留未提交的内容，并支持默认展开、自定义标题和平铺', async () => {
  const wrapper = mount(UiDisclosure, {props:{defaultOpen:true}, slots:{label:'付款详情', default:'<input />'}})
  try {
    const input = wrapper.get('input')
    await input.setValue('待提交')
    expect(wrapper.get('button').attributes('aria-expanded')).toBe('true')
    await wrapper.get('button').trigger('click')
    expect(wrapper.get('button').attributes('aria-expanded')).toBe('false')
    expect(wrapper.get('input').element).toBe(input.element)
    await wrapper.get('button').trigger('click')
    expect(wrapper.get('input').element.value).toBe('待提交')
    await wrapper.setProps({plain:true})
    expect(wrapper.find('button').exists()).toBe(false)
    expect(wrapper.find('input').exists()).toBe(true)
  } finally { wrapper.unmount() }
})
