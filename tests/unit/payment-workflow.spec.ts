import { beforeEach, expect, it, vi } from 'vitest'
import * as XLSX from 'xlsx/xlsx.mjs'
import { usePaymentBatch } from '../../src/composables/usePaymentBatch.ts'
import { recognizePaymentEvidenceFile } from '../../src/lib/payment-evidence-import.ts'
import type { PaymentRow } from '../../src/lib/payment-types.ts'

vi.mock('../../src/lib/payment-evidence-import.ts',()=>({recognizePaymentEvidenceFile:vi.fn()}))
const day='2026-11-10', seller='测试收款方', total=7.75
const fields={date:day,seller,total,kind:'payment',paymentStatus:'success',direction:'expense',transactionId:'unit-001'}
function sheet(source='合成付款.xlsx'){
  const wb=XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet([['付款日期','收款方','付款名称','实付金额','使用工地','报销状态'],[day,seller,'测试人',total,'样例工地','未报销']]),'清单')
  return new File([XLSX.write(wb,{type:'array',bookType:'xlsx'})],source)
}
beforeEach(()=>{ vi.mocked(recognizePaymentEvidenceFile).mockReset() })

it('清单与同内容副本只建立一个有效证据，自动匹配后提交并可重置批次',async()=>{
  const emit=vi.fn(), batch=usePaymentBatch({existingRows:[],period:'11月',saving:false},emit)
  const proof = new File(['same'],'2026-11-10-测试收款方-7.75元.png')
  vi.mocked(recognizePaymentEvidenceFile).mockResolvedValue({file:proof,fields,warnings:[],transactions:[], pages:[{page:1,text:'合成付款',fields,transactions:[]}]})
  await batch.prepare([sheet(),proof,new File(['same'],'同内容.png')])
  expect(batch.evidence.value).toHaveLength(1)
  expect(batch.evidence.value[0]?.paths).toContain('同内容.png')
  expect(batch.reviewed.value[0]?.record.reimbursementPeriod).toBe('11月')
  expect(batch.queue.value.map(job=>job.state)).toContain('重复副本')
  expect(batch.selectedFor(batch.records.value[0]!.id)[0]?.kind).toBe('付款凭证')
  batch.commit('沿用清单')
  expect(emit).toHaveBeenCalledWith('commit',[expect.objectContaining({existing:false,record:expect.objectContaining({reimbursement:'未报销'}),attachments:[expect.objectContaining({kind:'付款凭证'})]})])
  batch.reset()
  expect(batch.records.value).toEqual([])
  expect(batch.evidence.value).toEqual([])
  expect(batch.loaded.value).toBe(false)
})

it('已有证据属于其他付款时拒绝抢占，失败的 OCR 原件仍可供人工核对',async()=>{
  const emit=vi.fn(), proof=new File(['old-proof'],'旧凭证.png')
  const digest=await crypto.subtle.digest('SHA-256',await proof.arrayBuffer())
  const hash=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('')
  const old: PaymentRow={id:'previous',seller:'其他供应商',date:day,total:1,evidenceOriginalHash:hash}
  vi.mocked(recognizePaymentEvidenceFile).mockRejectedValue(Error('合成识别失败'))
  const batch=usePaymentBatch({existingRows:[old],period:'',saving:false},emit)
  await batch.prepare([sheet(),proof])
  expect(batch.recognitionIssues.value).toContain('旧凭证.png：识别失败，可查看原件：合成识别失败')
  const row=batch.records.value[0]!
  batch.selections.value[row.id]=[{index:0,kind:'付款凭证',omit:[]}]
  batch.commit('未报销')
  expect(emit).toHaveBeenCalledWith('error',expect.stringContaining('已分配到其他付款'))
  expect(emit.mock.calls.some(([cmd])=>cmd==='commit')).toBe(false)
})
