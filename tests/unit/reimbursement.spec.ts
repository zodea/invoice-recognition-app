import ExcelJS from 'exceljs'
import { describe, expect, it, vi } from 'vitest'
import { exportBatch, prepareBatch } from '../../src/lib/reimbursement-export/batch'
import { attachmentPath, batchItem, columnPixels, planBooks, rowHeight } from '../../src/lib/reimbursement-export/plan'
import { parseTemplate, preset } from '../../src/lib/reimbursement-export/template'
import { displayValue } from '../../src/lib/reimbursement-export/plan'
import { workbookBytes } from '../../src/lib/reimbursement-export/workbook'
import type { BusinessInput } from '../../src/lib/reimbursement-export/plan'

const pdf = new File(['synthetic PDF fixture'], '原件.pdf', {type:'application/pdf'})
const png = new File(['synthetic PNG fixture'], '付款截图.png', {type:'image/png'})
const invoice = {
  date:'2025-06-08', number:'00000000000012345678', buyer:'广东瑞航建设工程有限公司',
  seller:'合成材料供应商', total:'127.02', tax:'7.02', amount:'120.00',
  docType:'增值税发票', taxKind:'普通发票', purpose:'合成材料', project:'测试工地', payer:'测试付款人'
}
const item = (overrides:BusinessInput = {}, files = [pdf]) => batchItem('invoice',{fields:{...invoice,...overrides}},files)

describe('报销模板配置',()=>{
  it('round-trips independent presets and preserves all visible columns and editable layout settings',()=>{
    for (const id of ['batch','finance'] as const) {
      const t = preset(id)
      expect(parseTemplate(JSON.parse(JSON.stringify(t)))).toEqual(t)
      t.columns.invoice[0]!.label='自定义'
      expect(preset(id).columns.invoice[0]!.label).toBe('发票日期')
    }
    const t=preset('batch')
    expect(t.page.invoice).toMatchObject({ font:'等线',size:14,baseHeight:46,maxHeight:350,freezeRows:2,freezeCols:0 })
    expect(t.page.payment).toMatchObject({ font:'宋体',size:11,baseHeight:34 })
    expect(t.columns.payment.map(c=>c.wch)).toEqual([16,18,38,39,18,18,30,10,10,13,14,14,14,36,15,65,63,65])
  })
  it('validates version, colors, ranges, unique mappings and bounded relative paths before import or export',()=>{
    const t=preset('batch')
    expect(()=>parseTemplate({...t,schemaVersion:2})).toThrow(/版本/)
    expect(()=>parseTemplate({...t,colors:{...t.colors,link:'red'}})).toThrow(/颜色/)
    expect(()=>parseTemplate({...t,page:{...t.page,invoice:{...t.page.invoice,maxHeight:12}}})).toThrow()
    expect(()=>parseTemplate({...t,columns:{...t.columns,invoice:[...t.columns.invoice,t.columns.invoice[0]]}})).toThrow(/映射/)
    expect(()=>parseTemplate({...t,columns:{...t.columns,invoice:t.columns.invoice.map(c=>({...c,visible:false}))}})).toThrow(/可见/)
    for (const invoiceDirs of ['../根目录','C:/用户','/绝对路径','{未知字段}','{购买方}//子目录']) {
      expect(()=>parseTemplate({...t,archive:{...t.archive,invoiceDirs}})).toThrow()
    }
  })
})

