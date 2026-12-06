import type { InvoiceFact } from './invoice-domain.ts'
import { invoiceRedCategory, redCategoryLabel } from './invoice-red-flush.ts';
import { deductionStatus, redInvoiceStatus } from './invoice-ledger-state.ts';
export function deductionDisplay(entry: InvoiceFact = {}) {
  const time = String(entry.selectionTime || '').trim();
  if (time && !/^(--|—|无|暂无|未勾选|未认证)$/.test(time)) return {label:time,hasTime:true,title:'已抵扣'};
  const status = deductionStatus(entry);
  return {label:status === '已抵税' ? '已抵扣' : status,hasTime:false,title:status === '已抵税' ? '已抵扣（无勾选时间）' : status};
}
export function invoiceStatusTags(entry: InvoiceFact = {}, detailed = false) {
  const red = redInvoiceStatus(entry);
  const raw = String(entry.invoiceStatus || '').trim();
  const tags: { label: string; tone: 'red' | 'green' | 'amber' }[] = [];
  const category = invoiceRedCategory(entry);
  if ((detailed || category === 'abnormal') && category !== 'normal') {
    tags.push({ label: redCategoryLabel(entry, category), tone: category === 'abnormal' ? 'amber' : 'red' });
    return tags;
  }
  if (red) tags.push({label:red,tone:'red'});
  if (raw && !(red && (/红冲|冲红/.test(raw) || raw === '正常'))) tags.push({label:raw,tone:raw==='正常'?'green':'amber'});
  return tags;
}
