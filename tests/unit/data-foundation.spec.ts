// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { mount, shallowMount } from '@vue/test-utils';
import ExpenseDirectoryView from '../../src/views/ExpenseDirectoryView.vue';
import ExpenseArchiveCard from '../../src/components/ExpenseArchiveCard.vue';
import SupplierView from '../../src/views/SupplierView.vue';
import { actions, store } from '../../src/store';
import { invoiceActions, invoiceStore, passesInvoiceFilters, type CurrentInvoice } from '../../src/invoiceStore';
import { useBuyerCheck } from '../../src/composables/useBuyerCheck';
import { installAppStorage } from '../../src/lib/app-storage';
import { cleanupDeletedLedgerReferences, renameArchiveEntry } from '../../src/lib/archive-cascade';
import { bookkeepingPrefs, computeBookkeepingSummary, filterBookkeepingRecords, saveBookkeepingPrefs } from '../../src/lib/bookkeeping';
import { dailyJournalStore, saveDailyJournal } from '../../src/lib/daily-journal-store';
import { normalizeCompanyEntity, normalizeEntityName, resolveArchiveAlias } from '../../src/lib/entity-resolver';
import { directory, resolveArchiveName, saveDirectory } from '../../src/lib/expense-directory';
import { expenseSummary } from '../../src/lib/expense-summary';
import { createBuyerChecker } from '../../src/lib/invoice-buyer-check';
import { intakeFingerprint, planRecognizedInvoice } from '../../src/lib/invoice-intake';
import { loadLedger } from '../../src/lib/invoice-ledger-state';
import { collectExpenseSummarySources, summarizeDailyJournal, summarizePaymentWorkbench } from '../../src/lib/ledger-metrics';
import { readLedgerTrashForChange } from '../../src/lib/ledger-trash';
import { paymentStore, savePayments } from '../../src/lib/payment-store';
import type { PaymentRow } from '../../src/lib/payment-types';
import { emptyPayment, emptyPurchase, emptySupplier, loadSuppliers, saveSuppliers, supplierStore } from '../../src/lib/supplier-directory';
import { dismissToast, toastState } from '../../src/lib/toast';

const storage = new Map<string, string>();
let failingKey = '';
const write = vi.fn((key: string, value: string) => {
  if (key === failingKey) throw new Error('模拟写入失败');
  storage.set(key, value);
});
const rule = { seller: '供方', buyer: '购方', project: '东区' };
const initialDirectory = JSON.stringify(directory);

function row(id: string, patch: Partial<PaymentRow> = {}): PaymentRow {
  return { id, total: 21, date: '2026-11-10', seller: '供方', project: '东区', buyer: '购方', ...patch };
}

function recognized(): CurrentInvoice {
  return {
    id: 'test', name: '测试.pdf', blob: new File([], '测试.pdf'), kind: 'pdf', sourcePath: '', sha256: '', sha256Short: '',
    fields: { number: '26440000000000000001', buyer: '购方简称', seller: '供方', date: '2026-11-10', type: '普通发票', docType: '增值税发票', amount: 20, tax: 1, total: 21 },
    pages: [], renderedPages: [], recognitionRegions: [], rawText: '', systemNote: '', status: 'done', note: '', error: '',
    previewStatus: '', rotation: 0, pageCount: 1, rendering: false, rotationTouched: false, rotationAuto: false,
    textGarbled: false, isTextPdf: true, include: true, includeTouched: false, history: {},
  };
}

beforeEach(async () => {
  storage.clear();
  failingKey = '';
  installAppStorage({ getItem: key => storage.get(key) ?? null, setItem: write, removeItem: key => { storage.delete(key); } });
  invoiceStore.invoices = [];
  invoiceStore.ledger = {};
  invoiceStore.ledgerTrash = [];
  invoiceStore.buyerFilter = '全部';
  paymentStore.rows = [];
  dailyJournalStore.rows = [];
  supplierStore.list = [];
  store.partitions = [{ id: 'default', name: '默认项目' }];
  saveDirectory({ ...JSON.parse(initialDirectory), buyers: ['购方'], projects: ['西区', '东区'], allocations: ['用途甲'], people: ['经手甲'],
    rules: [rule], aliases: [{ kind: 'buyers', name: '购方简称', target: '购方' }, { kind: 'projects', name: '东区旧称', target: '东区' }] });
  await nextTick();
  write.mockClear();
});

