// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { computed } from 'vue';
import BookkeepingDetailDrawer from '../../src/components/bookkeeping/BookkeepingDetailDrawer.vue';
import InvoiceLedgerDetail from '../../src/components/InvoiceLedgerDetail.vue';
import ExpenseDirectoryView from '../../src/views/ExpenseDirectoryView.vue';
import { invoiceActions, invoiceStore } from '../../src/invoiceStore';
import { installAppStorage, validateStoredValues } from '../../src/lib/app-storage';
import { countPaymentExpense, paymentStore, savePayments } from '../../src/lib/payment-store';
import { dailyJournalStore, saveDailyJournal } from '../../src/lib/daily-journal-store';
import { invoiceStateOf, linkPaymentToInvoice, unlinkPaymentFromInvoice } from '../../src/lib/bookkeeping';
import type { PaymentRow } from '../../src/lib/payment-types';
import type { InvoiceSupplement, Ledger, SupplementPorts } from '../../src/lib/invoice-domain';
import { linkInvoiceSupplement, unlinkInvoiceSupplement, visibleInvoiceSupplements } from '../../src/lib/invoice-supplements';
import { projectExpenseRows } from '../../src/lib/invoice-allocation';
import * as attachments from '../../src/lib/ledger-attachments';
import { collectExpenseSummarySources } from '../../src/lib/ledger-metrics';
import { dismissToast, toastState } from '../../src/lib/toast';
import {
  addPaymentInvoiceLink, applyExpenseBasisToInvoiceEntry, effectiveLinksForInvoice, effectiveLinksForPayment,
  invoicePaymentStats, loadPaymentInvoiceLinks, migrateLegacyLinkedPayments, PAYMENT_INVOICE_LINKS_KEY,
  paymentInvoiceLinkStore, paymentReconciliationStats, removeLinksForPaymentIds, removePaymentInvoiceLink,
  replaceLinksForPayment, updatePaymentInvoiceLink, upsertPaymentInvoiceLink,
} from '../../src/lib/payment-invoice-links';

const data = new Map<string, string>();
let failOn = '';
const row = (id: string, total: number, extra: Partial<PaymentRow> = {}): PaymentRow => ({
  id, total, date: '2026-11-01', seller: '供应商' + id, payer: '经手人' + id, evidenceConfirmed: true, ...extra,
});
const add = (paymentId: string, ledgerKey: string, allocatedAmount: number) => addPaymentInvoiceLink({ paymentId, ledgerKey, allocatedAmount });
const links = () => paymentInvoiceLinkStore.rows;

beforeEach(() => {
  failOn = '';
  data.clear();
  installAppStorage({
    getItem: key => data.get(key) ?? null, removeItem: key => { data.delete(key); },
    setItem: (key, value) => { if (key === failOn) throw Error('模拟存储失败'); data.set(key, value); },
  });
  paymentInvoiceLinkStore.rows = [];
  paymentStore.rows = [];
  dailyJournalStore.rows = [];
  invoiceStore.ledger = {};
  invoiceStore.ledgerTrash = [];
  invoiceStore.supplements = [];
});
afterEach(() => {
  installAppStorage(undefined);
  toastState.items.slice().forEach(item => dismissToast(item.id));
  vi.restoreAllMocks();
});

