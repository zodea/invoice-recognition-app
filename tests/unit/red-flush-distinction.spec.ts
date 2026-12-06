// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { computed, onMounted, ref, watch } from 'vue'
import * as XLSX from 'xlsx/xlsx.mjs'
import type { Ledger } from '../../src/lib/invoice-domain.ts'
import { computeEffectiveLedgerTotals, extractRedFlushRefs, findRedBlueCounterparts, invoiceRedCategory,
  isExcludedFromEffectiveTotals, matchesRedFilter } from '../../src/lib/invoice-red-flush.ts'
import { buildHistoryReportBytes, importInputInvoiceRows, importInputInvoiceWorkbookBytes, redInvoiceStatus } from '../../src/lib/invoice-ledger.ts'
import { parseInvoice } from '../../src/lib/invoice-parse.ts'
import { invoiceProblems } from '../../src/lib/invoice-review.ts'
import { invoiceStatusTags } from '../../src/lib/invoice-status-display.ts'
import { expenseSummary } from '../../src/lib/expense-summary.ts'
import { collectExpenseSummarySources } from '../../src/lib/ledger-metrics.ts'
import { installAppStorage } from '../../src/lib/app-storage.ts'
import { invoiceStore } from '../../src/invoiceStore.ts'
import InvoiceLedgerViewer from '../../src/components/InvoiceLedgerViewer.vue'
import InvoiceLedgerFilters from '../../src/components/InvoiceLedgerFilters.vue'
import InvoiceLedgerDetail from '../../src/components/InvoiceLedgerDetail.vue'
import InvoiceLedgerTotals from '../../src/components/InvoiceLedgerTotals.vue'
import ExpenseSummaryDetails from '../../src/components/ExpenseSummaryDetails.vue'
import ExpenseDirectoryView from '../../src/views/ExpenseDirectoryView.vue'
import InvoiceReviewEditor from '../../src/components/InvoiceReviewEditor.vue'
import { useBuyerCheck } from '../../src/composables/useBuyerCheck.ts'
import { useConfirmation } from '../../src/composables/useConfirmation.ts'
import { useDebouncedFilter } from '../../src/composables/useDebouncedFilter.ts'

vi.mock('../../src/components/ui/modal', () => {
  const content = { template: '<div><slot /></div>' }
  return { UiModal: { Root: content, Content: content, Title: content } }
})
vi.mock('../../src/lib/ledger-attachments.ts', () => ({
  listLedgerAttachmentMetadata: async () => [], getLedgerAttachment: async () => null,
}))
enableAutoUnmount(afterEach)
afterEach(() => {
  invoiceStore.ledger = {}
  installAppStorage()
  vi.unstubAllGlobals()
})

const original = '00000000000000000001'
const credit = '00000000000000000002'
const confirm = 'HZ-00000001'
const remark = `被红冲蓝字数电发票号码：${original} 红字发票信息确认单编号：${confirm}`
const full = { number: original, invoiceStatus: '已红冲-全额', total: 113, amount: 100, tax: 13 }
const red = { number: credit, remark, total: -113, amount: -100, tax: -13 }
const ledger: Ledger = {
  full, red,
  partial: { number: '12345678', total: 200, invoiceStatus: '部分冲红' },
  partialRed: { total: -50, redOffsetTargetNumber: '12345678' },
  crossPeriod: { total: -10, redOffsetTargetNumber: '87654321' },
  void: { invoiceStatus: '已作废', total: 1000, validTax: 30 },
  locked: { invoiceStatus: '正常', redLockFlag: '锁定', total: 60 },
  normal: { total: 0.12, validTax: 0 },
}

