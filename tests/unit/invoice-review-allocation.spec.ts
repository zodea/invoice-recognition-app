import { describe, expect, it } from 'vitest'
import { withProjectAllocation, projectAllocationState, projectExpenseRows } from '../../src/lib/invoice-allocation.ts'
import { historyStatus, markReimbursedBatch } from '../../src/lib/invoice-ledger-state.ts'
import { invoiceProblems } from '../../src/lib/invoice-review.ts'
import type { InvoiceFact, Ledger } from '../../src/lib/invoice-domain.ts'

const invoice:InvoiceFact = { number:'00000000000000012345', date:'2024-02-29', type:'普通发票',
  seller:'示例销方',buyer:'示例购方',amount:'103.00',tax:'7.21',total:'110.21' }

describe('票面复核与历史核对',()=>{
  it('checks calendar dates, repeated buyer/seller text and cents against the original fields',()=>{
    expect(invoiceProblems(invoice)).toEqual([])
    expect(invoiceProblems({...invoice,date:'2023-02-29',seller:invoice.buyer!,total:'111.21'})).toEqual(
      expect.arrayContaining(['开票日期无效','买卖方疑似混合，请对照原件','金额加税额与价税合计不一致']))
    expect(invoiceProblems({...invoice,tax:'错位OCR'})).toContain('金额或税额无效')
  })
  it('flags a conflict on a short conventional invoice code and preserves the historical entry',()=>{
    const old={...invoice,number:'12345678',code:'000000123456'}
    const ledger:Ledger = {'12345678':old}
    expect(historyStatus(ledger,{...old,code:'999999123456'})).toMatchObject({needsReview:true,entry:null})
    expect(historyStatus(ledger,{...old,code:'999999123456'}).usedBefore).toBe(false)
    expect(historyStatus(ledger,old).needsReview).toBeFalsy()
    expect(()=>markReimbursedBatch(ledger,['12345678'],'2023-02-29')).toThrow()
    expect(ledger['12345678']?.reimbursement).toBeUndefined()
  })
})

describe('多工地分配',()=>{
  it('tracks the unallocated balance and rejects duplicate projects without mutating the invoice',()=>{
    const rows=[{project:'示例工地 A',total:'33.33'},{project:'示例工地 B',total:'76.88',remark:'人工确认'}]
    const saved=withProjectAllocation(invoice,{mode:'multi',rows})
    expect(projectAllocationState(saved)).toMatchObject({complete:true,remaining:0,allocated:11021})
    expect(projectExpenseRows(saved).map(item=>item.total)).toEqual([33.33,76.88])
    expect(invoice.projectAllocations).toBeUndefined()
    const partial=withProjectAllocation(invoice,{mode:'multi',rows:[rows[0]!]})
    expect(projectAllocationState(partial)).toMatchObject({complete:false,remaining:7688})
    expect(projectExpenseRows(partial).at(-1)).toMatchObject({project:'待分配',total:76.88})
    const repeated=projectAllocationState(invoice,[rows[0]!,rows[0]!])
    expect(repeated.errors.join(' ')).toContain('重复')
    expect(projectExpenseRows({...saved,total:1})).toMatchObject([{project:'待分配',total:1}])
  })
})
