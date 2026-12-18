import type { OcrEnhanceMode, OcrPage, OcrRegion } from './ocr.ts';
import { keyFieldRegions } from './recognition-regions.ts';

export const LOW_CONFIDENCE_THRESHOLD = 0.85;

export interface SuspectFieldRegion {
  key: string;
  label: string;
  value: string;
  region: OcrRegion;
}

export type RegionRecognizer = (
  page: OcrPage,
  crop: Pick<OcrRegion, 'x' | 'y' | 'width' | 'height'>,
  onRegions?: (regions: OcrRegion[]) => void,
  options?: { enhance?: OcrEnhanceMode }
) => Promise<string[]>;

export function expandCropBox(
  box: Pick<OcrRegion, 'x' | 'y' | 'width' | 'height'>,
  marginRatio = 0.15,
  minPad = 0.015
) {
  const padX = Math.max(minPad, box.width * marginRatio);
  const padY = Math.max(minPad, box.height * marginRatio);
  const x = Math.max(0, box.x - padX);
  const y = Math.max(0, box.y - padY);
  const right = Math.min(1, box.x + box.width + padX);
  const bottom = Math.min(1, box.y + box.height + padY);
  return { x, y, width: Math.max(0.01, right - x), height: Math.max(0.01, bottom - y) };
}

function normalizeToken(value: unknown) {
  return String(value ?? '').normalize('NFKC').replace(/[\s,，￥¥]/g, '');
}

/**
 * Matches critical field values against OCR regions and returns those whose OCR
 * confidence score is below `threshold` (or explicitly tagged `lowConfidence`).
 */
export function findLowConfidenceFields(
  fields: Record<string, unknown>,
  regions: OcrRegion[],
  labels: Record<string, string>,
  threshold = LOW_CONFIDENCE_THRESHOLD
): SuspectFieldRegion[] {
  const suspects: SuspectFieldRegion[] = [];
  const seen = new Set<string>();
  for (const [key, label] of Object.entries(labels)) {
    const raw = fields[key];
    const target = normalizeToken(raw);
    if (!target) continue;
    const matched = regions.filter(r => {
      const score = r.score ?? 1;
      if (score >= threshold && !r.lowConfidence) return false;
      const normText = normalizeToken(r.text);
      return normText.includes(target) || (target.length >= 4 && target.includes(normText) && normText.length >= 3);
    });
    if (matched.length && !seen.has(key)) {
      seen.add(key);
      // Pick lowest-confidence matching region for zoomed re-OCR
      matched.sort((a, b) => (a.score ?? 1) - (b.score ?? 1));
      suspects.push({ key, label, value: String(raw), region: matched[0]! });
    }
  }
  return suspects;
}

/**
 * Finds low-confidence invoice fields by combining `keyFieldRegions` geometric
 * matching with per-region OCR scores.
 */
export function findLowConfidenceInvoiceFields(
  fields: Record<string, unknown>,
  regions: OcrRegion[],
  page = 0,
  threshold = LOW_CONFIDENCE_THRESHOLD
): SuspectFieldRegion[] {
  const matchedBoxes = keyFieldRegions(fields, regions, page, 0);
  const suspects: SuspectFieldRegion[] = [];
  const seen = new Set<string>();
  for (const box of matchedBoxes) {
    if (seen.has(box.key)) continue;
    const overlapping = regions.filter(r =>
      r.page === page
      && r.x < box.x + box.width
      && r.x + r.width > box.x
      && r.y < box.y + box.height
      && r.y + r.height > box.y
    );
    const minScore = overlapping.reduce((min, r) => Math.min(min, r.score ?? 1), 1);
    const flagged = minScore < threshold || overlapping.some(r => r.lowConfidence);
    if (flagged) {
      seen.add(box.key);
      suspects.push({
        key: box.key,
        label: box.label,
        value: box.value,
        region: {
          x: box.x,
          y: box.y,
          width: box.width,
          height: box.height,
          text: box.text,
          page,
          score: minScore,
          lowConfidence: true,
        },
      });
    }
  }
  return suspects;
}

/**
 * Runs at most `maxAttempts` zoomed-crop re-OCR passes with red-stamp suppression
 * on low-confidence critical regions. Returns updated texts/regions and remaining warnings.
 */
export async function recheckSuspectRegions(
  pages: OcrPage[],
  suspects: SuspectFieldRegion[],
  recognizeRegion: RegionRecognizer,
  { maxAttempts = 3, threshold = LOW_CONFIDENCE_THRESHOLD }: { maxAttempts?: number; threshold?: number } = {}
) {
  const retriedLines: string[] = [];
  const retriedRegions: OcrRegion[] = [];
  const unresolved: SuspectFieldRegion[] = [];

  for (const suspect of suspects.slice(0, maxAttempts)) {
    const page = pages.find(p => (p.pageIndex ?? 0) === suspect.region.page) ?? pages[suspect.region.page] ?? pages[0];
    if (!page) {
      unresolved.push(suspect);
      continue;
    }
    const crop = expandCropBox(suspect.region);
    let newRegions: OcrRegion[] = [];
    try {
      const lines = await recognizeRegion(page, crop, hits => { newRegions = hits; }, { enhance: 'red_stamp_suppress' });
      retriedLines.push(...lines);
      retriedRegions.push(...newRegions);
      const bestScore = newRegions.reduce((max, r) => Math.max(max, r.score ?? 0), 0);
      if (!lines.length || bestScore < threshold) {
        unresolved.push({ ...suspect, region: { ...suspect.region, score: Math.max(suspect.region.score ?? 0, bestScore), lowConfidence: true } });
      }
    } catch {
      unresolved.push(suspect);
    }
  }
  for (const extra of suspects.slice(maxAttempts)) {
    unresolved.push(extra);
  }
  const warnings = unresolved.length
    ? [`低置信度字段待复核：${unresolved.map(u => `${u.label}(${Math.round((u.region.score ?? 0) * 100)}%)`).join('、')}`]
    : [];
  return { retriedLines, retriedRegions, unresolved, warnings };
}

/**
 * Checks delivery-note arithmetic consistency (`qty * unitPrice == total`, `sum(items) == statedTotal`).
 */
export function checkDeliveryArithmetic(
  items: ReadonlyArray<{ name?: string; quantity?: string | number; unitPrice?: string | number; total?: string | number }>,
  statedTotal?: string | number | null
): string[] {
  const warnings: string[] = [];
  let sum = 0;
  let hasTotals = false;
  for (const it of items) {
    const q = Number(it.quantity);
    const p = Number(it.unitPrice);
    const t = Number(it.total);
    if (it.total !== '' && it.total != null && Number.isFinite(t)) {
      sum += t;
      hasTotals = true;
    }
    if (it.quantity !== '' && it.unitPrice !== '' && it.total !== '' &&
        Number.isFinite(q) && Number.isFinite(p) && Number.isFinite(t)) {
      const expected = Math.round(q * p * 100) / 100;
      if (Math.abs(expected - t) > 0.05) {
        warnings.push(`明细「${it.name || '未命名'}」数量×单价(${expected})与金额(${t})不一致，请复核`);
      }
    }
  }
  const stated = Number(statedTotal);
  if (hasTotals && statedTotal !== '' && statedTotal != null && Number.isFinite(stated) && Math.abs(sum - stated) > 0.05) {
    warnings.push(`明细合计(${Math.round(sum * 100) / 100})与单据总计(${stated})不一致，请复核`);
  }
  return warnings;
}
