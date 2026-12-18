import { planPaymentAttachments } from './lib/payment-batch-matching.ts';
import { linkPaymentFile } from './lib/payment-attachments.ts';
import { parsePaymentEvidence, parsePaymentTransactions } from './lib/payment-evidence.ts';
import { cleanupDeletedLedgerReferences } from './lib/archive-cascade.ts';
import { appStorage } from './lib/app-storage.ts';
import { appSettings } from './lib/app-settings.ts';
import { syncInvoiceArchive } from './lib/invoice-local-archive.ts';
import { beginFileWrite } from './lib/local-data.ts';
import { intakeDecision, intakeFingerprint, canEnterLedger, planRecognizedInvoice, receiptType } from './lib/invoice-intake.ts';
import type { BuyerChecker } from './lib/invoice-intake.ts';
import { directoryBuyerChecker } from './composables/useBuyerCheck.ts';
import { transferReceipt } from './lib/receipt-transfer.ts';
import { fileHash, isPdf } from './lib/file-utils.ts';
import { paymentStore, savePayments } from './lib/payment-store.ts';
import { dailyJournalStore } from './lib/daily-journal-store.ts';
import { effectivePaymentInvoiceLinks, invoicePaymentStats, paymentInvoiceLinkStore, type PaymentInvoiceLink } from './lib/payment-invoice-links.ts';
import { inferInvoiceAccountBook, invoiceSettlementBadge, type AccountBook } from './lib/account-book.ts';
import { getLedgerAttachment, saveLedgerAttachment, saveLedgerAttachmentsIfMissingBatch, appendInvoiceSupplement } from './lib/ledger-attachments.ts';
import { withProjectAllocation, isMultiProject, projectAllocationState } from './lib/invoice-allocation.ts';
import { directory, saveDirectory, resolveArchiveName, suggestAllocation } from './lib/expense-directory.ts';
import { planTrashPurge, persistTrashPurge, readTrashCleanupQueue, cleanupPurgedAttachments } from './lib/ledger-trash-purge.ts';
import { deleteUnusedLedgerAttachments } from './lib/ledger-attachments.ts';
import { ledgerTrashKey, loadLedgerTrash, readLedgerTrashForChange, moveLedgerToTrash, restoreLedgerFromTrash, persistLedgerTransition } from './lib/ledger-trash.ts';
import { normalizeBuyerName } from './lib/invoice-buyer-check.ts';
import { invoiceProblems } from "./lib/invoice-review.ts";
import { findLowConfidenceInvoiceFields, recheckSuspectRegions } from './lib/ocr-confidence-guard.ts';
import type { OcrFrame, OcrRegion, OcrTable } from './lib/ocr.ts';
import { computed, reactive, markRaw, watch } from "vue";
import { rotateImageUrl, imgNaturalSize } from './lib/image-utils.ts';
import { basePrintRotation, planSlots, resolvePageRotation } from './lib/print-layout.ts';
import { pdfPrintPageDimensions } from './lib/invoice-layout.ts';
import { discardFilePreviews } from './lib/preview-cache.ts';
import * as ocrCache from './lib/ocr-cache.ts';
import * as ocr from "./lib/ocr";
import { applyParsedInvoiceFields } from "./lib/invoice-fields";
import { applyInvoiceFilenameFallback, paymentScreenshotDraft } from "./lib/invoice-filename";
import { recoverMedicalReceiptNumber, shouldRetryMedicalNumber } from './lib/invoice-medical-ocr.ts';
import { confirmedDuplicateInvoices, markInvoiceDuplicates } from "./lib/invoice-dedupe";
import { identifyIntakeFile, intakeFile, mapConcurrent, supplementFolder } from './lib/fileIntake.ts';
import { invoiceFolderParts } from "./lib/invoice-export-package";
import { ledgerKey, loadLedger, saveLedger, recordInvoices, markVerified, parseVerifiedNumbers, historyStatus, markPrintedInvoices, shouldDefaultExcludeByHistory, missingReimbursementFields } from "./lib/invoice-ledger-state.ts";
import { markReimbursedBatch, updateCurrentReimbursements } from "./lib/invoice-ledger-state.ts";
import { inferExpenseTag } from "./lib/invoice-tags";
import { syncLedgerMatches } from "./lib/ledger-matching.ts";
import {uniqueSupplementMatch,supplementType,readInvoiceSupplements,writeInvoiceSupplements,saveInvoiceSupplement,reconcileInvoiceSupplements,linkInvoiceSupplement,unlinkInvoiceSupplement} from './lib/invoice-supplements.ts';
import {applyAssignmentReview,persistAssignmentImport} from './lib/expense-assignment-review.ts';

import { matchSupplementHash } from './composables/supplement-dialog.ts'
import { dismissToast, toastInfo, toastUndo } from './lib/toast.ts';

import type { InvoiceDocument, InvoiceFact, Ledger, InvoiceSupplement, SupplementInput, SupplementPorts, ExcelRow, BatchReference } from './lib/invoice-domain.ts'
import type { ocrTextRegions } from './lib/recognition-regions.ts'
type TextRegion = ReturnType<typeof ocrTextRegions>[number]
type PageImage = { canvas?: HTMLCanvasElement, dataUrl: string, width?: number, height?: number, pageIndex?: number }
interface Recognition {
  rawText: string, parsedFields: InvoiceFact, regions: TextRegion[], remainingPages?: number[],
  frames?: (OcrFrame & { page?: number })[], tables?: (OcrTable & { page?: number })[],
  note?: string, cacheable?: boolean, pageCount?: number, isTextPdf?: boolean, textGarbled?: boolean,
  firstPageSize?: { width: number; height: number }
}
export interface CurrentInvoice extends InvoiceDocument {
  pageRotations?: Record<number, number>, pageDims?: { w: number; h: number }[],
  blob: File, kind: string, pages: PageImage[], renderedPages: (string | null)[], recognitionRegions: TextRegion[],
  recognitionFrames?: (OcrFrame & { page?: number })[], recognitionTables?: (OcrTable & { page?: number })[],
  status: string, note: string, error: string, previewStatus: string, rotation: number, pageCount: number,
  rendering: boolean, rotationTouched: boolean, rotationAuto: boolean, textGarbled: boolean, isTextPdf: boolean,
  sha256: string, sourcePath: string, sha256Short: string, rawText: string, systemNote: string,
  include: boolean, includeTouched: boolean, embeddedScansLoaded?: boolean,
  history: NonNullable<InvoiceDocument['history']> & { batches?: BatchReference[] },
  removed?: boolean, automaticFields?: InvoiceFact, lastRecognition?: Recognition, filenameDraft?: boolean
}
interface SupplementSelection { invoice?: CurrentInvoice, file?: File, fields?: InvoiceFact, name?: string, rawText?: string, paymentId?: string }
type MatchResult = Awaited<ReturnType<typeof syncLedgerMatches>>
let duplicateToast: number | null = null;
let workspaceGeneration = 0;
let seq = 0;
const uid = (p: string) => `${p}_${Date.now().toString(36)}_${(seq++).toString(36)}`;

function emptyFields() {
  return { code: "", number: "", date: "", dateText: "", buyer: "", seller: "", amount: "", tax: "", total: "", rate: "", type: "", taxKind: "", docType: "", remark: "" };
}

// 回收某张发票占用的对象 URL（预览页图/内嵌页图），避免删除/清空后内存泄漏。
function revokeInvoiceUrls(inv: CurrentInvoice) {
  documentJobs.get(inv)?.abort();
  discardFilePreviews(inv.blob);
  const urls = new Set<string>();
  for (const u of inv.renderedPages || []) if (typeof u === "string" && u.startsWith("blob:")) urls.add(u);
  for (const p of inv.pages || []) if (p && typeof p.dataUrl === "string" && p.dataUrl.startsWith("blob:")) urls.add(p.dataUrl);
  for (const u of urls) URL.revokeObjectURL(u);
}

// 预览队列：按插入顺序小批量渲染，避免一次性占满 pdf.js worker。
const previewRenderQueue: CurrentInvoice[] = [];
let previewRenderRunning = false;
// 预览页图只用于屏幕显示（导出走原文件），按批量大小自适应分辨率：
// 批量缩略图保持轻量；DocumentImage 按实际显示尺寸单独生成当前页的高清预览。
function adaptivePreviewScale() {
  const n = invoiceStore.invoices.length;
  if (n > 80) return 1.0;
  if (n > 40) return 1.2;
  if (n > 15) return 1.35;
  return 1.6;
}
// 只回收“本函数新建的”旋转/渲染对象 URL，保留 inv.pages 的源图 URL（图片旋转 0 度会原样复用）。
function revokeRenderedPages(inv: CurrentInvoice) {
  const keep = new Set((inv.pages || []).map((p) => p && p.dataUrl).filter(Boolean));
  for (const u of inv.renderedPages || []) {
    if (typeof u === "string" && u.startsWith("blob:") && !keep.has(u)) URL.revokeObjectURL(u);
  }
}
const dimensionJobs = new WeakMap<CurrentInvoice, Promise<void>>();
function ensurePageDimensions(inv: CurrentInvoice) {
  if (inv.pageDims?.length === inv.pageCount) return;
  let job = dimensionJobs.get(inv);
  if (!job) {
    const sizes = inv.kind === 'pdf' ? pdfPrintPageDimensions(inv.blob)
      : Promise.all(inv.pages.map(p => p.width && p.height ? { w: p.width, h: p.height } : imgNaturalSize(p.dataUrl)));
    job = sizes.then(dims => { if (!inv.removed) inv.pageDims = dims; })
      .finally(() => dimensionJobs.delete(inv));
    dimensionJobs.set(inv, job);
  }
  return job;
}

function printPageOrientation(inv: CurrentInvoice, page: number, slot: ReturnType<typeof planSlots>[number]) {
  const dims = inv.pageDims?.[page];
  const image = inv.kind === 'image' ? inv.pages[page] : undefined;
  return resolvePageRotation(dims?.w ?? image?.width ?? 0, dims?.h ?? image?.height ?? 0, slot.wPt, slot.hPt, {
    baseRotation: basePrintRotation(inv), pageRotation: inv.pageRotations?.[page], autoRotate: invoiceStore.autoRotatePrint,
  });
}