describe('红冲分类、配对与金额口径', () => {
  it.each(['是','正数','蓝字'])('正数标记 %s 允许负折扣，整票负数仍识别为红票', redBlue => {
    expect(redInvoiceStatus({ redBlue, total: 100, amount: -10, tax: -1 })).toBe('')
    expect(invoiceRedCategory({ redBlue, total: -100 })).toBe('red_credit')
  })
  it.each([
    [{ redBlue:'否' }, '红字冲红'], [{ invoiceStatus:'全额冲红' }, '已红冲-全额'],
    [{ invoiceStatus:'已红冲-部分' }, '已红冲-部分'], [{ redLockFlag:'已锁定' }, '红字锁定'],
    [{ invoiceStatus:'作废', redBlue:'红字' }, '已作废'], [{ invoiceStatus:'失控' }, '异常'],
  ] as const)('状态标签 %j', (entry, label) => {
    expect(invoiceStatusTags(entry, true).map(tag => tag.label)).toEqual([label])
  })
  it('从全角备注提取引用并按台账键或票号双向定位', () => {
    expect(extractRedFlushRefs('对应正数发票代码 123456789012 号码：００１２３４５６ 信息表编号：ＨＺ－１２３４５６')).toEqual({
      redOffsetTargetNumber:'00123456', redConfirmNo:'HZ-123456',
    })
    expect(findRedBlueCounterparts(red, ledger).blueTarget?.key).toBe('full')
    expect(findRedBlueCounterparts(full, ledger).redOffsets.map(e => e.key)).toEqual(['red'])
    expect(findRedBlueCounterparts(red, { [original]: { total:113 } }).blueTarget?.key).toBe(original)
    expect(invoiceRedCategory({ redLockFlag:'未锁定' })).toBe('normal')
  })
  it('全额红蓝票均剔除，保留锁定票、部分红冲和跨期红票；筛选不影响配对', () => {
    expect(computeEffectiveLedgerTotals(Object.values(ledger), ledger)).toMatchObject({
      excludedCount:3, hasDifference:true,
      effective:{ total:200.12, totalCount:5, validTax:0, validTaxCount:1 },
      gross:{ total:1200.12, totalCount:8, validTax:30, validTaxCount:2 },
    })
    expect(computeEffectiveLedgerTotals([red], ledger)).toMatchObject({
      effective:{ total:0, totalCount:0 }, gross:{ total:-113 }, excludedCount:1,
    })
    expect(computeEffectiveLedgerTotals([full, red], ledger)).toMatchObject({ excludedCount:2, hasDifference:false })
    expect(isExcludedFromEffectiveTotals({ ...red,total:-112.99 }, ledger).reason).toBe('与已全额红冲蓝票配对抵消')
    for (const total of [-112.98, '', undefined]) expect(isExcludedFromEffectiveTotals({ ...red,total }, ledger).excluded).toBe(false)
    expect(isExcludedFromEffectiveTotals(red, {}).excluded).toBe(false)
    expect(isExcludedFromEffectiveTotals(red, { [original]:{ total:113 } }).excluded).toBe(false)
    expect(matchesRedFilter('red_credit', 'red')).toBe(true)
    expect(matchesRedFilter('flushed_partial', 'red')).toBe(true)
    expect(matchesRedFilter('abnormal', 'red')).toBe(false)
  })
  it('费用来源与可选净额口径一致，默认汇总保留账面金额', () => {
    const entries = Object.values(ledger)
    const sources = collectExpenseSummarySources(ledger, [], [])
    expect(sources.map(s => s.key)).toEqual(['partial','partialRed','crossPeriod','locked','normal'])
    expect(expenseSummary(sources.map(s => s.entry))[0]?.total).toBe(200.12)
    expect(expenseSummary(entries, false, { effectiveLedger:ledger })[0]?.total).toBe(200.12)
    expect(expenseSummary(entries)[0]?.total).toBe(1200.12)
  })
})

