import { expect, it } from 'vitest'
import * as XLSX from 'xlsx/xlsx.mjs'
import { parsePaymentWorkbook } from '../../src/lib/payment-records.ts'
import { paymentEvidenceCandidates, reviewPaymentImport } from '../../src/lib/payment-reconciliation.ts'
import { reconcileEvidenceTransactions } from '../../src/lib/payment-transactions.ts'
import { parsePaymentEvidence } from '../../src/lib/payment-evidence.ts'
import { planPaymentAttachments } from '../../src/lib/payment-batch-matching.ts'
import { exportPaymentList } from '../../src/lib/payment-list-export.ts'
import type { PaymentCandidate, PaymentRow } from '../../src/lib/payment-types.ts'

const merchant = '测试材料公司'
function ledger() {
  const book = XLSX.utils.book_new()
  const sheet = XLSX.utils.aoa_to_sheet([['付款日期','收款方','实付合计','材料名称','明细金额'],['2026-11-20',merchant,30,'沙',10],['','','','石',20]])
  sheet['!merges'] = [{s:{r:1,c:2},e:{r:2,c:2}}]
  XLSX.utils.book_append_sheet(book,sheet,'付款清单')
  return parsePaymentWorkbook(XLSX.write(book,{type:'array',bookType:'xlsx'}),'测试批次.xlsx')
}

it('实付跨两行先人工核对，确认后仅计一次，既有台账保留签收及原件', () => {
  const [record] = ledger()
  expect(record).toMatchObject({total:30, lineTotal:30, firstRow:2,lastRow:3,recordType:'报销批次'})
  if (!record) throw Error('缺少测试合并行')
  expect(record.lines.map(line=>line.lineAmount)).toEqual([10,20])
  expect(reviewPaymentImport([record],[])[0]).toMatchObject({canImport:false})
  expect(reviewPaymentImport([record],[],[],'2026-11',{confirmed:[record.id]})[0]).toMatchObject({canImport:true})
  const existing = [{ ...record, evidenceHash:'existing', reimbursement:'已报销' }]
  expect(reviewPaymentImport([record],existing)[0]).toMatchObject({canImport:false})
  expect(existing[0]).toMatchObject({evidenceHash:'existing', reimbursement:'已报销'})
})

it('逐笔对账按交易号去重，同号矛盾和失败付款不入账', () => {
  const a = parsePaymentEvidence('付款详情\n支付成功\n付款金额：30.00\n收款方：测试材料公司\n2026年11月20日\n交易单号：TEST0001')
  expect(a).toMatchObject({kind:'payment',total:30,transactionId:'TEST0001',date:'2026-11-20'})
  expect(reconcileEvidenceTransactions([a,{...a}],30)).toMatchObject({total:30,matches:true,duplicates:[a]})
  expect(reconcileEvidenceTransactions([a,{...a,total:31}],30)).toMatchObject({unresolved:[a,{...a,total:31}],matches:false})
  expect(reconcileEvidenceTransactions([{...a,paymentStatus:'failed'}],30).total).toBe(0)
  const row:PaymentRow={id:'r1',seller:merchant,date:'2026-11-20',total:30}
  const candidate:PaymentCandidate={file:new File(['proof'],'测试凭证.png'),fields:a}
  expect(paymentEvidenceCandidates(row,[candidate])[0]?.file).toBe(candidate)
  expect(planPaymentAttachments([row],[candidate]).get('r1')?.choices[0]).toMatchObject({index:0, kind:'付款凭证'})
  expect(planPaymentAttachments([row,{...row,id:'r2'}],[candidate]).get('r1')?.choices).toEqual([])
})

it('将写入器实际生成的附件路径回写到工作簿，导出后能按合同回读', async () => {
  const [row]=ledger()
  if(!row)throw Error('缺少测试合并行')
  const proof=new File(['proof'],'合成凭证.png')
  let saved:Blob|undefined
  const {filename,fileCount} = await exportPaymentList([row],async()=>[{name:proof.name,kind:'付款凭证',blob:proof}],async(parts,name,blob)=>{
    if(!parts.length){saved=blob;return '付款清单(2).xlsx'}
    return [...parts,'重名(2)-'+name].join('/')
  })
  expect(filename).toBe('付款清单(2).xlsx');expect(fileCount).toBe(1)
  if(!saved)throw Error('缺少导出清单')
  const wb=XLSX.read(await saved.arrayBuffer(),{type:'array'})
  const sheet=wb.Sheets['付款清单']!
  const cells=Object.keys(sheet).filter(k=>!k.startsWith('!')).map(k=>sheet[k] as XLSX.CellObject)
  expect(cells.some(c=>c.l && decodeURIComponent(c.l.Target).includes('重名(2)-'))).toBe(true)
  expect(sheet['!merges']?.length).toBeGreaterThan(0)
})