// 原件预览保留整票方向及识别框坐标，打印方向单独按槽位计算。
async function produceRenderedPages(inv: CurrentInvoice) {
  await ensurePageDimensions(inv)?.catch(() => {}); // 原件尺寸无法读取时仍尝试显示预览。
  const first = inv.pageDims?.[0];
  if (!inv.rotationTouched && !inv.rotation && first && first.w > 0 && first.h / first.w >= 1.55) {
    inv.rotation = 90;
    inv.rotationAuto = true;
  }
  const rotation = inv.rotation;
  if (inv.kind === "image") {
    return await Promise.all(inv.pages.map((p) => rotateImageUrl(p.dataUrl, rotation)));
  }
  const { renderPdfPages } = await import('./lib/pdftext.ts');
  return await renderPdfPages(inv.blob, { signal: documentJobs.get(inv)?.signal, scale: adaptivePreviewScale(), maxPixels: 360000, rotation, maxPages: inv.isTextPdf ? 10 : 60 });
}
async function renderInvoicePreview(inv: CurrentInvoice) {
  try {
    await ensurePrepared(inv);
    if (inv.removed) return;
    if (invoiceStore.busy) {
      previewRenderQueue.push(inv);
      return;
    }
    revokeRenderedPages(inv);
    inv.previewStatus = "running";
    inv.renderedPages = await produceRenderedPages(inv);
    inv.previewStatus = inv.renderedPages.length ? "done" : "idle";
  } catch {
    inv.renderedPages = [];
    inv.previewStatus = "error";
  } finally {
    if (inv.removed) revokeInvoiceUrls(inv);
  }
}
function queuePreviewRender(inv: CurrentInvoice) {
  if (inv.removed || inv.previewStatus === "queued" || inv.previewStatus === "running" || inv.previewStatus === "done") return;
  inv.previewStatus = "queued";
  previewRenderQueue.push(inv);
  processPreviewQueue();
}
async function processPreviewQueue() {
  if (previewRenderRunning || invoiceStore.busy) return;
  previewRenderRunning = true;
  try {
    while (previewRenderQueue.length && !invoiceStore.busy) {
      const batch = previewRenderQueue.splice(0, 2);
      await Promise.all(batch.filter((inv) => !inv.removed).map((inv) => renderInvoicePreview(inv)));
      await new Promise((r) => setTimeout(r, 80));
    }
  } finally {
    previewRenderRunning = false;
  }
}

function applyPdfProbe(inv: CurrentInvoice, probe: PdfProbe, readable: boolean) {
  inv.pageCount = probe.numPages || 1;
  if (!inv.pageDims?.length && probe.firstPageSize) inv.pageDims = [{ w: probe.firstPageSize.width, h: probe.firstPageSize.height }];
  inv.textGarbled = !readable && probe.text.replace(/\s/g, '').length >= 40;
  inv.isTextPdf = readable || inv.textGarbled;
}
async function preparePdf(inv: CurrentInvoice, cached: Recognition | null) {
  try {
    if (cached?.pageCount) {
      inv.pageCount = cached.pageCount;
      if (cached.firstPageSize) inv.pageDims = [{ w: cached.firstPageSize.width, h: cached.firstPageSize.height }];
      inv.isTextPdf = !!cached.isTextPdf;
      inv.textGarbled = !!cached.textGarbled;
      return;
    }
    const [{ extractPdfText }, { isProbablyInvoiceText }] = await Promise.all([import('./lib/pdftext.ts'), import('./lib/invoice-parse.ts')]);
    const probe = await extractPdfText(inv.blob, { signal: documentJobs.get(inv)?.signal });
    if (inv.removed) return;
    applyPdfProbe(inv, probe, isProbablyInvoiceText(probe.text));
    pdfProbes.set(inv, probe);
  } catch {
    if (inv.removed) return;
    try {
      const { PDFDocument } = await import('pdf-lib');
      const pdf = await PDFDocument.load(await inv.blob.arrayBuffer());
      inv.pageCount = pdf.getPageCount();
    } catch {
      await loadEmbeddedScans(inv);
      inv.pageCount = inv.pages.length || 1;
    }
  } finally {
    inv.rendering = false;
  }
}

async function loadEmbeddedScans(inv: CurrentInvoice) {
  if (inv.embeddedScansLoaded || inv.removed) return;
  const { renderFileToPages } = await import('./lib/pdf.ts');
  const { pages } = await renderFileToPages(inv.blob, { useObjectUrl: true });
  inv.pages = pages;
  inv.embeddedScansLoaded = true;
  if (inv.removed) revokeInvoiceUrls(inv);
}

// OCR 按物理页号分段渲染。内嵌 JPEG 可能只是裁片，回退时不在预览上画框。
async function pageImagesForOcr(inv: CurrentInvoice, firstPage: number, maxPages: number): Promise<(PageImage & {owned:boolean})[]> {
  const pdf = await import('./lib/pdftext.ts');
  if (pdf.renderPdfPageToCanvas) {
    const result = await pdf.renderPdfPageToCanvas(inv.blob, firstPage, {
      signal: documentJobs.get(inv)?.signal, scale: 2.2, maxEdge: 1600, maxPixels: 2_200_000,
    });
    if (result) return [{ canvas: result.canvas, dataUrl: '', pageIndex: firstPage - 1, owned: true }];
    if (!inv.isTextPdf) await loadEmbeddedScans(inv).catch(() => {});
    return [{ dataUrl: inv.pages[firstPage - 1]?.dataUrl || '', pageIndex: firstPage - 1, owned: false }];
  }

  let urls: (string | null)[] = [];
  try {
    const { renderPdfPages } = await import('./lib/pdftext.ts');
    urls = await renderPdfPages(inv.blob, { signal: documentJobs.get(inv)?.signal, firstPage, maxPages, scale: 2.2, maxPixels: 2_200_000 });
  } catch { /* 尝试原始扫描图 */ }
  if ((urls.length < maxPages || urls.some(url => !url)) && !inv.isTextPdf) {
    await loadEmbeddedScans(inv).catch(() => {});
  }
  return Array.from({ length: maxPages }, (_, offset) => {
    const pageIndex = firstPage + offset - 1;
    return { pageIndex, dataUrl: urls[offset] || inv.pages[pageIndex]?.dataUrl || '', owned: !!urls[offset] };
  });
}

const preparing = new WeakMap<CurrentInvoice, Promise<void>>();
function ensurePrepared(inv: CurrentInvoice) {
  if (inv.kind !== 'pdf' || inv.removed) return Promise.resolve();
  let ready = preparing.get(inv);
  if (!ready) {
    documentJobs.set(inv, new AbortController());
    ready = preparePdf(inv, importCache.get(inv) ?? null).catch(error => { inv.error = String(error); });
    preparing.set(inv, ready);
  }
  return ready;
}
const documentJobs = new WeakMap<CurrentInvoice, AbortController>();
type PdfProbe = Awaited<ReturnType<typeof import('./lib/pdftext.ts').extractPdfText>>
const pdfProbes = new WeakMap<CurrentInvoice, PdfProbe>();
const importCache = new WeakMap<CurrentInvoice, Recognition | null>();

export const invoiceStore = reactive({
  invoices: [] as CurrentInvoice[],
  busy: false,
  recognitionProgress: null as {label: string, done?: number, total?: number} | null,
  msg: "",
  perPage: 2, // 每页打印张数 1/2/4
  autoRotatePrint: appStorage.getItem('invoiceAutoRotatePrint') !== 'false',
  selectedId: "", // 左右联动选中的发票 id
  buyerFilter: "全部",
  docTypeFilter: "全部",
  groupDims: [] as string[], // 待优化#3：分目录维度（顺序即嵌套顺序），同时驱动左右两栏分组排序
  ledger: loadLedger(), // 历史发票台账（跨批次查重 + 认证状态），本地持久化
  ledgerTrash: loadLedgerTrash(),
  purgingTrash: false,
  savingIntake: false,
  attachmentSync: null as MatchResult | null,
  attachmentVersion: 0,
  supplements: readInvoiceSupplements(),
  matchSupplementHash,
});

watch(() => invoiceStore.busy, busy => {
  if (!busy && previewRenderQueue.length) void processPreviewQueue();
});
watch(() => invoiceStore.autoRotatePrint, value => appStorage.setItem('invoiceAutoRotatePrint', String(value)));

function supplementMatchLedger(ledger: Ledger = invoiceStore.ledger) {
  const candidates: Ledger = { ...ledger };
  for (const inv of invoiceStore.invoices) {
    const f = inv.fields;
    if (!f || inv.removed || inv.status !== 'done' || inv.otherReceiptConfirmed || receiptType(f) || supplementType(f) || !/^\d{8,25}$/.test(String(f.number).replace(/\s/g,''))) continue;
    const key = ledgerKey(inv);
    const existing = candidates[key];
    if (!existing) candidates[key] = f;
    else if ((['date','seller','buyer','total'] as const).some(field => f[field] && existing[field] && String(f[field]) !== String(existing[field]) && (field !== 'total' || Number(f.total) !== Number(existing.total)))) {
      candidates['draft:'+inv.id] = f;
    }
  }
  return candidates;
}
function supplementPorts(): SupplementPorts {
 return {getMatchLedger:supplementMatchLedger,getLedger:()=>invoiceStore.ledger,saveLedger:next=>{saveLedger(next);invoiceStore.ledger=next;},getRecords:()=>invoiceStore.supplements,saveRecords:next=>{writeInvoiceSupplements(next);invoiceStore.supplements=next;},saveOriginal:saveLedgerAttachment,getOriginal:async key=>(await getLedgerAttachment(key))?.blob,append:appendInvoiceSupplement,hashFile:fileHash};
}
function refreshSupplementLinks(){
  const links=new Map(invoiceStore.supplements.map(r=>[r.hash,r.ledgerKey]));
  for(const inv of invoiceStore.invoices) if(inv.supplementHash && links.has(inv.supplementHash)) inv.linkedLedgerKey=links.get(inv.supplementHash);
  if(paymentStore.rows.some(r=>r.supplementOnly && r.evidenceHash && links.has(r.evidenceHash) && r.linkedLedgerKey!==links.get(r.evidenceHash)))
    savePayments(paymentStore.rows.map(r=>r.supplementOnly && r.evidenceHash && links.has(r.evidenceHash)?{...r,linkedLedgerKey:links.get(r.evidenceHash)}:r));
}

