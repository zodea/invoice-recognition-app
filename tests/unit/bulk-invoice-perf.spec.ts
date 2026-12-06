// @vitest-environment jsdom
import { webcrypto } from 'node:crypto'
import { mount, flushPromises } from '@vue/test-utils'
import { IDBFactory, IDBDatabase } from 'fake-indexeddb'
import { computed, defineComponent, h, KeepAlive, nextTick, onMounted, ref, watch } from 'vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { invoiceActions, invoiceStore, printUnits } from '../../src/invoiceStore'
import { useBuyerCheck } from '../../src/composables/useBuyerCheck'
import { useConfirmation } from '../../src/composables/useConfirmation'
import { useDebouncedFilter } from '../../src/composables/useDebouncedFilter'
import InvoiceLedgerViewer from '../../src/components/InvoiceLedgerViewer.vue'
import InvoicePreview from '../../src/components/InvoicePreview.vue'
import UiPopover from '../../src/components/ui/UiPopover.vue'
import * as cache from '../../src/lib/ocr-cache'
import * as ocr from '../../src/lib/ocr'
import * as buyerCheck from '../../src/lib/invoice-buyer-check'
import { appStorage, installAppStorage } from '../../src/lib/app-storage'
import { directory } from '../../src/lib/expense-directory'
import { syncLedgerMatches } from '../../src/lib/ledger-matching'
import { pickDesktopIntakeFolder } from '../../src/lib/fileIntake'
import { fileHash } from '../../src/lib/file-utils'
import { extractPdfText } from '../../src/lib/pdftext'
import { invoke } from '@tauri-apps/api/core'

const engine = vi.hoisted(() => ({ open: vi.fn(), worker: vi.fn(), render: vi.fn(), close: vi.fn() }))
const paddle = vi.hoisted(() => ({ init: vi.fn(async () => {}), recognize: vi.fn(async () => ['票面']) }))
vi.mock('@paddlejs-models/ocr', () => paddle)
vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: {},
  PDFWorker: class {
    destroyed = false
    constructor() { engine.worker(this) }
    destroy() { this.destroyed = true }
  },
  getDocument: engine.open,
}))
vi.mock('@tauri-apps/api/core', async original => ({ ...await original<object>(), invoke: vi.fn() }))

const text = '增值税普通发票 发票号码 12345678 价税合计（小写）￥12.34'
function file(name: string, contents = name) {
  const bytes = new TextEncoder().encode(contents)
  const item = new File([bytes], name)
  Object.defineProperty(item, 'arrayBuffer', { value: vi.fn(async () => bytes.slice().buffer) })
  return item
}
function invoiceNumber(index: number) { return '264400000000' + String(index).padStart(8, '0') }
function desktop() { vi.stubGlobal('__TAURI_INTERNALS__', {}) }
const ipc = vi.mocked(invoke)
const modes = () => vi.spyOn(IDBDatabase.prototype, 'transaction')

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('crypto', webcrypto)
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = vi.fn(() => 'blob:synthetic')
    static revokeObjectURL = vi.fn()
  })
  installAppStorage(localStorage)
  directory.buyers = ['测试公司']
  invoiceStore.busy = false
  invoiceStore.ledger = {}
  invoiceStore.supplements = []
  ipc.mockReset()
  engine.open.mockReset()
  engine.render.mockReset()
  engine.close.mockReset()
  engine.open.mockImplementation(({data}: {data: Uint8Array}) => {
    const scanned = new TextDecoder().decode(data).includes('乱码')
    return {
      promise: Promise.resolve({
        numPages: scanned ? 3 : 1,
        getPage: async () => ({
          getTextContent: async () => ({ items: [{ str: scanned ? 'x'.repeat(60) : text, transform:[1,0,0,1,0,1] }] }),
          getViewport: ({scale}: {scale:number}) => ({ width: 400 * scale, height: 800 * scale }),
          render: (options: object) => { engine.render(options); return { promise: Promise.resolve() } },
          cleanup() {},
        }),
      }),
      destroy: engine.close,
    }
  })
})
afterEach(() => {
  invoiceActions.clearAll()
  installAppStorage()
  localStorage.clear()
  vi.unstubAllGlobals()
})