describe('税局工作簿及报表', () => {
  const columns = ['数电发票号码','开票日期','金额','税额','价税合计','是否正数发票','发票状态','发票来源','红字锁定标志','备注','项目名称']
  const details = [columns,
    [original,'2026-06-01',-20,-2.6,-22.6,'是','','','','','折扣'],
    [original,'2026-06-01',120,15.6,135.6,'是','正常','电子税局','未锁定','蓝票备注','材料'],
    [credit,'2026-06-01',-100,-13,-113,'否','正常','电子税局','未锁定',remark,'材料'],
  ]
  it.each([false, true])('工作簿往返，含基础表 %s', withBase => {
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(details), '信息汇总表')
    if (withBase) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([columns,
      [original,'2026-06-01',101,13,114,'是','已红冲-部分','基础表来源'],
    ]), '发票基础信息')
    const result = importInputInvoiceWorkbookBytes({}, XLSX.write(wb, { type:'array', bookType:'xlsx' }))
    const blue = result.ledger[original]!
    expect(result.imported).toBe(2)
    expect(blue).toMatchObject({ total:withBase ? 114 : 113, redBlue:'是', remark:'蓝票备注',
      invoiceSource:withBase ? '基础表来源' : '电子税局', redLockFlag:'未锁定' })
    if (withBase) {
      const reimported = importInputInvoiceRows(result.ledger, [columns, details[1]!], {sourceName:'信息汇总表'})
      expect(reimported.ledger[original]).toMatchObject({ total:114, amount:101, invoiceStatus:'已红冲-部分' })
    }
    expect(blue.details?.map(line => line.total)).toEqual([-22.6,135.6])
    expect(invoiceRedCategory(blue)).toBe(withBase ? 'flushed_partial' : 'normal')
    const refreshed = importInputInvoiceRows(result.ledger, [['发票号码','开票日期'],[credit,'2026-06-01']]).ledger
    expect(refreshed[credit]).toMatchObject({ redOffsetTargetNumber:original, redConfirmNo:confirm, remark })
    const report = XLSX.read(buildHistoryReportBytes(refreshed), { type:'array' })
    const rows = XLSX.utils.sheet_to_json<string[]>(report.Sheets['历史发票台账']!, { header:1 })
    expect(rows[0]?.slice(-5)).toEqual(['红冲类别','对应蓝字票号','红字确认单号','红字锁定标志','发票来源'])
    expect(rows.find(row => row[0] === credit)?.slice(-5)).toEqual(['红字冲红',original,confirm,'未锁定','电子税局'])
  })
  it('直接按行导入时末行折扣不会覆盖票面', () => {
    const result = importInputInvoiceRows({}, [columns, details[2]!, details[1]!])
    expect(result.ledger[original]).toMatchObject({ total:113, amount:100, tax:13, redBlue:'是' })
  })
})

describe('PDF / OCR 红字票面', () => {
  it.each(['-¥', '￥-', '-'])('解析合计和小写中的负号 %s', sign => {
    const fields = parseInvoice(`电子发票（普通发票）\n发票号码：12345678\n合计 ${sign}19823.01 ${sign}2576.99\n价税合计（小写） ${sign}22400.00\n备注：${remark}`)
    expect(fields).toMatchObject({ number:'12345678', redBlue:'红字', total:'-22400.00', amount:'-19823.01', tax:'-2576.99',
      redOffsetTargetNumber:original, redConfirmNo:confirm })
    expect(invoiceProblems({ ...fields, date:'2026-06-01', buyer:'甲公司', seller:'乙公司' })).toEqual([])
  })
  it('按标题和分列字段识别红票', () => {
    expect(parseInvoice('负数发票\n金额：-￥100.00\n税额：¥-13.00\n价税合计：-113.00'))
      .toMatchObject({ redBlue:'红字', amount:'-100.00', tax:'-13.00', total:'-113.00' })
    expect(parseInvoice('红字发票\n价税合计（小写）0.00').redBlue).toBe('红字')
  })
})

