import { beforeEach, describe, it, vi } from 'vitest'

// 直接复用合成业务样本及断言，使这些规则同时进入 Vitest 的源码覆盖率。
// Node 子进程、原生模块拦截与真实文件选择器继续由独立自测或 E2E 验证。
const cases = import.meta.glob<unknown>(['../../scripts/selftest.mjs','../../scripts/{assignment-import,bookkeeping,deletion,directory-workbook,expense-options,expense-review,export-document-folders,intake,invoice-allocation,invoice-amount-filter,invoice-buyer-check,invoice-company,invoice-excel-source,invoice-type-tags,ledger,list-batch,local-data,payment-attachments,payment-evidence-export,payment-evidence-import,payment-evidence,payment-excel-dates,payment-group,payment-import-workflow,payment-list-export,payment-multitransaction,payment-reconciliation,payment-transactions,preview-cache,preview-navigation,preview-pan,recognition-regions,reimbursement,shared-utils,supplement-workflow,supplier,trash-purge}-selftest.mjs'])
describe('既有合成账套业务规则',()=>{
  beforeEach(async()=>{
    vi.resetModules()
    const {installAppStorage}=await import('../../src/lib/app-storage.ts')
    const values=new Map<string,string>()
    installAppStorage({getItem:key=>values.get(key) ?? null,setItem:(key,value)=>{values.set(key,value)},removeItem:key=>{values.delete(key)}})
  })
  for(const [file,run] of Object.entries(cases)) it(file.split('/').at(-1)!,async()=>{await run()},30_000)
})
