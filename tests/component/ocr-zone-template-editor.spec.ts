import { beforeAll, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import OcrZoneTemplateEditor from '../../src/components/OcrZoneTemplateEditor.vue';
import { appSettings } from '../../src/lib/app-settings.ts';
import { DEFAULT_INVOICE_ZONES, DEFAULT_OCR_REGION_RULES, normalizeOcrRegionRules } from '../../src/lib/ocr-region-rules.ts';

vi.mock('../../src/lib/local-data.ts', () => ({
  flushLocalData: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../../src/lib/app-settings.ts', async importOriginal => {
  const actual = await importOriginal<typeof import('../../src/lib/app-settings.ts')>();
  return { ...actual, saveAppSettings: vi.fn() };
});

beforeAll(() => {
  if (typeof HTMLDialogElement !== 'undefined') {
    HTMLDialogElement.prototype.showModal ??= function showModal() { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close ??= function close() { this.removeAttribute('open'); };
  }
});

describe('OcrZoneTemplateEditor', () => {
  it('renders 9 fine-grained invoice zones with 8 resize handles and updates live preview on mode switch', async () => {
    appSettings.ocrRegionRules = normalizeOcrRegionRules(DEFAULT_OCR_REGION_RULES);
    const wrapper = mount(OcrZoneTemplateEditor, {
      props: { open: true },
      global: { stubs: { Teleport: true } },
    });

    expect(wrapper.find('.virtual-doc-svg').exists()).toBe(true);
    expect(wrapper.findAll('.zone-box')).toHaveLength(DEFAULT_INVOICE_ZONES.length);
    // Selected first zone exposes 8 directional resize handles
    expect(wrapper.findAll('.zone-handle')).toHaveLength(8);
    const initialPreviewCount = wrapper.findAll('.live-group-rect').length;

    // Select 明细表（逐格独立） and switch it to 整块合并 -> live grouped blocks count drops noticeably
    const itemsZone = wrapper.findAll('.zone-item').find(el => el.text().includes('明细表'));
    expect(itemsZone).toBeTruthy();
    await itemsZone!.trigger('click');
    const mergeBlockBtn = wrapper.findAll('.mode-btn').find(b => b.text().includes('整块合并'));
    expect(mergeBlockBtn).toBeTruthy();
    await mergeBlockBtn!.trigger('click');

    const mergedPreviewCount = wrapper.findAll('.live-group-rect').length;
    expect(mergedPreviewCount).toBeLessThan(initialPreviewCount);
  });

  it('supports blocks breakdown tab, batch-synthesized virtual view, and saving updated zones', async () => {
    appSettings.ocrRegionRules = normalizeOcrRegionRules(DEFAULT_OCR_REGION_RULES);
    const wrapper = mount(OcrZoneTemplateEditor, {
      props: {
        open: true,
        batchSamples: [
          {
            id: 'inv-1',
            title: '样例发票1.pdf',
            regions: [
              { text: '电子发票（普通发票）', x: 0.34, y: 0.05, width: 0.30, height: 0.04, page: 0, score: 0.99 },
              { text: '名称：广州力洋建筑劳务有限公司', x: 0.08, y: 0.23, width: 0.34, height: 0.025, page: 0, score: 0.97 },
            ],
          },
        ],
      },
      global: { stubs: { Teleport: true } },
    });

    // Batch synthesized virtual tab appears and switches cleanly
    const batchTab = wrapper.findAll('.src-tab').find(b => b.text().includes('本批汇总参考'));
    expect(batchTab).toBeTruthy();
    await batchTab!.trigger('click');
    expect(wrapper.find('svg[aria-label="本批票据汇总虚拟参考图"]').exists()).toBe(true);

    // Switch back to virtual invoice and inspect grouped blocks breakdown tab
    const invTab = wrapper.findAll('.src-tab').find(b => b.text().includes('虚拟标准发票'));
    await invTab!.trigger('click');
    const blocksTab = wrapper.findAll('.sidebar-tab').find(b => b.text().includes('识别块明细'));
    expect(blocksTab).toBeTruthy();
    await blocksTab!.trigger('click');
    expect(wrapper.findAll('.block-row').length).toBeGreaterThan(10);
    expect(wrapper.text()).toContain('名称：中国石化销售股份有限公司广东广州石油分公司');

    // Click ✂ 拆开 on single block （小写）¥500.00 -> splits into （小写） (label) + ¥500.00 (value) without re-OCR
    const lowercaseRow = wrapper.findAll('.block-row').find(r => r.text().includes('（小写）¥500.00'));
    expect(lowercaseRow).toBeTruthy();
    const inlineSplitBtn = lowercaseRow!.findAll('button').find(b => b.text().includes('拆开'));
    expect(inlineSplitBtn).toBeTruthy();
    await inlineSplitBtn!.trigger('click');
    expect(wrapper.text()).toContain('¥500.00');
    expect(wrapper.findAll('.block-row').some(r => r.text().includes('（小写）') && r.text().includes('标签'))).toBe(true);
    expect(wrapper.findAll('.block-row').some(r => r.text().includes('¥500.00') && r.text().includes('数值'))).toBe(true);

    // Check two blocks and compose them into 1 custom composed block
    const checkboxes = wrapper.findAll('.block-row input[type="checkbox"]');
    await checkboxes[0]!.trigger('change');
    await checkboxes[1]!.trigger('change');
    const composeBtn = wrapper.find('.compose-go-btn');
    expect(composeBtn.exists()).toBe(true);
    await composeBtn.trigger('click');
    expect(wrapper.findAll('.block-row.is-composed').length).toBe(1);

    // Switch back to zones tab, delete the last zone, and save (persists inlineSplits & composeRules too)
    const zonesTab = wrapper.findAll('.sidebar-tab').find(b => b.text().includes('区域设置'));
    await zonesTab!.trigger('click');
    const delButtons = wrapper.findAll('.zone-item .zone-del');
    await delButtons[delButtons.length - 1]!.trigger('click');
    expect(wrapper.findAll('.zone-box')).toHaveLength(DEFAULT_INVOICE_ZONES.length - 1);

    const saveBtn = wrapper.findAll('button').find(b => b.text().includes('保存并立即生效'));
    expect(saveBtn).toBeTruthy();
    await saveBtn!.trigger('click');
    await flushPromises();

    expect(appSettings.ocrRegionRules.zones).toHaveLength(DEFAULT_INVOICE_ZONES.length - 1);
    expect(appSettings.ocrRegionRules.inlineSplits?.length).toBe(1);
    expect(appSettings.ocrRegionRules.composeRules?.length).toBe(1);
    expect(wrapper.emitted('saved')).toBeTruthy();
  });
});
