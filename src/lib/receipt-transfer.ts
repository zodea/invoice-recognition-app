import { fileHash } from './file-utils.ts';
import {supplementType} from './invoice-supplements.ts';
import type { InvoiceFact } from './invoice-domain.ts';
import type { PaymentRow } from './payment-types.ts';
interface Receipt {fields:InvoiceFact;name:string;blob?:File|null;assignmentDraft?:{allocation?:string;project?:string};otherReceiptTag?:string;expenseTag?:string}
interface TransferStore {getRows():PaymentRow[]; saveRows(rows:PaymentRow[]):void; saveAttachment(key:string,file:File):Promise<unknown>; hashFile?:(file:Blob)=>Promise<string>}
export function buildReceiptPayment(inv:Receipt, hash:string) {
  const f = inv.fields;
  if (supplementType(f)) throw new Error('行程或邮寄明细只能保存为附件，不能作为独立付款费用');
  if (f.direction === 'income') throw new Error('原件为收款或退款入账，不能作为付款支出；请核对对应收款或退款业务。');
  return {
    id: 'receipt:'+hash, source: '票据识别 / '+inv.name, sourceKind: 'receipt', receiptType: f.docType || f.type || '其他票据',
    date: f.date || '', seller: f.seller || '', buyer: f.buyer || '', total: f.total === '' || f.total == null ? '' : Number(f.total),
    payer: f.payer || '', allocation: inv.assignmentDraft?.allocation ?? f.allocation ?? '', project: inv.assignmentDraft?.project ?? f.project ?? '', purpose: f.service || f.category || '', note: f.remark || '',
    tags: [...new Set(['其他票据', inv.otherReceiptTag || '', inv.expenseTag || ''].filter(Boolean))].join('、'),
    receiptFields: { ...f }, receiptNumber: f.number || '', lines: [], reimbursement: '未核对',
    evidenceHash: hash, evidenceName: inv.name, evidenceConfirmed: false, linkedLedgerKey: '',
  };
}
// 原件保存成功后才发布付款记录。失败时识别队列中的原票继续保留，可重试。
export async function transferReceipt(inv:Receipt, { getRows, saveRows, saveAttachment, hashFile = fileHash }:TransferStore) {
  if (!inv.blob) throw new Error('缺少票据原件，不能转存。');
  const hash = await hashFile(inv.blob), row = buildReceiptPayment(inv, hash);
  const existing = getRows().find(item => item.id === row.id || item.evidenceHash === hash);
  if (existing) return { row: existing, existing: true };
  await saveAttachment('payment:'+row.id, inv.blob);
  const latest = getRows();
  const concurrent = latest.find(item => item.id === row.id);
  if (concurrent) return { row: concurrent, existing: true };
  saveRows([...latest, row]);
  return { row, existing: false };
}
