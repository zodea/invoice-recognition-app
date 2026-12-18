// 识别只产生待核对候选；不修改或重命名用户文件。PDF 每页独立分析。
import { parsePaymentEvidence, parsePaymentTransactions } from './payment-evidence.ts';
import { getOcrCache, putOcrCache } from './ocr-cache.ts';
import { isPdf } from './file-utils.ts';
import { intakeFile } from './fileIntake.ts';

import type { EvidenceFields } from './payment-types.ts';
import { findLowConfidenceFields, recheckSuspectRegions } from './ocr-confidence-guard.ts';
import type { OcrPage, OcrRegion } from './ocr.ts';
interface EvidenceOptions {
  maxPages?:number; sha256?:string; onProgress?:(message:string)=>void;
  pdfApi?:{
    extractPdfText(file:Blob, options:{maxPages:number}):Promise<{numPages:number, pages:{lines:{text:string}[]}[]}>
    renderPdfPages:typeof import('./pdftext.ts').renderPdfPages
  };
  recognizePages?:(
    pages:{dataUrl:string,pageIndex:number}[],
    onProgress?: (message:string)=>void,
    options?: {maxEdge?: number, onPageRegions?: (regions: OcrRegion[]) => void}
  )=>Promise<string[]>;
  recognizePageRegion?: typeof import('./ocr.ts').recognizePageRegion;
  parse?:(text:string)=>EvidenceFields;
}
function fieldCount(fields: EvidenceFields) {
  return Object.values(fields).filter(value => value != null && value !== '' && value !== 'unknown').length;
}
function hasKeyField(fields: EvidenceFields) {
  return Boolean(fields.date) || (fields.total != null && fields.total !== '');
}

