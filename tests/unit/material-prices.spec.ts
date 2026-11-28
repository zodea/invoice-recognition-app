import { afterEach, expect, it } from 'vitest'
import { installAppStorage } from '../../src/lib/app-storage'
import { aggregateItems, buildPriceCompare, loadManualGroups, mergeGroups, normalizeMaterial, saveManualGroups, splitGroup, toPrice } from '../../src/lib/material-prices'

afterEach(()=>installAppStorage())
it('按工地比较各家最近报价，并保留历史价格范围及原材料名',()=>{
  const key=normalizeMaterial('钢板 ９厘'), alias=normalizeMaterial('9mm钢板')
  const data=[
    {supplier:'甲',site:'南',name:'钢板 ９厘',normKey:key,unit:'件',price:20,date:'2026-06-11'},
    {supplier:'甲',site:'南',name:'钢板 ９厘',normKey:key,unit:'件',price:18,date:'2026-06-01'},
    {supplier:'乙',site:'南',name:'9mm钢板',normKey:alias,unit:'块',price:19,date:''},
    {supplier:'乙',site:'北',name:'9mm钢板',normKey:alias,unit:'块',price:12,date:''},
  ]
  const map=mergeGroups({别名:alias}, key, [key,alias])
  expect(map).toEqual({别名:key,[alias]:key})
  const result=buildPriceCompare(data,{site:'南',manualGroups:map})
  expect(result.rows).toHaveLength(1)
  expect(result.rows[0]).toMatchObject({key,lowest:'乙',bySupplier:{甲:{recent:20,min:18,max:20,count:2},乙:{recent:19,count:1}}})
  expect(splitGroup(map,key)).toEqual({})
  expect(buildPriceCompare(data,{site:'北'}).rows[0]?.bySupplier['乙']?.recent).toBe(12)
  expect(aggregateItems([{docs:[]}],[])).toEqual([])
  expect(toPrice('','12.34',2)).toBe(6.17)
  expect(toPrice(22.545,0,0)).toBe(22.55)
  expect(toPrice('',12,0)).toBeNull()
})
it('保留持久化分组，存储写入失败时向上报告',()=>{
  const values=new Map<string,string>()
  installAppStorage({getItem:key=>values.get(key)??null,setItem:(key,value)=>{values.set(key,value)},removeItem:key=>{values.delete(key)}})
  saveManualGroups({丙:'甲'})
  expect(loadManualGroups()).toEqual({丙:'甲'})
  installAppStorage({getItem:()=>null,setItem:()=>{throw Error('只读')},removeItem:()=>{}})
  expect(()=>saveManualGroups({})).toThrow('只读')
})
