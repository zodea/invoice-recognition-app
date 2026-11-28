import { fileHash } from './file-utils.ts';
import { getLedgerAttachment, saveLedgerAttachmentIfMissing, appendInvoiceSupplement } from './ledger-attachments.ts';

import type { PaymentRow, PaymentCandidate, PaymentEvidenceItem } from './payment-types.ts';
import type { Attachment } from './legacy-ledger-attachments.ts';
export function paymentAttachmentItems(record:Partial<PaymentRow>, stored:Attachment | null | undefined) {
  const items:PaymentEvidenceItem[]=[];
  if (stored?.blob) {
    const kind=stored.kind || record?.evidenceKind || '付款凭证';
    items.push({...stored,blob:stored.blob,kind,name:stored.name||stored.blob.name||'原件',
      hash:stored.hash||record?.evidenceOriginalHash||(kind==='付款凭证'?record?.evidenceHash:'')||''});
  }
  for (const item of stored?.supplements||[]) if (item.blob) items.push({...item,name:item.name||item.blob.name||'附件',kind:item.kind||'补充附件'});
  return items;
}
export function activePaymentAttachments(record:Partial<PaymentRow>, items:PaymentEvidenceItem[]) {
  const excluded=new Set(record?.duplicateAttachmentHashes || []);
  return items.filter(item=>!excluded.has(item.hash ?? ''));
}
export function suggestedEvidenceKind(candidate:PaymentCandidate) {
  const f=candidate.fields||{};
  if (f.kind==='order') return '订单详情';
  if (f.direction==='income' || ['pending','failed'].includes(f.paymentStatus ?? '')) return '其他附件';
  if (f.kind==='payment' || candidate.transactions?.some(t=>(t.fields||t).kind==='payment')) return '付款凭证';
  return '其他附件';
}
// Write the binary and its role together. Repeating a failed ledger update
// can recover the same binary by hash without replacing the primary original.
export async function linkPaymentFile(record:PaymentRow, candidate:PaymentCandidate, kind:string) {
  const file=candidate.file, key='payment:'+record.id, hash=await fileHash(file);
  if (candidate.fields?.kind==='order') kind='订单详情';
  const metadata={hash,kind,fields:candidate.fields||{},transactions:(candidate.transactions||[]).map(({page,index,fields})=>({page,index,fields}))};
  let stored=await getLedgerAttachment(key);
  if (!stored?.blob) {
    if (await saveLedgerAttachmentIfMissing(key,file,metadata))
      stored={...stored,...metadata,key,blob:file,name:file.name};
    else stored=await getLedgerAttachment(key);
  }
  const items=paymentAttachmentItems(record,stored);
  let found;
  for (const item of items) {
    if ((item.hash||await fileHash(item.blob))===hash) {found=item;break;}
  }
  if (!found) await appendInvoiceSupplement(key,file,metadata);
  const payment=activePaymentAttachments(record,items).find(item=>item.kind==='付款凭证') || (!found && kind==='付款凭证' ? metadata : null);
  const first = items[0]; if (!first) throw Error('找不到已关联的付款原件');
  return {evidenceName:first.name,evidenceKind:first.kind,evidenceOriginalHash:first.hash||await fileHash(first.blob),
    evidenceCount:items.length+Number(!found),evidenceHash:payment ? payment.hash || await fileHash('blob' in payment ? payment.blob : file) : '',evidenceConfirmed:false};
}