async function storeSupplement({invoice,file,fields = {},name,rawText,paymentId}: SupplementSelection, {reconcile=true, automatic=false, attachmentType=''}={}) {
  const source=invoice?{file:invoice.blob,fields:invoice.fields,name:invoice.name,rawText:invoice.rawText}:{file,fields,name:name||file?.name,rawText};
  if (attachmentType) source.fields = {...source.fields, attachmentType};
  const legacyPaymentId=paymentId||invoice?.paymentId;
  if(!source.file)throw new Error('缺少附件原件');
  const hash=invoice?.sha256 || await fileHash(source.file);
  if (automatic && paymentStore.rows.some(r=>!r.supplementOnly && (r.evidenceHash===hash || r.evidenceOriginalHash===hash))) return null;
  const previous=paymentStore.rows.filter(r=>r.id===legacyPaymentId||('sourceKind' in r && r.sourceKind==='receipt')&&r.evidenceHash===hash);
  if(legacyPaymentId&&!previous.some(r=>r.id===legacyPaymentId))throw new Error('原付款记录不存在，请重新核对');
  if(previous.some(r=>r.evidenceConfirmed||r.reimbursement==='已报销'))throw new Error('旧付款记录已经确认或报销，先核对其费用状态，附件原件不会丢失');
  const result=await saveInvoiceSupplement(source,{...supplementPorts(),hashFile:async () => hash},{reconcile});
  if(invoice){if(attachmentType)invoice.fields.attachmentType=attachmentType;invoice.supplementHash=result.record.hash;invoice.linkedLedgerKey=result.record.ledgerKey;invoice.include=false;}
  if(previous.length)savePayments(paymentStore.rows.map(r=>previous.some(old=>old.id===r.id)?{...r,supplementOnly:true,linkedLedgerKey:result.record.ledgerKey,evidenceConfirmed:false}:r));
  if (!automatic) invoiceStore.attachmentVersion++;
  return result;
}

async function collectSupplementFiles() {
  const pool = supplementMatchLedger();
  const errors: string[] = [], payments = [];
  const drafts = invoiceStore.invoices.filter(inv => inv.status === 'done' && !inv.removed && !inv.paymentId && !inv.supplementHash && inv.blob);
  for (const inv of drafts) {
    if (supplementType(inv.fields)) {
      try { await storeSupplement({ invoice:inv }, { automatic:true, reconcile:false }); }
      catch (error) { errors.push(inv.name+'：'+(error instanceof Error ? error.message : String(error))); }
      continue;
    }
    if (inv.fields.docType !== '付款凭证') continue;
    inv.paymentMatchNote = '';
    try {
      const hash = inv.sha256 || await fileHash(inv.blob);
      const archived = invoiceStore.supplements.find(record => record.hash === hash);
      if (archived) {
        inv.supplementHash = hash; inv.linkedLedgerKey = archived.ledgerKey;
        inv.fields.attachmentType = supplementType(archived.fields); inv.include = false;
        continue;
      }
      const owner = paymentStore.rows.find(row => row.evidenceHash === hash || row.evidenceOriginalHash === hash || row.evidenceSelection?.some(file => file.hash === hash));
      if (owner) { inv.paymentId = owner.id; inv.include = false; continue; }
      const evidence = parsePaymentEvidence(inv.rawText);
      if (evidence.kind !== 'payment' || evidence.direction !== 'expense' || evidence.paymentStatus !== 'success' || parsePaymentTransactions(inv.rawText).length > 1) continue;
      const fields = { ...inv.fields, ...evidence, date:evidence.date || inv.fields.date, seller:evidence.seller || inv.fields.seller, total:evidence.total === '' ? inv.fields.total : evidence.total };
      payments.push({ inv, file:inv.blob, hash, fields, normalized:String(inv.rawText || '').replace(/\s/g,'') });
    } catch (error) { errors.push(inv.name+'：'+(error instanceof Error ? error.message : String(error))); }
  }
  const targets = new Map<number, string>();
  let claims: ReadonlyMap<number, unknown> | undefined;
  const plans = planPaymentAttachments(paymentStore.rows, payments, paymentStore.rows, {onClaims: (value: ReadonlyMap<number, unknown>) => { claims = value; }});
  for (const [id,plan] of plans) {
    for (const choice of plan.choices) targets.set(choice.index,id);
  }
  for (const [index,candidate] of payments.entries()) {
    const inv = candidate.inv;
    const invoiceMatch = uniqueSupplementMatch({ ...inv, fields:candidate.fields },pool);
    const row = paymentStore.rows.find(item => item.id === targets.get(index));
    if (!row && claims?.has(index)) {
      inv.paymentMatchNote = '付款清单有候选记录，请核对后分配凭证。';
      continue;
    }
    if (row && invoiceMatch) {
      inv.paymentMatchNote = '已匹配付款清单和主发票，请选择附件归属。';
      continue;
    }
    try {
      if (row) {
        if (row.evidenceConfirmed || row.evidenceHash || row.reimbursement === '已报销' || row.pendingCopies?.length) {
          inv.paymentMatchNote = '已找到付款记录，请核对已有凭证。';
          continue;
        }
        const patch = await linkPaymentFile(row,candidate,'付款凭证');
        savePayments(paymentStore.rows.map(current => current.id === row.id ? { ...current,...patch } : current));
        inv.paymentId = row.id; inv.include = false;
      } else if (invoiceMatch) {
        await storeSupplement({ invoice:inv },{ automatic:true,reconcile:false,attachmentType:'付款凭证附件' });
      }
    } catch (error) { errors.push(inv.name+'：'+(error instanceof Error ? error.message : String(error))); }
  }
  return errors;
}

async function collectRecognizedSupplements() {
  const errors = await collectSupplementFiles();
  const result = await reconcileInvoiceSupplements(supplementPorts());
  refreshSupplementLinks();
  invoiceStore.attachmentVersion++;
  return { ...result, errors };
}

// Link blobs through the normal reconciliation rules, but publish the index only
// after the ledger containing the new main invoices has been saved successfully.
async function stageSupplementLinks(ledger: Ledger) {
  let records = invoiceStore.supplements;
  const pending = new Set(records.filter(record => !record.ledgerKey && !record.manualUnlinked).map(record => record.hash));
  const result = await reconcileInvoiceSupplements({
    ...supplementPorts(),
    getLedger: () => ledger, saveLedger: next => { ledger = next; },
    getMatchLedger: () => supplementMatchLedger(ledger),
    getRecords: () => records, saveRecords: next => { records = next; },
  });
  return { failed: result.failed, links: records.filter(record => pending.has(record.hash) && record.ledgerKey) };
}

let matchQueue: Promise<void | MatchResult> = Promise.resolve();
function syncMatchedAttachments() {
  const pending = matchQueue.catch(() => {}).then(async () => {
    const result = await syncLedgerMatches(invoiceStore.ledger, invoiceStore.invoices.filter(inv => canEnterLedger(inv, directory.buyers, invoiceStore.ledger, directory.aliases, directoryBuyerChecker.value)));
    invoiceStore.attachmentSync = result;
    invoiceStore.attachmentVersion++;
    return result;
  });
  matchQueue = pending;
  return pending;
}

// 用台账刷新每张发票的历史状态（是否曾用过/已认证），供 UI 标记“历史重复/已认证”
function applyHistoryToInvoice(inv: CurrentInvoice) {
  inv.history = historyStatus(invoiceStore.ledger, inv);
  const shouldExclude = shouldDefaultExcludeByHistory(invoiceStore.ledger, inv);
  if (shouldExclude && !inv.includeTouched) {
    inv.include = false;
    inv.historyAutoExcluded = true;
  } else if (!shouldExclude) {
    inv.historyAutoExcluded = false;
  }
}
function refreshHistory() {
  for (const inv of invoiceStore.invoices) applyHistoryToInvoice(inv);
}

async function guardInvoiceConfidence(result: Recognition, page: PageImage | undefined) {
  if (!page || !result.regions?.length) return;
  const suspects = findLowConfidenceInvoiceFields(result.parsedFields as Record<string, unknown>, result.regions as OcrRegion[], page.pageIndex ?? 0);
  if (!suspects.length) return;
  const recheck = await recheckSuspectRegions([page], suspects, ocr.recognizePageRegion);
  if (recheck.retriedLines.length) {
    const { parseInvoice } = await import('./lib/invoice-parse.ts');
    const reparsed = parseInvoice([result.rawText, ...recheck.retriedLines].join('\n'));
    const cur = result.parsedFields;
    for (const k of ['number', 'date', 'buyer', 'seller', 'amount', 'tax', 'total'] as const) {
      if ((cur[k] === '' || cur[k] == null) && reparsed[k] !== '' && reparsed[k] != null) {
        (cur as Record<string, unknown>)[k] = reparsed[k];
      }
    }
  }
  if (recheck.warnings.length) {
    const warnText = recheck.warnings.join('；');
    result.note = result.note ? `${result.note}；${warnText}` : warnText;
  }
}

async function recoverHeader(inv: CurrentInvoice, result: Recognition, page: PageImage | undefined, trackRegions: boolean) {
  if (!page || !shouldRetryMedicalNumber(result.parsedFields, inv.name)) return;
  let originalUrl;
  try {
    if (isPdf(inv) && trackRegions) {
      // 只有票号缺失时才以旧版高清倍率重绘首页，局部补扫保留原始像素。
      [originalUrl] = await import('./lib/pdftext.ts')
        .then(({ renderPdfPages }) => renderPdfPages(inv.blob, { signal: documentJobs.get(inv)?.signal, scale: 3, maxPages: 1 })).catch(() => []);
    }
    const recovered = await recoverMedicalReceiptNumber(originalUrl ? { ...page, canvas: undefined, dataUrl: originalUrl } : page, ocr.recognizePageRegion);
    if (recovered) {
      result.parsedFields.number = recovered.number;
      result.rawText = [result.rawText, recovered.text].filter(Boolean).join('\n');
      if (trackRegions) result.regions.push(...recovered.regions);
    }
  } finally {
    if (originalUrl) URL.revokeObjectURL(originalUrl);
  }
}

function isDetail(inv: CurrentInvoice, fields: InvoiceFact) {
  return supplementFolder(intakeFile(inv.blob).parentFolder) || supplementType(fields) ||
    /行程单|行程及费用明细|快递.*明细|邮寄.*明细/.test(inv.name);
}