it('复用至多四个 worker，等待识别空闲后只按需渲染选中的缩略图', async () => {
  const files = Array.from({ length: 100 }, (_, i) => file(i + '.pdf'))
  const encode = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(cb => cb(new Blob()))
  await invoiceActions.addFiles([...files, files[0]!])
  await vi.waitFor(() => expect(invoiceStore.invoices.every(inv => !inv.rendering)).toBe(true))
  expect(invoiceStore.invoices).toHaveLength(100)
  expect(engine.open).toHaveBeenCalledTimes(100)
  expect(new Set(engine.open.mock.calls.map(([options]) => options.worker)).size).toBe(4)
  expect(engine.close).toHaveBeenCalledTimes(100)
  expect(engine.render).not.toHaveBeenCalled()
  const selected = invoiceStore.invoices[17]!
  invoiceStore.busy = true
  invoiceActions.ensurePreview(selected)
  invoiceActions.ensurePreview(selected)
  await nextTick()
  expect(selected.previewStatus).toBe('queued')
  invoiceStore.busy = false
  await vi.waitFor(() => expect(selected.previewStatus).toBe('done'))
  expect(selected.rotation).toBe(90)
  expect(engine.render).toHaveBeenCalledTimes(1)
  expect(encode.mock.calls.map(call => call[1])).toEqual(['image/webp'])
  encode.mockImplementation((cb, type) => cb(type === 'image/webp' ? null : new Blob()))
  const second = invoiceStore.invoices[18]!
  invoiceActions.ensurePreview(second)
  await vi.waitFor(() => expect(second.previewStatus).toBe('done'))
  expect(encode.mock.calls.slice(1).map(call => call[1])).toEqual(['image/webp','image/png'])
  expect((await extractPdfText(files[0]!)).firstPageSize).toEqual({width:400,height:800})
})

it('Paddle 直接接收原始 OCR 画布，保留调用方的所有权', async () => {
  const canvas = document.createElement('canvas')
  canvas.width = 1600
  canvas.height = 700
  const encoded = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob')
  const create = vi.spyOn(document, 'createElement')
  await expect(ocr.recognizeSource(canvas)).resolves.toEqual(['票面'])
  expect(paddle.recognize).toHaveBeenCalledWith(canvas)
  expect(canvas.width).toBe(1600)
  expect(create).not.toHaveBeenCalled()
  expect(encoded).not.toHaveBeenCalled()
})

it('桌面文件并发读取上限为六，含读取失败时仍按目录顺序返回', async () => {
  const names = Array.from({length:30}, (_,i) => i + '.pdf')
  let active = 0, peak = 0
  ipc.mockImplementation(async (name, args) => {
    if (name === 'pick_intake_folder') return {id:'folder',skipped:1,files:names.map(name => ({path:'folder/'+name,name}))}
    if (name === 'release_intake_folder') return
    const index = (args as {index:number}).index
    peak = Math.max(++active, peak)
    await new Promise(resolve => setTimeout(resolve, index % 3))
    active--
    if (index === 9) throw Error('读取失败')
    return [index]
  })
  const progress = vi.fn()
  const result = await pickDesktopIntakeFolder(progress)
  expect(peak).toBe(6)
  expect(result?.skipped).toBe(2)
  expect(result?.files.map(f => f.name)).toEqual(names.filter((_,i) => i !== 9))
  expect(progress).toHaveBeenLastCalledWith(30,30)
  expect(ipc.mock.calls.at(-1)?.[0]).toBe('release_intake_folder')
})

it('批量读写缓存各只开启一个事务，读取不更新淘汰时间', async () => {
  const transactions = modes()
  const entry = {rawText:text, parsedFields:{}, regions:[]}
  await cache.putOcrCacheBatch([{sha256:'a',result:entry}, {sha256:'b',result:entry}])
  const hits = await cache.getOcrCacheBatch(['a','a','b','missing'])
  expect([...hits.keys()]).toEqual(['a','b'])
  expect(await cache.getOcrCache('a')).toEqual(hits.get('a'))
  expect(transactions.mock.calls.filter(([store]) => store === 'results').map(call => call[1]))
    .toEqual(['readwrite','readonly','readonly'])
})