afterEach(async () => {
  failingKey = '';
  await nextTick();
  toastState.items.slice().forEach(item => dismissToast(item.id));
  installAppStorage(undefined);
});

it('统一全半角、空白、大小写和公司序号，精确档案优先，失效或跨类型别名保留原文', () => {
  expect(normalizeEntityName(null)).toBe('');
  expect(normalizeEntityName(0)).toBe('0');
  expect(normalizeEntityName(' Ａ b\t厂 ')).toBe('ab厂');
  expect(normalizeCompanyEntity(' Ａ b 厂 （１２） ')).toBe('ab厂');
  expect(normalizeCompanyEntity('厂(1)部')).toBe('厂(1)部');
  expect(resolveArchiveName('projects', ' 东 区 旧称 ')).toBe('东区');
  expect(resolveArchiveAlias('projects', '东区旧称', { ...directory, projects: ['东区旧称', '东区'] })).toBe('东区旧称');
  expect(resolveArchiveAlias('projects', ' 东区旧称 ', { ...directory, projects: [] })).toBe(' 东区旧称 ');
  expect(resolveArchiveName('buyers', '东区旧称')).toBe('东区旧称');
});

it('档案别名贯通购买方排查、工作区筛选、入账和同号核对', () => {
  const inv = recognized();
  expect(createBuyerChecker(directory.buyers)(inv.fields)).toBe('unmatched');
  const check = useBuyerCheck([inv.fields]);
  expect(check.counts.value.issues).toBe(0);
  invoiceStore.buyerFilter = '购方';
  expect(passesInvoiceFilters(inv)).toBe(true);
  const plan = planRecognizedInvoice({}, inv, directory.buyers, directory.aliases);
  invoiceStore.ledger = { [plan.key]: { ...plan.ledger[plan.key], buyer: '购方' } };
  expect(invoiceActions.intakeDecision(inv).state).toBe('ready');
  inv.fields.seller = '不同供方';
  expect(invoiceActions.intakeDecision(inv).label).toBe('同号信息冲突');
  saveDirectory({ ...directory, aliases: [] });
  expect(check.counts.value.issues).toBe(1);
  expect(passesInvoiceFilters(inv)).toBe(false);
});

it('归属建议仅在确认采用时写入草稿，已有归属或多条规则时不覆盖', () => {
  const inv = recognized();
  const fingerprint = intakeFingerprint(inv);
  expect(invoiceActions.suggestedAllocation(inv)).toEqual(rule);
  expect(intakeFingerprint(inv)).toBe(fingerprint);
  saveDirectory({ ...directory, rules: [rule, { ...rule, project: '西区' }] });
  expect(invoiceActions.suggestedAllocation(inv)).toBeNull();
  saveDirectory({ ...directory, rules: [rule] });
  invoiceStore.ledger = { [inv.fields.number!]: { allocation: '公司开支' } };
  expect(invoiceActions.suggestedAllocation(inv)).toBeNull();
  invoiceStore.ledger = {};
  inv.assignmentDraft = { payer: '经手甲' };
  invoiceActions.adoptSuggestedAllocation(inv);
  expect(inv.assignmentDraft).toEqual({ payer: '经手甲', project: '东区', allocation: '指定工地' });
  expect(inv.fields.project).toBeUndefined();
  expect(invoiceActions.suggestedAllocation(inv)).toBeNull();
});

function seedReferences() {
  const assigned = { project: '东区', projectAllocations: [{ project: '东区', total: 10 }, { project: '西区', total: 11 }],
    buyer: '购方', allocation: '用途甲', payer: '经手甲', reimburser: '经手甲', expenseOwner: '经手甲' };
  invoiceActions.applyExpensePreview({ ledger: { bill: assigned, other: { project: '西区' } } });
  savePayments([row('pay', assigned)]);
  saveDailyJournal([row('journal', assigned)]);
  saveSuppliers([{ ...emptySupplier(), name: '供方', project: '东区', purchases: [{ ...emptyPurchase(), site: '东区' }], payments: [{ ...emptyPayment(), site: '东区' }] }]);
  saveBookkeepingPrefs({ recentProjects: ['东区', '南区'], lastPayer: '财务' });
}