async function scanPdf(inv: CurrentInvoice, previous: Recognition | null | undefined) {
  const { parseInvoice } = await import('./lib/invoice-parse.ts');
  const pending = previous?.remainingPages || Array.from({ length: inv.pageCount }, (_, i) => i + 1);
  const limit = Math.min(pending.length, inv.isTextPdf ? 4 : 20);
  const result: Recognition = { rawText: previous?.rawText || '', regions: [...(previous?.regions || [])], parsedFields: { ...previous?.parsedFields }, remainingPages: [] };
  const failed: number[] = [];
  let index = 0, stop = false;
  while (index < limit && !stop && !inv.removed) {
    // 直接画布逐页消费；兼容的 URL 渲染器每次最多读两张连续页。
    const start = pending[index]!;
    let count = 1;
    while (count < 2 && index + count < limit && pending[index + count] === start + count) count++;
    const pages = await pageImagesForOcr(inv, start, count);
    try {
      for (const page of pages) {
        if (inv.removed) break;
        const number = pending[index++]!;
        if (!page.canvas && !page.dataUrl) { failed.push(number); continue; }
        const readablePage = { ...page, dataUrl: page.dataUrl };
        try {
          invoiceStore.msg = '识别第 ' + number + '/' + inv.pageCount + ' 页…';
          const lines = await ocr.recognizePages([readablePage], undefined, {
            onPageRegions: page.owned ? regions => result.regions.push(...regions) : undefined,
            onPageLayout: page.owned ? meta => {
              result.frames ??= [];
              result.tables ??= [];
              result.frames.push(...meta.frames.map(frame => ({ ...frame, page: meta.page })));
              result.tables.push(...meta.tables.map(table => ({ ...table, page: meta.page })));
            } : undefined,
          });
          result.rawText = [result.rawText, ...lines].filter(Boolean).join('\n');
          result.parsedFields = parseInvoice(result.rawText);
          if (number === 1) await recoverHeader(inv, result, readablePage, page.owned);
          const fields = result.parsedFields;
          if (!previous && (!inv.isTextPdf || inv.textGarbled) && fields.docType === '增值税发票' && !isDetail(inv, fields) &&
              /^\d{8,25}$/.test(fields.number ?? '') && Number.isFinite(fields.total)) {
            stop = true;
            break;
          }
        } catch (error) {
          failed.push(number);
          if (error instanceof Error && error.name === 'OcrInitializationError') { stop = true; break; }
        }
      }
    } finally {
      for (const page of pages) {
        if (page.canvas) page.canvas.width = page.canvas.height = 0;
        else if (page.owned && page.dataUrl) URL.revokeObjectURL(page.dataUrl);
      }
    }
  }
  result.remainingPages = [...failed, ...pending.slice(index)];
  result.note = failed.length ? '第 ' + failed.join('、') + ' 页识别失败，可补扫重试' : 'OCR 识别，请重点核对';
  result.cacheable = !failed.length;
  return result;
}

let backgroundQueue = Promise.resolve();
function deferScreenshot(inv: CurrentInvoice) {
  inv.status = 'queued';
  backgroundQueue = backgroundQueue.then(async () => {
    await ocr.yieldToBackground();
    while (invoiceStore.busy && !inv.removed) await new Promise(resolve => setTimeout(resolve, 50));
    if (!inv.removed && inv.status === 'queued') await invoiceActions.recognizeOne(inv, { background: true });
  }).catch(error => { inv.error = String((error instanceof Error ? error.message : String(error)) || error); inv.status = 'error'; });
}

type CacheWriter = (hash: string, result: Recognition) => Promise<void>;
async function readRecognition(inv: CurrentInvoice, { force, remaining, deferNamed }: { force: boolean, remaining: boolean, deferNamed: boolean }, writeCache: CacheWriter) {
  const ready = ensurePrepared(inv);
  const lookedUp = importCache.has(inv);
  const lookup = importCache.get(inv);
  importCache.delete(inv);
  if (!force && !remaining) {
    const cached = lookedUp ? lookup : await ocrCache.getOcrCache<InvoiceFact>(inv.sha256);
    if (cached) {
      const { amount, tax } = cached.parsedFields;
      if (isPdf(inv) && (amount === '' || amount == null) && (tax === '' || tax == null)) {
        const { parseInvoice } = await import('./lib/invoice-parse.ts');
        const reparsed = parseInvoice(cached.rawText);
        if (reparsed.amount !== '' && reparsed.tax !== '') {
          return { ...cached, parsedFields: { ...cached.parsedFields, amount: reparsed.amount, tax: reparsed.tax } };
        }
      }
      return cached;
    }
    if (deferNamed && inv.filenameDraft) { deferScreenshot(inv); return null; }
  }
  await ready;
  if (inv.removed) return null;
  const { parseInvoice, isProbablyInvoiceText } = await import('./lib/invoice-parse.ts');
  let result: Recognition;
  let probeSize;
  if (isPdf(inv)) {
    let probe = force ? null : pdfProbes.get(inv);
    pdfProbes.delete(inv);
    if (!remaining && !probe) {
      probe = await import('./lib/pdftext.ts').then(({ extractPdfText }) => extractPdfText(inv.blob, { signal: documentJobs.get(inv)?.signal })).catch(() => null);
      if (probe && !inv.removed) applyPdfProbe(inv, probe, isProbablyInvoiceText(probe.text));
    }
    probeSize = probe?.firstPageSize;
    if (!remaining && probe && inv.isTextPdf && !inv.textGarbled) {
      inv.isTextPdf = true;
      result = { rawText: probe.text, regions: probe.regions, parsedFields: parseInvoice(probe.text) };
    } else {
      result = await scanPdf(inv, remaining ? inv.lastRecognition : null);
    }
  } else {
    const regions: TextRegion[] = [];
    const frames: (OcrFrame & { page?: number })[] = [];
    const tables: (OcrTable & { page?: number })[] = [];
    const lines = await ocr.recognizePages(inv.pages, undefined, {
      onPageRegions: hits => regions.push(...hits),
      onPageLayout: meta => {
        frames.push(...meta.frames.map(frame => ({ ...frame, page: meta.page })));
        tables.push(...meta.tables.map(table => ({ ...table, page: meta.page })));
      },
    });
    const rawText = lines.join('\n');
    result = { rawText, regions, frames, tables, parsedFields: parseInvoice(rawText) };
    await recoverHeader(inv, result, inv.pages[0], true);
    await guardInvoiceConfidence(result, inv.pages[0]);
    if (result.parsedFields.docType === '医疗票据') result.note = result.note ? `${result.note}；医疗票据 OCR 识别，请重点核对` : '医疗票据 OCR 识别，请重点核对';
  }
  if (isPdf(inv)) Object.assign(result, { pageCount: inv.pageCount, isTextPdf: inv.isTextPdf, textGarbled: inv.textGarbled,
    firstPageSize: probeSize ?? inv.lastRecognition?.firstPageSize });
  if (inv.sha256 && result.rawText.trim() && result.cacheable !== false) await writeCache(inv.sha256, result);
  return result;
}

function applyRecognition(inv: CurrentInvoice, result: Recognition) {
  const previous = inv.automaticFields || {};
  // 重新识别和补扫时，只替换上一次自动填入且用户未修改的值。
  for (const key of Object.keys(previous) as (keyof InvoiceFact)[]) {
    if (inv.fields[key] === previous[key]) Object.assign(inv.fields, { [key]: '' })
  }
  const automatic: InvoiceFact = {};
  applyParsedInvoiceFields(automatic, result.parsedFields, result.rawText);
  const { filled } = applyInvoiceFilenameFallback(automatic, inv.name);
  applyParsedInvoiceFields(inv.fields, automatic, result.rawText);
  inv.automaticFields = markRaw(automatic);
  inv.lastRecognition = markRaw(result);
  inv.rawText = result.rawText;
  inv.recognitionRegions = markRaw(result.regions || []);
  inv.recognitionFrames = markRaw(result.frames || []);
  inv.recognitionTables = markRaw(result.tables || []);
  inv.systemNote = [result.note, filled.length && '已按文件名补录，需复核'].filter(Boolean).join('；');
}

const linksByInvoice = computed(() => {
  const links = effectivePaymentInvoiceLinks(paymentStore.rows, dailyJournalStore.rows, paymentInvoiceLinkStore.rows, invoiceStore.ledger);
  const groups = new Map<string, PaymentInvoiceLink[]>();
  for (const link of links) {
    const group = groups.get(link.ledgerKey);
    if (group) group.push(link);
    else groups.set(link.ledgerKey, [link]);
  }
  return groups;
});

export function invoiceBookState(key: string, entry: InvoiceFact) {
  const links = linksByInvoice.value.get(key) ?? [];
  const book = inferInvoiceAccountBook(entry, { hasPaymentLinks: !!links.length, buyerArchive: directory.buyers });
  const stats = invoicePaymentStats(key, entry, links, [], []);
  return { book, badge: invoiceSettlementBadge(entry, stats, book), paid: stats.paidAllocatedTotal, balance: stats.unpaidBalance };
}

// 编辑动作保持同步返回。文件操作按保存顺序执行，并把路径合并到最新台账。
let archiveQueue = Promise.resolve();
function queueInvoiceArchive(key: string, blob?: File) {
  if (!appSettings.invoiceArchiveAutoSync || !appSettings.invoiceArchiveDir) return Promise.resolve();
  const warn = (error: unknown) => { toastInfo(`台账已保存，发票 ${key} 本地归档未完成：${error instanceof Error ? error.message : String(error)}`); };
  let finish: () => void;
  try { finish = beginFileWrite(); }
  catch (error) { warn(error); return Promise.resolve(); }
  archiveQueue = archiveQueue.then(async () => {
    const entry = invoiceStore.ledger[key];
    if (!entry) return;
    const result = await syncInvoiceArchive(key, entry, blob);
    if (result.error) throw Error(result.error);
    const latest = invoiceStore.ledger[key];
    if (!result.relativePath || !latest || latest.archiveRelativePath !== entry.archiveRelativePath ||
        latest.archiveRoot !== entry.archiveRoot || latest.firstSeen !== entry.firstSeen) return;
    if (latest.archiveRelativePath === result.relativePath && latest.archiveRoot === result.root && latest.archiveTargetPath === result.targetPath) return;
    const next = { ...invoiceStore.ledger, [key]: { ...latest, archiveRelativePath: result.relativePath, archiveRoot: result.root, archiveTargetPath: result.targetPath } };
    saveLedger(next);
    invoiceStore.ledger = next;
  }).catch(warn).finally(finish);
  return archiveQueue;
}

function saveEditedLedger(next: Ledger, key?: string) {
  const previous = invoiceStore.ledger;
  saveLedger(next);
  invoiceStore.ledger = next;
  if (key) void queueInvoiceArchive(key);
  else if (appSettings.invoiceArchiveAutoSync && appSettings.invoiceArchiveDir) {
    for (const [id, entry] of Object.entries(next)) {
      if (previous[id] && previous[id] !== entry) void queueInvoiceArchive(id);
    }
  }
}