it('单票少付、多票分摊及合并付款逐分汇总，编辑差额和解除均同步旧字段', () => {
  savePayments([row('p', 100.01)]);
  saveDailyJournal([row('j', 20)]);
  const ledger = { a: { total: 90 }, b: { total: 30 } };
  const a = add('p', 'a', 80.01);
  updatePaymentInvoiceLink(a.id, { varianceAmount: -9.99, varianceReason: '质保金暂扣', note: '待验收' });
  const p = () => paymentStore.rows[0]!;
  expect(invoicePaymentStats('a', ledger.a, links(), [p()], [])).toMatchObject({ unpaidBalance: 9.99, totalVariance: -9.99 });
  expect(paymentReconciliationStats(p(), links(), ledger)).toMatchObject({ allocatedTotal: 80.01, remainingPayment: 20 });
  const b = add('p', 'b', 20);
  const j = add('j', 'a', 10);
  add('j', 'b', 10);
  upsertPaymentInvoiceLink({ ...j, varianceAmount: 10, varianceReason: '其他' });
  expect(links()).toHaveLength(4);
  expect(loadPaymentInvoiceLinks()).toEqual(links());
  expect(paymentReconciliationStats(p(), links(), ledger)).toMatchObject({
    linkedInvoicesCount: 2, allocatedTotal: 100.01, remainingPayment: 0, totalVariance: -9.99, settlementStatus: 'settled',
  });
  expect(invoicePaymentStats('a', ledger.a, links(), [p()], dailyJournalStore.rows)).toMatchObject({
    paidAllocatedTotal: 90.01, unpaidBalance: -0.01, totalVariance: 0.01, settlementStatus: 'overpaid',
  });
  expect(countPaymentExpense({ ...p(), linkedLedgerKey: '' })).toBe(false);
  expect(invoiceStateOf({ ...p(), linkedLedgerKey: '', invoiceState: '' })).toBe('linked_invoice');
  removePaymentInvoiceLink(a.id);
  expect(p()).toMatchObject({ linkedLedgerKey: 'b', invoiceState: 'linked_invoice' });
  removePaymentInvoiceLink(b.id);
  expect(p()).toMatchObject({ linkedLedgerKey: '', invoiceState: 'pending_invoice' });
  expect(countPaymentExpense(p())).toBe(true);
  removeLinksForPaymentIds(['j']);
  expect(links()).toEqual([]);
  expect(dailyJournalStore.rows[0]?.invoiceState).toBe('pending_invoice');
});

it('旧数据可直接反查，幂等迁移不把已转入的速记和附件金额再计一次', () => {
  const payment = row('p', 50, { linkedLedgerKey: 'a' });
  const journal = row('j', 10, { linkedLedgerKey: 'b' });
  const transferred = { ...payment, transferredPaymentId: 'p' };
  const attachment = row('file', 50, { linkedLedgerKey: 'a', supplementOnly: true });
  const ledger = { a: { total: 60 }, b: { total: 5 } };
  expect(effectiveLinksForPayment('p', payment, [], ledger)[0]).toMatchObject({ allocatedAmount: 50, varianceAmount: -10 });
  expect(effectiveLinksForInvoice('a', [payment, attachment], [transferred, journal], [])).toHaveLength(1);
  savePayments([payment, attachment]);
  saveDailyJournal([transferred, journal]);
  expect(migrateLegacyLinkedPayments(paymentStore.rows, dailyJournalStore.rows, ledger)).toBe(2);
  const snapshot = new Map(data);
  expect(migrateLegacyLinkedPayments(paymentStore.rows, dailyJournalStore.rows, ledger)).toBe(0);
  expect(data).toEqual(snapshot);
  expect(loadPaymentInvoiceLinks().map(link => link.varianceAmount)).toEqual([-10, 5]);
  const legacy = linkPaymentToInvoice(payment, 'c');
  expect(links().filter(link => link.paymentId === 'p').map(link => link.ledgerKey)).toEqual(['c']);
  expect(unlinkPaymentFromInvoice(legacy, false).invoiceState).toBe('none');
  expect(paymentStore.rows[0]?.invoiceState).toBe('none');
});

