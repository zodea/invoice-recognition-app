import { afterEach, beforeEach, expect, it } from 'vitest'
import { installAppStorage } from '../../src/lib/app-storage'
import { aggregateSupplierDelivery, collectFromInvoices, coreCompanyName, emptyPurchase, emptyPayment, emptySupplier,
  loadSuppliers, matchSupplier, matchSupplierExact, normalizeCompanyName, saveSuppliers, sellerTaxNoFromRawText, supplierStore } from '../../src/lib/supplier-directory'
import { addArchiveAlias, deleteArchive, directory, isAllocationRuleActive, purgeDeletedArchives, removeArchiveAlias,
  resolveArchiveName, restoreArchive, saveDirectory, suggestAllocation } from '../../src/lib/expense-directory'
import { expenseOptions, splitTags } from '../../src/lib/expense-options'

const originalDirectory = JSON.stringify(directory), originalSuppliers=JSON.stringify(supplierStore.list)
let stored:Map<string,string>
beforeEach(()=>{
  stored=new Map()
  installAppStorage({getItem:k=>stored.get(k) ?? null,setItem:(k,v)=>{stored.set(k,v)},removeItem:k=>{stored.delete(k)}})
})
afterEach(()=>{
  installAppStorage(undefined)
  Object.assign(directory,JSON.parse(originalDirectory))
  supplierStore.list=JSON.parse(originalSuppliers)
})
it('销售方归一化、别名与模糊候选，归集发票税号，按工地汇总真实明细',()=>{
  const a={...emptySupplier(),name:'广州市测试材料商行',aliases:['测试甲']}
  const b={...emptySupplier(),name:'广州乙有限公司'}
  const list=[a,b]
  expect(normalizeCompanyName(' 广 州（1）')).toBe('广州')
  expect(coreCompanyName('广州乙有限公司')).toBe('广州乙')
  expect(matchSupplier(list,'测试材料')?.via).toBe('fuzzy')
  expect(matchSupplier(list,'测试甲')?.via).toBe('alias')
  expect(matchSupplierExact(list,'广州乙有限公司')?.via).toBe('name')
  expect(matchSupplierExact(list,'乙')).toBeNull()
  const raw='纳税人识别号：123456789012345\n纳税人识别号：987654321012345'
  expect(sellerTaxNoFromRawText(raw)).toBe('987654321012345')
  expect(collectFromInvoices(list,[{fields:{seller:'测试甲'},rawText:raw},{fields:{seller:'新供方'},rawText:''}])).toEqual({added:1,updated:1})
  expect(emptyPurchase().quantity).toBe('');expect(emptyPayment().amount).toBe('')
  saveSuppliers(list)
  expect(loadSuppliers().map(s=>s.name)).toHaveLength(3)
  const item={id:'i',name:'砂石',specification:'',unit:'袋',quantity:2,unitPrice:'9.15',total:18.3}
  const result=aggregateSupplierDelivery(a,[{company:'测试甲',partitionId:'p',docs:[{date:'2026-11-28',items:[item]}]},
    {company:'未知',docs:[{items:[item]}]},{company:'测试甲',docs:[{dateText:'旧记录',items:[item]}]}],[{id:'p',name:'工地甲'}])
  expect(result.totalAmount).toBe(36.6)
  expect(result.sites.map(r=>r.name).sort()).toEqual(['(未分区)','工地甲'])
  expect(result.items).toHaveLength(2)
})

it('归属规则随档案删除、恢复；标准名与别名冲突需复核，永久删除只移除回收记录',()=>{
  const rule={seller:'测试商行',buyer:'采购公司',project:'测试工地'}
  saveDirectory({...directory,buyers:[rule.buyer],projects:[rule.project],rules:[rule],aliases:[],deletedArchives:[]})
  const alias={kind:'projects' as const,name:'工地一',target:rule.project}
  addArchiveAlias(alias)
  expect(resolveArchiveName('projects','工 地一')).toBe(rule.project)
  expect(()=>addArchiveAlias({...alias,name:rule.project})).toThrow('重复')
  expect(suggestAllocation(rule.seller,rule.buyer)).toEqual(rule)
  deleteArchive('projects',rule.project)
  expect(isAllocationRuleActive(rule)).toBe(false)
  expect(suggestAllocation(rule.seller)).toBeNull()
  restoreArchive('projects',rule.project)
  expect(isAllocationRuleActive(rule)).toBe(true)
  removeArchiveAlias(directory.aliases[0]!)
  expect(directory.deletedArchives[0]).toMatchObject({kind:'aliases',value:alias.name})
  restoreArchive('aliases',alias.name)
  expect(resolveArchiveName('projects',alias.name)).toBe(rule.project)
  deleteArchive('buyers',rule.buyer)
  expect(purgeDeletedArchives([{kind:'projects',value:rule.buyer}])).toBe(0)
  expect(purgeDeletedArchives([{kind:'buyers',value:rule.buyer}])).toBe(1)
  expect(expenseOptions(directory,[{payer:'经办甲',tags:'税费、材料'}]).payer).toContain('经办甲')
  expect(splitTags('甲、乙，甲')).toEqual(['甲','乙'])
})

it('存储失败保留旧供应商，损坏旧数据不会被读操作覆写',()=>{
  const old=emptySupplier();old.name='保留记录';saveSuppliers([old])
  const raw=stored.get('supplierDb.v1')
  installAppStorage({getItem:()=>'{',setItem:()=>{throw Error('模拟磁盘已满')},removeItem:()=>{}})
  expect(loadSuppliers()).toEqual([])
  expect(()=>saveSuppliers([])).toThrow('模拟磁盘已满')
  expect(supplierStore.list[0]?.id).toBe(old.id)
  expect(stored.get('supplierDb.v1')).toBe(raw)
})