export const invoiceActions = {
  setInvoiceAccountBook(keys: string[], book: AccountBook) {
    const next = { ...invoiceStore.ledger };
    let changed = 0;
    for (const key of new Set(keys)) {
      const entry = next[key];
      if (!entry || entry.accountBook === book) continue;
      next[key] = { ...entry, accountBook: book };
      changed++;
    }
    if (changed) {
      saveLedger(next);
      invoiceStore.ledger = next;
      refreshHistory();
    }
    return changed;
  },
  ensurePreview: queuePreviewRender,
  async addFiles(fileList: ArrayLike<File>, onFile?: (read: number, count: number) => void) {
    const generation = workspaceGeneration;
    const arr = Array.from(fileList).filter((f) => /\.(pdf|png|jpe?g|bmp|webp|gif|tiff?)$/i.test(f.name));
    if (arr.length && duplicateToast !== null) dismissToast(duplicateToast);
    let completed = 0;
    const sources = await mapConcurrent(arr, 6, async file => {
      const source = await identifyIntakeFile(file).catch(() => ({...intakeFile(file), sha256:'', sha256Short:''}));
      if (generation === workspaceGeneration) onFile?.(++completed, arr.length);
      return source;
    });
    if (generation !== workspaceGeneration) return;
    const keyOf = (path: string, sha: string) => path + '\0' + sha;
    const existing = new Set(invoiceStore.invoices.map(inv => keyOf(inv.sourcePath, inv.sha256)));
    const fresh = sources.filter(source => {
      const key = keyOf(source.relativePath, source.sha256);
      if (source.sha256 && existing.has(key)) return false;
      existing.add(key);
      return true;
    });
    const hashes = [...new Set(fresh.map(source => source.sha256).filter(Boolean))];
    const hits = ocrCache.getOcrCacheBatch
      ? await ocrCache.getOcrCacheBatch<InvoiceFact>(hashes)
      : new Map(await Promise.all(hashes.map(async hash => [hash, await ocrCache.getOcrCache<InvoiceFact>(hash)] as const)));
    if (generation !== workspaceGeneration) return;
    const chunk: CurrentInvoice[] = [], pdfs: CurrentInvoice[] = [];
    // Another import may have finished hashing while the cache transaction was pending.
    const inserted = new Set(invoiceStore.invoices.map(inv => keyOf(inv.sourcePath, inv.sha256)));
    for (const source of fresh) {
      const file = source.file;
      const key = keyOf(source.relativePath, source.sha256);
      if (source.sha256 && inserted.has(key)) continue;
      const inv = reactive<CurrentInvoice>({
        id: uid("inv"),
        name: file.name,
        blob: markRaw(file),
        sourcePath: source.relativePath,
        sha256: source.sha256 || '',
        sha256Short: source.sha256Short || '',
        kind: /\.pdf$/i.test(file.name) ? "pdf" : "image",
        pages: [],
        recognitionRegions: [],
        recognitionFrames: [],
        recognitionTables: [],
        renderedPages: [], // 左侧打印预览用的真实页图（异步填充）
        previewStatus: "idle",
        rotation: 0, // 顺时针旋转角度 0/90/180/270，预览与打印一致
        rotationTouched: false, // 用户是否手动调过方向（手动后不再自动旋转）
        rotationAuto: false, // 是否被自动旋转过（仅提示用）
        pageCount: 1,
        rendering: true,
        isTextPdf: false,
        textGarbled: false, // 文字层是乱码(字体加密)，识别走整页 OCR
        fields: emptyFields(),
        rawText: "",
        status: "idle",
        error: "",
        note: "",
        systemNote: "",
        duplicateOfId: "",
        duplicateReason: "",
        history: { usedBefore: false, verified: false, printed: false, batches: [] }, // 历史台账：是否曾用过/已认证/已打印
        include: true,
        includeTouched: false,
        historyAutoExcluded: false,
      });
      chunk.push(inv);
      const cached = hits.get(inv.sha256) ?? null;
      importCache.set(inv, cached);
      if (inv.kind === 'image') {
        const draft = paymentScreenshotDraft(file.name);
        if (draft) {
          Object.assign(inv.fields, draft);
          inv.automaticFields = markRaw(draft);
          inv.filenameDraft = true;
          inv.systemNote = '文件名草稿，可先核对；交易单号待后台识别';
        }
        inv.pages = [{ dataUrl: URL.createObjectURL(file), pageIndex: 0 }];
        inv.rendering = false;
      } else {
        pdfs.push(inv);
      }
      if (chunk.length === 50) invoiceStore.invoices.push(...chunk.splice(0));
    }
    if (chunk.length) invoiceStore.invoices.push(...chunk);
    void mapConcurrent(pdfs, 4, ensurePrepared);
    if (!invoiceStore.selectedId) invoiceStore.selectedId = invoiceStore.invoices[0]?.id ?? '';
  },

  removeInvoice(id: string, nextId?: string) {
    const i = invoiceStore.invoices.findIndex((x) => x.id === id);
    const removed = invoiceStore.invoices[i];
    if (removed) {
      removed.removed = true;
      revokeInvoiceUrls(removed); // 回收预览图对象 URL，防内存泄漏
      invoiceStore.invoices.splice(i, 1);
    }
    if (invoiceStore.selectedId === id) invoiceStore.selectedId = nextId ?? (invoiceStore.invoices[i] || invoiceStore.invoices[i - 1])?.id ?? '';
  },

  clearAll() {
    workspaceGeneration++;
    if (duplicateToast !== null) dismissToast(duplicateToast);
    previewRenderQueue.length = 0;
    invoiceStore.invoices.forEach((inv) => { inv.removed = true; revokeInvoiceUrls(inv); });
    invoiceStore.invoices.splice(0);
    invoiceStore.selectedId = "";
    invoiceStore.buyerFilter = "全部";
    invoiceStore.docTypeFilter = "全部";
    invoiceStore.groupDims = [];
  },

  toggleInclude(inv: CurrentInvoice) {
    if (!inv.include && inv.history?.entry?.reimbursement === "已报销") return;
    inv.include = !inv.include;
    inv.includeTouched = true;
  },

  // 打印勾选批量操作（作用于当前筛选后可见的发票）
  setIncludeAll(list: readonly CurrentInvoice[], value: boolean) {
    for (const inv of list) {
      if (value && inv.history?.entry?.reimbursement === "已报销") continue;
      inv.include = value;
      inv.includeTouched = true;
    }
  },
  invertInclude(list: readonly CurrentInvoice[]) {
    for (const inv of list) {
      if (!inv.include && inv.history?.entry?.reimbursement === "已报销") continue;
      inv.include = !inv.include;
      inv.includeTouched = true;
    }
  },
  // 一键排除“历史已用/已认证”的发票（避免重复使用），返回排除张数
  excludeReused(list: readonly CurrentInvoice[]) {
    let n = 0;
    for (const inv of list || invoiceStore.invoices) {
      if (inv.include && inv.history && inv.history.usedBefore) {
        inv.include = false;
        inv.includeTouched = true;
        n++;
      }
    }
    return n;
  },

  async rotateInvoicePage(inv: CurrentInvoice, pageIndex: number, dir = 1) {
    if (inv.removed || !Number.isInteger(pageIndex) || pageIndex < 0 || pageIndex >= inv.pageCount) return;
    if (!inv.pageDims?.[pageIndex]) await ensurePageDimensions(inv)?.catch(() => {});
    // 同一排版的槽位大小相同。
    const current = printPageOrientation(inv, pageIndex, planSlots(invoiceStore.perPage)[0]!).rotation;
    inv.pageRotations = { ...inv.pageRotations, [pageIndex]: ((current + dir * 90) % 360 + 360) % 360 };
  },
  async rotateInvoice(inv: CurrentInvoice, dir = 1) {
    inv.rotation = (((inv.rotation || 0) + dir * 90) % 360 + 360) % 360;
    inv.rotationTouched = true;
    inv.rotationAuto = false;
    try {
      revokeRenderedPages(inv);
      inv.previewStatus = "running";
      inv.renderedPages = await produceRenderedPages(inv);
      inv.previewStatus = inv.renderedPages.length ? "done" : "idle";
    } catch {
      inv.previewStatus = "error";
    } finally {
      if (inv.removed) revokeInvoiceUrls(inv);
    }
  },

  refreshDuplicates() {
    return markInvoiceDuplicates(invoiceStore.invoices);
  },

  removeConfirmedDuplicates({ undoable = false } = {}) {
    const invoices = invoiceStore.invoices;
    const duplicateSet = new Set(confirmedDuplicateInvoices(invoices));
    const duplicates = invoices.filter(inv => duplicateSet.has(inv));
    if (undoable && duplicates.length) {
      if (duplicateToast !== null) dismissToast(duplicateToast);
      const removed = new Set(duplicates);
      const order = invoices.map(inv => inv.id);
      const selected = invoiceStore.selectedId;
      invoiceStore.invoices = invoices.filter(inv => !removed.has(inv));
      if (duplicates.some(inv => inv.id === selected)) invoiceStore.selectedId = invoiceStore.invoices[0]?.id || '';
      const selectionAfterRemoval = invoiceStore.selectedId;

      duplicateToast = toastUndo(`已移除 ${duplicates.length} 张重复发票，每组保留一张。`, () => {
        const current = invoiceStore.invoices;
        const positions = new Map(order.map((id, index) => [id, index]));
        invoiceStore.invoices = [...current, ...removed].sort((a, b) =>
          (positions.get(a.id) ?? Infinity) - (positions.get(b.id) ?? Infinity));
        if (invoiceStore.selectedId === selectionAfterRemoval && duplicates.some(inv => inv.id === selected)) {
          invoiceStore.selectedId = selected;
        }
        removed.clear();
        invoiceActions.refreshDuplicates();
        refreshHistory();
      }, () => {
        // 撤销期限内保留这几张的原始页和预览；恢复后所有权交还当前批次。
        for (const inv of removed) { inv.removed = true; revokeInvoiceUrls(inv); }
        duplicateToast = null;
      });
    } else {
      for (const inv of duplicates) invoiceActions.removeInvoice(inv.id);
    }
    invoiceActions.refreshDuplicates();
    return duplicates.length;
  },

  async recognizeOne(inv: CurrentInvoice, { skipDedupe = false, force = false, remaining = false, background = false, deferNamed = false, writeCache = ocrCache.putOcrCache as CacheWriter } = {}) {
    if (inv.removed || inv.status === 'running' || (remaining && !inv.lastRecognition?.remainingPages?.length)) return;
    inv.status = "running";
    inv.error = "";
    const ownsBusy = !background && !invoiceStore.busy;
    if (ownsBusy) invoiceStore.busy = true;
    try {
      const result = await readRecognition(inv, { force, remaining, deferNamed }, writeCache);
      if (!result || inv.removed) return;
      applyRecognition(inv, result);
      inv.filenameDraft = false;
      if (supplementFolder(intakeFile(inv.blob).parentFolder)) {
        inv.fields.attachmentType ||= /行程单/.test(intakeFile(inv.blob).parentFolder) ? '行程单' : '行程及费用明细';
        inv.include = false;
      }
      inv.status = "done";
      // 自动分类只更新本批草稿，不借助标签写入台账。
      if (!inv.expenseTagSet) inv.expenseTag = inferExpenseTag(inv);
      if (!canEnterLedger(inv, directory.buyers, invoiceStore.ledger, directory.aliases, directoryBuyerChecker.value)) inv.include = false;
      // 批量识别时跳过逐张去重（O(n²)，整批结束后统一跑一次即可），大幅提速
      if (skipDedupe) {
        invoiceStore.msg = "识别完成，请核对。";
      } else {
        const duplicateCount = invoiceActions.removeConfirmedDuplicates();
        invoiceStore.msg = duplicateCount ? `识别完成，已自动移除 ${duplicateCount} 张重复发票。` : "识别完成，请核对。";
      }
      applyHistoryToInvoice(inv); // 历史台账查重/认证/已打印默认不勾选
      if (!skipDedupe) {
        await syncMatchedAttachments();
        const result = await invoiceActions.matchRecognizedAttachments();
        if (result.errors.length) invoiceStore.msg += ' 附件需重试：'+result.errors.join('；');
      }
    } catch (e) {
      inv.status = "error";
      inv.error = String(e instanceof Error ? e.message : String(e));
      invoiceStore.msg = "识别失败：" + inv.error;
    } finally {
      if (ownsBusy) invoiceStore.busy = false;
    }
  },

  async recognizeAll() {
    if (invoiceStore.busy) return;
    invoiceStore.busy = true;
    const buffer: { sha256: string; result: Recognition }[] = [];
    const flush = () => ocrCache.putOcrCacheBatch(buffer.splice(0));
    const writeCache: CacheWriter = async (sha256, result) => {
      buffer.push({ sha256, result });
      if (buffer.length >= 25) await flush();
    };
    try {
      const pending = invoiceStore.invoices.filter(inv => !['done', 'queued', 'running'].includes(inv.status));
      invoiceStore.recognitionProgress = { label: '识别票据', done: 0, total: pending.length };
      const unchecked = pending.filter(inv => !importCache.has(inv));
      if (unchecked.length) {
        const hits = await ocrCache.getOcrCacheBatch<InvoiceFact>(unchecked.map(inv => inv.sha256));
        for (const inv of unchecked) importCache.set(inv, hits.get(inv.sha256) ?? null);
      }
      await mapConcurrent(pending, 4, ensurePrepared);
      const fast: CurrentInvoice[] = [], slow: CurrentInvoice[] = [];
      for (const inv of pending) {
        (importCache.get(inv) || (inv.kind === 'pdf' && inv.isTextPdf && !inv.textGarbled) ? fast : slow).push(inv);
      }
      let done = 0, lastYield = performance.now();
      const recognize = async (inv: CurrentInvoice) => {
        if (!inv.removed) await invoiceActions.recognizeOne(inv, { skipDedupe: true, writeCache });
        if (invoiceStore.recognitionProgress) invoiceStore.recognitionProgress.done = ++done;
        if (performance.now() - lastYield >= 12) {
          lastYield = performance.now();
          await ocr.yieldToBackground();
        }
      };
      await mapConcurrent(fast, 4, recognize);
      if (ocr.hasFastOcr()) await mapConcurrent(slow, 4, recognize);
      else for (const inv of slow) await recognize(inv);
      invoiceStore.recognitionProgress = { label: '核对附件匹配' };
      const duplicateCount = invoiceActions.removeConfirmedDuplicates();
      refreshHistory();
      const reused = invoiceStore.invoices.filter((i) => i.history && i.history.usedBefore).length;
      const unfinished = invoiceStore.invoices.filter(i => i.status === "error" || i.status === "idle").length;
      const matched = await syncMatchedAttachments();
      const attachments = await invoiceActions.matchRecognizedAttachments();
      invoiceStore.msg = `本批识别结束${unfinished ? `，${unfinished} 张未识别成功` : ""}${duplicateCount ? `，已自动移除 ${duplicateCount} 张本批重复` : ""}${reused ? `，⚠ ${reused} 张有历史勾选或使用记录` : ""}；匹配台账 ${matched.matched} 张，新增原件 ${matched.saved} 张${matched.needsReview ? `，${matched.needsReview} 张需人工核对` : ""}${matched.failed ? `，${matched.failed} 张原件保存失败` : ""}。`;
      if (attachments.linked || attachments.pending) invoiceStore.msg += ' 附件已关联 '+attachments.linked+' 份，待匹配 '+attachments.pending+' 份。';
      if (attachments.errors.length || attachments.failed) invoiceStore.msg += ' 附件需重试：'+(attachments.errors.join('；') || attachments.failed+' 份关联失败');
    } finally {
      if (buffer.length) await flush();
      invoiceStore.recognitionProgress = null;
      invoiceStore.busy = false;
    }
  },
  async matchRecognizedAttachments() {
    if (invoiceStore.savingIntake) return {linked:0,pending:0,failed:0,errors:['正在保存，请稍后重试匹配']};
    invoiceStore.savingIntake=true;
    try { return await collectRecognizedSupplements(); }
    finally { invoiceStore.savingIntake=false; }
  },
  matchingDraftNumber(doc: SupplementInput) {
    const match=uniqueSupplementMatch(doc,supplementMatchLedger());
    return match && !invoiceStore.ledger[match.entry.key] ? match.entry.number : '';
  },
  suggestedAllocation(inv: CurrentInvoice) {
    const assigned = [inv.fields, inv.assignmentDraft, invoiceStore.ledger[ledgerKey(inv)]];
    if (inv.status !== 'done' || inv.paymentId || inv.linkedLedgerKey || inv.otherReceiptConfirmed || receiptType(inv.fields) ||
        supplementType(inv.fields) || assigned.some(row => row?.project || row?.allocation || row?.projectAllocations?.length)) return null;
    return suggestAllocation(inv.fields.seller || '', inv.fields.buyer);
  },
  adoptSuggestedAllocation(inv: CurrentInvoice) {
    const rule = invoiceActions.suggestedAllocation(inv);
    if (!rule) return;
    inv.assignmentDraft = { ...inv.assignmentDraft, project: rule.project, allocation: rule.allocation || '指定工地' };
    inv.manualEditPending = true;
  },
  intakeDecision(inv: CurrentInvoice, checkBuyer: BuyerChecker = directoryBuyerChecker.value) {
    return intakeDecision(inv, directory.buyers, invoiceStore.ledger, directory.aliases, checkBuyer);
  },
  applyAssignmentImport(review: Parameters<typeof applyAssignmentReview>[0],selected: string[],newProjects: string[]=[]){
    if(invoiceStore.savingIntake)throw new Error('正在保存，请稍候');
    const selectedIds=new Set(selected);
    const used=new Set(review.filter(item=>selectedIds.has(item.id)).map(item=>item.patch?.project));
    const additions=newProjects.filter(name=>used.has(name)&&!directory.projects.includes(name));
    const previousProjects=[...directory.projects];
    const projects=[...new Set([...previousProjects,...additions])];
    const result=applyAssignmentReview(review,selected,invoiceStore.ledger,paymentStore.rows,{...directory,projects});
    if(additions.length)saveDirectory({...directory,projects});
    try {
    persistAssignmentImport(result,{previousLedger:invoiceStore.ledger,previousPayments:paymentStore.rows,writeBackup:(data: unknown)=>appStorage.setItem('expenseAssignmentBackup.v1',JSON.stringify(data)),writeLedger:saveLedger,writePayments:savePayments});
    } catch(error) { if(additions.length)saveDirectory({...directory,projects:previousProjects});throw error; }
    invoiceStore.ledger=result.ledger;
    for (const row of review) if (row.kind === 'invoice' && selectedIds.has(row.id)) void queueInvoiceArchive(row.targetKey);
    refreshHistory();return result;
  },
  markDraftEdited(inv: CurrentInvoice){inv.manualEditPending=true;},
  async saveSupplement({invoice,file,fields,name,rawText,paymentId}: SupplementSelection={}) {
    if(invoiceStore.savingIntake)throw new Error('正在保存，请稍候');
    invoiceStore.savingIntake=true;
    try{
      return await storeSupplement({invoice,file,fields,name,rawText,paymentId});
    }finally{invoiceStore.savingIntake=false;}
  },
  async retrySupplementMatches(){if(invoiceStore.savingIntake)throw new Error('正在保存，请稍候');invoiceStore.savingIntake=true;try{const result=await reconcileInvoiceSupplements(supplementPorts());refreshSupplementLinks();invoiceStore.attachmentVersion++;return result;}finally{invoiceStore.savingIntake=false;}},
  async confirmSupplementLink(hash: string,key: string){if(invoiceStore.savingIntake)throw new Error('正在保存，请稍候');const record=invoiceStore.supplements.find(r=>r.hash===hash);if(!record)throw new Error('附件未保存');invoiceStore.savingIntake=true;try{await linkInvoiceSupplement(record,key,supplementPorts());refreshSupplementLinks();invoiceStore.attachmentVersion++;}finally{invoiceStore.savingIntake=false;}},
  unlinkSupplement(hash: string) {
    if (invoiceStore.savingIntake) throw new Error('正在保存，请稍候');
    const record = invoiceStore.supplements.find(item => item.hash === hash);
    if (!record?.ledgerKey) return;
    unlinkInvoiceSupplement(record, supplementPorts());
    refreshSupplementLinks();
    invoiceStore.attachmentVersion++;
  },
  async saveRecognizedInvoices(invoices = invoiceStore.invoices) {
    if (invoiceStore.savingIntake) throw new Error('正在保存，请稍候');
    invoiceStore.savingIntake = true;
    let saved = 0, failed = 0;
    let archiveComplete: Promise<void> | undefined;
    const errors: string[] = [];
    const reject = (inv: CurrentInvoice, error: unknown) => {
      failed++;
      errors.push(inv.name + '：' + (error instanceof Error ? error.message : String(error)));
    };
    try {
      const plans: { inv: CurrentInvoice; key: string; before: string }[] = [];
      let workingLedger = invoiceStore.ledger;
      for (const inv of invoices) {
        if (inv.removed || invoiceActions.intakeDecision(inv).state !== 'ready') continue;
        try {
          if (!inv.blob) throw new Error('缺少原件');
          const plan = planRecognizedInvoice(workingLedger, inv, directory.buyers, directory.aliases, directoryBuyerChecker.value);
          workingLedger = plan.ledger;
          plans.push({ inv, key: plan.key, before: intakeFingerprint(inv) });
        } catch (error) { reject(inv, error); }
      }
      const result = await saveLedgerAttachmentsIfMissingBatch(plans.map(({ key, inv }) => ({ key, file: inv.blob })));
      const fileErrors = await collectSupplementFiles();
      errors.push(...fileErrors);
      failed += fileErrors.length;

      function applyPlans(reportErrors: boolean) {
        let ledger = invoiceStore.ledger;
        const accepted = [];
        for (const plan of plans) {
          const { inv, key, before } = plan;
          try {
            if (!result.saved.has(key) && !result.skipped.has(key)) throw Error(result.errors.get(key) || '原件保存失败');
            if (inv.removed || before !== intakeFingerprint(inv)) throw Error('保存期间票面有变化，请重新保存');
            ledger = planRecognizedInvoice(ledger, inv, directory.buyers, directory.aliases, directoryBuyerChecker.value).ledger;
            accepted.push(plan);
          } catch (error) { if (reportErrors) reject(inv, error); }
        }
        return { ledger, accepted };
      }

      let links: InvoiceSupplement[] = [];
      if (invoiceStore.supplements.some(record => !record.ledgerKey && !record.manualUnlinked)) {
        const staged = await stageSupplementLinks(applyPlans(false).ledger);
        failed += staged.failed;
        links = staged.links;
      }
      const { ledger, accepted } = applyPlans(true);
      const nextLedger = { ...ledger };
      const linked = new Map<string, InvoiceSupplement>();
      if (links.length) {
        const candidates = supplementMatchLedger(nextLedger);
        for (const record of links) {
          const key = record.ledgerKey!;
          const entry = nextLedger[key];
          if (entry && uniqueSupplementMatch(record, candidates)?.entry.key === key) {
            nextLedger[key] = { ...entry, supplementHashes: [...new Set([...(entry.supplementHashes || []), record.hash])] };
            linked.set(record.hash, record);
          }
        }
      }
      if (accepted.length || linked.size) {
        try {
          saveLedger(nextLedger);
          invoiceStore.ledger = nextLedger;
          for (const { inv, before } of accepted) {
            inv.savedFingerprint = before;
            inv.manualEditPending = false;
          }
          saved = accepted.length;
          if (linked.size) {
            const records = invoiceStore.supplements.map(record => linked.get(record.hash) ?? record);
            writeInvoiceSupplements(records);
            invoiceStore.supplements = records;
          }
        } catch (error) {
          if (!saved) for (const { inv } of accepted) reject(inv, error);
          if (linked.size) { failed += linked.size; errors.push('关联附件：' + (error instanceof Error ? error.message : String(error))); }
        }
        if (saved) {
          const keys = new Set<string>();
          for (const { key, inv } of accepted) {
            if (!keys.has(key)) archiveComplete = queueInvoiceArchive(key, result.saved.has(key) ? inv.blob : undefined);
            keys.add(key);
          }
        }
        refreshHistory();
      }
      refreshSupplementLinks();
      invoiceStore.attachmentVersion++;
      const summary = { saved, failed, errors, pending: invoiceStore.invoices.filter(inv => ['review','receipt','supplement','unrecognized','ready'].includes(invoiceActions.intakeDecision(inv).state)).length };
      return archiveComplete ? archiveComplete.then(() => summary) : summary;
    } finally { invoiceStore.savingIntake = false; }
  },
  async transferOtherReceipt(inv: CurrentInvoice) {
    if (invoiceStore.savingIntake) throw new Error('正在保存，请稍候');
    if (inv.paymentMatchNote) throw new Error(inv.paymentMatchNote);
    if (invoiceActions.intakeDecision(inv).state !== 'receipt') throw new Error('请先确认标记为其他票据');
    if (inv.fields?.number && invoiceStore.ledger[String(inv.fields.number).replace(/\s/g,'')]) throw new Error('同号码已存在于历史台账，请先核对并移入回收站，再转存为其他票据，避免重复计费。');
    invoiceStore.savingIntake = true;
    try {
      const result = await transferReceipt(inv, { getRows: () => paymentStore.rows, saveRows: savePayments, saveAttachment: saveLedgerAttachment });
      inv.paymentId = result.row.id; inv.include = false;
      return result;
    } finally { invoiceStore.savingIntake = false; }
  },
  // —— 历史台账 / 认证查重 ——
  async purgeLedgerTrash(ids: string[]) {
    if (invoiceStore.purgingTrash) throw new Error('正在清理，请稍候');
    invoiceStore.purgingTrash = true;
    try {
      const plan = planTrashPurge(invoiceStore.ledger, readLedgerTrashForChange(), ids);
      if (plan.changed) persistTrashPurge(plan);
      invoiceStore.ledgerTrash = readLedgerTrashForChange();
      let warning = '';
      try { await cleanupPurgedAttachments(() => invoiceStore.ledger, deleteUnusedLedgerAttachments); }
      catch (error) { warning = '部分原件副本尚未清理，可点击“重试原件清理”：' + (error instanceof Error ? error.message : String(error)); }
      invoiceStore.attachmentVersion++;
      return { changed: plan.changed, pending: readTrashCleanupQueue().length, warning };
    } finally { invoiceStore.ledgerTrash = loadLedgerTrash(); invoiceStore.purgingTrash = false; }
  },
  deleteLedgerEntries(keys: string[]) {
    const previousTrashRaw = appStorage.getItem(ledgerTrashKey);
    const previousTrash = readLedgerTrashForChange();
    const plan = moveLedgerToTrash(invoiceStore.ledger, previousTrash, keys);
    if (!plan.changed) return { ...plan, warning: '' };
    try {
      const result = persistLedgerTransition(plan, previousTrash, saveLedger);
      const removed = plan.trash.slice(0, plan.changed);
      try {
        const { unlinkedPayments, unlinkedJournals } = cleanupDeletedLedgerReferences(removed.map(record => record.key));
        if (unlinkedPayments || unlinkedJournals) {
          result.warning += `已自动解除 ${unlinkedPayments} 笔付款、${unlinkedJournals} 笔速记的失效发票绑定。`;
        }
      } catch (error) {
        saveLedger(invoiceStore.ledger);
        if (previousTrashRaw === null) appStorage.removeItem(ledgerTrashKey);
        else appStorage.setItem(ledgerTrashKey, previousTrashRaw);
        throw error;
      }
      invoiceStore.ledger = result.ledger;
      refreshHistory();
      const ids = removed.map(record => record.id);
      toastUndo(`已将 ${result.changed} 张发票移入回收站。` + result.warning, () => {
        if (invoiceStore.purgingTrash) throw new Error('正在整理回收站，请稍后从回收站恢复。');
        const restored = invoiceActions.restoreLedgerEntries(ids);
        toastInfo(`已恢复 ${restored.changed} 张。` + (restored.conflicts ? `另有 ${restored.conflicts} 张同号码记录，请在回收站核对。` : '') + (restored.warning || ''));
      });
      return result;
    } finally { invoiceStore.ledgerTrash = loadLedgerTrash(); }
  },
  restoreLedgerEntries(ids: string[]) {
    const previousTrash = readLedgerTrashForChange();
    const plan = restoreLedgerFromTrash(invoiceStore.ledger, previousTrash, ids);
    if (!plan.changed) return { ...plan, warning: '' };
    try {
      const result = persistLedgerTransition(plan, previousTrash, saveLedger);
      invoiceStore.ledger = result.ledger;
      refreshHistory();
      return result;
    } finally { invoiceStore.ledgerTrash = loadLedgerTrash(); }
  },
  saveProjectAllocation(key: string, allocation: Parameters<typeof withProjectAllocation>[1]) {
    const previous = invoiceStore.ledger[key];
    if (!previous) return { ok: false, message: '未找到台账记录。' };
    try {
      const entry = withProjectAllocation(previous, allocation);
      const next = { ...invoiceStore.ledger, [key]: entry };
      saveEditedLedger(next, key);
      refreshHistory();
      return { ok: true };
    } catch (error) { return { ok: false, message: (error instanceof Error ? error.message : String(error)) }; }
  },
  saveReviewedInvoice(key: string, changes: InvoiceFact) {
    const prev = invoiceStore.ledger[key];
    if (!prev) return {ok:false, message:"记录不存在"};
    const allowed = ["paymentDate","service","remark","allocation","date","buyer","seller","type","amount","tax","total","project","purpose","payer","reimburser","expenseOwner","assignmentNote",
      "invoiceStatus","redBlue","redLockFlag","redOffsetTargetNumber","redConfirmNo"] as const;
    const editableKeys = new Set<string>(allowed);
    const entry = {...prev, ...Object.fromEntries(Object.entries(changes).filter(([k])=>editableKeys.has(k)))};
    const typeChanged = Object.hasOwn(changes, 'type');
    if (typeChanged) {
      const type = String(entry.type || '');
      entry.taxKind = /专用/.test(type) ? '专用发票' : /普通/.test(type) ? '普通发票' : '';
    }
    if (isMultiProject(prev)) {
      entry.allocation = prev.allocation;
      entry.project = '';
      entry.projectAllocations = prev.projectAllocations;
    }
    const errors = [...invoiceProblems(entry), ...(isMultiProject(entry) ? projectAllocationState(entry).errors : [])];
    if (errors.length) return {ok:false, message:errors.join("；")};
    entry.reviewedAt = new Date().toISOString();
    const next = {...invoiceStore.ledger, [key]:entry};
    saveEditedLedger(next, key);
    const reviewedFields = Object.fromEntries(allowed.filter(k => entry[k] != null).map(k => [k, entry[k]]));
    if (typeChanged) reviewedFields.taxKind = entry.taxKind;
    for (const inv of invoiceStore.invoices) {
      if (inv.fields?.number === entry.number) Object.assign(inv.fields, reviewedFields);
    }
    refreshHistory(); return {ok:true};
  },
  applyExpensePreview(result: {ledger: Ledger}) {
    saveEditedLedger(result.ledger); refreshHistory();
  },
  async importExpenseReport(file: File) {
    const { importExpenseWorkbook } = await import('./lib/expense-import.ts');
    const result = importExpenseWorkbook(invoiceStore.ledger, await file.arrayBuffer());
    if (!result.recognized) throw new Error("未找到可识别的发票号码和工地或付款账户列。");
    saveEditedLedger(result.ledger);
    refreshHistory();
    return result;
  },
  async importInputInvoiceReport(file: File) {
    if (!file) return { imported: 0, added: 0, updated: 0 };
    const bytes = await file.arrayBuffer();
    const { importInputInvoiceWorkbookBytes } = await import('./lib/invoice-ledger.ts');
    const { ledger, imported, added, updated } = importInputInvoiceWorkbookBytes(invoiceStore.ledger, bytes, { sourceName: file.name });
    saveEditedLedger(ledger);
    refreshHistory();
    await syncMatchedAttachments();
    await invoiceActions.retrySupplementMatches();
    invoiceStore.msg = `进项历史导入完成：${imported} 张，新增 ${added} 张，更新 ${updated} 张。请在历史报销核对中检查使用情况。`;
    return { imported, added, updated };
  },
  updateReconciliation(key: string, changes: InvoiceFact) {
    const previous = invoiceStore.ledger[key];
    if (!previous) return { ok: false, message: "未找到台账记录。" };
    const allowed = ["reimbursement", "reimbursementDate", "reimburser", "project", "purpose", "payment", "payer", "tags", "allocation"];
    const patch = Object.fromEntries(Object.entries(changes).filter(([k]) => allowed.includes(k)));
    if (isMultiProject(previous) && ('project' in patch || 'allocation' in patch)) return { ok: false, message: '请在工地分配中调整多工地归属。' };
    if (patch.allocation === '多工地分配') return { ok: false, message: '请在工地分配中填写各工地金额。' };
    if (patch.project) patch.allocation = '指定工地';
    const nextEntry = { ...previous, ...patch };
    if (patch.reimbursement === "已报销" && !nextEntry.reimbursementDate) return { ok: false, message: "请先填写报销日期。" };
    const clearsRequiredField = ["reimburser", "project", "purpose"].some(k => Object.hasOwn(patch, k) && !String(patch[k] || "").trim());
    if (nextEntry.reimbursement === "已报销" && (patch.reimbursement === "已报销" || clearsRequiredField)) {
      const missing = missingReimbursementFields(nextEntry);
      if (missing.length) return { ok: false, message: `请先填写${missing.join("、")}，再标记已报销。` };
    }
    const next = { ...invoiceStore.ledger, [key]: nextEntry };
    saveEditedLedger(next, key);
    if (patch.reimbursement === "已报销") {
      for (const inv of invoiceStore.invoices) {
        if (historyStatus(next, inv).entry?.key === key) { inv.include = false; inv.includeTouched = false; }
      }
    }
    refreshHistory();
    return { ok: true };
  },
  markReimbursedBatch(keys: string[], date: string) {
    const result = markReimbursedBatch(invoiceStore.ledger, keys, date);
    saveLedger(result.ledger);
    invoiceStore.ledger = result.ledger;
    for (const inv of invoiceStore.invoices) {
      if (historyStatus(result.ledger, inv).entry?.reimbursement === "已报销") {
        inv.include = false;
        inv.includeTouched = false;
      }
    }
    refreshHistory();
    return result;
  },
  updateCurrentReimbursements(invoices: CurrentInvoice[], action: string, date: string) {
    if (action === "mark") assertLedgerEligible(invoices);
    if (action === "mark") { const bad = invoices.find(inv => invoiceProblems(inv.fields).length); if (bad) throw new Error("请先复核完整票面：" + invoiceProblems(bad.fields).join("、")); }
    const previous = invoiceStore.ledger;
    const result = updateCurrentReimbursements(previous, invoices, action, date);
    saveLedger(result.ledger);
    invoiceStore.ledger = result.ledger;
    if (action === "mark") {
      for (const inv of invoiceStore.invoices) {
        if (historyStatus(result.ledger, inv).entry?.reimbursement === "已报销") { inv.include = false; inv.includeTouched = false; }
      }
      for (const inv of invoices) {
        const key = ledgerKey(inv);
        if (!previous[key] && result.ledger[key]) void queueInvoiceArchive(key, inv.blob);
      }
    }
    refreshHistory();
    return result;
  },
  setInvoiceExpenseTag(inv: CurrentInvoice, tag: string) {
    inv.expenseTag = tag; inv.expenseTagSet = true;
    inv.manualEditPending=true;
    return { ok: true };
  },
  clearLedger() {
    const result = invoiceActions.deleteLedgerEntries(Object.keys(invoiceStore.ledger));
    invoiceStore.msg = `已将 ${result.changed} 张发票移入回收站，可随时恢复。${result.warning || ''}`;
  },
  recordToLedger(name: string) {
    const list = orderedForPrint().map((x) => x.inv).filter((inv) => inv.status === "done");
    assertLedgerEligible(list);
    const { ledger, added, repeated } = recordInvoices(invoiceStore.ledger, list, { name: name || "报销批次" });
    invoiceStore.ledger = ledger;
    saveLedger(ledger);
    for (const inv of list) void queueInvoiceArchive(ledgerKey(inv), inv.blob);
    refreshHistory();
    invoiceStore.msg = `已记入历史台账：新增 ${added} 张，更新 ${repeated} 张。`;
    return { added, repeated };
  },
  markPrinted(ids: string[], name: string) {
    const idSet = ids && ids.length ? new Set(ids) : null;
    const list = orderedForPrint()
      .map((x) => x.inv)
      .filter((inv) => inv.status === "done" && (!idSet || idSet.has(inv.id)));
    assertLedgerEligible(list);
    const { ledger, added, updated, printed } = markPrintedInvoices(invoiceStore.ledger, list, { name: name || "打印批次" });
    invoiceStore.ledger = ledger;
    saveLedger(ledger);
    for (const inv of list) void queueInvoiceArchive(ledgerKey(inv), inv.blob);
    refreshHistory();
    invoiceStore.msg = `已标记打印：${printed} 张，新增台账 ${added} 张，更新 ${updated} 张。`;
    return { added, updated, printed };
  },
  importVerifiedRows(rows: ExcelRow[]) {
    const numbers = parseVerifiedNumbers(rows);
    const { ledger, matched, unmatched } = markVerified(invoiceStore.ledger, numbers, new Date().toISOString().slice(0, 10));
    invoiceStore.ledger = ledger;
    saveLedger(ledger);
    refreshHistory();
    invoiceStore.msg = `认证清单导入：识别 ${numbers.length} 个发票号码，匹配台账 ${matched} 张，另登记 ${unmatched} 张仅认证记录。`;
    return { count: numbers.length, matched, unmatched };
  },
  refreshHistory,
  syncMatchedAttachments,
  async refreshInvoiceMatches() {
    invoiceActions.refreshDuplicates();
    refreshHistory();
    return syncMatchedAttachments();
  },
};