it('拒绝重复付款与发票组合、无效金额及部分有效的批量替换', () => {
  savePayments([row('p', 100)]);
  const link = add('p', 'a', 1.23);
  const original = new Map(data);
  expect(() => add('p', 'a', 10)).toThrow('重复关联');
  for (const amount of [NaN, Infinity, 1.234]) {
    expect(() => updatePaymentInvoiceLink(link.id, { allocatedAmount: amount })).toThrow('两位小数');
    expect(() => updatePaymentInvoiceLink(link.id, { varianceAmount: amount })).toThrow('两位小数');
  }
  expect(() => replaceLinksForPayment('p', [{ ledgerKey: 'b', allocatedAmount: 2 }, { ledgerKey: 'b', allocatedAmount: 3 }])).toThrow();
  expect(data).toEqual(original);
  expect(() => add('p', 'b', 99)).toThrow('超过付款总额');
  expect(() => savePayments([row('p', 1)])).toThrow('超过付款总额');
  expect(data).toEqual(original);
  expect(() => validateStoredValues({ [PAYMENT_INVOICE_LINKS_KEY]: '{}' })).toThrow();
  expect(validateStoredValues({ [PAYMENT_INVOICE_LINKS_KEY]: '[]' })).toBeTruthy();
});

it.each([PAYMENT_INVOICE_LINKS_KEY, 'paymentRecords.v1', 'dailyJournal.v1'])('删票在 %s 写失败时完整回滚，随后重试保留其他关联', key => {
  invoiceActions.applyExpensePreview({ ledger: { a: { total: 20 }, b: { total: 10 } } });
  savePayments([row('p', 30)]);
  saveDailyJournal([row('j', 10)]);
  add('p', 'a', 20);
  add('p', 'b', 10);
  add('j', 'a', 10);
  const original = new Map(data);
  failOn = key;
  expect(() => invoiceActions.deleteLedgerEntries(['a'])).toThrow('模拟存储失败');
  expect(data).toEqual(original);
  expect(invoiceStore.ledger.a).toBeDefined();
  expect(invoiceStore.ledgerTrash).toEqual([]);
  expect(links()).toHaveLength(3);
  expect(paymentStore.rows[0]?.linkedLedgerKey).toBe('a');
  failOn = '';
  invoiceActions.deleteLedgerEntries(['a']);
  expect(links()).toMatchObject([{ paymentId: 'p', ledgerKey: 'b' }]);
  expect(paymentStore.rows[0]?.linkedLedgerKey).toBe('b');
  expect(dailyJournalStore.rows[0]).toMatchObject({ linkedLedgerKey: '', invoiceState: 'pending_invoice' });
});

it('删除付款时清理核销，删除已转付款的速记时保留核销', () => {
  savePayments([row('p', 50)]);
  saveDailyJournal([row('p', 50, { transferredPaymentId: 'p' })]);
  add('p', 'a', 50);
  saveDailyJournal([]);
  expect(links()).toHaveLength(1);
  failOn = PAYMENT_INVOICE_LINKS_KEY;
  expect(() => savePayments([])).toThrow();
  expect(paymentStore.rows).toHaveLength(1);
  failOn = '';
  savePayments([]);
  expect(loadPaymentInvoiceLinks()).toEqual([]);
});

it('实付按原工地比例分到分，保留待分配，票面及原始台账保持原值', () => {
  const entry = { allocation: '多工地分配', total: 3, projectAllocations: [{ project: '甲', total: 1 }, { project: '乙', total: 1 }] };
  const allocations = [add('p', 'a', 0.05)];
  const adjusted = applyExpenseBasisToInvoiceEntry(entry, 'a', allocations, 'paid');
  expect(adjusted.varianceCents).toBe(-295);
  expect(projectExpenseRows(adjusted).map(part => [part.project, part.total])).toEqual([['甲', 0.02], ['乙', 0.01], ['待分配', 0.02]]);
  expect(applyExpenseBasisToInvoiceEntry(entry, 'a', allocations, 'invoice')).toBe(entry);
  expect(applyExpenseBasisToInvoiceEntry(entry, 'unlinked', allocations, 'paid')).toBe(entry);
  expect(entry.projectAllocations[0]?.total).toBe(1);
});

