import type { invoiceBookState, invoiceStore } from '../../invoiceStore.ts';
import { projectNames } from '../../lib/invoice-allocation.ts';
import { downloadBytes } from '../../lib/file-utils.ts';
import { toast, toastWarn } from '../../lib/toast.ts';

export type DrillMode =
  | 'time'
  | 'site'
  | 'site-detail'
  | 'supplier'
  | 'supplier-detail'
  | 'year'
  | 'year-detail'
  | 'missing';

export interface ProjectInvoiceRow {
  key: string;
  entry: (typeof invoiceStore.ledger)[string];
  state: ReturnType<typeof invoiceBookState>;
  projects: string[];
}

export function pillTone(tone: string) {
  if (tone === 'ok' || tone === 'success') return 'o';
  if (tone === 'warn' || tone === 'warning') return 'w';
  if (tone === 'danger' || tone === 'error') return 'e';
  if (tone === 'brand') return 'a';
  return 'n';
}

export function exportInvoiceCsv(rows: ProjectInvoiceRow[], filename: string) {
  if (!rows.length) {
    toastWarn('当前没有可导出的发票');
    return;
  }
  const head = ['开票日期', '发票号', '分供方', '工地', '价税合计', '已付', '待付', '支付状态'].join(',');
  const body = rows
    .map(r =>
      [
        r.entry.date || '',
        r.entry.number || r.key,
        r.entry.seller || '',
        projectNames(r.entry) || '未指定工地',
        r.entry.total ?? 0,
        r.state.paid,
        r.state.balance,
        r.state.badge.label,
      ]
        .map(v => `"${String(v).replace(/"/g, '""')}"`)
        .join(',')
    )
    .join('\n');
  downloadBytes(new TextEncoder().encode('\uFEFF' + head + '\n' + body), filename, 'text/csv;charset=utf-8');
  toast(`已导出 ${filename}`);
}
