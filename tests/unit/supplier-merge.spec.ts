import { expect, it } from 'vitest'
import * as XLSX from 'xlsx/xlsx.mjs'
import { emptySupplier, exportSuppliersWorkbookBytes, importSuppliersWorkbookBytes, matchSupplierExact } from '../../src/lib/supplier-db.ts'
import { supplierMissingFields } from '../../src/lib/supplier-schema.ts'

function workbook(rows:(string|number)[][]){
  const book=XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet(rows),'分供方')
  return XLSX.write(book,{type:'array',bookType:'xlsx'})
}

it('同名导入只补空字段，合并别名并保留银行账号前导零',()=>{
  const supplier={...emptySupplier(),name:'测试建材有限公司',contact:'原联系人',aliases:['旧简称']}
  const list=[supplier]
  const source=workbook([['公司全称','联系人','银行账号','识别别名'],[supplier.name,'其他联系人','001230','旧简称、测试建材']])
  expect(importSuppliersWorkbookBytes(list,source)).toMatchObject({imported:1,updated:1,added:0,errors:[]})
  expect(supplier).toMatchObject({contact:'原联系人',bankAccount:'001230',aliases:['旧简称','测试建材']})
  expect(importSuppliersWorkbookBytes(list,source).updated).toBe(0)
  expect(matchSupplierExact(list,'测试建材')?.supplier.id).toBe(supplier.id)
  const exported=exportSuppliersWorkbookBytes(list)
  const restored:typeof list=[]
  expect(importSuppliersWorkbookBytes(restored,exported).added).toBe(1)
  expect(restored[0]).toMatchObject({name:supplier.name,bankAccount:'001230'})
})

it('拒绝超过 Excel 数值精度的标识和冲突识别码，多义别名保留人工选择',()=>{
  const list=[{...emptySupplier(),name:'测试甲公司',externalCode:'code-1',aliases:['常用名']},
    {...emptySupplier(),name:'测试乙公司',aliases:['常用名']}]
  const data=workbook([['分供方名称','唯一识别码','银行账号'],['测试丙公司','code-1',''],['测试丁公司','',1234567890123456]])
  expect(importSuppliersWorkbookBytes(list,data).errors).toHaveLength(2)
  expect(list).toHaveLength(2)
  expect(matchSupplierExact(list,'常用名')).toBeNull()
  expect(supplierMissingFields(list[0]!)).toContain('供应商简称')
})