function snapshot() {
  return JSON.stringify([directory, invoiceStore.ledger, paymentStore.rows, dailyJournalStore.rows, supplierStore.list, store.partitions, bookkeepingPrefs]);
}

describe('档案级联', () => {
  it('保留档案顺序与分区 ID，同步分摊、供应商子记录、规则、别名和最近工地', async () => {
    seedReferences();
    const partition = store.partitions.find(p => p.name === '东区')!;
    expect(renameArchiveEntry('projects', '东区', ' 南区 ')).toEqual({
      kind: 'projects', oldValue: '东区', newValue: '南区', updatedInvoices: 1, updatedPayments: 1, updatedJournals: 1,
      updatedSuppliers: 1, updatedRules: 1, updatedAliases: 1,
    });
    expect(directory.projects).toEqual(['西区', '南区']);
    expect(resolveArchiveName('projects', '东区旧称')).toBe('南区');
    expect(directory.rules[0]?.project).toBe('南区');
    expect(bookkeepingPrefs.recentProjects).toEqual(['南区']);
    for (const record of [loadLedger().bill, paymentStore.rows[0], dailyJournalStore.rows[0]]) {
      expect(record).toMatchObject({ project: '南区', projectAllocations: [{ project: '南区', total: 10 }, { project: '西区', total: 11 }] });
    }
    expect(loadSuppliers()[0]).toMatchObject({ project: '南区', purchases: [{ site: '南区' }], payments: [{ site: '南区' }] });
    actions.renamePartition(partition.id, '新南区');
    await nextTick();
    expect(partition.name).toBe('新南区');
    expect(store.partitions.filter(p => p.name === '新南区')).toHaveLength(1);
    expect(JSON.parse(storage.get('deliveryPartitions.v1')!)).toEqual(store.partitions);
    expect(loadLedger().bill?.project).toBe('新南区');
    expect(paymentStore.rows[0]?.project).toBe('新南区');
  });

  it('购买方、人员与归属只更新各自对应的字段', () => {
    seedReferences();
    renameArchiveEntry('buyers', '购方', '新购方');
    renameArchiveEntry('people', '经手甲', '经手乙');
    renameArchiveEntry('allocations', '用途甲', '新用途');
    for (const record of [loadLedger().bill, paymentStore.rows[0], dailyJournalStore.rows[0]]) {
      expect(record).toMatchObject({ buyer: '新购方', payer: '经手乙', reimburser: '经手乙', expenseOwner: '经手乙', allocation: '新用途', project: '东区' });
    }
    expect(resolveArchiveName('buyers', '购方简称')).toBe('新购方');
    expect(directory.rules[0]?.buyer).toBe('新购方');
  });

  it.each([['东区', ' '], ['东区', '东区'], ['不存在', '新名称'], ['东区', ' 西 区 '], ['东区', ' 东 区旧称 ']])(
    '拒绝无效改名「%s」到「%s」，不落盘', (oldName, nextName) => {
      expect(() => renameArchiveEntry('projects', oldName, nextName)).toThrow();
      expect(write).not.toHaveBeenCalled();
    });

  it.each(['invoiceLedger.v1', 'paymentRecords.v1', 'dailyJournal.v1', 'supplierDb.v1', 'bookkeepingPrefs.v1', 'deliveryPartitions.v1', 'expenseDirectory.v1'])(
    '%s 写入失败后，内存与持久化恢复到改名前', async key => {
      seedReferences();
      const before = snapshot(), stored = new Map(storage);
      failingKey = key;
      expect(() => renameArchiveEntry('projects', '东区', '南区')).toThrow('模拟写入失败');
      await nextTick();
      expect(snapshot()).toBe(before);
      expect(storage).toEqual(stored);
    });
});