export function assertLedgerEligible(invoices: readonly CurrentInvoice[]) {
  const bad = invoices.find(inv => !canEnterLedger(inv, directory.buyers, invoiceStore.ledger, directory.aliases, directoryBuyerChecker.value));
  if (bad) throw new Error(invoiceActions.intakeDecision(bad).reason);
}

export function invoiceSummary() {
  let amount = 0, tax = 0, total = 0, n = 0;
  for (const inv of filteredInvoices()) {
    if (!inv.include || supplementType(inv.fields)) continue;
    n++;
    amount += Number(inv.fields.amount) || 0;
    tax += Number(inv.fields.tax) || 0;
    total += Number(inv.fields.total) || 0;
  }
  const r2 = (x: number) => Math.round(x * 100) / 100;
  return { count: n, amount: r2(amount), tax: r2(tax), total: r2(total) };
}

// 未识别的购买方/类型在筛选里统一归到“未识别”桶（显示留空意味，不再编造“未识别购买方”等文字）
export const UNSET_LABEL = "未识别";

export function buyerOptions() {
  const set = new Set<string>();
  for (const buyer of directory.buyers) if (String(buyer).trim()) set.add(String(buyer).trim());
  return ["全部", ...[...set].sort((a, b) => a.localeCompare(b, "zh-Hans-CN"))];
}

