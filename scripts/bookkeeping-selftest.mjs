import assert from 'node:assert/strict';
import { validateStoredValues } from '../src/lib/app-storage.ts';
import { countJournalExpense, transferJournalRecordsToPayments } from '../src/lib/daily-journal-store.ts';
import { expenseSummary } from '../src/lib/expense-summary.ts';
import {
  buildDailyBookkeepingRecord,
  buildRowEvidenceOptions,
  calcDraftLinesTotal,
  calcLineSubtotal,
  checkReimbursementEligibility,
  classifyImportRow,
  collectClaimedEvidenceMap,
  collectSavedEvidenceHashes,
  computeBookkeepingSummary,
  countPaymentExpense,
  effectivePaymentMethod,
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
  paginateRecords,
  planBatchReimbursement,
  recentProjectsList,
  recordStatusCapsule,
  unlinkPaymentFromInvoice,
} from '../src/lib/bookkeeping.ts';

// 1. 本地便携存储校验支持 bookkeepingPrefs.v1 与 dailyJournal.v1
assert.deepEqual(
  validateStoredValues({
    'bookkeepingPrefs.v1': '{"sidebarCollapsed":true,"recentProjects":["合和新城"]}',
    'dailyJournal.v1': '[]',
  }),
  {
    'bookkeepingPrefs.v1': '{"sidebarCollapsed":true,"recentProjects":["合和新城"]}',
    'dailyJournal.v1': '[]',
  }
);
assert.throws(() => validateStoredValues({ 'dailyJournal.v1': '{}' }), /数据结构异常/);

// 2. 简易材料清单小计、抹零实付、现金免凭自动切为现金
const lines = [
  { purpose: '膨胀螺丝 M10', unit: '包', quantity: '10', unitPrice: '18.5' },
  { purpose: '角磨机切割片', unit: '片', quantity: '20', unitPrice: '4.5' },
];
assert.equal(calcLineSubtotal(lines[0]), 185);
assert.equal(calcDraftLinesTotal(lines), 275);
assert.equal(formatLinesSummary(lines), '膨胀螺丝 M10 10包×18.5 等 2 项');
assert.equal(formatPayerMethod('陈会计（公户）', '银行转账'), '陈会计(公户) · 银行转账');

const cashDraftRec = buildDailyBookkeepingRecord({
  kind: 'site_expense',
  date: '2026-11-28',
  payer: '赵东',
  paymentMethod: '微信', // 勾选现金免凭后必须自动覆盖为现金
  cashWithoutEvidence: true,
  project: '合和新城',
  seller: '萧总',
  amount: '3000',
});
assert.equal(cashDraftRec.paymentMethod, '现金', '勾选现金免凭必须自动设为现金支付方式');
assert.equal(effectivePaymentMethod({ recordType: '现金无凭证', paymentMethod: '' }), '现金', '历史导入现金无凭证默认方式为现金');

// 3. 报销前置必填校验：现金免凭或普通支出缺付款人/使用工地禁止设为已报销
const incompleteCash = {
  id: 'c1',
  date: '2026-09-20',
  seller: '萧总',
  total: 3000,
  recordType: '现金无凭证',
  cashWithoutEvidence: true,
  payer: '',
  project: '',
};
const gate1 = checkReimbursementEligibility(incompleteCash);
assert.equal(gate1.ok, false);
assert.match(gate1.reason, /付款人、使用工地/);

const completeCash = { ...incompleteCash, id: 'c2', payer: '赵东', project: '合和新城' };
assert.equal(checkReimbursementEligibility(completeCash).ok, true);

// 分页与分批报销拦截检查
const thirtyRows = Array.from({ length: 25 }, (_, i) => ({
  ...completeCash,
  id: `p_${i + 1}`,
  total: 100,
}));
const page1 = paginateRecords(thirtyRows, 1, 20);
assert.equal(page1.items.length, 20);
assert.equal(page1.totalPages, 2);

const batchPlan = planBatchReimbursement([incompleteCash, completeCash], ['c1', 'c2'], '已报销');
assert.equal(batchPlan.eligible.length, 1);
assert.equal(batchPlan.eligible[0].id, 'c2');
assert.equal(batchPlan.blocked.length, 1);
assert.equal(batchPlan.blocked[0].record.id, 'c1');
assert.equal(batchPlan.totalAmount, 3000);

// 4. 每日记账独立存储与归档转入付款台账防双算验证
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
  evidenceHash: 'hash-1',
  evidenceConfirmed: true,
  lines,
});
assert.equal(countJournalExpense(siteRec), true);
const transferRes = transferJournalRecordsToPayments([siteRec.id], [siteRec], []);
assert.equal(transferRes.transferred.length, 1);
assert.equal(countJournalExpense(transferRes.nextJournal[0]), false, '转入付款台账后每日记账原记录不再重复计费');
assert.equal(countPaymentExpense(transferRes.nextPayments[0]), true, '由付款台账承接唯一费用统计');