it('移入回收站只解除实际删除的发票绑定，重复清理不写入', () => {
  invoiceActions.applyExpensePreview({ ledger: { bill: { number: 'bill' }, keep: { number: 'keep' } } });
  savePayments([row('pay', { linkedLedgerKey: 'bill', invoiceState: 'linked_invoice' }), row('other', { linkedLedgerKey: 'keep' })]);
  saveDailyJournal([row('journal', { linkedLedgerKey: 'bill', invoiceState: 'linked_invoice' })]);
  const result = invoiceActions.deleteLedgerEntries(['bill', 'bill', 'absent']);
  expect(result.changed).toBe(1);
  expect(result.warning).toContain('1 笔付款、1 笔速记');
  expect(readLedgerTrashForChange()[0]?.key).toBe('bill');
  expect(Object.keys(loadLedger())).toEqual(['keep']);
  for (const key of ['paymentRecords.v1', 'dailyJournal.v1']) {
    expect(JSON.parse(storage.get(key)!)[0]).toMatchObject({ linkedLedgerKey: '', invoiceState: 'pending_invoice' });
  }
  expect(paymentStore.rows[1]?.linkedLedgerKey).toBe('keep');
  write.mockClear();
  expect(cleanupDeletedLedgerReferences(['bill'])).toEqual({ unlinkedPayments: 0, unlinkedJournals: 0 });
  expect(write).not.toHaveBeenCalled();
});

it('解绑写入失败时恢复台账、回收站和已处理的付款', () => {
  invoiceActions.applyExpensePreview({ ledger: { bill: {} } });
  savePayments([row('pay', { linkedLedgerKey: 'bill' })]);
  saveDailyJournal([row('journal', { linkedLedgerKey: 'bill' })]);
  failingKey = 'dailyJournal.v1';
  expect(() => invoiceActions.deleteLedgerEntries(['bill'])).toThrow('模拟写入失败');
  expect(loadLedger()).toEqual({ bill: {} });
  expect(invoiceStore.ledger).toEqual(loadLedger());
  expect(readLedgerTrashForChange()).toEqual([]);
  expect(storage.has('invoiceLedgerTrash.v1')).toBe(false);
  expect(paymentStore.rows[0]?.linkedLedgerKey).toBe('bill');
  expect(JSON.parse(storage.get('paymentRecords.v1')!)[0].linkedLedgerKey).toBe('bill');
});

it('汇总按标准名合并分摊，筛选标准名或别名均可追溯每一分钱', () => {
  const entries = [{ buyer: '购方简称', total: 10, allocation: '多工地分配', projectAllocations: [
    { project: '东区旧称', total: 3.15 }, { project: '东区', total: 4.2 },
  ] }, { buyer: '购方', total: 1.05, project: '东区' }];
  const resolveProject = (name: string) => resolveArchiveName('projects', name);
  const options = { groupBy: 'project', resolveProject, resolveBuyer: (name: string) => resolveArchiveName('buyers', name) };
  for (const projectFilter of ['东区', '东区旧称']) {
    expect(expenseSummary(entries, false, { ...options, projectFilter })).toMatchObject([{ buyer: '购方', project: '东区', count: 2, cents: 840 }]);
    expect(filterBookkeepingRecords([row('1'), row('2', { project: '东区旧称' }), row('3', { project: '西区' })], { projectFilter, resolveProject }).map(r => r.id)).toEqual(['1', '2']);
  }
  expect(expenseSummary(entries, false, options).find(r => r.project === '待分配')?.cents).toBe(265);
});

it('已转付款的速记和已关联发票的付款遵循各视图统计口径，旧接口维持旧口径', () => {
  const payment = row('pay', { evidenceConfirmed: true }), linked = row('linked', { linkedLedgerKey: 'bill' });
  const transferred = row('journal', { transferredPaymentId: 'pay', invoiceState: 'pending_invoice' });
  const personal = row('personal', { entryCategory: 'personal_expense', cashWithoutEvidence: true, total: 3 });
  const inflow = row('in', { direction: 'inflow', total: 8 });
  const rows = [payment, linked, transferred, personal, inflow];
  expect(computeBookkeepingSummary(rows)).toMatchObject({ siteOut: 63, unreimbursedOut: 66, pendingInvoiceCount: 1 });
  expect(summarizeDailyJournal(rows, '2026-11')).toMatchObject({ siteOut: 42, personalOut: 3, unreimbursedOut: 24, netAdvance: 16, pendingInvoiceCount: 0 });
  expect(summarizePaymentWorkbench([payment, linked, personal, inflow])).toMatchObject({ siteOut: 42, unreimbursedOut: 24, netAdvance: 16 });
  expect(filterBookkeepingRecords([payment, linked, personal, inflow], { reimbursementFilter: 'unreimbursed', excludeLinkedFromUnreimbursed: true })
    .map(r => r.id)).toEqual(['pay', 'personal']);
  expect(collectExpenseSummarySources({ bill: { total: 21 } }, [payment, linked, inflow], [transferred, personal])
    .map(({ kind, key }) => [kind, key])).toEqual([['invoice', 'bill'], ['payment', 'pay'], ['journal', 'personal']]);
});

