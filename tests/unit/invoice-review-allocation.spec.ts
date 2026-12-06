// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount, enableAutoUnmount } from '@vue/test-utils'
import { computed, onMounted, ref, watch } from 'vue'
import InvoiceLedgerViewer from '../../src/components/InvoiceLedgerViewer.vue'
import InvoiceLedgerFilters from '../../src/components/InvoiceLedgerFilters.vue'
import InvoiceReconciliation from '../../src/components/InvoiceReconciliation.vue'
import { useConfirmation } from '../../src/composables/useConfirmation.ts'
import { useBuyerCheck } from '../../src/composables/useBuyerCheck.ts'
import { useDebouncedFilter } from '../../src/composables/useDebouncedFilter.ts'
import { directory } from '../../src/lib/expense-directory.ts'
import { invoiceStore } from '../../src/invoiceStore.ts'
import { withProjectAllocation, projectAllocationState, projectExpenseRows } from '../../src/lib/invoice-allocation.ts'
import { historyStatus, markReimbursedBatch } from '../../src/lib/invoice-ledger-state.ts'
import { invoiceProblems } from '../../src/lib/invoice-review.ts'
import type { InvoiceFact, Ledger } from '../../src/lib/invoice-domain.ts'

const invoice:InvoiceFact = { number:'00000000000000012345', date:'2024-02-29', type:'普通发票',
  seller:'示例销方',buyer:'示例购方',amount:'103.00',tax:'7.21',total:'110.21' }

vi.mock('../../src/components/ui/modal', () => {
  const content = { template: '<div><slot /></div>' }
  return { UiModal: { Root: content, Content: content, Title: content, Close: content } }
})
vi.mock('../../src/lib/ledger-attachments.ts', () => ({listLedgerAttachmentMetadata: async () => []}))
enableAutoUnmount(afterEach)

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

describe('多工地台账与报销核对', () => {
  const multi = { ...invoice, project: '', allocation: '多工地分配', assignmentNote: '跨区施工',
    projectAllocations: [{ project: '西区旧名', total: 10 }, { project: '东区别称', total: 100.21, remark: '二期材料' }] }
  const single = { ...invoice, number: '00000000000000012346', project: '北区', allocation: '指定工地' }

  afterEach(() => {
    invoiceStore.ledger = {}
    directory.projects = []
    directory.aliases = []
    vi.unstubAllGlobals()
  })

  it('台账可按各行的标准名、原名、备注及分配方式组合搜索，并按显示工地双向排序', async () => {
    invoiceStore.ledger = { multi, single }
    directory.projects = ['西区新址', '东区新址']
    directory.aliases = [{ kind: 'projects', name: '西区旧名', target: '西区新址' },
      { kind: 'projects', name: '东区别称', target: '东区新址' }]
    for (const [name, value] of Object.entries({ computed, ref, watch, onMounted, useConfirmation, useDebouncedFilter, useBuyerCheck })) {
      vi.stubGlobal(name, value)
    }
    const view = mount(InvoiceLedgerViewer, { global: {
      components: { InvoiceLedgerFilters },
      stubs: { ConfirmAction: true, InvoiceLedgerTotals: true, InvoiceLedgerRecycleBin: true, InvoiceLedgerBatchDialog: true,
        InvoiceLedgerDetail: true, LedgerPrintPreview: true, UiTag: true, UiPopover: true, InvoiceBuyerCheck: true,
        InvoiceStatusTags: true, InvoiceTypeTags: true, MiddleEllipsis: true },
    } })
    const keys = () => view.findAll<HTMLInputElement>('tbody input[type=checkbox]').map(input => input.element.value)
    const query = view.get('[aria-label="搜索台账"]')
    await query.setValue('多工地分配 西区新址 东区新址 东区别称 二期材料')
    await query.trigger('change')
    expect(keys()).toEqual(['multi'])
    await query.setValue('')
    const sort = view.findAll('th button').find(button => button.text().includes('使用工地'))!
    await sort.trigger('click')
    expect(keys()).toEqual(['multi', 'single'])
    await sort.trigger('click')
    expect(keys()).toEqual(['single', 'multi'])
  })

  it('核对页可搜索工地、分配方式和归属备注，多工地只读，单工地可编辑', async () => {
    invoiceStore.ledger = { multi, single, pending: { ...multi, number: '00000000000000012347', projectAllocations: [] } }
    const view = mount(InvoiceReconciliation, { props: { open: true }, global: {
      stubs: { SearchSelect: true, SearchTags: true, InvoiceReimbursementBatch: true },
    } })
    const query = view.get('input[placeholder]')
    for (const term of ['东区别称', '跨区施工', '多工地分配']) {
      await query.setValue(term)
      expect(view.text()).toContain('西区旧名 / 东区别称')
      expect(view.text()).not.toContain(single.number)
      expect(view.find('search-select-stub[label="工地"]').exists()).toBe(false)
    }
    expect(view.text()).toContain('多工地分配（待配置）')
    await query.setValue('北区')
    expect(view.text()).toContain(single.number)
    expect(view.get('search-select-stub[label="工地"]').attributes('model-value')).toBe('北区')
  })
})