it('先处理文字和已有缓存，乱码票直接识别首页画布并留下可补扫页码', async () => {
  const image = file('缓存.png')
  await cache.putOcrCache(await fileHash(image), {rawText:'缓存命中', parsedFields:{}, regions:[]})
  const writes = vi.spyOn(cache, 'putOcrCacheBatch')
  const lookup = vi.spyOn(cache, 'getOcrCacheBatch')
  const recognize = invoiceActions.recognizeOne
  let active = 0, peak = 0
  vi.spyOn(invoiceActions, 'recognizeOne').mockImplementation(async (invoice, options) => {
    peak = Math.max(peak, ++active)
    try { await recognize(invoice, options) } finally { active-- }
  })
  const canvasOcr = vi.spyOn(ocr, 'recognizePages').mockImplementation(async ([page]) => {
    expect(invoiceStore.invoices.slice(1).every(inv => inv.status === 'done')).toBe(true)
    expect(page?.pageIndex).toBe(0)
    expect(page?.canvas).toBeInstanceOf(HTMLCanvasElement)
    expect(Math.max(page!.canvas!.width, page!.canvas!.height)).toBeLessThanOrEqual(1600)
    return [text]
  })
  const files = [file('乱码.pdf'), image, ...Array.from({length:26}, (_,i) => file('文字' + i + '.pdf'))]
  await invoiceActions.addFiles(files)
  expect(lookup).toHaveBeenCalledTimes(1)
  await invoiceActions.recognizeAll()
  const inv = invoiceStore.invoices.find(row => row.name === '乱码.pdf')!
  expect(inv.lastRecognition?.remainingPages).toEqual([2,3])
  expect(peak).toBe(4)
  expect(canvasOcr).toHaveBeenCalledTimes(1)
  expect(writes.mock.calls.map(([items]) => items.length)).toEqual([25,2])
  expect(engine.render).toHaveBeenCalledTimes(1)
})

async function readyImages(count: number) {
  await invoiceActions.addFiles(Array.from({length:count}, (_, i) => file(i + '.png')))
  invoiceStore.invoices.forEach((inv, i) => {
    inv.status = 'done'
    inv.fields = {number:invoiceNumber(i),buyer:'测试公司',seller:'测试厂家',date:'2026-11-11',
      type:'普通发票',docType:'增值税发票',amount:100,tax:6,total:106}
  })
  return invoiceStore.invoices
}

it('先过滤已有原件，分块写入，部分失败和中途编辑不入账，其余只提交一次', async () => {
  desktop()
  const invoices = await readyImages(35)
  const existing = invoices[0]!
  const reads = vi.mocked(existing.blob.arrayBuffer)
  reads.mockClear()
  const chunks: number[] = []
  const persisted = vi.spyOn(appStorage, 'setItem')
  ipc.mockImplementation(async (name, args) => {
    if (name === 'local_data_list_attachments') return [{key:invoiceNumber(0),hasOriginal:true,supplements:[]}]
    if (name !== 'local_data_put_attachments_batch') throw Error(String(name))
    const items = (args as { items: unknown[] }).items
    chunks.push(items.length)
    if (chunks.length === 2) throw Error('磁盘写入失败')
    invoices[1]!.fields.seller = '保存中修改'
    return items.map(() => true)
  })
  const version = invoiceStore.attachmentVersion
  const result = await invoiceActions.saveRecognizedInvoices()
  expect(chunks).toEqual([16,16,2])
  expect(reads).not.toHaveBeenCalled()
  expect(result).toMatchObject({saved:18,failed:17})
  expect(Object.keys(invoiceStore.ledger)).toHaveLength(18)
  expect(invoices[1]!.savedFingerprint).toBeFalsy()
  expect(invoices[17]!.savedFingerprint).toBeFalsy()
  expect(persisted.mock.calls.filter(([k]) => k === 'invoiceLedger.v1')).toHaveLength(1)
  expect(invoiceStore.attachmentVersion).toBe(version + 1)
  expect(ipc.mock.calls.filter(([cmd]) => cmd === 'local_data_list_attachments')).toHaveLength(1)
})

