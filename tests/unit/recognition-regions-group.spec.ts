import { describe, expect, it } from 'vitest';
import { groupInteractiveRegions, type InteractiveRegion } from '../../src/lib/recognition-regions.ts';
import {
  DEFAULT_DELIVERY_ZONES,
  DEFAULT_OCR_REGION_RULES,
  normalizeOcrRegionRules,
  parseKeywordList,
  synthesizeBatchVirtualRegions,
} from '../../src/lib/ocr-region-rules.ts';

describe('groupInteractiveRegions (standard invoice rules)', () => {
  it('merges vertically stacked single characters into one vertical block', () => {
    const chars = ['购', '买', '方', '信', '息'].map((text, idx): InteractiveRegion => ({
      text,
      x: 0.03,
      y: 0.20 + idx * 0.035,
      width: 0.02,
      height: 0.025,
      page: 0,
      score: 0.96,
    }));
    const grouped = groupInteractiveRegions(chars, 0);
    expect(grouped).toHaveLength(1);
    expect(grouped[0]?.text).toBe('购买方信息');
    expect(grouped[0]!.height).toBeGreaterThan(0.14);
  });

  it('keeps invoice table headers and numeric/unit cells strictly separate', () => {
    const regions: InteractiveRegion[] = [
      // Header row
      { text: '单位', x: 0.42, y: 0.42, width: 0.04, height: 0.02, page: 0, score: 0.99 },
      { text: '数量', x: 0.48, y: 0.42, width: 0.04, height: 0.02, page: 0, score: 0.99 },
      { text: '单价', x: 0.56, y: 0.42, width: 0.04, height: 0.02, page: 0, score: 0.99 },
      { text: '金额', x: 0.65, y: 0.42, width: 0.04, height: 0.02, page: 0, score: 0.99 },
      { text: '税率/征收率', x: 0.72, y: 0.42, width: 0.09, height: 0.02, page: 0, score: 0.99 },
      // Data row directly beneath headers
      { text: '升', x: 0.42, y: 0.448, width: 0.02, height: 0.02, page: 0, score: 0.98 },
      { text: '58.01', x: 0.48, y: 0.448, width: 0.05, height: 0.02, page: 0, score: 0.98 },
      { text: '7.627650405', x: 0.54, y: 0.448, width: 0.09, height: 0.02, page: 0, score: 0.98 },
      { text: '442.48', x: 0.65, y: 0.448, width: 0.05, height: 0.02, page: 0, score: 0.98 },
      { text: '13%', x: 0.74, y: 0.448, width: 0.03, height: 0.02, page: 0, score: 0.98 },
    ];
    const grouped = groupInteractiveRegions(regions, 0);
    expect(grouped.map(g => g.text)).toEqual([
      '单位', '数量', '单价', '金额', '税率/征收率',
      '升', '58.01', '7.627650405', '442.48', '13%',
    ]);
  });

  it('keeps distinct labeled fields on the same row separate (bank vs account, buyer vs seller)', () => {
    const regions: InteractiveRegion[] = [
      { text: '销方开户银行：中国工商银行北京路支行；', x: 0.08, y: 0.75, width: 0.28, height: 0.02, page: 0, score: 0.96 },
      { text: '银行账号：36020009292002', x: 0.37, y: 0.75, width: 0.20, height: 0.02, page: 0, score: 0.96 },
    ];
    const grouped = groupInteractiveRegions(regions, 0);
    expect(grouped.map(g => g.text)).toEqual([
      '销方开户银行：中国工商银行北京路支行；',
      '银行账号：36020009292002',
    ]);
  });

  it('merges spaced standard 2-char labels (合 计) and wrapped multi-line continuation paragraphs', () => {
    const regions: InteractiveRegion[] = [
      { text: '合', x: 0.12, y: 0.65, width: 0.02, height: 0.022, page: 0, score: 0.99 },
      { text: '计', x: 0.17, y: 0.65, width: 0.02, height: 0.022, page: 0, score: 0.99 },
      { text: '中国石化销售股份有限公司广东广州', x: 0.56, y: 0.25, width: 0.30, height: 0.022, page: 0, score: 0.95 },
      { text: '石油分公司', x: 0.56, y: 0.278, width: 0.10, height: 0.022, page: 0, score: 0.79, lowConfidence: true },
      { text: '开票人：张三', x: 0.56, y: 0.305, width: 0.14, height: 0.022, page: 0, score: 0.99 },
    ];
    const grouped = groupInteractiveRegions(regions, 0);
    expect(grouped.map(g => g.text)).toEqual([
      '中国石化销售股份有限公司广东广州石油分公司',
      '开票人：张三',
      '合计',
    ]);
    expect(grouped[0]?.lowConfidence).toBe(true);
  });

  it('respects user-configured switches and custom keywords from Settings', () => {
    const verticalChars = ['购', '买', '方'].map((text, idx): InteractiveRegion => ({
      text, x: 0.03, y: 0.2 + idx * 0.03, width: 0.02, height: 0.02, page: 0, score: 0.96,
    }));
    const noVertical = groupInteractiveRegions(verticalChars, 0, {
      ...DEFAULT_OCR_REGION_RULES,
      mergeVerticalLabels: false,
      zones: [],
    });
    expect(noVertical).toHaveLength(3);

    const customRules = normalizeOcrRegionRules({
      extraSplitKeywords: parseKeywordList('车牌号，收货人'),
      extraSpacedLabels: parseKeywordList('经办'),
      zones: [],
    });
    const regions: InteractiveRegion[] = [
      { text: '司机：王五', x: 0.1, y: 0.3, width: 0.1, height: 0.02, page: 0, score: 0.95 },
      { text: '车牌号：粤A12345', x: 0.21, y: 0.3, width: 0.14, height: 0.02, page: 0, score: 0.95 },
      { text: '经', x: 0.1, y: 0.4, width: 0.02, height: 0.02, page: 0, score: 0.95 },
      { text: '办', x: 0.15, y: 0.4, width: 0.02, height: 0.02, page: 0, score: 0.95 },
    ];
    const grouped = groupInteractiveRegions(regions, 0, customRules);
    expect(grouped.map(g => g.text)).toEqual(['司机：王五', '车牌号：粤A12345', '经办']);
  });

  it('applies anchor-zone modes (merge_block, split_cells, merge_lines) with automatic shift snapping', () => {
    // Document shifted by (+0.05, +0.04) relative to template anchorRef
    const shiftedRegions: InteractiveRegion[] = [
      { text: '购', x: 0.08, y: 0.25, width: 0.02, height: 0.02, page: 0, score: 0.97 },
      { text: '买', x: 0.08, y: 0.28, width: 0.02, height: 0.02, page: 0, score: 0.97 },
      { text: '方', x: 0.08, y: 0.31, width: 0.02, height: 0.02, page: 0, score: 0.97 },
      { text: '数量', x: 0.50, y: 0.46, width: 0.05, height: 0.02, page: 0, score: 0.98 },
      { text: '单价', x: 0.56, y: 0.46, width: 0.05, height: 0.02, page: 0, score: 0.98 },
      { text: '税率/征收率', x: 0.79, y: 0.46, width: 0.08, height: 0.02, page: 0, score: 0.99 },
    ];
    const rules = normalizeOcrRegionRules({
      mergeVerticalLabels: false, // prove zone itself performs the merge!
      isolateTableAndNumbers: false, // prove split_cells zone itself enforces isolation!
      zones: [
        {
          id: 'z1',
          name: '购买方栏头',
          x: 0.02,
          y: 0.20,
          width: 0.04,
          height: 0.14,
          mode: 'merge_block',
          anchorText: '购',
          anchorRef: { x: 0.04, y: 0.22 },
          enabled: true,
        },
        {
          id: 'z2',
          name: '明细表独立',
          x: 0.40,
          y: 0.40,
          width: 0.48,
          height: 0.12,
          mode: 'split_cells',
          anchorText: '税率',
          anchorRef: { x: 0.78, y: 0.43 },
          enabled: true,
        },
      ],
    });
    const grouped = groupInteractiveRegions(shiftedRegions, 0, rules);
    expect(grouped.map(g => g.text)).toEqual(['购买方', '数量', '单价', '税率/征收率']);
    expect(grouped[0]?.sourceCount).toBe(3);
    expect(grouped[0]?.zoneId).toBe('z1');
  });

  it('supports merge_paragraphs mode and docKind scoping without cross-document interference', () => {
    const sellerWrapped: InteractiveRegion[] = [
      { text: '名称：中国石化销售股份有限公司广东广州石油分', x: 0.56, y: 0.22, width: 0.38, height: 0.024, page: 0, score: 0.97 },
      { text: '公司', x: 0.56, y: 0.25, width: 0.05, height: 0.024, page: 0, score: 0.95 },
      { text: '统一社会信用代码/纳税人识别号：914401017250000001', x: 0.56, y: 0.31, width: 0.40, height: 0.024, page: 0, score: 0.96 },
    ];
    const invoiceGrouped = groupInteractiveRegions(sellerWrapped, 0, DEFAULT_OCR_REGION_RULES, 'invoice');
    expect(invoiceGrouped.map(g => g.text)).toEqual([
      '名称：中国石化销售股份有限公司广东广州石油分公司',
      '统一社会信用代码/纳税人识别号：914401017250000001',
    ]);
    expect(invoiceGrouped[0]?.sourceCount).toBe(2);
    expect(invoiceGrouped[0]?.zoneId).toBe('zone-seller-info');

    // Delivery docKind ignores invoice-only zones
    const deliveryRules = normalizeOcrRegionRules({ zones: DEFAULT_DELIVERY_ZONES });
    const deliveryRegions: InteractiveRegion[] = [
      { text: '镀锌线管', x: 0.08, y: 0.32, width: 0.14, height: 0.026, page: 0, score: 0.95 },
      { text: '50', x: 0.56, y: 0.32, width: 0.05, height: 0.026, page: 0, score: 0.95 },
      { text: '17.00', x: 0.67, y: 0.32, width: 0.08, height: 0.026, page: 0, score: 0.95 },
    ];
    const delivGrouped = groupInteractiveRegions(deliveryRegions, 0, deliveryRules, 'delivery');
    expect(delivGrouped.map(g => g.text)).toEqual(['镀锌线管', '50', '17.00']);
    expect(delivGrouped.every(g => g.zoneId === 'deliv-items')).toBe(true);
  });

  it('synthesizes representative virtual regions and coverage from a batch of uploaded invoices', () => {
    const batch = [
      {
        regions: [
          { text: '电子发票（普通发票）', x: 0.34, y: 0.05, width: 0.30, height: 0.04, page: 0, score: 0.99 },
          { text: '名称：广州力洋建筑劳务有限公司', x: 0.08, y: 0.23, width: 0.34, height: 0.025, page: 0, score: 0.97 },
        ],
      },
      {
        regions: [
          { text: '电子发票（普通发票）', x: 0.35, y: 0.052, width: 0.31, height: 0.04, page: 0, score: 0.98 },
          { text: '名称：广州力洋建筑劳务有限公司', x: 0.085, y: 0.235, width: 0.35, height: 0.025, page: 0, score: 0.96 },
        ],
      },
    ];
    const synth = synthesizeBatchVirtualRegions(batch);
    expect(synth).toHaveLength(2);
    expect(synth[0]?.text).toBe('电子发票（普通发票）');
    expect(synth[0]?.coveragePct).toBe(100);
    expect(synth[1]?.text).toBe('名称：广州力洋建筑劳务有限公司');
  });

  it('never glues shifted passenger-invoice 价税合计 row across columns and merges wide-spaced 合 计', () => {
    // Exact layout from passenger-transport invoice screenshot where 价税合计 sits at y=0.725 and remark is blank
    const passengerRegions: InteractiveRegion[] = [
      { text: '合', x: 0.08, y: 0.52, width: 0.02, height: 0.022, page: 0, score: 0.99 },
      { text: '计', x: 0.16, y: 0.52, width: 0.02, height: 0.022, page: 0, score: 0.99 },
      { text: '价税合计（大写）', x: 0.05, y: 0.725, width: 0.18, height: 0.024, page: 0, score: 0.99 },
      { text: '⊗', x: 0.245, y: 0.725, width: 0.02, height: 0.024, page: 0, score: 0.95 },
      { text: '陆拾捌圆捌角整', x: 0.27, y: 0.725, width: 0.14, height: 0.024, page: 0, score: 0.98 },
      { text: '（小写）', x: 0.67, y: 0.725, width: 0.06, height: 0.024, page: 0, score: 0.99 },
      { text: '¥68.80', x: 0.74, y: 0.725, width: 0.06, height: 0.024, page: 0, score: 0.99 },
      { text: '备', x: 0.03, y: 0.79, width: 0.02, height: 0.024, page: 0, score: 0.98 },
      { text: '注', x: 0.03, y: 0.84, width: 0.02, height: 0.024, page: 0, score: 0.98 },
    ];
    const grouped = groupInteractiveRegions(passengerRegions, 0, DEFAULT_OCR_REGION_RULES, 'invoice');
    const texts = grouped.map(g => g.text);
    expect(texts).toContain('合计');
    expect(texts).toContain('价税合计（大写）');
    expect(texts).toContain('陆拾捌圆捌角整');
    expect(texts).toContain('¥68.80');
    expect(texts).toContain('备注');
    expect(texts.some(t => t.includes('价税合计') && t.includes('68.80'))).toBe(false);

    // Even if forced inside a merge_lines zone, horizontal gap & keyword guards still split it cleanly
    const forcedMergeLines = normalizeOcrRegionRules({
      zones: [
        { id: 'z-force', name: '强制按行区', x: 0.02, y: 0.70, width: 0.96, height: 0.08, mode: 'merge_lines', enabled: true },
      ],
    });
    const forcedGrouped = groupInteractiveRegions(passengerRegions.slice(2, 7), 0, forcedMergeLines, 'invoice');
    expect(forcedGrouped.some(g => g.text.includes('价税合计') && g.text.includes('68.80'))).toBe(false);
    expect(forcedGrouped.map(g => g.text)).toContain('¥68.80');
  });

  it('auto-upgrades unmodified legacy 4-zone default rules to v2 9-zone template while preserving custom zones', () => {
    const legacy = normalizeOcrRegionRules({
      zones: [
        { id: 'zone-buyer-v', name: '购买方竖排栏头', x: 0.015, y: 0.19, width: 0.055, height: 0.2, mode: 'merge_block', enabled: true },
        { id: 'zone-seller-v', name: '销售方竖排栏头', x: 0.5, y: 0.19, width: 0.055, height: 0.2, mode: 'merge_block', enabled: true },
        { id: 'zone-items', name: '明细表（逐格独立）', x: 0.02, y: 0.4, width: 0.96, height: 0.26, mode: 'split_cells', enabled: true },
        { id: 'zone-remark', name: '备注与开户行（按行）', x: 0.06, y: 0.72, width: 0.92, height: 0.19, mode: 'merge_lines', enabled: true },
      ],
    });
    expect(legacy.templateVersion).toBe(2);
    expect(legacy.zones.length).toBeGreaterThanOrEqual(9);
    expect(legacy.zones.some(z => z.id === 'zone-total')).toBe(true);

    // User-customized zones stay untouched
    const custom = normalizeOcrRegionRules({
      zones: [{ id: 'my-zone', name: '我的自定义区', x: 0.1, y: 0.1, width: 0.5, height: 0.2, mode: 'merge_block', enabled: true }],
    });
    expect(custom.zones).toHaveLength(1);
    expect(custom.zones[0]?.id).toBe('my-zone');
  });

  it('splits single label+value block geometrically without re-OCR and composes selected atomic blocks with role tags', () => {
    const singleBlocks: InteractiveRegion[] = [
      { text: '价税合计（大写）', x: 0.05, y: 0.678, width: 0.18, height: 0.026, page: 0, score: 0.99 },
      { text: '伍佰圆整', x: 0.27, y: 0.678, width: 0.12, height: 0.026, page: 0, score: 0.99 },
      { text: '（小写）¥500.00', x: 0.68, y: 0.678, width: 0.18, height: 0.026, page: 0, score: 0.99 },
    ];

    // 1) Inline split of （小写）¥500.00 into label + value with adjacent non-overlapping geometry
    const splitRules = normalizeOcrRegionRules({
      ...DEFAULT_OCR_REGION_RULES,
      inlineSplits: [
        {
          id: 'sp-1',
          matchPrefix: '（小写）',
          splitAt: 4,
          anchorRef: { x: 0.77, y: 0.691 },
          docKind: 'invoice',
          enabled: true,
        },
      ],
    });
    const afterSplit = groupInteractiveRegions(singleBlocks, 0, splitRules, 'invoice');
    const lbl = afterSplit.find(b => b.text === '（小写）');
    const val = afterSplit.find(b => b.text === '¥500.00');
    expect(lbl?.tokenRole).toBe('label');
    expect(val?.tokenRole).toBe('value');
    expect(lbl!.x + lbl!.width).toBeCloseTo(val!.x, 5);
    expect(lbl!.width + val!.width).toBeCloseTo(0.18, 5);

    // 2) Custom compose rule combining 价税合计（大写） + 伍佰圆整 into 1 composed block
    const composeRules = normalizeOcrRegionRules({
      ...splitRules,
      composeRules: [
        {
          id: 'cp-1',
          name: '组合：价税合计大写',
          badge: '自定义组合',
          separator: ' ',
          docKind: 'invoice',
          enabled: true,
          members: [
            { x: 0.05, y: 0.678, width: 0.18, height: 0.026, anchorText: '价税合计' },
            { x: 0.27, y: 0.678, width: 0.12, height: 0.026, anchorText: '伍佰圆整' },
          ],
        },
      ],
    });
    const afterCompose = groupInteractiveRegions(singleBlocks, 0, composeRules, 'invoice');
    const composed = afterCompose.find(b => b.composeId === 'cp-1');
    expect(composed?.text).toBe('价税合计（大写） 伍佰圆整');
    expect(composed?.tokenRole).toBe('composed');
    expect(afterCompose.some(b => b.text === '¥500.00' && b.tokenRole === 'value')).toBe(true);
  });
});