export function docTypeOptions() {
  const set = new Set<string>();
  for (const inv of invoiceStore.invoices) set.add((inv.fields.docType || inv.fields.type || "").trim() || UNSET_LABEL);
  return ["全部", ...[...set].sort((a, b) => a.localeCompare(b, "zh-Hans-CN"))];
}

export function passesInvoiceFilters(inv: CurrentInvoice) {
  const buyer = (inv.fields.buyer || "").trim() || UNSET_LABEL;
  const docType = (inv.fields.docType || inv.fields.type || "").trim() || UNSET_LABEL;
  return (invoiceStore.buyerFilter === "全部" || normalizeBuyerName(resolveArchiveName('buyers', buyer)) === normalizeBuyerName(resolveArchiveName('buyers', invoiceStore.buyerFilter)))
    && (invoiceStore.docTypeFilter === "全部" || docType === invoiceStore.docTypeFilter);
}

export function filteredInvoices() {
  return invoiceStore.invoices.filter((inv) => passesInvoiceFilters(inv));
}

// 选中的分目录维度下，该发票的文件夹路径（用于左右两栏分组排序与分组标签展示）
export function groupPath(inv: CurrentInvoice) {
  return invoiceFolderParts(inv, invoiceStore.groupDims || []);
}

// 先按所选分目录维度（顺序）分组，再组内按开票日期升序；无日期排最后。
// 这样左右两栏顺序与“整理导出”的文件夹分类完全一致（待优化#3）。
export function sortedInvoices({ applyFilters = true } = {}) {
  const dims = invoiceStore.groupDims || [];
  const arr = invoiceStore.invoices.slice();
  const folders = new Map<CurrentInvoice,string[]>();
  if (dims.length) for (const inv of arr) folders.set(inv, invoiceFolderParts(inv, dims));
  arr.sort((a, b) => {
    for (let i = 0; i < dims.length; i++) {
      const c = (folders.get(a)?.[i] || "").localeCompare(folders.get(b)?.[i] || "", "zh-Hans-CN");
      if (c) return c;
    }
    const da = a.fields.date || "";
    const db = b.fields.date || "";
    if (da && db) return da.localeCompare(db) || a.id.localeCompare(b.id);
    if (da && !db) return -1;
    if (!da && db) return 1;
    return a.id.localeCompare(b.id);
  });
  return arr.map((inv, i) => ({
    inv,
    seq: i + 1,
    needsReview: !inv.fields.date || !inv.fields.total || !inv.fields.seller || !inv.fields.buyer || /需复核|请.*核对/.test(inv.systemNote || "") || !!inv.duplicateReason || !!inv.history?.usedBefore,
  })).filter((x) => !applyFilters || passesInvoiceFilters(x.inv));
}

// 仅勾选要打印的，保持排序与全局序号（序号在两侧一致，所以不重新编号）
export function orderedForPrint() {
  return sortedInvoices().filter((x) => x.inv.include);
}

// 把发票展开成“打印单元”（每页一个槽位），顺序与导出 PDF 完全一致。
export function printUnits() {
  const units = [];
  const slots = planSlots(invoiceStore.perPage);
  for (const { inv, seq, needsReview } of orderedForPrint()) {
    const imgs = inv.renderedPages && inv.renderedPages.length ? inv.renderedPages : null;
    const pc = inv.pageCount || (imgs ? imgs.length : 0) || inv.pages.length || 1;
    for (let k = 0; k < pc; k++) {
      units.push({
        invId: inv.id,
        inv,
        seq,
        page: k,
        ...printPageOrientation(inv, k, slots[units.length % slots.length]!),
        pageCount: pc,
        needsReview,
        // 真实渲染页图（与导出打印 PDF 一致）；尚未渲染好/失败则为 null，预览回退信息卡片
        image: imgs && imgs[k] ? imgs[k] : null,
      });
    }
  }
  return units;
}

export function selectInvoice(id: string) {
  invoiceStore.selectedId = id;
}