it.each([false,true])('主票与待关联附件共用一次台账提交，提交失败保留待匹配状态 (%s)', async fail => {
  desktop()
  const [invoice] = await readyImages(1)
  const key = invoice!.fields.number!
  invoiceStore.supplements = [{ hash:'detail',name:'明细.pdf',fields:{docType:'快递邮寄明细',relatedInvoiceNumber:key} }]
  const persisted = vi.spyOn(appStorage, 'setItem')
  if (fail) persisted.mockImplementation(() => { throw Error('台账写入失败') })
  ipc.mockImplementation(async name => {
    switch (name) {
      case 'local_data_list_attachments': return []
      case 'local_data_put_attachments_batch': return [true]
      case 'local_data_get_attachment': return {key:'supplement:detail',blob:{name:'明细.pdf',type:'application/pdf',dataBase64:'YQ==',lastModified:0}}
      case 'local_data_put_attachment': return true
      default: throw Error(String(name))
    }
  })
  const result = await invoiceActions.saveRecognizedInvoices()
  expect(persisted.mock.calls.filter(([key]) => key === 'invoiceLedger.v1')).toHaveLength(1)
  expect(result.saved).toBe(fail ? 0 : 1)
  expect(invoiceStore.supplements[0]?.ledgerKey).toBe(fail ? undefined : key)
  expect(invoiceStore.ledger[key]?.supplementHashes).toEqual(fail ? undefined : ['detail'])
  expect(!!invoice!.savedFingerprint).toBe(!fail)
})

it('四百张合成票据只提交一次台账，重复同步不读原件', async () => {
  desktop()
  const invoices = await readyImages(400)
  const buildChecker = vi.spyOn(buyerCheck, 'createBuyerChecker')
  const { checker } = useBuyerCheck(() => invoices.map(inv => inv.fields))
  expect(invoices.every(inv => invoiceActions.intakeDecision(inv, checker.value).state === 'ready')).toBe(true)
  const keys = new Set<string>(), chunks: number[] = []
  ipc.mockImplementation(async (name, args) => {
    if (name === 'local_data_list_attachments') return [...keys].map(key => ({key,hasOriginal:true,supplements:[]}))
    if (name !== 'local_data_put_attachments_batch') throw Error(String(name))
    const { items } = args as {items:{key:string}[]}
    chunks.push(items.length)
    return items.map(({key}) => { keys.add(key); return true })
  })
  const persisted = vi.spyOn(appStorage, 'setItem')
  expect(await invoiceActions.saveRecognizedInvoices()).toMatchObject({saved:400,failed:0})
  expect(chunks).toEqual(Array(25).fill(16))
  expect(persisted.mock.calls.filter(([k]) => k === 'invoiceLedger.v1')).toHaveLength(1)
  ipc.mockClear()
  invoices.forEach(inv => vi.mocked(inv.blob.arrayBuffer).mockClear())
  expect(await syncLedgerMatches(invoiceStore.ledger, invoices)).toMatchObject({saved:0,existing:400,failed:0})
  expect(ipc.mock.calls.map(([cmd]) => cmd)).toEqual(['local_data_list_attachments'])
  expect(invoices.every(inv => !vi.mocked(inv.blob.arrayBuffer).mock.calls.length)).toBe(true)
  expect(buildChecker).toHaveBeenCalledTimes(1)
  directory.buyers.splice(0)
  expect(invoiceActions.intakeDecision(invoices[0]!).state).toBe('review')
  expect(buildChecker).toHaveBeenCalledTimes(2)
})