// ONNX joins adjacent boxes on one physical row. Present known ICBC two-column
// rows to the existing parser in its label/value order, retaining the original OCR text for review.
function parseImportFields(text: string) {
  if (!text.includes('中国工商银行') || !text.includes('网上银行电子回单')) return parsePaymentEvidence(text);
  const rows = text.normalize('NFKC').split('\n').map(row => row.trim().replace(/户\s*名/g, '户名'));
  const parserRows = rows.flatMap((row, i) => {
    const amount = /^金额\s*[:：]?\s*([¥￥]?-?[\d,.]+元)\s*金额\s*\(大写\)/.exec(row);
    if (amount) return [amount[1]!, '金额', '金额(大写)'];
    const accounts = /^户名\s+(.+?公司)\s+户名\s+(.+?公司)$/.exec(row)
      ?? (/^户名\s+户名$/.test(rows[i + 1] ?? '') && /^(\S+公司)\s+(\S+公司)$/.exec(row));
    if (accounts) return [accounts[1]!, '户名', '户名', accounts[2]!];
    return [row];
  });
  return parsePaymentEvidence(parserRows.join('\n'));
}
export async function recognizePaymentEvidenceFile(file:File, options:EvidenceOptions = {}) {
  if (!file) throw new Error('未选择凭证');
  const maxPages = Math.max(1, Math.min(50, options.maxPages || 20));
  const notify = options.onProgress || (() => {});
  const warnings = [];
  const loadPdf = options.pdfApi || (isPdf(file) ? await import('./pdftext.ts') : null);
  const recognize = options.recognizePages || (await import('./ocr.ts')).recognizePages;
  const parse = options.parse || parseImportFields;
  let texts: string[] = [], count = 1;
  if (isPdf(file)) {
    if (!loadPdf) throw Error('PDF 引擎未载入');
    try {
      const extracted = await loadPdf.extractPdfText(file, { maxPages });
      count = Math.min(extracted.numPages, maxPages);
      texts = Array.from({ length: count }, (_, i) => (extracted.pages[i]?.lines || []).map(l => l.text).join('\n'));
      if (extracted.numPages > maxPages) warnings.push('PDF 超过识别页数上限，仅识别前 ' + maxPages + ' 页');
    } catch (error) {
      warnings.push('PDF 文字提取失败，将尝试页面 OCR：' + (error instanceof Error ? error.message : error));
      texts = [];
    }
    // 页面为空时逐页渲染与识别，避免把多个页面的交易混成一笔。
    const missing = texts.length ? texts.map((t, i) => t.trim().length < 8 ? i : -1).filter(i => i >= 0) : null;
    if (missing === null || missing.length) {
      const urls = await loadPdf.renderPdfPages(file, { maxPages, scale: 2 });
      try {
        if (missing === null) { count = urls.length; texts = Array(count).fill(''); }
        const targets = missing || urls.map((_, i) => i);
        for (const i of targets) {
          const dataUrl = urls[i];
          if (!dataUrl) { warnings.push('第 ' + (i + 1) + ' 页渲染失败，请人工核对'); continue; }
          try {
            notify('识别第 ' + (i + 1) + '/' + count + ' 页');
            texts[i] = (await recognize([{ dataUrl, pageIndex: i }])).join('\n');
          } catch (error) { warnings.push('第 ' + (i + 1) + ' 页识别失败：' + (error instanceof Error ? error.message : error)); }
        }
      } finally { urls.forEach(url => { if (url) URL.revokeObjectURL(url); }); }
    }
  } else {
    const key = options.sha256 && 'payment:' + options.sha256;
    const cached = await getOcrCache(key);
    if (cached) texts = [cached.rawText];
    else {
      const url = URL.createObjectURL(file);
      try {
        notify('识别图片内容');
        const page: OcrPage[] = [{ dataUrl: url, pageIndex: 0 }];
        const imageRegions: OcrRegion[] = [];
        let rawText = (await recognize(page as {dataUrl:string,pageIndex:number}[], undefined, {
          maxEdge: 1280,
          onPageRegions: hits => imageRegions.push(...hits),
        })).join('\n');
        let parsed = parse(rawText);
        let cacheable = true;
        if (!hasKeyField(parsed)) {
          try {
            notify('按高分辨率复核图片');
            const retryRegions: OcrRegion[] = [];
            const retry = (await recognize(page as {dataUrl:string,pageIndex:number}[], undefined, {
              maxEdge: 1800,
              onPageRegions: hits => retryRegions.push(...hits),
            })).join('\n');
            const retryFields = parse(retry);
            const firstCount = fieldCount(parsed), retryCount = fieldCount(retryFields);
            const winsTie = hasKeyField(retryFields) || retry.trim().length > rawText.trim().length;
            if (retryCount > firstCount || (retryCount === firstCount && winsTie)) {
              rawText = retry;
              parsed = retryFields;
              imageRegions.splice(0, imageRegions.length, ...retryRegions);
            }
          } catch (error) {
            cacheable = false;
            warnings.push('高分辨率复核失败，保留首次识别文字：' + (error instanceof Error ? error.message : error));
          }
        }
        const suspects = findLowConfidenceFields(
          { date: parsed.date, total: parsed.total, seller: parsed.seller, counterparty: parsed.counterparty },
          imageRegions,
          { date: '日期', total: '金额', seller: '收款方', counterparty: '交易对手' }
        );
        if (suspects.length) {
          const recognizeRegion = options.recognizePageRegion || (options.recognizePages ? null : (await import('./ocr.ts')).recognizePageRegion);
          if (recognizeRegion) {
            const recheck = await recheckSuspectRegions(page, suspects, recognizeRegion);
            if (recheck.retriedLines.length) {
              const merged = parse([rawText, ...recheck.retriedLines].join('\n'));
              if (fieldCount(merged) >= fieldCount(parsed)) {
                rawText = [rawText, ...recheck.retriedLines].join('\n');
                parsed = merged;
              }
            }
            warnings.push(...recheck.warnings);
          } else {
            warnings.push(`低置信度字段待复核：${suspects.map(u => `${u.label}(${Math.round((u.region.score ?? 0) * 100)}%)`).join('、')}`);
          }
        }
        texts = [rawText];
        if (cacheable && rawText.trim()) await putOcrCache(key, { rawText, regions: imageRegions, parsedFields: parsed });
      } finally { URL.revokeObjectURL(url); }
    }
  }
  const pages = Array.from({length: count}, (_, i) => ({ page: i + 1, text: texts[i] || '', fields: parse(texts[i] || ''), transactions: parsePaymentTransactions(texts[i] || '') }));
  if (!pages.some(p => p.text.trim())) warnings.push('未识别到文字，请人工对照原件');
  // 多页字段冲突不能合成单笔；只输出唯一确定的共同字段。
  const keys = ['date','seller','total','direction','counterparty','kind','paymentStatus','transactionId','orderId','message'] as const;
  const fields:EvidenceFields = {};
  for (const key of keys) {
    const values = [...new Set(pages.map(p => p.fields[key]).filter(v => v !== '' && v != null))];
    const value = values.length === 1 ? values[0] : '';
    if (key === 'total') fields.total = value;
    else fields[key] = String(value ?? '');
    if (values.length > 1 && key !== 'direction') warnings.push('各页 ' + key + ' 不一致，请逐页核对');
  }
  const sourceGroup = intakeFile(file).parentFolder;
  const transactions = pages.flatMap(page => (page.transactions.length ? page.transactions : [page.fields]).map((fields, i) => ({ page: page.page, index: i + 1, fields: sourceGroup ? { ...fields, sourceGroup } : fields })));
  if (transactions.length > 1 || pages.filter(page => page.text.trim()).length > 1) {
    warnings.push('多页凭证请逐页核对，不自动合并为一笔交易');
    for (const key of keys) fields[key] = '';
  }
  return { file, fields, pages, transactions, warnings };
}
