import { installAppStorage } from '../src/lib/app-storage.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as XLSX from 'xlsx';
import { CFB } from 'xlsx/xlsx.mjs';
import { emptySupplier, importSuppliersWorkbookBytes, exportSuppliersWorkbookBytes, matchSupplierExact, saveSuppliers, supplierStore } from '../src/lib/supplier-db.ts';
import { SUPPLIER_TYPES, IMPORT_FIELDS, supplierFields, supplierAttachmentGroups } from '../src/lib/supplier-schema.ts';
import { withSupplierTemplateOptions } from '../src/lib/supplier-template.ts';
function bytes(rows){const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet(rows),'分供方');return XLSX.write(wb,{type:'array',bookType:'xlsx'});}
const list=[];
const names=SUPPLIER_TYPES.map((_,i)=>'测试分供方'+i);
const data=bytes([IMPORT_FIELDS.map(f=>f[1]),...SUPPLIER_TYPES.map((type,i)=>IMPORT_FIELDS.map(([key])=>({type,name:names[i],shortName:'简称'+i,bankAccount:'00123456789012345678',contactPhone:'013800000000',registeredDate:'2026-11-11'}[key]||'')))]);
const first=importSuppliersWorkbookBytes(list,data);assert.equal(first.added,5);assert.equal(first.errors.length,0);assert.equal(list[0].bankAccount,'00123456789012345678');assert.equal(list[0].status,'待补全');
assert.equal(importSuppliersWorkbookBytes(list,data).added,0);
list[0].purchases=[{id:'p1',total:30}];list[0].attachments=[{id:'a1',key:'attachment1'}];
importSuppliersWorkbookBytes(list,bytes([['分供方名称(必填)','备注','银行账号'],[names[0],'补充备注','999']]));
assert.equal(list[0].note,'补充备注');assert.equal(list[0].bankAccount,'00123456789012345678');assert.equal(list[0].purchases[0].total,30);assert.equal(list[0].attachments[0].key,'attachment1');
const profile=bytes([
 ['分供方名称','纳税人识别号','统一社会信用代码／纳税人识别号','纳税识别号','通讯地址','法定代表人','开户银行'],
 [names[0],'','911100000000000001','','合同通讯地址','测试代表','测试开户银行'],
 [names[1],'','','911100000000000002','','',''],
]);
assert.deepEqual(importSuppliersWorkbookBytes(list,profile),{imported:2,added:0,updated:2,errors:[]});
assert.equal(list[0].taxNo,'911100000000000001');
assert.equal(list[0].legalPerson,'测试代表');
assert.equal(list[0].address,'合同通讯地址');
assert.equal(list[0].bank,'测试开户银行');
assert.equal(list[1].taxNo,'911100000000000002');
assert.equal(importSuppliersWorkbookBytes(list,profile).updated,0);
const imprecise=importSuppliersWorkbookBytes(list,bytes([['分供方名称','统一社会信用代码'],[names[2],911100000000000000]]));
assert.equal(imprecise.updated,0);
assert.match(imprecise.errors[0].message,/数字精度/);
const bad=importSuppliersWorkbookBytes(list,bytes([['分供方类型','分供方名称','分供方类别'],['房东',names[0],'房屋租赁'],['未知类型','错误档案','其他'],['零星供应商','正确档案','五金工具']]));assert.equal(bad.errors.length,2);assert.equal(bad.added,1);
const old=[];importSuppliersWorkbookBytes(old,bytes([['供应商简称','电话','主要联系人电话','分供方名称(必填)','开票名称','唯一识别码'],['短名','020-1234','13800000000','真正全称','开票全称','EXT-1'],['示例文本','','','示例文本','','']]));
assert.equal(old.length,1);assert.equal(old[0].name,'真正全称');assert.equal(old[0].contactPhone,'13800000000');assert.equal(old[0].phone,'020-1234');
const conflicting=importSuppliersWorkbookBytes(old,bytes([['分供方名称','唯一识别码'],['另一个公司','EXT-1']]));assert.equal(conflicting.errors.length,1);assert.equal(old.length,1);
const round=[];importSuppliersWorkbookBytes(round,exportSuppliersWorkbookBytes(old));assert.equal(round[0].externalCode,'EXT-1');assert.equal(round[0].invoiceName,'开票全称');
assert.equal(matchSupplierExact(old,'短名').supplier.id,old[0].id);assert.equal(matchSupplierExact(old,'真正'),null);
const same=[{...emptySupplier(),name:'甲公司',aliases:['相同简称']},{...emptySupplier(),name:'乙公司',aliases:['相同简称']}];assert.equal(matchSupplierExact(same,'相同简称'),null);
assert.equal(supplierFields('甲供材分供方').length,4);assert.equal(supplierFields('零星供应商').find(f=>f.key==='legalPerson').required,false);
assert.deepEqual(supplierAttachmentGroups('房东').map(g=>g.label),['身份证复印件','产权证明']);
saveSuppliers(old);assert.equal(supplierStore.list.length,1);
installAppStorage({getItem(){return null;},setItem(){throw new Error('模拟磁盘已满');}});
assert.throws(()=>saveSuppliers([]),/保存失败/);assert.equal(supplierStore.list.length,1);installAppStorage();
const template=fs.readFileSync(new URL('../src/assets/supplier-import.xlsx',import.meta.url));
const populated=withSupplierTemplateOptions(template,{projects:['工地甲','工地&乙'],suppliers:[{name:'上级甲'},{name:'上级<乙>'}]});
const wb=XLSX.read(populated,{type:'array'});assert.equal(wb.Sheets['选项字典'].F2.v,'工地甲');assert.equal(wb.Sheets['选项字典'].F3.v,'工地&乙');assert.equal(wb.Sheets['选项字典'].G3.v,'上级<乙>');
assert.equal(importSuppliersWorkbookBytes([],populated).imported,0,'空白模板不得把选项字典当真实分供方');
const zip=CFB.read(populated,{type:'array'}),get=path=>new TextDecoder().decode(zip.FileIndex[zip.FullPaths.findIndex(p=>p.endsWith('/'+path))].content);
const xml=get('xl/worksheets/sheet1.xml');assert.equal((xml.match(/<x:dataValidation /g)||[]).length,7);assert.match(xml,/xSplit="2" ySplit="1"/);assert.match(xml,/sqref="G2:G1001"/);assert.match(xml,/\$F\$2:\$F\$3/);assert.match(get('xl/tables/table1.xml'),/autoFilter/);
console.log('五类分供方、旧模板兼容、32字段往返、文本账号、错误行隔离、重复保护、精确匹配、保存失败保护及7组Excel下拉验证通过');
