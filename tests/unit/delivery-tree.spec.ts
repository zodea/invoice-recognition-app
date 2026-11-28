import { expect, it } from 'vitest'
import {
  addGroup, addSite, buildTreeFromStore, computeSuggestions, demoteSiteToGroup, findFile, findGroup, flattenForApply,
  moveFile, moveGroup, PENDING_GROUP, promoteGroupToSite, treeStats,
} from '../../src/lib/delivery-tree.ts'

it('重新整理已入库材料时，建议归组、跨工地移组和降级保留原文件编号', () => {
  const tree = buildTreeFromStore([{id:'a',name:'甲工地'}],[
    {id:'first',name:'砂场甲_2026.8.3.pdf',partitionId:'a',company:''},
    {id:'second',name:'有抬头.pdf',partitionId:'a',company:'砂场甲'},
  ])
  const site = tree.sites[0], pending = site?.groups.find(g => g.rawName === PENDING_GROUP)
  const supplier = site?.groups.find(g => g.company === '砂场甲'), file = pending?.files[0]
  if (!site || !supplier || !file) throw Error('未能从归档重建工地和分组')
  computeSuggestions(tree)
  expect(file.suggestGroupKey).toBe(supplier.key)
  expect(findFile(tree,file.key)?.site.name).toBe('甲工地')
  expect(moveFile(tree,file.key,supplier.key)).toBe(true)
  expect(moveFile(tree,file.key,supplier.key)).toBe(false)
  computeSuggestions(tree)
  expect(file.suggestLabel).toBe('')
  const other = addSite(tree,'乙工地')
  expect(moveGroup(tree,supplier.key,other.key)).toBe(true)
  expect(moveGroup(tree,supplier.key,other.key)).toBe(false)
  expect(addGroup(tree,'missing','空组')).toBeNull()
  const group = addGroup(tree,other.key,'新建组')
  expect(group?.company).toBe('新建组')
  expect(demoteSiteToGroup(tree,site.key,other.key)).toBe(true)
  expect(demoteSiteToGroup(tree,other.key,other.key)).toBe(false)
  expect(treeStats(tree)).toMatchObject({sites:1,files:2,groups:3})
  expect(flattenForApply(tree).map(row=>[row.fileId,row.siteName,row.company])).toEqual([
    ['second','乙工地','砂场甲'],['first','乙工地','砂场甲'],
  ])
  expect(findGroup(tree,'missing')).toBeNull()
  expect(findFile(tree,'missing')).toBeNull()
  expect(promoteGroupToSite(tree,'missing')).toBeNull()
  expect(moveFile(tree,'missing',supplier.key)).toBe(false)
})