describe('付款凭证附件', () => {
  function fixture(type: string) {
    let ledger: Ledger = { a: {}, b: {} };
    let records: InvoiceSupplement[] = [{ hash: 'voucher', name: '凭证.pdf', fields: { attachmentType: type } }];
    const file = new File([], '凭证.pdf');
    const ports: SupplementPorts = {
      getRecords: () => records, saveRecords: rows => { records = rows; }, getLedger: () => ledger, saveLedger: next => { ledger = next; },
      getOriginal: async () => file, append: vi.fn(async () => {}), saveOriginal: async () => {}, hashFile: async () => 'voucher',
    };
    return { ports, record: () => records[0]! };
  }
  it('同一原件挂到两张发票，解绑、重新挂载和二参数旧调用都保留另一张', async () => {
    const { ports, record } = fixture('付款凭证附件');
    const original = record();
    await Promise.all([linkInvoiceSupplement(original, 'a', ports), linkInvoiceSupplement(original, 'b', ports)]);
    await linkInvoiceSupplement(original, 'b', ports);
    expect(ports.append).toHaveBeenCalledTimes(2);
    expect(record()).toMatchObject({ ledgerKey: 'a', ledgerKeys: ['a', 'b'] });
    expect(ports.getLedger().b?.supplementHashes).toEqual(['voucher']);
    unlinkInvoiceSupplement(original, ports, 'b');
    expect(visibleInvoiceSupplements([{ hash: 'voucher' }], 'b', [record()])).toEqual([]);
    expect(ports.getLedger().a?.supplementHashes).toEqual(['voucher']);
    await linkInvoiceSupplement(original, 'b', ports);
    expect(visibleInvoiceSupplements([{ hash: 'voucher' }], 'b', [record()])).toHaveLength(1);
    unlinkInvoiceSupplement(record(), ports);
    expect(record()).toMatchObject({ ledgerKey: 'b', ledgerKeys: ['b'] });
    unlinkInvoiceSupplement(record(), ports);
    expect(record()).toMatchObject({ ledgerKey: '', ledgerKeys: [], manualUnlinked: true });
  });
  it.each(['行程单', '快递邮寄明细'])('%s 仍只能绑定一张发票', async type => {
    const { ports, record } = fixture(type);
    const first = linkInvoiceSupplement(record(), 'a', ports);
    const second = linkInvoiceSupplement(record(), 'b', ports);
    await first;
    await expect(second).rejects.toThrow('其他发票');
    expect(ports.append).toHaveBeenCalledTimes(1);
  });
});

const stubs = {
  ConfirmAction: true, DirectoryRecordsDialog: true, DirectoryTransfer: true, ExpenseAssignmentImport: true,
  ExpenseSummaryDetails: true, ExpenseArchiveCard: true, ExpenseAliasCard: true, MiddleEllipsis: true, UiTag: true,
  InvoiceReviewEditor: true, InvoiceTypeTags: true, UiDocumentViewport: true, ImportFileDialog: true,
  InvoiceProjectAllocationDialog: true, SearchSelect: true, SearchTags: true, DocumentImage: true, AppIcon: true,
};
function button(view: VueWrapper, label: string) {
  return view.findAll('button').find(node => node.text() === label)!;
}
it('付款抽屉搜索整个台账，连续关联两张票并编辑核销金额、原因和备注', async () => {
  savePayments([row('p', 60)]);
  invoiceStore.ledger = Object.fromEntries(Array.from({ length: 125 }, (_, index) => [
    '票' + index, { number: '票' + index, seller: '厂家' + index, total: 50, date: '2026-10-12' },
  ]));
  const view = mount({
    components: { BookkeepingDetailDrawer }, setup: () => ({ record: computed(() => paymentStore.rows[0]) }),
    template: '<BookkeepingDetailDrawer open :record="record" />',
  }, { global: { stubs: { ...stubs, teleport: true, UiModalContent: { template: '<section><slot /></section>' }, EvidenceDocument: true, EvidenceThumbnail: true } } });
  try {
    await button(view, '关联已到发票').trigger('click');
    expect(button(view, '关联')).toBeDefined();
    expect(view.findAll('button').filter(node => node.text() === '关联')).toHaveLength(50);
    const search = view.get('input[type=search]');
    await search.setValue('厂家124');
    await button(view, '关联').trigger('click');
    await search.setValue('票123');
    await button(view, '关联').trigger('click');
    const first = view.get('article');
    const [amount, variance, note] = first.findAll('input');
    await amount!.setValue('45.67');
    await variance!.setValue('-4.33');
    await first.get('select').setValue('质量/结算调价');
    await note!.setValue('按结算单');
    expect(loadPaymentInvoiceLinks()[0]).toMatchObject({ ledgerKey: '票124', allocatedAmount: 45.67, varianceAmount: -4.33, varianceReason: '质量/结算调价', note: '按结算单' });
    expect(view.get('dl[aria-live]').text()).toContain('未分配余额¥4.33');
    await first.get('button').trigger('click');
    expect(paymentStore.rows[0]?.linkedLedgerKey).toBe('票123');
  } finally { view.unmount(); }
});

