import assert from 'node:assert/strict';
import { validateStoredValues } from '../src/lib/app-storage.js';
import { expenseSummary } from '../src/lib/expense-summary.js';
import {
  buildDailyBookkeepingRecord,
  calcDraftLinesTotal,
  calcLineSubtotal,
  computeBookkeepingSummary,
  countPaymentExpense,
  entryCategoryOf,
  filterBookkeepingRecords,
  findMatchingLedgerInvoices,
  findPendingPaymentsForInvoice,
  formatLinesSummary,
  formatPayerMethod,
  groupRecordsByDate,
  isInflowPayment,
  isPendingInvoicePayment,
  linkPaymentToInvoice,
  needsPaymentEvidence,
  recentProjectsList,
  recordStatusCapsule,
  unlinkPaymentFromInvoice,
} from '../src/lib/bookkeeping.js';

// 1. 本地便携存储校验支持 bookkeepingPrefs.v1
assert.deepEqual(
  validateStoredValues({ 'bookkeepingPrefs.v1': '{"sidebarCollapsed":true,"recentProjects":["合和新城"]}' }),
  { 'bookkeepingPrefs.v1': '{"sidebarCollapsed":true,"recentProjects":["合和新城"]}' }
);
assert.throws(() => validateStoredValues({ 'bookkeepingPrefs.v1': '[]' }), /数据结构异常/);

// 2. 简易材料清单小计、实付抹零与摘要格式
const lines = [
  { purpose: '膨胀螺丝 M10', unit: '包', quantity: '10', unitPrice: '18.5' },
  { purpose: '角磨机切割片', unit: '片', quantity: '20', unitPrice: '4.5' },
];
assert.equal(calcLineSubtotal(lines[0]), 185);
assert.equal(calcLineSubtotal(lines[1]), 90);
assert.equal(calcDraftLinesTotal(lines), 275);
assert.equal(formatLinesSummary(lines), '膨胀螺丝 M10 10包×18.5 等 2 项');
assert.equal(formatPayerMethod('陈会计（公户）', '银行转账'), '陈会计(公户) · 银行转账');

// 支持抹零实付（明细275，实付270）
const siteRec = buildDailyBookkeepingRecord({
  kind: 'site_expense',
  date: '2026-11-28',
  payer: '赵东',
  paymentMethod: '微信',
  project: '合和新城',
  buyer: '广东瑞航建设工程有限公司',
  seller: '佛山市百兴五金机电商行',
  amount: '270',
  invoiceState: 'pending_invoice',
  lines,
});
assert.equal(siteRec.total, 270);
assert.equal(siteRec.lineTotal, 275);
assert.equal(siteRec.lines.length, 2);
assert.equal(isPendingInvoicePayment(siteRec), true);
assert.equal(needsPaymentEvidence(siteRec), true);
assert.equal(recordStatusCapsule(siteRec).label, '待收发票');

// 确认凭证后计入工地支出
const confirmedSiteRec = { ...siteRec, evidenceHash: 'hash-1', evidenceConfirmed: true };
assert.equal(countPaymentExpense(confirmedSiteRec), true);

// 3. 个人日常开销归集
const personalRec = buildDailyBookkeepingRecord({
  kind: 'personal_expense',
  date: '2026-11-26',
  payer: '赵东',
  paymentMethod: '微信',
  seller: '广州市第一人民医院',
  amount: '186.50',
  cashWithoutEvidence: true,
  lines: [{ purpose: '门诊医药费', unit: '次', quantity: '1', unitPrice: '186.5' }],
});
assert.equal(entryCategoryOf(personalRec), 'personal_expense');
assert.equal(personalRec.allocation, '个人报账');
assert.equal(personalRec.project, '赵东个人费用');
assert.equal(needsPaymentEvidence(personalRec), false);
assert.equal(countPaymentExpense(personalRec), true);

// 4. 备用金 / 回款 / 退款流入：冲抵垫资待报销净额，但绝不计入工地采购费用汇总
const inflowRec = buildDailyBookkeepingRecord({
  kind: 'inflow',
  inflowKind: '备用金拨入',
  date: '2026-11-27',
  payer: '赵东',
  paymentMethod: '银行转账',
  project: '合和新城',
  seller: '公司财务部',
  amount: '500.00',
});
assert.equal(isInflowPayment(inflowRec), true);
assert.equal(countPaymentExpense(inflowRec), false, '备用金流入不得计为采购支出');
assert.equal(needsPaymentEvidence(inflowRec), false);

const summary = computeBookkeepingSummary([confirmedSiteRec, personalRec, inflowRec], { month: '2026-11' });
assert.equal(summary.siteOut, 270);
assert.equal(summary.personalOut, 186.5);
assert.equal(summary.inflowTotal, 500);
assert.equal(summary.netAdvance, -43.5); // 270 + 186.5 - 500 = -43.5 (备用金结余 43.50)
assert.equal(summary.pendingInvoiceCount, 1);

// 5. 待收发票到票关联与防重复计费验证
const ledgerKey = '26442000000198887766';
const ledger = {
  [ledgerKey]: {
    key: ledgerKey,
    number: ledgerKey,
    date: '2026-11-29',
    seller: '佛山市百兴五金机电商行',
    buyer: '广东瑞航建设工程有限公司',
    project: '合和新城',
    allocation: '指定工地',
    total: 270,
    reimbursement: '未报销',
  },
};
const pendingHits = findPendingPaymentsForInvoice(ledger[ledgerKey], [confirmedSiteRec]);
assert.equal(pendingHits.length, 1);
const candInvoices = findMatchingLedgerInvoices(confirmedSiteRec, ledger);
assert.equal(candInvoices[0].key, ledgerKey);

const linkedSiteRec = linkPaymentToInvoice(confirmedSiteRec, ledgerKey);
assert.equal(linkedSiteRec.linkedLedgerKey, ledgerKey);
assert.equal(isPendingInvoicePayment(linkedSiteRec), false);
assert.equal(countPaymentExpense(linkedSiteRec), false, '关联主发票后付款流水自动退出费用汇总，防止双算');

// 验证与基础档案费用汇总联动：发票 + 已关联付款流水合并统计仅算 1 次 270 元
const combinedSources = [
  ledger[ledgerKey],
  ...[linkedSiteRec, personalRec, inflowRec].filter(countPaymentExpense),
];
const groupedSummary = expenseSummary(combinedSources, false, { groupBy: 'both' });
const siteGroup = groupedSummary.find(g => g.project === '合和新城');
assert.equal(siteGroup.total, 270, '合和新城总费用仅计 270 元，未发生重复累加');

const unlinked = unlinkPaymentFromInvoice(linkedSiteRec, true);
assert.equal(isPendingInvoicePayment(unlinked), true);

// 6. 按日分组排序与最近常用2个工地提取
const groups = groupRecordsByDate(filterBookkeepingRecords([confirmedSiteRec, personalRec, inflowRec], { month: '2026-11' }));
assert.deepEqual(groups.map(g => g.date), ['2026-11-28', '2026-11-27', '2026-11-26']);
assert.deepEqual(
  recentProjectsList(['合和新城', '利丰北1-4栋', '南沙项目'], ['利丰北1-4栋'], [confirmedSiteRec]),
  ['利丰北1-4栋', '合和新城']
);

console.log('每日记账：材料清单计算、抹零实付、备用金净额冲抵、个人归集、待收票关联防重及日期分组验证通过');
