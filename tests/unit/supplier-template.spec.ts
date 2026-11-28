import { readFile } from 'node:fs/promises'
import { expect, it } from 'vitest'
import * as XLSX from 'xlsx/xlsx.mjs'
import { withSupplierTemplateOptions } from '../../src/lib/supplier-template'
import { SUPPLIER_TYPES, supplierAttachmentGroups } from '../../src/lib/supplier-schema'

it('将本账套的工地与供应商写回内置导入模板，支持 XML 特殊字符及去重',async()=>{
  const bytes=await readFile(new URL('../../src/assets/supplier-import.xlsx',import.meta.url))
  const project='甲 & 乙 <项目>', name='“甲”材料有限公司'
  const out=withSupplierTemplateOptions(bytes,{projects:[project,project,''],suppliers:[{name},{name}]})
  const original=XLSX.read(bytes,{type:'array'}), book=XLSX.read(out,{type:'array'})
  expect(book.SheetNames).toEqual(original.SheetNames)
  const nameOfOptions=book.SheetNames[1]!
  expect(book.Sheets[nameOfOptions]?.F2.v).toBe(project)
  expect(book.Sheets[nameOfOptions]?.G2.v).toBe(name)
  expect(original.Sheets[nameOfOptions]?.G2?.v).not.toBe(name)
  const zip=XLSX.CFB.read(out,{type:'array'}),entry=zip.FileIndex[zip.FullPaths.findIndex((path:string)=>path.endsWith('/xl/worksheets/sheet1.xml'))]!
  const xml=new TextDecoder().decode(new Uint8Array(entry.content as Uint8Array))
  expect(xml).toContain('$F$2:$F$2')
  expect(xml).toContain('$G$2:$G$2')
  expect(xml).toContain('dataValidation')
  expect(xml).toContain('pane')
  for(const type of SUPPLIER_TYPES) expect(supplierAttachmentGroups(type).every(group=>group.label && group.limit > 0)).toBe(true)
})