describe('台账筛选、配对导航与人工复核', () => {
  const slot = { template:'<div><slot /></div>' }
  it('五档筛选显示正确金额与行状态，并能打开筛选外的原票再返回', async () => {
    invoiceStore.ledger = ledger
    for (const [name, value] of Object.entries({ ref, computed, watch, onMounted, useBuyerCheck, useConfirmation, useDebouncedFilter })) {
      vi.stubGlobal(name, value)
    }
    const view = mount(InvoiceLedgerViewer, { global:{
      components:{ InvoiceLedgerFilters, InvoiceLedgerDetail, InvoiceLedgerTotals },
      stubs:{ ConfirmAction:true, InvoiceLedgerRecycleBin:true, InvoiceLedgerBatchDialog:true, LedgerPrintPreview:true,
        InvoiceTypeTags:true, MiddleEllipsis:true, InvoiceBuyerCheck:true, UiTag:slot, UiPopover:slot, UiTooltip:slot,
        InvoiceReviewEditor:true, InvoiceProjectAllocationDialog:true, UiTabs:true, UiDocumentViewport:true,
        DocumentImage:true, ImportFileDialog:true, SearchSelect:true, SearchTags:true },
    } })
    const select = view.findAll('label').find(label => label.text().startsWith('红字状态'))!.get('select')
    expect(select.findAll('option').map(o => o.element.value)).toEqual(['all','normal','red_credit','flushed','abnormal'])
    const keys = () => view.findAll<HTMLInputElement>('tbody input[type=checkbox]').map(box => box.element.value)
    expect(keys()).toHaveLength(8)
    expect(view.findAll('tr.muted-invoice')).toHaveLength(3)
    expect(view.text()).toContain('账面原始合计')
    for (const [filter, expected] of [
      ['normal', ['normal']], ['flushed', ['full','partial']], ['abnormal',['void','locked']],
      ['red_credit',['red','partialRed','crossPeriod']],
    ] as const) {
      await select.setValue(filter)
      expect(keys()).toEqual(expected)
    }
    const total = view.getComponent(InvoiceLedgerTotals)
    expect(total.props('totals')).toMatchObject({ effective:{total:-60},gross:{total:-173},excludedCount:1 })
    await view.get('tbody .detail-link').trigger('click')
    const detail = () => view.getComponent(InvoiceLedgerDetail)
    expect(detail().text()).toContain('对应蓝字原票')
    expect(detail().text()).toContain(confirm)
    await detail().findAll('button').find(button => button.text() === original)!.trigger('click')
    expect(detail().props('entry').key).toBe('full')
    expect(detail().text()).toContain('关联红字冲红票')
    await detail().findAll('button').find(button => button.text() === credit)!.trigger('click')
    expect(detail().props('entry').key).toBe('red')
  })

  it('费用汇总和明细共用已剔除的来源，并显示实际排除张数', async () => {
    invoiceStore.ledger = ledger
    const view = mount(ExpenseDirectoryView, { global:{ components:{ExpenseSummaryDetails}, stubs:{
      UiTabs:{ template:"<div><slot :item=\"{ value:'summary' }\" /></div>" },
      ConfirmAction:true, DirectoryRecordsDialog:true, InvoiceProjectAllocationDialog:true,
      DirectoryTransfer:true, ExpenseAssignmentImport:true, MiddleEllipsis:true, UiTag:true,
      ExpenseArchiveCard:true, ExpenseAliasCard:true,
    } } })
    expect(view.text()).toContain('已剔除红冲及作废异常发票 3 张')
    expect(view.get('tbody').text()).toContain('200.12')
    await view.get('tbody button').trigger('click')
    expect(view.get('[aria-label="费用汇总明细"]').text()).toContain('共 5 笔')
    expect(view.get('dl').text()).toContain('200.12')
  })

  it('通过编辑器保存五项红冲字段并重新计算分类', async () => {
    const entry = { ...red, key:credit, type:'普通发票', buyer:'甲方', seller:'乙方', date:'2026-01-01' }
    installAppStorage(localStorage)
    invoiceStore.ledger = { [credit]:entry }
    const view = mount(InvoiceReviewEditor, { props:{entry}, global:{ stubs:{
      SearchSelect:true, SupplierMatch:true, InvoiceMoneyField:true, ExpenseAllocationSelect:true, UiDisclosure:true,
    } } })
    for (const [label, value] of [
      ['发票状态','已作废'], ['红蓝字标识','红字'], ['红字锁定标志','锁定'],
      ['对应蓝字票号','87654321'], ['红字确认单号','HZ-2222222'],
    ] as const) {
      await view.findAll('label').find(el => el.text().startsWith(label))!.get('select,input').setValue(value)
    }
    await view.get('input[type=checkbox]').setValue(true)
    await view.get('button.ui-btn-primary').trigger('click')
    expect(view.emitted('close')).toHaveLength(1)
    const saved = invoiceStore.ledger[credit]!
    expect(saved).toMatchObject({ invoiceStatus:'已作废', redBlue:'红字', redLockFlag:'锁定',
      redOffsetTargetNumber:'87654321', redConfirmNo:'HZ-2222222' })
    expect(isExcludedFromEffectiveTotals(saved, invoiceStore.ledger).reason).toBe('作废/异常发票')
    expect(JSON.parse(localStorage.getItem('invoiceLedger.v1')!)[credit]).toEqual(saved)
    localStorage.removeItem('invoiceLedger.v1')
  })
})
