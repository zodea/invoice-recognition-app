import { PDFDocument } from 'pdf-lib'
import { describe, expect, it, vi } from 'vitest'
import { buildPrintLayout } from '../../src/lib/invoice-layout.ts'
import { A4, planSlots } from '../../src/lib/print-layout.ts'
import type { InvoiceDocument, Ledger } from '../../src/lib/invoice-domain.ts'
import { deductionStatus, historyStatus, ledgerKey, ledgerStats, markPrintedInvoices, markVerified, parseVerifiedNumbers,
  redInvoiceStatus, setInvoiceExpenseTag, shouldDefaultExcludeByHistory, updateCurrentReimbursements } from '../../src/lib/invoice-ledger-state.ts'

const day = '2024-03-31'
const number = '24310000000000123456'
const invoice: InvoiceDocument = { id:'a', name:'发票.pdf', status:'done', fields:{ number, date:day, amount:100, tax:6, total:106, seller:'销方', buyer:'购方' } }

describe('A4 拼版与原件 PDF', () => {
  it.each([1, 2, 4])('每页 %i 张，纸张点坐标与网页百分比对应', perPage => {
    const slots = planSlots(perPage, {margin:22,gap:8})
    expect(slots).toHaveLength(perPage)
    for (const slot of slots) {
      expect(slot.xPct * A4.w / 100).toBeCloseTo(slot.xPt)
      expect(slot.yPct * A4.h / 100).toBeCloseTo(A4.h - slot.yPt - slot.hPt)
      expect(slot.wPct * A4.w / 100).toBeCloseTo(slot.wPt)
      expect(slot.hPct * A4.h / 100).toBeCloseTo(slot.hPt)
    }
  })
  it('将带裁切框的三页 PDF、旋转和 PNG 拼成两页，可重新打开，坏附件按名列出', async () => {
    const doc = await PDFDocument.create()
    for (let i = 0; i < 3; i++) {
      const page = doc.addPage([420, 310])
      page.setCropBox(10, 20, 340, 250)
      page.drawText(String(i+1))
    }
    const pdf = new Blob([Uint8Array.from(await doc.save())], {type:'application/pdf'})
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aF3sAAAAASUVORK5CYII=', 'base64')
    const onLayout = vi.fn()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const bytes = await buildPrintLayout([
      {name:'三页票.pdf',blob:pdf,rotation:-90}, {name:'扫描件.png',blob:new Blob([png],{type:'image/png'}),rotation:180},
      {name:'损坏.pdf',blob:new Blob(['wrong'],{type:'application/pdf'})},
    ], {perPage:2,onLayout})
    expect(onLayout).toHaveBeenCalledWith({pages:2,skipped:['损坏.pdf']})
    expect(warn).toHaveBeenCalledTimes(1)
    const output = await PDFDocument.load(bytes)
    expect(output.getPageCount()).toBe(2)
    for (const page of output.getPages()) expect(page.getSize()).toEqual({width:A4.w,height:A4.h})
  })
  it('保留合法 PDF 的空白页，后续发票仍能排版并导出', async () => {
    const doc = await PDFDocument.create()
    doc.addPage([320, 210])
    doc.addPage([320, 210]).drawText('invoice')
    const pdf = new Blob([Uint8Array.from(await doc.save())],{type:'application/pdf'})
    const onLayout = vi.fn()
    const output = await buildPrintLayout([{name:'含空白页.pdf',blob:pdf}],{perPage:1,onLayout})
    expect(onLayout).toHaveBeenCalledWith({pages:2,skipped:[]})
    expect((await PDFDocument.load(output)).getPageCount()).toBe(2)
  })
  it('空批次仍生成可读占位文件，界面显示零张', async () => {
    const onLayout = vi.fn()
    const bytes = await buildPrintLayout([], {onLayout})
    expect(onLayout).toHaveBeenCalledWith({pages:0,skipped:[]})
    expect((await PDFDocument.load(bytes)).getPageCount()).toBe(1)
  })
})

describe('台账生命周期', () => {
  it('打印重试去重，保留人工复核结果，后续认证生成可追踪的占位记录', () => {
    const ledger:Ledger = {[number]:{number, reviewedAt:day, seller:'已校对', amount:100, total:106, date:day}}
    const batch = { name:'三月核对', date:day }
    const printed = markPrintedInvoices(ledger, [invoice], batch)
    const repeated = markPrintedInvoices(printed.ledger, [invoice], batch)
    expect(repeated.ledger[number]).toMatchObject({seller:'已校对', batches:[{...batch,type:'打印'}]})
    expect(ledger[number]?.printed).toBeUndefined()
    expect(shouldDefaultExcludeByHistory(repeated.ledger,invoice)).toBe(true)
    const second = '24310000000000654321'
    const numbers = parseVerifiedNumbers([['发票号码',number],['合计',number],['税务来源 '+second]])
    expect(numbers).toEqual([number,second])
    const verified = markVerified(repeated.ledger,numbers,'2024-04-10')
    expect(verified).toMatchObject({matched:1,unmatched:1})
    expect(ledgerStats(verified.ledger)).toEqual({total:2,used:2,printed:2,verified:2,repeated:0})
    expect(historyStatus(verified.ledger,invoice)).toMatchObject({usedBefore:true,verified:true})
    expect(deductionStatus({verified:true,officialSelection:'否'})).toBe('未勾选')
    expect(deductionStatus({selectionTime:'--'})).toBe('未知')
    expect(redInvoiceStatus({tax:-6})).toBe('红字发票')
    expect(redInvoiceStatus({invoiceStatus:'部分冲红',total:106})).toBe('部分冲红')
  })
  it('批量报销区分重复、已报销、短票号、未完成项，撤销保留人工标签', () => {
    const tagged = setInvoiceExpenseTag({},invoice,'人工分类')!
    const dup = { ...invoice, fields:{ ...invoice.fields, number:'24310000000000999999' } }
    const short = { ...invoice, fields:{ ...invoice.fields, number:'12345678' } }
    const result = updateCurrentReimbursements(tagged,[invoice,dup,dup,short,{...invoice,status:'pending'}],'mark',day)
    expect(result).toMatchObject({changed:1,skipped:4,unchanged:0})
    expect(result.ledger[number]).toMatchObject({reimbursement:'已报销',reimbursementDate:day,expenseTag:'人工分类'})
    expect(updateCurrentReimbursements(result.ledger,[invoice],'mark',day)).toMatchObject({unchanged:1})
    const cancelled = updateCurrentReimbursements(result.ledger,[invoice],'cancel')
    expect(cancelled.ledger[number]).toMatchObject({reimbursement:'未核对',reimbursementDate:'',expenseTag:'人工分类'})
    expect(ledgerKey({seller:'A B',date:day,total:106.001})).toBe('fp|'+day+'|106|AB')
  })
})
