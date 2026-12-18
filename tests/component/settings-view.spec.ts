import { describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import SettingsView from '../../src/views/SettingsView.vue';
import { appSettings } from '../../src/lib/app-settings.ts';
import { DEFAULT_OCR_REGION_RULES, normalizeOcrRegionRules } from '../../src/lib/ocr-region-rules.ts';

vi.mock('../../src/lib/local-data.ts', () => ({
  flushLocalData: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../../src/lib/app-settings.ts', async importOriginal => {
  const actual = await importOriginal<typeof import('../../src/lib/app-settings.ts')>();
  return { ...actual, saveAppSettings: vi.fn() };
});

describe('SettingsView', () => {
  it('renders fixed page header with 4 tabs, embeds inline workbench in OCR tab, and preserves custom rules when saving switches', async () => {
    appSettings.ocrRegionRules = normalizeOcrRegionRules({
      ...DEFAULT_OCR_REGION_RULES,
      inlineSplits: [{ id: 'sp-keep', matchPrefix: '（小写）', splitAt: 4, enabled: true }],
    });

    const wrapper = mount(SettingsView, {
      props: { active: true },
      global: { stubs: { LocalDataPanel: { template: '<div class="stub-local-data">数据与备份</div>' } } },
    });

    expect(wrapper.find('.settings-header').exists()).toBe(true);
    const tabs = wrapper.findAll('.settings-tab-btn');
    expect(tabs.map(t => t.text())).toEqual(['数据与备份', '归档与提醒', '识别版式规范', '云识别配置']);
    expect(wrapper.find('.stub-local-data').exists()).toBe(true);

    // Switch to 识别版式规范 tab -> inline visual workbench renders directly without modal
    await tabs[2]!.trigger('click');
    expect(wrapper.find('.zone-workbench.is-inline').exists()).toBe(true);

    // Save basic OCR switches -> existing inlineSplits & zones must be preserved
    const saveBasicBtn = wrapper.findAll('button').find(b => b.text().includes('保存基础开关'));
    expect(saveBasicBtn).toBeTruthy();
    await saveBasicBtn!.trigger('submit');
    await wrapper.find('form').trigger('submit');
    await flushPromises();
    expect(appSettings.ocrRegionRules.inlineSplits).toHaveLength(1);
    expect(appSettings.ocrRegionRules.zones).toHaveLength(DEFAULT_OCR_REGION_RULES.zones.length);

    // Switch to 云识别配置 tab
    await tabs[3]!.trigger('click');
    expect(wrapper.text()).toContain('PaddleOCR-VL');
  });
});