it('发票详情展示全部速记与付款，解除一笔只更新该笔', async () => {
  savePayments([row('甲', 80)]);
  saveDailyJournal([row('乙', 15)]);
  const link = add('甲', 'a', 80);
  updatePaymentInvoiceLink(link.id, { varianceAmount: -5, varianceReason: '未红冲扣款', note: '对账单' });
  add('乙', 'a', 15);
  const view = mount(InvoiceLedgerDetail, { props: { entry: { key: 'a', total: 100 } }, global: { stubs } });
  try {
    const section = view.get('[aria-label="关联付款凭证（M:N）"]');
    expect(section.text()).toContain('累计核销实付 ¥95.00 / 票面 ¥100.00');
    for (const text of ['2026-11-01', '供应商甲', '经手人乙', '-5.00', '未红冲扣款', '对账单']) expect(section.text()).toContain(text);
    await section.get('article button').trigger('click');
    expect(section.findAll('article')).toHaveLength(1);
    expect(section.text()).toContain('累计核销实付 ¥15.00');
    expect(paymentStore.rows[0]?.invoiceState).toBe('pending_invoice');
  } finally { view.unmount(); }
});

it('从第二张发票的详情追加付款凭证，再取消时保留第一张主票的附件', async () => {
  const file = new File(['synthetic'], '付款凭证.png');
  invoiceStore.supplements = [{ hash: 'voucher', name: file.name, fields: { attachmentType: '付款凭证附件' }, ledgerKey: 'a' }];
  invoiceActions.applyExpensePreview({ ledger: { a: { supplementHashes: ['voucher'] }, b: {} } });
  const appended = vi.spyOn(attachments, 'appendInvoiceSupplement').mockResolvedValue(true);
  vi.spyOn(attachments, 'getLedgerAttachment').mockImplementation(async key => {
    if (key === 'supplement:voucher') return { key, blob: file };
    return { key, supplements: invoiceStore.ledger[key]?.supplementHashes?.map(hash => ({ hash, blob: file, type: '付款凭证附件' })) };
  });
  const view = mount(InvoiceLedgerDetail, {
    props: { entry: { key: 'b' } }, global: { stubs: { ...stubs,
      UiTabs: { template: '<slot :item="{ value: \'others\' }" />' },
    } },
  });
  try {
    await view.get('[aria-label="选择付款凭证附件"]').setValue('voucher');
    await button(view, '关联附件').trigger('click');
    await flushPromises();
    expect(appended).toHaveBeenCalledWith('b', file, expect.objectContaining({ hash: 'voucher' }));
    expect(invoiceStore.supplements[0]?.ledgerKeys).toEqual(['a', 'b']);
    await view.get('[aria-label="选择其他附件"]').setValue('voucher');
    await button(view, '取消关联').trigger('click');
    await flushPromises();
    expect(invoiceStore.supplements[0]).toMatchObject({ ledgerKey: 'a', ledgerKeys: ['a'] });
    expect(invoiceStore.ledger.a?.supplementHashes).toEqual(['voucher']);
    expect(invoiceStore.ledger.b?.supplementHashes).toEqual([]);
  } finally { view.unmount(); }
});

