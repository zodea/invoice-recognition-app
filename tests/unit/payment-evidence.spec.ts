import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { recognizePaymentEvidenceFile } from '../../src/lib/payment-evidence-import'
import { parsePaymentEvidence } from '../../src/lib/payment-evidence'
import { activePaymentAttachments, linkPaymentFile, paymentAttachmentItems, suggestedEvidenceKind } from '../../src/lib/payment-attachments'
import { getLedgerAttachment } from '../../src/lib/ledger-attachments'
import { paymentEvidenceExportPlan, writePaymentEvidenceCopies } from '../../src/lib/payment-evidence-export'
import type { PaymentRow, PaymentEvidenceItem } from '../../src/lib/payment-types'

beforeEach(() => { vi.stubGlobal('indexedDB', new IDBFactory()) })
afterEach(() => { vi.unstubAllGlobals() })

const ledger:PaymentRow={ id:'synthetic-r1',date:'2026-11-10',seller:'测试商行',total:13.35 }
const proof=new File(['proof bytes'],'收据.png',{type:'image/png'})
const order=new File(['order bytes'],'订单.pdf',{type:'application/pdf'})
const words = ['支付成功','收款人：测试商行','2026-11-10','付款金额：13.35']

it('工行双列回单读到右侧收款方，识别带分组点的票面金额', () => {
  const lines = [
    '中国工商银行','网上银行电子回单（补打）','合成付款有限公司','户名','户名','合成收款有限公司',
    'Jx50.000.00元','金额','金额（大写）','人民币伍万元整','2025年03月11日',
  ];
  expect(parsePaymentEvidence(lines.join('\n'))).toMatchObject({seller:'合成收款有限公司',total:50000,date:'2025-03-11',kind:'payment'});
  expect(parsePaymentEvidence(lines.slice(2).join('\n'))).toMatchObject({seller:'',total:''});
})

it('为付款补原件时保留已归档的订单，再次关联同内容时沿用原件',async()=>{
  const first = await linkPaymentFile(ledger,{file:order,fields:{kind:'order'}},'付款凭证')
  expect(first).toMatchObject({evidenceName:'订单.pdf',evidenceCount:1,evidenceKind:'订单详情',evidenceHash:''})
  const second = await linkPaymentFile({...ledger,...first},{file:proof,fields:{kind:'payment'}},'付款凭证')
  expect(second).toMatchObject({evidenceCount:2,evidenceKind:'订单详情',evidenceOriginalHash:first.evidenceOriginalHash})
  expect(second.evidenceHash).not.toBe(first.evidenceOriginalHash)
  const duplicate = await linkPaymentFile({...ledger,...second},{file:new File(['proof bytes'],'收据副本.png')},'其他附件')
  expect(duplicate).toEqual(second)
  const items = paymentAttachmentItems({...ledger,...duplicate},await getLedgerAttachment('payment:'+ledger.id))
  expect(items.map(i=>[i.kind,i.name])).toEqual([['订单详情','订单.pdf'],['付款凭证','收据.png']])
  expect(await Promise.all(items.map(i=>i.blob.text()))).toEqual(['order bytes','proof bytes'])
  expect(activePaymentAttachments({duplicateAttachmentHashes:[second.evidenceHash]},items)).toEqual([items[0]])
  expect(suggestedEvidenceKind({file:proof,fields:{direction:'income',kind:'payment'}})).toBe('其他附件')
  expect(suggestedEvidenceKind({file:proof,transactions:[{kind:'payment'}]})).toBe('付款凭证')
})

it('图片 OCR 按文件哈希复用，PDF 只补识别空白页并保留不可读页序号',async()=>{
  const imageOcr=vi.fn(async()=>words)
  const img=await recognizePaymentEvidenceFile(proof,{sha256:'synthetic-cache-id',recognizePages:imageOcr})
  expect(img.fields).toMatchObject({total:13.35,date:'2026-11-10',kind:'payment'})
  const cached=await recognizePaymentEvidenceFile(proof,{sha256:'synthetic-cache-id',recognizePages:imageOcr})
  expect(imageOcr).toHaveBeenCalledOnce()
  expect(cached.fields).toEqual(img.fields)
  const url=URL.createObjectURL(proof), recognized = vi.fn(async()=>['支付成功','付款金额：4.62','2026-11-11'])
  const revoke=vi.spyOn(URL,'revokeObjectURL')
  const result=await recognizePaymentEvidenceFile(order,{recognizePages:recognized,maxPages:3,pdfApi:{
    extractPdfText:async()=>({numPages:4,pages:[{lines:[{text:words.join('\n')}]},{lines:[]},{lines:[]}]}),
    renderPdfPages:async()=>[null,url,null]
  }})
  expect(recognized).toHaveBeenCalledExactlyOnceWith([{dataUrl:url,pageIndex:1}])
  expect(result.pages.map(p=>p.fields.total)).toEqual([13.35,4.62,''])
  expect(result.warnings.join(' ')).toMatch(/第 3 页渲染失败/)
  expect(result.warnings.join(' ')).toMatch(/超过识别页数上限/)
  expect(result.fields.total).toBe('')
  expect(revoke).toHaveBeenCalledWith(url)
})

it('付款整理使用实际写入的相对路径，汇总附件用序号和业务类型命名',async()=>{
  const a:PaymentEvidenceItem={name:'原始图',kind:'付款凭证',blob:proof}
  const b:PaymentEvidenceItem={name:'订单.pdf',kind:'订单详情',blob:order}
  const single=paymentEvidenceExportPlan(ledger,[a])
  expect(single.files[0]?.name).toBe('2026-11-10-测试商行-13.35元.png')
  const group={...ledger,recordType:'阶段汇总',dateRange:'11月上旬'}
  const result=await writePaymentEvidenceCopies(group,[a,b],async(parts,name,file)=>{
    expect(await file.text()).toContain('bytes')
    return [...parts,'副本 '+name].join('/')
  })
  expect(result.folder).toContain('11月上旬')
  expect(result.paths).toEqual(['副本 01-付款凭证.png','副本 02-订单详情.pdf'].map(p=>'付款凭证整理/'+result.folder+'/'+p))
  expect(paymentEvidenceExportPlan({...ledger,date:'2026-02-30',seller:'',total:''},[a]).files[0]?.name).toBe('日期未知-收款方未知-金额未知.png')
  expect(()=>paymentEvidenceExportPlan(ledger,[])).toThrow('附件')
  await expect(writePaymentEvidenceCopies(ledger,[a,b],async()=>{throw Error('设备已满')})).rejects.toThrow('设备已满')
})
