import { describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import OcrInteractiveOverlay from '../../src/components/OcrInteractiveOverlay.vue';
import { appSettings } from '../../src/lib/app-settings.ts';
import { DEFAULT_OCR_REGION_RULES, normalizeOcrRegionRules } from '../../src/lib/ocr-region-rules.ts';
import type { OcrFrame, OcrRegion } from '../../src/lib/ocr.ts';

vi.mock('../../src/lib/local-data.ts', () => ({
  flushLocalData: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../../src/lib/app-settings.ts', async importOriginal => {
  const actual = await importOriginal<typeof import('../../src/lib/app-settings.ts')>();
  return { ...actual, saveAppSettings: vi.fn() };
});

describe('OcrInteractiveOverlay', () => {
  const regions: OcrRegion[] = [
    { text: '广州市大板东建材有限公司', x: 0.1, y: 0.1, width: 0.4, height: 0.05, page: 0, score: 0.96, lowConfidence: false },
    { text: '850.00', x: 0.6, y: 0.5, width: 0.15, height: 0.04, page: 0, score: 0.71, lowConfidence: true },
    { text: '第二页内容', x: 0.1, y: 0.2, width: 0.3, height: 0.04, page: 1, score: 0.95 },
  ];
  const frames: (OcrFrame & { page?: number })[] = [
    { x: 0.05, y: 0.3, width: 0.9, height: 0.5, kind: 'table', page: 0 },
    { x: 0.02, y: 0.02, width: 0.96, height: 0.96, kind: 'document', page: 0 },
  ];

  it('renders current-page frames, text boxes, and amber low-confidence highlights', () => {
    const wrapper = mount(OcrInteractiveOverlay, {
      props: { regions, frames, page: 0, showTextBoxes: true, showFrames: true },
    });
    expect(wrapper.findAll('.ocr-frame-rect')).toHaveLength(2);
    expect(wrapper.find('.is-frame-table').exists()).toBe(true);
    expect(wrapper.find('.is-frame-document').exists()).toBe(true);
    const textRects = wrapper.findAll('.ocr-text-rect');
    expect(textRects).toHaveLength(2);
    expect(textRects[0]?.classes()).not.toContain('is-low');
    expect(textRects[1]?.classes()).toContain('is-low');
  });

  it('copies text and emits copy event when clicking a text box', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const wrapper = mount(OcrInteractiveOverlay, {
      props: { regions, frames, page: 0 },
    });
    await wrapper.findAll('.ocr-text-rect')[1]!.trigger('click');
    expect(writeText).toHaveBeenCalledWith('850.00');
    expect(wrapper.emitted('copy')?.[0]?.[0]).toBe('850.00');
  });

  it('emits normalized crop-recognize coordinates when dragging in cropMode', async () => {
    const wrapper = mount(OcrInteractiveOverlay, {
      props: { regions, frames, page: 0, cropMode: true, rotation: 0 },
    });
    const root = wrapper.find('.ocr-interactive-overlay');
    vi.spyOn(root.element, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, width: 1000, height: 500, right: 1000, bottom: 500, x: 0, y: 0, toJSON: () => ({}),
    });
    await root.trigger('pointerdown', { button: 0, pointerId: 1, clientX: 100, clientY: 100 });
    await root.trigger('pointermove', { pointerId: 1, clientX: 400, clientY: 250 });
    await root.trigger('pointerup', { pointerId: 1, clientX: 400, clientY: 250 });
    const emitted = wrapper.emitted('crop-recognize')?.[0]?.[0] as { x: number; y: number; width: number; height: number } | undefined;
    expect(emitted).toBeTruthy();
    expect(emitted!.x).toBeCloseTo(0.1, 2);
    expect(emitted!.y).toBeCloseTo(0.2, 2);
    expect(emitted!.width).toBeCloseTo(0.3, 2);
    expect(emitted!.height).toBeCloseTo(0.3, 2);
  });

  it('splits a merged text box immediately via right-click context menu', async () => {
    appSettings.ocrRegionRules = normalizeOcrRegionRules(DEFAULT_OCR_REGION_RULES);
    const mergedSource: OcrRegion[] = [
      { text: '购', x: 0.03, y: 0.21, width: 0.02, height: 0.025, page: 0, score: 0.98 },
      { text: '买', x: 0.03, y: 0.24, width: 0.02, height: 0.025, page: 0, score: 0.98 },
      { text: '方', x: 0.03, y: 0.27, width: 0.02, height: 0.025, page: 0, score: 0.98 },
    ];
    const wrapper = mount(OcrInteractiveOverlay, {
      props: { regions: mergedSource, frames: [], page: 0, docKind: 'invoice' },
    });
    expect(wrapper.findAll('.ocr-text-rect')).toHaveLength(1);

    await wrapper.find('.ocr-text-rect').trigger('contextmenu', { clientX: 40, clientY: 60 });
    const splitBtn = wrapper.find('.ocr-box-menu-btn.is-split');
    expect(splitBtn.exists()).toBe(true);
    await splitBtn.trigger('click');

    expect(wrapper.findAll('.ocr-text-rect')).toHaveLength(3);
  });
});
