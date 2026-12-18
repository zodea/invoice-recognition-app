import { describe, expect, it, vi } from 'vitest';
import {
  checkDeliveryArithmetic,
  expandCropBox,
  findLowConfidenceFields,
  findLowConfidenceInvoiceFields,
  recheckSuspectRegions,
} from '../../src/lib/ocr-confidence-guard.ts';
import type { OcrRegion } from '../../src/lib/ocr.ts';

describe('ocr-confidence-guard', () => {
  it('expands crop boxes safely within [0, 1]', () => {
    const expanded = expandCropBox({ x: 0.01, y: 0.95, width: 0.2, height: 0.04 });
    expect(expanded.x).toBe(0);
    expect(expanded.y).toBeLessThan(0.95);
    expect(expanded.x + expanded.width).toBeLessThanOrEqual(1);
    expect(expanded.y + expanded.height).toBeLessThanOrEqual(1);
  });

  it('finds low-confidence critical fields and skips high-confidence ones', () => {
    const regions: OcrRegion[] = [
      { text: '单号：0005876', x: 0.6, y: 0.1, width: 0.25, height: 0.04, page: 0, score: 0.68, lowConfidence: true },
      { text: '2026-03-09', x: 0.1, y: 0.1, width: 0.2, height: 0.04, page: 0, score: 0.97, lowConfidence: false },
    ];
    const suspects = findLowConfidenceFields(
      { orderNo: '0005876', date: '2026-03-09' },
      regions,
      { orderNo: '单号', date: '日期' }
    );
    expect(suspects).toHaveLength(1);
    expect(suspects[0]?.key).toBe('orderNo');
    expect(suspects[0]?.label).toBe('单号');
  });

  it('finds low-confidence invoice fields via keyFieldRegions overlap', () => {
    const regions: OcrRegion[] = [
      { text: '价税合计：850.00', x: 0.5, y: 0.7, width: 0.3, height: 0.05, page: 0, score: 0.71, lowConfidence: true },
      { text: '发票号码：24442000000123456789', x: 0.5, y: 0.05, width: 0.4, height: 0.04, page: 0, score: 0.98 },
    ];
    const suspects = findLowConfidenceInvoiceFields(
      { total: 850, number: '24442000000123456789' },
      regions,
      0
    );
    expect(suspects.map(s => s.key)).toEqual(['total']);
  });

  it('triggers zoomed red_stamp_suppress re-OCR and clears warning when score improves', async () => {
    const recognizeRegion = vi.fn(async (_page, _crop, onRegions, _options?: { enhance?: string }) => {
      onRegions?.([{ text: '850.00', x: 0.5, y: 0.7, width: 0.2, height: 0.05, page: 0, score: 0.94 }]);
      return ['850.00'];
    });
    const res = await recheckSuspectRegions(
      [{ dataUrl: 'data:image/png;base64,AA==', pageIndex: 0 }],
      [{
        key: 'total',
        label: '价税合计',
        value: '850.00',
        region: { text: '850.00', x: 0.5, y: 0.7, width: 0.2, height: 0.05, page: 0, score: 0.65, lowConfidence: true },
      }],
      recognizeRegion
    );
    expect(recognizeRegion).toHaveBeenCalledTimes(1);
    expect(recognizeRegion.mock.calls[0]?.[3]).toEqual({ enhance: 'red_stamp_suppress' });
    expect(res.retriedLines).toEqual(['850.00']);
    expect(res.warnings).toEqual([]);
  });

  it('emits review warning when zoomed re-OCR remains low confidence', async () => {
    const recognizeRegion = vi.fn(async (_page, _crop, onRegions) => {
      onRegions?.([{ text: '350.00', x: 0.5, y: 0.7, width: 0.2, height: 0.05, page: 0, score: 0.72 }]);
      return ['350.00'];
    });
    const res = await recheckSuspectRegions(
      [{ dataUrl: 'data:image/png;base64,AA==', pageIndex: 0 }],
      [{
        key: 'total',
        label: '价税合计',
        value: '350.00',
        region: { text: '350.00', x: 0.5, y: 0.7, width: 0.2, height: 0.05, page: 0, score: 0.62, lowConfidence: true },
      }],
      recognizeRegion
    );
    expect(res.warnings).toHaveLength(1);
    expect(res.warnings[0]).toContain('价税合计(72%)');
  });

  it('flags delivery-note arithmetic mismatches', () => {
    const warnings = checkDeliveryArithmetic(
      [{ name: '电缆', quantity: 10, unitPrice: 85, total: 350 }],
      850
    );
    expect(warnings.some(w => w.includes('数量×单价(850)与金额(350)不一致'))).toBe(true);
    expect(warnings.some(w => w.includes('明细合计(350)与单据总计(850)不一致'))).toBe(true);
  });
});
