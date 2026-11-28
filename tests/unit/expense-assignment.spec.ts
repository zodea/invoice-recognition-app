import { expect, it, vi } from 'vitest'
import * as XLSX from 'xlsx/xlsx.mjs'
import { buildAssignmentTemplate, parseAssignmentWorkbook } from '../../src/lib/expense-assignment-import'
import { applyAssignmentReview, persistAssignmentImport, reviewAssignmentImport } from '../../src/lib/expense-assignment-review'
import { expenseSummary } from '../../src/lib/expense-summary'
import type { Ledger } from '../../src/lib/invoice-domain'
import type { PaymentRow } from '../../src/lib/payment-types'

const dir={projects:['工地甲','工地乙'],buyers:['测试公司'],allocations:['多工地分配']}
const number='26111111111111111111'
const day='2026-11-20'
function fixture() {
  const book=XLSX.read(buildAssignmentTemplate(dir),{type:'array'})
  book.Sheets['发票归属']=XLSX.utils.aoa_to_sheet([
    ['发票号码','发票日期','价税合计','购买方','销售方','费用归属','使用工地'],[number,day,30,'测试公司','材料公司','多工地分配',''],
  ])
  book.Sheets['付款归属']=XLSX.utils.aoa_to_sheet([['匹配标识','付款日期','实付金额','收款名称','付款名称','费用归属','使用工地'],['rec',day,8,'收款甲','经办甲','指定工地','工地甲']])
  book.Sheets['多工地分配']=XLSX.utils.aoa_to_sheet([['单据类型','匹配标识','工地','分配金额','分配备注'],['发票',number,'工地甲',10,''],['发票',number,'工地乙',20,'']])
  const ledger:Ledger={[number]:{number,date:day,total:30,buyer:'测试公司',seller:'材料公司'}}
  const payments:PaymentRow[]=[{id:'p',seller:'收款甲',date:day,total:8,payer:'经办甲',evidenceHash:'original'}]
  return { source:parseAssignmentWorkbook(XLSX.write(book,{type:'array',bookType:'xlsx'})),ledger,payments }
}

it('专用模板匹配既有台账并拆分两处工程金额，保留付款凭证',()=>{
  const {source,ledger,payments}=fixture()
  const review=reviewAssignmentImport(source,ledger,payments,dir)
  expect(review.map(i=>i.canApply)).toEqual([true,true])
  const next=applyAssignmentReview(review,review.map(i=>i.id),ledger,payments,dir)
  expect(next).toMatchObject({invoicesUpdated:1,paymentsUpdated:1})
  expect(next.payments[0]).toMatchObject({project:'工地甲',evidenceHash:'original'})
  expect(expenseSummary(Object.values(next.ledger)).map(r=>[r.project,r.total])).toEqual([['工地甲',10],['工地乙',20]])
  expect(ledger[number]?.projectAllocations).toBeUndefined()
  expect(payments[0]?.project).toBeUndefined()
  const backup=vi.fn(), writeLedger=vi.fn()
  expect(()=>persistAssignmentImport(next,{previousLedger:ledger,previousPayments:payments,writeBackup:backup,writeLedger,
    writePayments:()=>{throw Error('空间已满')}})).toThrow('空间已满')
  expect(backup).toHaveBeenCalledWith(expect.objectContaining({ledger,payments}))
  expect(writeLedger.mock.lastCall?.[0]).toBe(ledger)
})

it('预览后金额变化、工地移除或同付款多候选，必须重新复核',()=>{
  const {source,ledger,payments}=fixture(),review=reviewAssignmentImport(source,ledger,payments,dir)
  const ids=review.map(i=>i.id)
  expect(()=>applyAssignmentReview(review,ids,{[number]:{...ledger[number],total:31}},payments,dir)).toThrow('有变化')
  expect(()=>applyAssignmentReview(review,ids,ledger,payments,{...dir,projects:[]})).toThrow('档案有变化')
  const conflict=reviewAssignmentImport(source,ledger,[...payments,{...payments[0]!,id:'p2'}],dir)
  expect(conflict.find(i=>i.kind==='payment')).toMatchObject({canApply:false,status:'需核对'})
})
