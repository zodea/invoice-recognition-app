import type { ArchiveAlias } from './expense-types.ts';
import { resolveArchiveAlias } from './entity-resolver.ts';
import type { InvoiceFact, InvoiceDocument, Ledger } from './invoice-domain.ts'
import { createBuyerChecker, normalizeBuyerName, buyerCheckLabels } from './invoice-buyer-check.ts';
import { standaloneDocumentType } from './document-kind.ts';
import { invoiceProblems } from './invoice-review.ts';
import { historyStatus, ledgerKey } from './invoice-ledger-state.ts';
import {supplementType} from './invoice-supplements.ts';
import {isMultiProject, projectAllocationState} from './invoice-allocation.ts';

export type BuyerChecker = (entry?: InvoiceFact) => string;
const checkLabels: Readonly<Partial<Record<string, string>>> = buyerCheckLabels;

export function receiptType(fields: InvoiceFact = {}) {
  return standaloneDocumentType(fields) || ([fields.docType, fields.type].find(value => ['货物运输凭证', '收款凭证', '其他票据'].includes(value || '')) || '');
}
export function intakeFingerprint(inv: InvoiceDocument) {
  return JSON.stringify([inv.fields, inv.assignmentDraft || null, inv.expenseTag || '', !!inv.expenseTagSet]);
}
export function intakeDecision(inv: InvoiceDocument, buyers: readonly string[], ledger: Ledger = {}, aliases: readonly ArchiveAlias[] = [], checkBuyer?: BuyerChecker) {
  if (inv.linkedLedgerKey) return { state: 'linked', label: '已关联主发票', reason: '作为附件保留，不重复计入费用。' };
  if (inv.supplementHash) return {state:'attachment-saved',label:'附件已保存，待匹配',reason:'原件已独立保存；主票到齐后自动匹配，附件不计入费用。'};
  if (inv.paymentId) return { state: 'payment-saved', label: '已转付款凭证', reason: '请到付款凭证核对原件和费用归属。' };
  if (inv.status !== 'done') return { state: 'unrecognized', label: '待识别', reason: '请先完成识别。' };
  if (inv.fields?.direction === 'income') return { state: 'review', label: '收款记录待核对', reason: '原件为收款或退款入账，不能作为付款支出，请核对对应业务。' };
  if (supplementType(inv.fields)) return {state:'supplement',label:'发票附件',reason:'保存原件并自动匹配主发票，附件不另计费；没有主票时先保留等待。'};
  if (inv.assignmentDraft?.allocation === '指定工地' && !inv.assignmentDraft.project)
    return { state:'review',label:'请选择工地',reason:'费用归属为指定工地，请在识别详情选择工地。' };
  if (isMultiProject(inv.assignmentDraft)) {
    const { errors } = projectAllocationState({ ...inv.assignmentDraft, total: inv.fields.total });
    if (errors.length) return { state:'review',label:'工地分摊待核对',reason:errors.join('；') };
  }
  if (inv.otherReceiptConfirmed || receiptType(inv.fields)) return { state: 'receipt', label: '其他票据', reason: '保存到付款凭证，不进入历史进项台账。' };
  const match = (checkBuyer ?? createBuyerChecker(buyers, aliases))(inv.fields);
  if (match !== 'matched') return { state: 'review', label: '需要核对', reason: (checkLabels[match] ?? buyerCheckLabels.unmatched)+'，请核对购买方或标记为其他票据。' };
  const problems = invoiceProblems(inv.fields);
  if (problems.length) return { state: 'review', label: '需要核对', reason: problems.join('；') };
  const previous = ledger[ledgerKey(inv)];
  const buyerKey = (value?: string) => normalizeBuyerName(resolveArchiveAlias('buyers', value || '', { buyers, aliases }));
  if (previous && (historyStatus(ledger, inv).needsReview ||
    (previous.buyer && buyerKey(previous.buyer) !== buyerKey(inv.fields.buyer)) ||
    (previous.seller && normalizeBuyerName(previous.seller) !== normalizeBuyerName(inv.fields.seller)))) {
    return { state: 'review', label: '同号信息冲突', reason: '同号码历史发票的日期、金额、代码或买卖方不一致，请在历史台账对照原件，不能直接覆盖。' };
  }
  if (!inv.manualEditPending && inv.savedFingerprint === intakeFingerprint(inv) && previous) return { state: 'saved', label: '已保存到台账', reason: '原件已关联。' };
  return { state: 'ready', label: '可直接入账', reason: '购买方已在档案中，号码、日期和金额检查通过，可保存到历史进项台账。' };
}
export function canEnterLedger(inv: InvoiceDocument, buyers: readonly string[], ledger: Ledger = {}, aliases: readonly ArchiveAlias[] = [], checkBuyer?: BuyerChecker) {
  return ['ready', 'saved'].includes(intakeDecision(inv, buyers, ledger, aliases, checkBuyer).state);
}
export function planRecognizedInvoice(ledger: Ledger, inv: InvoiceDocument, buyers: readonly string[], aliases: readonly ArchiveAlias[] = [], checkBuyer?: BuyerChecker) {
  const decision = intakeDecision(inv, buyers, ledger, aliases, checkBuyer);
  if (!['ready','saved'].includes(decision.state)) throw new Error(decision.reason);
  const fields = inv.fields, key = ledgerKey(inv), previous = ledger[key];
  const base = { ...fields, key, number: String(fields.number).replace(/\s/g, ''), service: fields.service || fields.category || '', firstSeen: new Date().toISOString().slice(0,10), verified: false, printed: false, batches: [], reimbursement: '未核对' };
  // 保存识别结果不表示已经打印、抵税或报销；已有人工/官方字段优先。
  const entry = previous ? { ...base, ...Object.fromEntries(Object.entries(previous).filter(([,value]) => value !== '' && value != null)) } : base;
  if (inv.assignmentDraft) {
    if (previous?.allocation === '多工地分配' && ('allocation' in inv.assignmentDraft || 'project' in inv.assignmentDraft)) throw Error('此票已按多工地分摊，请在历史台账核对分配。');
    Object.assign(entry, inv.assignmentDraft);
  }
  if (inv.expenseTagSet || !entry.expenseTagSet) { entry.expenseTag = inv.expenseTag || entry.expenseTag || ''; entry.expenseTagSet = !!inv.expenseTagSet; }
  return { ledger: { ...ledger, [key]: entry }, key };
}