it('费用汇总默认实付，切换票面保留独立付款和发票，同时排除红冲和重复速记', async () => {
  invoiceStore.ledger = { a: { total: 100 }, b: { total: 20 }, void: { total: 1000, invoiceStatus: '已作废' } };
  savePayments([row('p', 80), row('独立', 10)]);
  saveDailyJournal([row('p', 80, { transferredPaymentId: 'p' })]);
  const link = add('p', 'a', 80);
  updatePaymentInvoiceLink(link.id, { varianceAmount: -20, varianceReason: '质保金暂扣' });
  const sources = collectExpenseSummarySources(invoiceStore.ledger, paymentStore.rows, dailyJournalStore.rows);
  expect(sources.map(source => source.key)).toEqual(['a', 'b', '独立']);
  const view = mount(ExpenseDirectoryView, { global: { stubs: { ...stubs,
    UiTabs: { template: '<slot :item="{ value: \'summary\' }" />' },
    ExpenseSummaryDetails: { props: ['sources'], template: '<div>{{ sources[0].entry.total }} / {{ sources[0].groupedCents }}</div>' },
  } } });
  try {
    const basis = view.get<HTMLSelectElement>('[aria-label="汇总口径"]');
    expect(basis.element.value).toBe('paid');
    expect(view.get('tbody').text()).toContain('¥ 110.00');
    expect(view.text()).toContain('1 笔未红冲差额 · −¥20.00');
    await basis.setValue('invoice');
    expect(view.get('tbody').text()).toContain('¥ 130.00');
    expect(invoiceStore.ledger.a?.total).toBe(100);
    await basis.setValue('paid');
    expect(view.get('tbody').text()).toContain('¥ 110.00');
    await button(view, '查看明细').trigger('click');
    expect(view.text()).toContain('100 / 8000');
  } finally { view.unmount(); }
});

it('启动旧账套时自动迁移两个仓库，重新启动后保留已编辑的分配', async () => {
  const disk = new Map([
    ['invoiceLedger.v1', JSON.stringify({ a: { total: 20 }, b: { total: 15 } })],
    ['paymentRecords.v1', JSON.stringify([row('旧付款', 16, { linkedLedgerKey: 'a' })])],
    ['dailyJournal.v1', JSON.stringify([row('旧速记', 15, { linkedLedgerKey: 'b' })])],
  ]);
  async function boot() {
    vi.resetModules();
    const { installAppStorage } = await import('../../src/lib/app-storage');
    installAppStorage({ getItem: key => disk.get(key) ?? null, setItem: (key, value) => { disk.set(key, value); }, removeItem: key => { disk.delete(key); } });
    await import('../../src/lib/daily-journal-store');
    return import('../../src/lib/payment-invoice-links');
  }
  const first = await boot();
  expect(first.loadPaymentInvoiceLinks()).toMatchObject([{ paymentId: '旧付款', varianceAmount: -4 }, { paymentId: '旧速记', varianceAmount: 0 }]);
  first.updatePaymentInvoiceLink(first.loadPaymentInvoiceLinks()[0]!.id, { allocatedAmount: 12, note: '部分核销' });
  const snapshot = new Map(disk);
  const restarted = await boot();
  expect(restarted.loadPaymentInvoiceLinks()[0]).toMatchObject({ allocatedAmount: 12, note: '部分核销' });
  expect(disk).toEqual(snapshot);
});