// 5. 导入配图核对：已匹配照片排他隐藏、右上角未勾选文件池、已配平自动归类
const allFiles = [
  { hash: 'h0', file: { name: '电网698.png' }, fields: { date: '2026-09-17', seller: '广东电网', total: 698.22, kind: 'payment' } },
  { hash: 'h1', file: { name: '燃气265.png' }, fields: { date: '2026-09-20', seller: '新奥燃气', total: 265, kind: 'payment' } },
  { hash: 'h2', file: { name: '已存历史图.png' }, fields: { date: '2026-09-01', seller: '旧商户', total: 50, kind: 'payment' } },
  { hash: 'h3', file: { name: '未分配备用图.png' }, fields: { date: '2026-09-25', seller: '其他五金', total: 88, kind: 'payment' } },
];
const savedHashes = collectSavedEvidenceHashes([{ id: 'old', evidenceHash: 'h2' }]);
const rowPower = { record: { id: 'r_power', date: '2026-09-17', seller: '广东电网', total: 698.22 }, canImport: true, candidates: [{ file: allFiles[0], hint: '匹配' }] };
const rowGas = {
  record: { id: 'r_gas', recordType: '阶段汇总', dateRange: '2026-03-02至2026-11-16', seller: '新奥燃气', total: 265 },
  canImport: true,
  // 即使阶段汇总原本捞出了 h0(电网)、h1(燃气)、h2(历史已存)
  candidates: [{ file: allFiles[0], hint: '阶段候选' }, { file: allFiles[1], hint: '阶段候选' }, { file: allFiles[2], hint: '阶段候选' }],
};
const selMap = {
  r_power: [{ index: 0, kind: '付款凭证', omit: [] }], // h0 已被电网勾选关联！
  r_gas: [],
};
const claimed = collectClaimedEvidenceMap([rowPower, rowGas], id => selMap[id] || []);
assert.equal(classifyImportRow(rowPower, selMap.r_power, allFiles), 'ready', '电网金额已配平自动归为就绪');
assert.equal(classifyImportRow(rowGas, selMap.r_gas, allFiles), 'pending');

const gasOptionsBefore = buildRowEvidenceOptions({
  record: rowGas.record,
  candidates: rowGas.candidates,
  choices: selMap.r_gas,
  allFiles,
  claimedByIndex: claimed,
  savedHashes,
  showUnassigned: false,
});
assert.deepEqual(
  gasOptionsBefore.visibleList.map(x => x.index),
  [1],
  '已被电网关联的 h0 和已在历史台账的 h2 绝不在燃气候选中重复出现'
);
assert.deepEqual(
  gasOptionsBefore.unassignedList.map(x => x.index),
  [3],
  '右上角「未勾选文件」仅包含真正尚未被任何行选中的空闲文件 h3'
);

// 当燃气勾选上 h1(265元) 金额配平后，不再弹出多余候选，且自动归入 ready
selMap.r_gas = [{ index: 1, kind: '付款凭证', omit: [] }];
assert.equal(classifyImportRow(rowGas, selMap.r_gas, allFiles), 'ready', '配平后自动归入已配平就绪，不再停留在待处理');

// 6. 备用金冲抵、个人开销与待收发票关联防重验证
const personalRec = buildDailyBookkeepingRecord({
  kind: 'personal_expense',
  date: '2026-11-26',
  payer: '赵东',
  seller: '市人民医院',
  amount: '186.50',
  cashWithoutEvidence: true,
});
const inflowRec = buildDailyBookkeepingRecord({
  kind: 'inflow',
  inflowKind: '备用金拨入',
  date: '2026-11-27',
  payer: '赵东',
  seller: '公司财务部',
  amount: '500.00',
});
assert.equal(isInflowPayment(inflowRec), true);
assert.equal(countPaymentExpense(inflowRec), false);
const summary = computeBookkeepingSummary([siteRec, personalRec, inflowRec], { month: '2026-11' });
assert.equal(summary.netAdvance, -43.5);
assert.equal(recordStatusCapsule(siteRec).label, '待收发票');

const invKey = '26442000000198887766';
const ledger = {
  [invKey]: { key: invKey, number: invKey, date: '2026-11-29', seller: '佛山市百兴五金机电商行', project: '合和新城', allocation: '指定工地', total: 270 },
};
assert.equal(findPendingPaymentsForInvoice(ledger[invKey], [siteRec]).length, 1);
assert.equal(findMatchingLedgerInvoices(siteRec, ledger)[0].key, invKey);
const linkedRec = linkPaymentToInvoice(siteRec, invKey);
assert.equal(isPendingInvoicePayment(linkedRec), false);
assert.equal(countPaymentExpense(linkedRec), false);
const grouped = expenseSummary([ledger[invKey], ...[linkedRec].filter(countPaymentExpense)], false, { groupBy: 'both' });
assert.equal(grouped.find(g => g.project === '合和新城').total, 270);
assert.equal(isPendingInvoicePayment(unlinkPaymentFromInvoice(linkedRec, true)), true);
assert.equal(groupRecordsByDate(filterBookkeepingRecords([siteRec, personalRec, inflowRec], { month: '2026-11' })).length, 3);
assert.equal(recentProjectsList(['合和新城', '利丰北1-4栋'], ['利丰北1-4栋'], [siteRec]).length, 2);

console.log('全部10项反馈规则：独立每日记账、现金免凭联动、报销必填校验、分页报销、排他配图隐藏与配平归类验证通过');
