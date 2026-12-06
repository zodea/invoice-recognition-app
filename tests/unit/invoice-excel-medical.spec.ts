import { expect, it, vi } from 'vitest'
import * as XLSX from 'xlsx'
import { buildInvoiceWorkbookBytes } from '../../src/lib/invoice-excel.ts'
import { importInputInvoiceWorkbookBytes } from '../../src/lib/invoice-ledger.ts'
import { recoverMedicalReceiptNumber, shouldRetryMedicalNumber } from '../../src/lib/invoice-medical-ocr.ts'
import { recentInvoiceProjects } from '../../src/lib/invoice-workspace-fields.ts'
import { workspaceInvoiceStatus } from '../../src/lib/invoice-workspace-status.ts'
import { parseInvoice } from '../../src/lib/invoice-parse.ts'
import type { InvoiceDocument } from '../../src/lib/invoice-domain.ts'

const invoice:InvoiceDocument = { id:'01',name:'发票.pdf',status:'done',fields:{number:'00000000000000000123',date:'2024-06-01',seller:'供货方',buyer:'采购方',amount:'100.01',tax:'6.00',total:'106.01'} }

it('实际回读开票明细的字符串票号及销售方汇总，对负数冲销取净额', () => {
  const reversal = {...invoice, id:'02',name:'冲销.pdf',fields:{...invoice.fields, number:'00000000000000000456',amount:-2.01,tax:-0.12,total:-2.13}}
  const raw = buildInvoiceWorkbookBytes([invoice,reversal])
  const book = XLSX.read(raw, {type:'array'})
  expect(book.SheetNames).toEqual(['开票明细','汇总账单'])
  expect(book.Sheets['开票明细']!['B2']).toMatchObject({t:'s',v:'00000000000000000123'})
  const summary = XLSX.utils.sheet_to_json<unknown[]>(book.Sheets['汇总账单']!,{header:1})
  expect(summary.slice(1)).toEqual([['供货方',2,98,5.88,103.88],['合计',2,98,5.88,103.88]])
})

it('真实 XLSX 重复导入仅更新已有票，基础信息优先读取', () => {
  const book = XLSX.utils.book_new()
  const header = ['数电发票号码','开票日期','销售方名称','购买方名称','金额','税额','价税合计','勾选状态']
  const values = [invoice.fields.number,'2024-06-01','供货方','采购方',100.01,6,106.01,'已勾选']
  XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([header,values]),'发票基础信息')
  XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([header,['20249999999999123456',...values.slice(1)]]),'其他表')
  const bytes: ArrayBuffer = XLSX.write(book,{bookType:'xlsx',type:'array'})
  const options = {sourceName:'进项.xlsx',importedAt:'2024-06-10'}
  const first = importInputInvoiceWorkbookBytes({},bytes,options)
  expect(first).toMatchObject({imported:1,added:1,updated:0})
  expect(first.ledger[invoice.fields.number!]).toMatchObject({seller:'供货方',buyer:'采购方',total:106.01,verified:true})
  expect(importInputInvoiceWorkbookBytes(first.ledger,bytes,options)).toMatchObject({added:0,updated:1})
})

it('医疗票号局部识别保留前导零，失败后换区域，歧义时留给复核', async () => {
  expect(shouldRetryMedicalNumber({docType:'医疗票据'},'票据.pdf')).toBe(true)
  expect(shouldRetryMedicalNumber({docType:'医疗票据',number:'0012345678'},'票据.pdf')).toBe(false)
  const region = vi.fn(async (_page:{dataUrl:string}, crop:{y:number}, hits:(values:string[])=>void) => {
    if (crop.y !== 0) throw new Error('上一个区域无法识别')
    hits(['票号区域'])
    return ['票据号码：','００１２３４５６７８']
  })
  const page = {dataUrl:'blob:fixture'}
  const result = await recoverMedicalReceiptNumber<typeof page,string>(page,region)
  expect(result).toMatchObject({number:'0012345678',regions:['票号区域']})
  expect(region).toHaveBeenCalledTimes(2)
  expect(await recoverMedicalReceiptNumber(page,async()=>['票据号码：12345678','票据号码：87654321'])).toBeNull()
  expect(await recoverMedicalReceiptNumber({dataUrl:''},async()=>['票据号码：12345678'])).toBeNull()
})

it('最近工地仅选档案内90日记录，重复票冲突优先显示', () => {
  const recent = recentInvoiceProjects([{project:'甲',date:'2024-06-15'},{project:'乙',date:'2024-04-10'},
    {project:'丙',date:'2024-01-01'},{project:'已停用',date:'2024-06-01'}],['甲','乙','丙'],new Date('2024-06-30'))
  expect(recent).toEqual(['甲','乙'])
  const decision = {state:'ready',label:'可入账',reason:''}
  expect(workspaceInvoiceStatus({...invoice,duplicateReason:'内容相同'},decision,2)).toMatchObject({tone:'danger',group:'issue'})
  expect(workspaceInvoiceStatus(invoice,decision,2)).toMatchObject({tone:'brand',label:'含附件（2）'})
  expect(workspaceInvoiceStatus(invoice,{state:'review',label:'同号信息冲突',reason:'金额不一致'})).toMatchObject({tone:'danger',reason:'金额不一致'})
  expect(workspaceInvoiceStatus({...invoice,history:{entry:{reimbursement:'已报销'}}},decision)).toMatchObject({tone:'ok',label:'已报销'})
})
it('数电票合计栏金额先于标签时，只采用与价税合计相符的一对金额', () => {
  const raw = '电子发票（增值税专用发票）\n¥ 36106.21 ¥ 4693.79\n合 计\n价税合计（大写）肆万零捌佰圆整（小写）¥ 40800.00'
  expect(parseInvoice(raw)).toMatchObject({amount:36106.21,tax:4693.79,total:40800})
  expect(parseInvoice(raw.replace('4693.79','4693.69'))).toMatchObject({amount:'',tax:'',total:40800})
  expect(parseInvoice(raw.replace('36106.21','-36106.21').replace('4693.79','-4693.79').replace('40800.00','-40800.00')))
    .toMatchObject({amount:'-36106.21',tax:'-4693.79',total:'-40800.00',redBlue:'红字'})
})
