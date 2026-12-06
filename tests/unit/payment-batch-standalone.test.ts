import { describe, expect, it, vi } from 'vitest'
import { usePaymentBatch, type BatchEvidence } from '../../src/composables/usePaymentBatch.ts'
import { classifyImportRow } from '../../src/lib/bookkeeping.ts'
import type { PaymentRow } from '../../src/lib/payment-types.ts'

const row: PaymentRow = { id:'sheet:1', date:'2026-11-10', seller:'测试供方', total:100 }
function evidence(hash: string, fields: BatchEvidence['fields'] = {}): BatchEvidence {
  return { hash, fields, file:new File([hash], hash + '.pdf'), paths:[], warnings:[] }
}

describe('付款凭证直传', () => {
  it('仅上传回单也进入核对，分批 OCR 和人工修改共存，提交携带原件', () => {
    const emit = vi.fn()
    const batch = usePaymentBatch({existingRows:[],period:'11月',saving:false}, emit)
    const first = evidence('a')
    batch.evidence.value = [first]
    const draft = batch.reviewed.value[0]!
    expect(draft).toMatchObject({existing:false,canImport:false,status:'凭证直传',record:{
      id:'evidence:a',paymentMethod:'银行转账',reimbursement:'未报销',evidenceConfirmed:false,purpose:'a',
    }})
    expect(draft.issues).toHaveLength(2)
    expect(classifyImportRow(draft, batch.selectedFor(draft.record.id), [first])).toBe('pending')
    draft.sourceRecord!.seller = '人工收款方'
    draft.sourceRecord!.project = '测试工地'
    batch.evidence.value = [{...first,fields:{date:'2026-11-10',seller:'识别收款方',total:40,kind:'payment'}}]
    const reviewed = batch.reviewed.value[0]!
    expect(reviewed.canImport).toBe(true)
    expect(classifyImportRow(reviewed, batch.selectedFor(draft.record.id), batch.evidence.value)).toBe('ready')
    batch.commit('沿用清单')
    expect(emit).toHaveBeenCalledWith('commit',[expect.objectContaining({
      existing:false,record:expect.objectContaining({seller:'人工收款方',project:'测试工地',total:40,reimbursement:'未报销',reimbursementPeriod:'11月'}),
      attachments:[expect.objectContaining({kind:'付款凭证',candidate:expect.objectContaining({file:first.file})})],
    })])
  })
  it('文件名可补全缺失字段，手动取消选择后仍保留可编辑草稿', () => {
    const batch = usePaymentBatch({existingRows:[],period:'',saving:false}, vi.fn())
    const receipt = evidence('b', {total:''})
    receipt.filenameDraft = {date:row.date,seller:row.seller,total:'100.00'}
    batch.evidence.value = [receipt]
    const item = batch.reviewed.value[0]!
    expect(item.record).toMatchObject({date:row.date,seller:row.seller,total:'100.00'})
    expect(batch.selectedFor(item.record.id)).toEqual([{index:0,kind:'付款凭证',omit:[]}])
    batch.selections.value[item.record.id] = []
    batch.evidence.value = [{...receipt,fields:{paymentStatus:'success'}}]
    expect(batch.selectedFor(item.record.id)).toEqual([])
    expect(batch.reviewed.value[0]?.candidates[0]?.file.file).toBe(receipt.file)
    batch.reset()
    expect(batch.reviewed.value).toEqual([])
  })
  it('同批 Excel、已有记录的差额候选和已保存的附件均不再产生第二笔付款', () => {
    const old = {...row,id:'old',date:'2026-11-08',evidenceOriginalHash:'saved'}
    const batch = usePaymentBatch({existingRows:[old],period:'',saving:false},vi.fn())
    batch.records.value = [row]
    batch.evidence.value = [
      evidence('sheet',{...row,kind:'payment',paymentStatus:'success'}),
      evidence('near',{...old,total:99,kind:'payment'}),
      evidence('saved'), evidence('unmatched',{kind:'order'}),
    ]
    expect(batch.reviewed.value.map(i => i.record.id)).toEqual([row.id,old.id,'evidence:unmatched'])
    expect(batch.selectedFor('evidence:unmatched')[0]?.kind).toBe('订单详情')
  })
  it('按哈希重试补存原件，沿用原来的附件性质和页内选择，不重复建单', () => {
    const pending = {hash:'pending',kind:'其他附件',omit:[1]}
    const prior = {...row, evidenceSelection:[pending], pendingCopies:[pending]}
    const emit = vi.fn()
    const batch = usePaymentBatch({existingRows:[prior],period:'',saving:false},emit)
    batch.evidence.value = [evidence(pending.hash)]
    expect(batch.reviewed.value.map(r => r.record.id)).toEqual([prior.id])
    batch.commit('未报销')
    expect(emit).toHaveBeenCalledWith('commit',[expect.objectContaining({existing:true,
      attachments:[expect.objectContaining({kind:'其他附件',omit:[1]})]})])
  })
})