describe('真实业务到工作簿排版',()=>{
  it('uses confirmed statuses and allocation, with original timestamps and medical payer identity preserved',()=>{
    const historic=item({reimbursement:'未核对'}), later=item({date:'2026-09-01'})
    expect(historic.values.status).toBe('已报销')
    expect(historic.values.issue).toBe('')
    expect(later.values.issue).toContain('报销状态待确认')
    expect(item({date:'2026-09-01',reimbursement:'未报销'}).values.status).toBe('未报销')
    const medical = item({buyer:'测试患者',docType:'医疗票据',number:'A-01',payer:''})
    expect(medical.values).toMatchObject({payer:'赵东',project:'赵东个人费用'})
    expect(medical.values.note).toContain('测试患者')
    expect(medical.values.issue).not.toContain('号码格式')
    expect(item({allocation:'多工地分配',projectAllocations:[{project:'测试 A',total:90}]}).values.issue).toContain('37.02 元待分配')
    expect(item({payer:'已付'},[]).values.issue).toMatch(/PDF 原件.*付款账户/)
  })
  it('separates ready rows and review rows without counting supporting records or imported summary rows',async()=>{
    const records = [{...invoice,id:'cash',recordType:'现金无凭证',cashWithoutEvidence:true,sourceSheet:'送礼金额'},
      {...invoice,id:'pending',direction:'inflow'}, {...invoice,id:'sum',recordType:'合计',total:10000}]
    const items=await prepareBatch('payment',records,async()=>undefined)
    expect(items).toHaveLength(2)
    const books=planBooks(preset('batch'),items,'示例（需要调整）.xlsx')
    expect(books.map(b=>b.name)).toEqual(['示例（可直接上传）.xlsx','示例（需要调整）.xlsx'])
    expect(books[0]!.sheets[0]!.rows[0]!.values.note).toContain('工地：测试工地')
    expect(books[1]!.sheets[0]).toMatchObject({name:'收款待核',sumFields:[]})
  })
  it('uses original source month/day and keeps long identifiers, blank values and multi-line paid totals',()=>{
    const payment=batchItem('payment',{...invoice, sourceFile:'批次/五月/付款凭证/5.2/付款清单.xlsx',evidenceConfirmed:true,
      lines:[{purpose:'油漆',quantity:2,lineAmount:20},{purpose:'工具',quantity:1,lineAmount:107.02}]},[png])
    const t=preset('batch')
    expect(attachmentPath(t,payment,png,0)).toMatch(/^五月\/付款凭证\/5\.2\//)
    const rows=planBooks(t,[payment],'付款')[0]!.sheets[0]!.rows
    expect(rows.map(r=>[r.values.lineAmount,r.values.total])).toEqual([[20,'127.02'],[107.02,'']])
    const unknown=item({date:'',seller:'',total:''})
    expect(attachmentPath(t,unknown,pdf,0)).toContain('日期待确认-收款方待确认-金额待确认')
  })
  it('creates company handovers, detail groups with a single subtotal per category, and independent sign-off rows',async()=>{
    const t=preset('finance')
    const books=planBooks(t,[
      item({category:'办公用品',total:10.01}),item({category:'住宿',total:22}),
      item({category:'办公用品',total:0.02}),item({buyer:'广州力沣建筑劳务有限公司',taxKind:'专用发票'}),
    ],'交接')
    expect(books.map(b=>b.name)).toEqual(['瑞航-交接.xlsx','力沣-交接.xlsx'])
    const {sheets}=books[0]!
    expect(sheets[0]!.rows.map(r=>[r.values.total,r.values.count])).toEqual([[10.03,2],[22,1]])
    expect(sheets[1]!.rows.map(r=>[r.values.seq,r.values.subtotal])).toEqual([[1,10.03],[2,''],[3,22]])
    expect(books[1]!.sheets.map(s=>s.name)).toEqual(['交接单','专票'])
    const sample=new ExcelJS.Workbook()
    const encoded=await workbookBytes(t,books[0]!)
    await sample.xlsx.load(encoded.buffer)
    const hand=sample.worksheets[0]!
    expect(hand.getCell('A6').text).toContain('制表人')
    expect(hand.getCell('A7').text).toContain('签收人')
  })
})

describe('真实 XLSX 回读和归档路径',()=>{
  it('applies edited layout, text, colors and column order to OOXML exactly as the preview sheet model specifies',async()=>{
    const t=preset('batch')
    Object.assign(t.page.invoice,{font:'宋体',size:13,titleFont:'黑体',titleSize:19,titleBold:false,headerHeight:41,baseHeight:52,maxHeight:61,freezeCols:1})
    Object.assign(t.colors,{border:'#123456',header:'#EEEEEE',extra:'#E0F0FF',problem:'#FFEE11',link:'#654321'})
    t.borderStyle='dashed'
    const c=t.columns.invoice
    t.columns.invoice=[c[4]!,c[0]!,c[5]!,c[11]!,c[13]!,{...c[6]!,visible:false}]
    t.columns.invoice[0]={...c[4]!,label:'完整号码',wch:33}
    const row=item({issue:'缺说明。'.repeat(100),total:1234.5})
    const book=planBooks(t,[row],'自定义')[0]!, s=book.sheets[0]!
    const bytes=await workbookBytes(t,book), wb=new ExcelJS.Workbook()
    await wb.xlsx.load(bytes.buffer)
    const ws=wb.worksheets[0]!
    expect(ws.columnCount).toBe(5)
    expect(ws.getColumn(1).width).toBe(33)
    expect(columnPixels(33)).toBe(236)
    expect(ws.getCell('B1').master.address).toBe('A1')
    expect(ws.getCell('C1').master.address).toBe('A1')
    expect(ws.getCell('D1').isMerged).toBe(false)
    expect(ws.getCell('A1').font).toMatchObject({name:'黑体',size:19})
    expect(ws.getCell('A1').font.bold).toBeFalsy()
    expect(ws.getRow(2).height).toBe(41)
    expect(ws.getRow(3).height).toBe(rowHeight(s.columns,s.rows[0]!.values,s.page))
    expect(ws.getRow(3).height).toBe(61)
    expect(ws.views[0]).toMatchObject({state:'frozen',xSplit:1,ySplit:2,topLeftCell:'B3'})
    expect(ws.getRow(2).values).toEqual([, '完整号码','发票日期','金额','需要调整的问题','附件'])
    expect(ws.getCell('A3')).toMatchObject({value:invoice.number,numFmt:'@'})
    expect(ws.getCell('A3').font).toMatchObject({name:'宋体',size:13})
    expect(ws.getCell('B3').value).toEqual(new Date('2025-06-08T00:00:00Z'))
    expect(ws.getCell('C3')).toMatchObject({value:1234.5,numFmt:'#,##0.00'})
    expect(displayValue(s.rows[0]!.values.total,s.columns[2]!)).toBe('1,234.50')
    expect(ws.getCell('A2').fill).toMatchObject({fgColor:{argb:'FFEEEEEE'}})
    expect(ws.getCell('D2').fill).toMatchObject({fgColor:{argb:'FFE0F0FF'}})
    expect(ws.getCell('D3').fill).toMatchObject({fgColor:{argb:'FFFFEE11'}})
    expect(ws.getCell('D3').border.bottom).toMatchObject({style:'dashed',color:{argb:'FF123456'}})
    expect(ws.getCell('E3').font).toMatchObject({color:{argb:'FF654321'},underline:true})
    expect(ws.getCell('C4').value).toMatchObject({formula:'SUM(C3:C3)',result:1234.5})
  })
  it('deduplicates bytes at one destination, separates homonyms and links to the name actually written',async()=>{
    const t=preset('batch')
    const first=item(), same=item({issue:'待补'}), different=item({number:'00000000000012345555'},[new File(['other bytes'],'原件.pdf')])
    const files=new Map<string,Blob>()
    const result=await exportBatch(t,[first,same,different],'批次',async(parts,filename,blob)=>{
      const path=[...parts,filename.replace('原件','文件')].join('/').replace('2025-06-08','落盘 2025-06-08')
      files.set(path,blob)
      return path.replaceAll('/','\\')
    })
    expect(result.attachments).toHaveLength(2)
    expect(result.attachments[1]).toContain('-00000000000012345555.pdf')
    expect(result.workbooks).toHaveLength(2)
    const workbook=new ExcelJS.Workbook()
    await workbook.xlsx.load(await files.get(result.workbooks[0]!)!.arrayBuffer())
    const actual=workbook.worksheets[0]!.getCell('N3').hyperlink
    expect(actual).toBe(result.attachments[0])
    expect(actual).toContain('发票/广东瑞航建设工程有限公司/落盘 ')
    expect(await files.get(actual)!.text()).toBe('synthetic PDF fixture')
    expect(await files.get(result.attachments[1]!)!.text()).toBe('other bytes')
  })
  it('loads primary attachments before supplements and handles invalid driver paths without emitting workbooks',async()=>{
    const read=vi.fn(async()=>({name:'扫描图.png',blob:png,supplements:[{blob:pdf,name:pdf.name}]}))
    const [loaded]=await prepareBatch('invoice',[{fields:invoice}],read)
    expect(read).toHaveBeenCalledWith(invoice.number)
    expect(loaded!.files.map(f=>f.name)).toEqual(['原件.pdf','扫描图.png'])
    const write=vi.fn(async()=>'../越界.pdf')
    await expect(exportBatch(preset('batch'),[loaded!],'批次',write)).rejects.toThrow(/相对路径/)
    expect(write).toHaveBeenCalledTimes(1)
  })
})
