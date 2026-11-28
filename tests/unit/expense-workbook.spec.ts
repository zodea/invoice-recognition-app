import { expect, it } from 'vitest'
import * as XLSX from 'xlsx/xlsx.mjs'
import { importExpenseWorkbook } from '../../src/lib/expense-import'
import { parseAssignmentWorkbook } from '../../src/lib/expense-assignment-import'
import { allocationIssue, allocationKind } from '../../src/lib/payment-allocation'
import { paymentDate } from '../../src/lib/payment-date'
import type { Ledger } from '../../src/lib/invoice-domain'

const number='26440000000000000010'
const date='2026-10-31'
function workbook(rows:(string|number)[][],name='发票清单'){
  const book=XLSX.utils.book_new(),sheet=XLSX.utils.aoa_to_sheet(rows)
  XLSX.utils.book_append_sheet(book,sheet,name)
  return XLSX.write(book,{type:'array',bookType:'xlsx'}) as ArrayBuffer
}
const header=['发票号码','开票日期','金额','销售方','使用工地','付款人']
const row=[number,date,13.3,'合成商户','示例项目','甲']

it('报销清单按文本票号、金额和期间核对；冲突、已有其他期间及未入账票据均保留',()=>{
  const original:Ledger={[number]:{number,date,total:13.3}}
  const input=workbook([header,row,row])
  const first=importExpenseWorkbook(original,input,{sourceName:'批次.xlsx',period:'四季度'})
  expect(first).toMatchObject({updated:1,skipped:0,conflicts:0,unmatched:0})
  expect(first.ledger[number]).toMatchObject({total:13.3,project:'示例项目',payer:'甲',reimbursementPeriod:'四季度',reimbursement:'已报销'})
  expect(original[number]?.reimbursement).toBeUndefined()
  expect(importExpenseWorkbook(first.ledger,input,{period:'三季度'}).conflicts).toBe(1)
  expect(importExpenseWorkbook({},input).unmatched).toBe(1)
  for(const field of [1,2,4,5]){
    const changed=[...row]; changed[field]=field===1 ? '2026-10-30' : field===2 ? 7.77 : '冲突'
    const result=importExpenseWorkbook(original,workbook([header,row,changed]))
    expect(result.conflicts).toBe(1)
    expect(result.ledger[number]?.reimbursement).toBeUndefined()
  }
  expect(importExpenseWorkbook(original,workbook([header,[Number(number),date,13.3]])).skipped).toBe(1)
  expect(importExpenseWorkbook({[number]:{number,total:13.3}},input).conflicts).toBe(1)
  expect(importExpenseWorkbook(original,workbook([header,[number,date,'']])).conflicts).toBe(1)
  expect(()=>importExpenseWorkbook(original,workbook([header,row],'发票归属'))).toThrow('批量导入归属')
})

it('原始清单回读来源行号并标记 Excel 长数值精度，八位旧票可按销方匹配',()=>{
  const input=workbook([['报销资料'],header,row,[12345678,date,7,'旧票商户','示例项目','甲'],[Number(number),date,13,'','示例项目','']])
  const {invoices}=parseAssignmentWorkbook(input,'源工作簿.xlsx')
  expect(invoices[0]).toMatchObject({number,date,sourceFile:'源工作簿.xlsx',sourceSheet:'发票清单',sourceRow:'3',numberUnsafe:false})
  expect(invoices[1]).toMatchObject({legacy:true,numberUnsafe:false,number:'12345678'})
  expect(invoices[2]?.numberUnsafe).toBe(true)
  expect(()=>parseAssignmentWorkbook(workbook([['非发票字段'],['A']]))).toThrow('未找到')
})

it('跨 Excel 日期系统核对闰日，提示未分配和缺工地，并保留指定归属',()=>{
  expect(paymentDate(46083)).toBe('2026-03-02')
  expect(paymentDate(44621,true)).toBe('2026-03-02')
  expect(paymentDate(new Date(2026,2,2))).toBe('2026-03-02')
  for(const value of [0,60,-2,Number.NaN,'2026-02-30',new Date(Number.NaN)]) expect(paymentDate(value)).toBe('')
  expect(allocationKind({service:'柴油'})).toBe('加油')
  expect(allocationKind({payer:'个人'})).toBe('个人报账')
  expect(allocationKind({project:'工地甲'})).toBe('指定工地')
  expect(allocationKind({allocation:'垫付',payer:'个人'})).toBe('垫付')
  expect(allocationIssue({allocation:'指定工地'})).toBe('请选择工地')
  expect(allocationIssue({})).toContain('请确认费用归属')
  expect(allocationIssue({allocation:'加油'})).toBe('')
})