it('行内改名支持取消、去除首尾空白和区分同名档案类型', async () => {
  const wrapper = mount(ExpenseArchiveCard, { props: { title: '档案', stats: {}, groups: [
    { kind: 'projects', label: '工地', names: ['甲'] }, { kind: 'allocations', label: '归属', names: ['甲'] },
  ] }, global: { stubs: { MiddleEllipsis: true } } });
  const rename = () => wrapper.findAll('button[aria-label="重命名档案 甲"]')[1]!.trigger('click');
  await rename();
  await wrapper.get('input[aria-label="重命名 甲"]').trigger('keydown.esc');
  expect(wrapper.emitted('rename')).toBeUndefined();
  await rename();
  const input = wrapper.get('input[aria-label="重命名 甲"]');
  await input.setValue('  新甲 ');
  await wrapper.get('li form').trigger('submit');
  expect(wrapper.emitted('rename')).toEqual([['allocations', '甲', '新甲']]);
  wrapper.unmount();
});

it('档案页确认后才级联改名，取消保留原名称，成功反馈包含受影响记录数', async () => {
  seedReferences();
  const wrapper = mount(ExpenseDirectoryView, { global: {
    stubs: {
      ConfirmAction: { props: ['request'], emits: ['answer'],
        template: `<div v-if="request"><span>{{ request.message }}</span><button class="accept" @click="$emit('answer', true)">确认</button><button class="decline" @click="$emit('answer', false)">取消</button></div>` },
      DirectoryRecordsDialog: true, ExpenseSummaryDetails: true, DirectoryTransfer: true, ExpenseAssignmentImport: true,
      MiddleEllipsis: true, UiTag: true,
    },
  } });
  await wrapper.findAll('button[role="tab"]').find(b => b.text().includes('档案维护'))!.trigger('click');
  await wrapper.findAll('.alist button.ar').find(b => b.text().includes('东区'))!.trigger('click');
  async function propose() {
    const input = wrapper.findAll('label').find(l => l.text().includes('工地名称'))!.get('input');
    await input.setValue('南区');
    await wrapper.findAll('button').find(b => b.text().includes('保存修改'))!.trigger('click');
  }
  await propose();
  expect(wrapper.text()).toContain('将“东区”改为“南区”');
  await wrapper.get('.decline').trigger('click');
  expect(loadLedger().bill?.project).toBe('东区');
  await propose();
  await wrapper.get('.accept').trigger('click');
  await vi.waitFor(() => expect(loadLedger().bill?.project).toBe('南区'));
  expect(toastState.items.at(-1)?.message).toContain('1 张发票、1 笔付款、1 笔速记、1 家分供方');
  wrapper.unmount();
});

it('分供方收集支持纯历史台账，也合并当前已识别发票并按名称去重', async () => {
  invoiceActions.applyExpensePreview({ ledger: { a: { seller: '台账供方' } } });
  const wrapper = shallowMount(SupplierView, { global: { stubs: {
    SupplierForm: true, SupplierDetail: true, ImportFileDialog: true, ConfirmAction: true, MiddleEllipsis: true,
  } } });
  const collect = wrapper.findAll('button').find(button => button.text().includes('收集'))!;
  await collect.trigger('click');
  expect(loadSuppliers().map(s => s.name)).toEqual(['台账供方']);
  const inv = recognized();
  invoiceStore.invoices = [inv, { ...inv, fields: { seller: '台账供方' } }, { ...inv, status: 'idle', fields: { seller: '草稿' } }];
  await collect.trigger('click');
  expect(loadSuppliers().map(s => s.name)).toEqual(['台账供方', '供方']);
  const child = { ...emptySupplier(), name: '子供方', parentSupplier: '台账供方' };
  saveSuppliers([...supplierStore.list, child]);
  saveSuppliers(supplierStore.list.map(s => s.name === '台账供方' ? { ...s, name: '供方新名' } : s));
  expect(loadSuppliers().find(s => s.id === child.id)?.parentSupplier).toBe('供方新名');
  wrapper.unmount();
});
