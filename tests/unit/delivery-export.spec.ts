import { deflateSync } from 'node:zlib'
import { PDFDocument } from 'pdf-lib'
import { read } from 'xlsx'
import { afterEach, expect, it, vi } from 'vitest'
import { buildPdfFromFiles, extractJpegStreams, renderFileToPages } from '../../src/lib/pdf.ts'
import { exportByDownload, exportToDirectory, fsAccessSupported } from '../../src/lib/export.ts'
import * as fileUtils from '../../src/lib/file-utils.ts'
import type { DeliveryFile } from '../../src/store.ts'

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

async function fixture() {
  const source = await PDFDocument.create()
  source.addPage([128, 256])
  const blob = new File([new Uint8Array(await source.save())], '复核.pdf', {type:'application/pdf'})
  function row(id: string, merge: boolean): DeliveryFile {
    return { id, name:blob.name, blob, kind:'pdf', partitionId:'p', pages:[], rendering:false, renderError:'',
      company:'合成材料厂', companySource:'folder', companyOcr:'', companyConflict:false, specialGroup:'', origin:'', merge,
      docs:[{id, date:'2026-08-06',dateText:'2026-08-06',orderNo:id,statedTotal:'15',items:[
        {id, name:'石料',specification:'',unit:'吨',quantity:3,unitPrice:5,total:15},
      ]}],ocrText:'',ocrStatus:'done',ocrError:'',ocrPartial:'',itemCandidates:[],note:'' }
  }
  return { partitions:[{id:'empty',name:'空工地'},{id:'p',name:'甲工地'}], files:[row('001',true),row('002',true),row('003',false),row('004',false)] }
}

it('按工地和供应商写入目录，合并两件、同名单件加序号，表内来源与真实文件一致', async () => {
  const batch = await fixture()
  const outputs = new Map<string, Uint8Array>()
  function directory(prefix: string) {
    return {
      getDirectoryHandle(name: string) { return directory(prefix + name + '/') },
      getFileHandle(name: string) { return { createWritable: () => ({
        write(bytes: ArrayBuffer | Uint8Array) { outputs.set(prefix + name, new Uint8Array(bytes)) }, close() {},
      }) } },
    }
  }
  const pick = vi.fn(() => directory(''))
  vi.stubGlobal('window',{showDirectoryPicker:pick})
  expect(fsAccessSupported()).toBe(true)
  const log = vi.fn()
  expect(await exportToDirectory(batch,log)).toEqual({ok:true,files:4})
  expect(pick).toHaveBeenCalledWith({mode:'readwrite'})
  expect(outputs.size).toBe(4)
  expect([...outputs.keys()].every(path => path.startsWith('甲工地/'))).toBe(true)
  const sources = batch.files.map(f => f.docs[0]?._source)
  expect(sources[0]).toBe(sources[1])
  expect(sources[2]).toBe('合成材料厂/2026-08-06-复核.pdf')
  expect(sources[3]).toBe('合成材料厂/2026-08-06-复核(2).pdf')
  const merged = outputs.get('甲工地/' + sources[0])
  const workbook = outputs.get('甲工地/甲工地-送货单整理汇总.xlsx')
  if (!merged || !workbook) throw Error('导出缺少工地汇总或合并原件')
  const pages = (await PDFDocument.load(merged)).getPages()
  expect(pages.map(page => page.getSize())).toEqual([{width:128,height:256}, {width:128,height:256}])
  const sheet = read(workbook).Sheets['合成材料厂']
  expect([2,3,4,5].map(line => sheet?.['I'+line]?.v)).toEqual(sources)
  expect(log).toHaveBeenCalledWith('  Excel：甲工地-送货单整理汇总.xlsx')
})

it('不提供目录选择器时，浏览器下载仍隔离重名档案并导出可读的工作簿', async () => {
  const batch = await fixture()
  vi.stubGlobal('window',{})
  expect(fsAccessSupported()).toBe(false)
  await expect(exportToDirectory(batch)).rejects.toThrow('不支持目录选择')
  const downloads = vi.spyOn(fileUtils,'downloadBytes').mockImplementation(() => {})
  expect(await exportByDownload(batch,vi.fn())).toEqual({ok:true,files:4,mode:'download'})
  const names = downloads.mock.calls.map(([,name]) => name)
  expect(new Set(names).size).toBe(4)
  expect(names).toContain('甲工地__合成材料厂__2026-08-06-复核(2).pdf')
  const bytes = downloads.mock.calls.find(([, name]) => name.endsWith('.xlsx'))?.[0]
  if (!(bytes instanceof ArrayBuffer)) throw Error('缺少 Excel 字节')
  expect(read(bytes).Sheets['合成材料厂']?.B2?.v).toBe('001')
})

it('PDF 导入读取未压缩及 Flate 包装的 JPEG 流；无扫描图的文字 PDF 保留人工复核入口', async () => {
  const first = Uint8Array.from([255,216,1,255,217]), second = Uint8Array.from([255,216,2,255,217])
  const streams = Buffer.concat([
    Buffer.from('/Filter /DCTDecode\nstream\r\n'),first,Buffer.from('\r\nendstream\n'),
    Buffer.from('/Filter [/FlateDecode /DCTDecode]\nstream\n'),deflateSync(second),Buffer.from('\nendstream'),
    Buffer.from('\nstream\nbroken stream without terminator'),
  ])
  expect(await extractJpegStreams(new Uint8Array(streams))).toEqual([first, second])
  const [textPdf] = (await fixture()).files
  if (!textPdf) throw Error('缺少输入 PDF')
  expect(await renderFileToPages(textPdf.blob)).toEqual({kind:'pdf',pages:[],unsupported:true})
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64')
  const output = await buildPdfFromFiles([textPdf,{name:'原图.png',blob:new File([new Uint8Array(png)], '原图.png',{type:'image/png'}),pages:[]}])
  expect((await PDFDocument.load(output)).getPages().map(page => page.getSize())).toEqual([{width:128,height:256},{width:1,height:1}])
  await expect(buildPdfFromFiles([{name:'损坏.tiff',blob:new Blob([],{type:'image/tiff'}),pages:[]}])).rejects.toThrow('缺少可导出的图片')
})