it('匹配同步一次列举原件，已有文件不再编码或写入', async () => {
  desktop()
  const invoices = await readyImages(5)
  const ledger = Object.fromEntries(invoices.map(inv => [inv.fields.number!, inv.fields]))
  ipc.mockImplementation(async (name, args) => {
    if (name === 'local_data_list_attachments') return [{key:invoiceNumber(0),hasOriginal:true,supplements:[]}]
    return (args as {items: unknown[]}).items.map(() => true)
  })
  const reads = vi.mocked(invoices[0]!.blob.arrayBuffer)
  reads.mockClear()
  expect(await syncLedgerMatches(ledger, invoices)).toMatchObject({matched:5,saved:4,existing:1,failed:0})
  expect(ipc.mock.calls.map(([name]) => name)).toEqual(['local_data_list_attachments','local_data_put_attachments_batch'])
  expect(reads).not.toHaveBeenCalled()
})

it('关闭的浮层不执行内容插槽，重新打开才读取最新值', async () => {
  const value = ref(1), body = vi.fn(() => h('span', String(value.value)))
  const wrapper = mount(UiPopover, {props:{label:'原件',open:false},slots:{default:body}})
  try {
    value.value++
    await nextTick()
    expect(body).not.toHaveBeenCalled()
    await wrapper.setProps({open:true})
    expect(wrapper.text()).toContain('2')
    await wrapper.setProps({open:false})
    body.mockClear()
    value.value++
    await nextTick()
    expect(body).not.toHaveBeenCalled()
  } finally { wrapper.unmount() }
})

it('KeepAlive 台账停用期间合并变更，回到页面刷新一次', async () => {
  desktop()
  ipc.mockResolvedValue([])
  for (const [key, fn] of Object.entries({computed,ref,watch,onMounted,useConfirmation,useBuyerCheck,useDebouncedFilter})) vi.stubGlobal(key, fn)
  const active = ref(true)
  const wrapper = mount(defineComponent({
    setup: () => () => h(KeepAlive, () => active.value ? h(InvoiceLedgerViewer) : h('aside')),
  }), {global:{stubs:Object.fromEntries(['ConfirmAction','InvoiceLedgerFilters','InvoiceLedgerTotals','InvoiceLedgerRecycleBin','InvoiceTypeTags','InvoiceStatusTags','UiTag','MiddleEllipsis','InvoiceLedgerDetail','InvoiceLedgerBatchDialog','LedgerPrintPreview'].map(key => [key,true]))}})
  try {
    await flushPromises()
    expect(ipc).toHaveBeenCalledTimes(1)
    active.value = false
    await nextTick()
    const readRow = vi.fn(() => '测试厂家')
    for (let i = 0; i < 10; i++) {
      invoiceStore.ledger = {[invoiceNumber(i)]:{number:invoiceNumber(i), get seller() { return readRow() }}}
      invoiceStore.attachmentVersion++
      await nextTick()
    }
    expect(ipc).toHaveBeenCalledTimes(1)
    expect(readRow).not.toHaveBeenCalled()
    active.value = true
    await flushPromises()
    expect(readRow).toHaveBeenCalled()
    expect(ipc).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[aria-label="选择发票 '+invoiceNumber(9)+'"]').exists()).toBe(true)
  } finally { wrapper.unmount() }
})

it('打印预览按每组二十张 A4 展示，全量打印位保留原顺序', async () => {
  await readyImages(42)
  invoiceStore.perPage = 1
  const ensure = vi.spyOn(invoiceActions, 'ensurePreview').mockImplementation(() => {})
  const wrapper = mount(InvoicePreview, {global:{stubs:{UiDocumentViewport:true,DocumentImage:true}}})
  try {
    expect(wrapper.findAll('.print-sheet')).toHaveLength(20)
    expect(new Set(ensure.mock.calls.map(([inv]) => inv.id)).size).toBe(20)
    await wrapper.get('nav button:last-child').trigger('click')
    await wrapper.get('nav button:last-child').trigger('click')
    expect(wrapper.findAll('.print-sheet')).toHaveLength(2)
    expect(wrapper.text()).toContain('A4 第 42 页')
    expect(printUnits()).toHaveLength(42)
  } finally { wrapper.unmount(); invoiceStore.perPage = 2 }
})
