import { expect, it } from 'vitest'
import type { CheckedRow, InvoiceDocument } from '../../src/lib/invoice-domain.ts'
import { matchInvoiceFiles, sameInvoiceNumber } from '../../src/lib/invoiceFileMatcher.ts'

const original: InvoiceDocument = { id:'invoice-a', status:'done', name:'原件.pdf', sourcePath:'批次/原件.pdf',
  sha256Short:'abc', fields:{number:'24110000000000123456',date:'2024-05-20',buyer:'建筑公司',seller:'材料公司',amount:100,tax:6,total:106} }
const row:CheckedRow = {id:'one',rowIndex:1,headerIndex:0,sheet:'发票清单',sourcePath:'批次/清单.xlsx',number:original.fields.number!,
  numberUnsafe:false,date:'2024-05-20',seller:'材料公司',buyer:'建筑公司',total:106,paymentSplits:[]}

it('票号精确匹配保留来源行，不含税差异和购买方冲突分别提示',() => {
  const result = matchInvoiceFiles([{...row,total:100}],[original])
  expect(result.byRow.get(row.id)).toMatchObject({invoice:{id:original.id},rule:'L1',supplements:[]})
  expect(result.byInvoice.get(original.id)).toMatchObject({tone:'warn',netDifference:true})
  expect(matchInvoiceFiles([{...row,total:100,buyer:'其他购方'}],[original]).byInvoice.get(original.id))
    .toMatchObject({tone:'warn',netDifference:false,reason:expect.stringContaining('其他购方')})
})
it('唯一日期金额销方匹配才能替代不安全票号，拒绝多个候选和重复认领', () => {
  const unsafe = {...row,numberUnsafe:true,total:'106.99'}
  expect(matchInvoiceFiles([unsafe],[original]).byRow.get(row.id)?.rule).toBe('L2')
  expect(matchInvoiceFiles([{...unsafe,total:'107.01'}],[original]).byRow.has(row.id)).toBe(false)
  const other = {...original,id:'invoice-b',sha256Short:'xyz',sourcePath:'批次/第二张.pdf'}
  expect(matchInvoiceFiles([unsafe],[original,other]).byRow.size).toBe(0)
  const withHistory = {...unsafe,prior:{hash:'xyz',path:'./第二张.pdf',rule:'L2'}}
  expect(matchInvoiceFiles([withHistory],[original,other]).byRow.get(row.id)?.invoice.id).toBe(other.id)
  const reused = matchInvoiceFiles([row,{...row,id:'two'}],[original])
  expect(reused.byRow.size).toBe(0)
  expect(reused.byInvoice.get(original.id)?.label).toBe('多行待核对')
  expect(matchInvoiceFiles([],[original]).byInvoice.get(original.id)?.tone).toBe('danger')
})
it('只给医疗短票号补前导零并排除未识别与重复原件', () => {
  const medical = {...original,fields:{number:'012345678',type:'医疗门诊收费票据'}}
  const short = {...row, number:'12345678'}
  expect(sameInvoiceNumber(short,medical)).toBe(true)
  expect(sameInvoiceNumber(short,{...medical,fields:{number:'012345678'}})).toBe(false)
  expect(sameInvoiceNumber({...short,numberUnsafe:true},medical)).toBe(false)
  expect(matchInvoiceFiles([row],[{...original,status:'running'},{...original,duplicateReason:'内容重复'}]).byRow.size).toBe(0)
})
