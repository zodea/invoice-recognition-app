// 发票与送货单标准版式「文字块合并规范」（声明式规则 + 可视化锚点区域模板）。
// 目标：只合并真正属于同一语义字段/段落的碎片（如竖排栏头、折行公司名/备注），
// 严格禁止把表头各列、相邻数字单元格（数量/单价/金额/税率）以及不同字段误拼在一起。

export const CJK_CHAR_RE = /[\u3400-\u9fff]/;

export const VERTICAL_LABEL_TOKEN_RE = /^[\u3400-\u9fff]{1,2}$/;

export const SPACED_TWO_CHAR_LABELS = new Set([
  '合计',
  '小计',
  '总计',
  '名称',
  '备注',
  '单价',
  '金额',
  '税额',
  '税率',
  '数量',
  '单位',
  '复核',
  '品名',
  '规格',
]);

export const TABLE_HEADER_RE =
  /^(?:项目名称|货物或应税劳务(?:、服务)?名称|品名|规格型号|规格|型号|单位|数量|单价|金额|税率(?:\/征收率)?|征收率|税额|小计|合计|价税合计(?:（大写）|\(大写\))?|序号)$/;

export const NUMERIC_OR_UNIT_CELL_RE =
  /^(?:[¥￥+-]?\d+(?:[.,]\d+)?%?|个|件|套|张|块|片|条|支|根|包|袋|盒|瓶|桶|罐|卷|捆|扎|台|把|只|双|副|升|L|l|毫升|ml|mL|米|m|M|厘米|cm|平方|平方米|㎡|m2|立方|方|m3|吨|t|T|公斤|kg|KG|克|g|斤|车|次|项|度|千瓦时|kWh)$/;

export const INDEPENDENT_FIELD_START_RE =
  /^(?:名称|统一社会信用代码|纳税人识别号|销方开户银行|购方开户银行|开户银行|开户行|银行账号|账号|地址|电话|地址、电话|发票号码|发票代码|开票日期|合计|小计|价税合计|（小写）|\(小写\)|小写|（大写）|\(大写\)|大写|[⊗ⓧ⊕]|出行人|有效身份证件号|出行日期|出发地|到达地|等级|交通工具类型|项目名称|货物或应税劳务|开票人|收款人|复核|备注|机器编号|校验码|销售方|购买方|单号|送货日期|客户名称|项目地址|收货人|送货人|制单人)/;

export type OcrZoneMode = 'merge_block' | 'merge_paragraphs' | 'merge_lines' | 'split_cells';
export type OcrZoneDocKind = 'all' | 'invoice' | 'delivery';
export type OcrTokenRole = 'label' | 'value' | 'composed' | 'text';

export interface OcrInlineSplitRule {
  id: string;
  /** 匹配文本前缀（如「（小写）」「名称：」或自定义切分左段） */
  matchPrefix: string;
  /** 可选精确切分字符位置（优先于 matchPrefix.length） */
  splitAt?: number;
  /** 可选方位参考（0..1），避免误拆远处同名文本 */
  anchorRef?: { x: number; y: number };
  docKind?: OcrZoneDocKind;
  enabled: boolean;
}

export interface OcrComposeMember {
  x: number;
  y: number;
  width: number;
  height: number;
  anchorText?: string;
  role?: OcrTokenRole;
}

export interface OcrComposeRule {
  id: string;
  name: string;
  badge?: string;
  separator: '' | ' ' | '\n';
  members: OcrComposeMember[];
  docKind?: OcrZoneDocKind;
  enabled: boolean;
}

export interface OcrRegionZone {
  id: string;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  mode: OcrZoneMode;
  /** 适用单据类型（缺省视为 all，兼容旧配置） */
  docKind?: OcrZoneDocKind;
  /** 是否自动拆开本区域内单块中的「标签与数值」（如 （小写）¥500.00 → （小写） + ¥500.00） */
  splitLabelValue?: boolean;
  /** 可选参考文字锚点（如「税率」「购」「销」「开户」），用于扫描件轻微偏移时自动吸附 */
  anchorText?: string;
  /** 模板中该锚点文字的参考中心位置（0..1） */
  anchorRef?: { x: number; y: number };
  enabled: boolean;
}

export interface OcrRegionRulesConfig {
  templateVersion?: number;
  mergeVerticalLabels: boolean;
  isolateTableAndNumbers: boolean;
  mergeWrappedParagraphs: boolean;
  /** 全局开关：是否自动拆开单块中的「标签与数值」 */
  splitLabelValue?: boolean;
  extraSplitKeywords: string[];
  extraSpacedLabels: string[];
  zones: OcrRegionZone[];
  /** 用户自定义的块内拆解规则（零重识） */
  inlineSplits?: OcrInlineSplitRule[];
  /** 用户自定义的自由组合规则（零重识） */
  composeRules?: OcrComposeRule[];
}

export const DEFAULT_INVOICE_ZONES: OcrRegionZone[] = [
  {
    id: 'zone-meta',
    name: '票号与开票日期',
    x: 0.64,
    y: 0.04,
    width: 0.34,
    height: 0.135,
    mode: 'merge_lines',
    docKind: 'invoice',
    anchorText: '发票号码',
    anchorRef: { x: 0.80, y: 0.072 },
    enabled: true,
  },
  {
    id: 'zone-buyer-v',
    name: '购买方竖排栏头',
    x: 0.018,
    y: 0.19,
    width: 0.048,
    height: 0.175,
    mode: 'merge_block',
    docKind: 'invoice',
    anchorText: '购',
    anchorRef: { x: 0.041, y: 0.222 },
    enabled: true,
  },
  {
    id: 'zone-buyer-info',
    name: '购买方信息区',
    x: 0.068,
    y: 0.19,
    width: 0.428,
    height: 0.175,
    mode: 'merge_paragraphs',
    docKind: 'invoice',
    anchorText: '名称',
    anchorRef: { x: 0.25, y: 0.244 },
    enabled: true,
  },
  {
    id: 'zone-seller-v',
    name: '销售方竖排栏头',
    x: 0.50,
    y: 0.19,
    width: 0.048,
    height: 0.175,
    mode: 'merge_block',
    docKind: 'invoice',
    anchorText: '销',
    anchorRef: { x: 0.524, y: 0.222 },
    enabled: true,
  },
  {
    id: 'zone-seller-info',
    name: '销售方信息区',
    x: 0.55,
    y: 0.19,
    width: 0.432,
    height: 0.175,
    mode: 'merge_paragraphs',
    docKind: 'invoice',
    anchorText: '名称',
    anchorRef: { x: 0.76, y: 0.244 },
    enabled: true,
  },
  {
    id: 'zone-items',
    name: '明细表（逐格独立）',
    x: 0.02,
    y: 0.398,
    width: 0.96,
    height: 0.235,
    mode: 'split_cells',
    docKind: 'invoice',
    anchorText: '税率',
    anchorRef: { x: 0.79, y: 0.432 },
    enabled: true,
  },
  {
    id: 'zone-total',
    name: '价税合计行',
    x: 0.02,
    y: 0.666,
    width: 0.96,
    height: 0.054,
    mode: 'split_cells',
    docKind: 'invoice',
    anchorText: '价税合计',
    anchorRef: { x: 0.14, y: 0.692 },
    enabled: true,
  },
  {
    id: 'zone-remark-v',
    name: '备注竖排栏头',
    x: 0.018,
    y: 0.725,
    width: 0.048,
    height: 0.185,
    mode: 'merge_block',
    docKind: 'invoice',
    anchorText: '备',
    anchorRef: { x: 0.041, y: 0.785 },
    enabled: true,
  },
  {
    id: 'zone-remark',
    name: '备注与开户行区',
    x: 0.068,
    y: 0.725,
    width: 0.914,
    height: 0.185,
    mode: 'merge_paragraphs',
    docKind: 'invoice',
    anchorText: '开户|备',
    anchorRef: { x: 0.25, y: 0.758 },
    enabled: true,
  },
];

export const DEFAULT_DELIVERY_ZONES: OcrRegionZone[] = [
  {
    id: 'deliv-header',
    name: '抬头与单号日期',
    x: 0.04,
    y: 0.04,
    width: 0.92,
    height: 0.15,
    mode: 'merge_lines',
    docKind: 'delivery',
    anchorText: '送货单',
    anchorRef: { x: 0.48, y: 0.082 },
    enabled: true,
  },
  {
    id: 'deliv-items',
    name: '送货明细表（逐格独立）',
    x: 0.04,
    y: 0.20,
    width: 0.92,
    height: 0.48,
    mode: 'split_cells',
    docKind: 'delivery',
    anchorText: '单价',
    anchorRef: { x: 0.70, y: 0.254 },
    enabled: true,
  },
  {
    id: 'deliv-summary',
    name: '合计与签收区',
    x: 0.04,
    y: 0.695,
    width: 0.92,
    height: 0.19,
    mode: 'merge_paragraphs',
    docKind: 'delivery',
    anchorText: '合计',
    anchorRef: { x: 0.74, y: 0.735 },
    enabled: true,
  },
];

export const DEFAULT_OCR_REGION_RULES: OcrRegionRulesConfig = {
  templateVersion: 2,
  mergeVerticalLabels: true,
  isolateTableAndNumbers: true,
  mergeWrappedParagraphs: true,
  splitLabelValue: false,
  extraSplitKeywords: [],
  extraSpacedLabels: [],
  zones: DEFAULT_INVOICE_ZONES.map(z => ({ ...z, ...(z.anchorRef ? { anchorRef: { ...z.anchorRef } } : {}) })),
  inlineSplits: [],
  composeRules: [],
};

export interface VirtualSampleRegion {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  page: number;
  score: number;
}

export interface BatchVirtualSampleRegion extends VirtualSampleRegion {
  coveragePct?: number;
  sampleCount?: number;
}

/** 虚拟标准数电发票示意图上的模拟识别碎片，供可视化框选编辑器实时预览合并效果。 */
export const VIRTUAL_INVOICE_REGIONS: VirtualSampleRegion[] = [
  { text: '电子发票（普通发票）', x: 0.34, y: 0.045, width: 0.30, height: 0.046, page: 0, score: 0.99 },
  { text: '发票号码：264470000001261025793', x: 0.66, y: 0.06, width: 0.31, height: 0.025, page: 0, score: 0.99 },
  { text: '开票日期：2026年06月22日', x: 0.66, y: 0.105, width: 0.26, height: 0.025, page: 0, score: 0.99 },
  // 购买方竖排栏头
  { text: '购', x: 0.03, y: 0.208, width: 0.022, height: 0.025, page: 0, score: 0.98 },
  { text: '买', x: 0.03, y: 0.240, width: 0.022, height: 0.025, page: 0, score: 0.98 },
  { text: '方', x: 0.03, y: 0.272, width: 0.022, height: 0.025, page: 0, score: 0.98 },
  { text: '信', x: 0.03, y: 0.304, width: 0.022, height: 0.025, page: 0, score: 0.98 },
  { text: '息', x: 0.03, y: 0.336, width: 0.022, height: 0.025, page: 0, score: 0.98 },
  { text: '名称：广州力洋建筑劳务有限公司', x: 0.08, y: 0.23, width: 0.34, height: 0.026, page: 0, score: 0.97 },
  { text: '统一社会信用代码/纳税人识别号：91440105MAC42MUF7R', x: 0.08, y: 0.315, width: 0.40, height: 0.025, page: 0, score: 0.96 },
  // 销售方竖排栏头
  { text: '销', x: 0.513, y: 0.208, width: 0.022, height: 0.025, page: 0, score: 0.98 },
  { text: '售', x: 0.513, y: 0.240, width: 0.022, height: 0.025, page: 0, score: 0.98 },
  { text: '方', x: 0.513, y: 0.272, width: 0.022, height: 0.025, page: 0, score: 0.98 },
  { text: '信', x: 0.513, y: 0.304, width: 0.022, height: 0.025, page: 0, score: 0.98 },
  { text: '息', x: 0.513, y: 0.336, width: 0.022, height: 0.025, page: 0, score: 0.98 },
  // 折行长公司名示范（用于直观体现 字段折行 模式）
  { text: '名称：中国石化销售股份有限公司广东广州石油分', x: 0.56, y: 0.222, width: 0.40, height: 0.025, page: 0, score: 0.97 },
  { text: '公司', x: 0.56, y: 0.252, width: 0.055, height: 0.025, page: 0, score: 0.95 },
  { text: '统一社会信用代码/纳税人识别号：914401017250000001', x: 0.56, y: 0.315, width: 0.40, height: 0.025, page: 0, score: 0.96 },
  // 明细表头
  { text: '项目名称', x: 0.04, y: 0.415, width: 0.14, height: 0.024, page: 0, score: 0.99 },
  { text: '规格型号', x: 0.24, y: 0.415, width: 0.10, height: 0.024, page: 0, score: 0.99 },
  { text: '单位', x: 0.37, y: 0.415, width: 0.05, height: 0.024, page: 0, score: 0.99 },
  { text: '数量', x: 0.45, y: 0.415, width: 0.06, height: 0.024, page: 0, score: 0.99 },
  { text: '单价', x: 0.54, y: 0.415, width: 0.07, height: 0.024, page: 0, score: 0.99 },
  { text: '金额', x: 0.65, y: 0.415, width: 0.06, height: 0.024, page: 0, score: 0.99 },
  { text: '税率/征收率', x: 0.74, y: 0.415, width: 0.10, height: 0.024, page: 0, score: 0.99 },
  { text: '税额', x: 0.87, y: 0.415, width: 0.06, height: 0.024, page: 0, score: 0.99 },
  // 明细数据第 1 行
  { text: '*汽油*95号汽油（VI）', x: 0.04, y: 0.468, width: 0.18, height: 0.024, page: 0, score: 0.96 },
  { text: '95号', x: 0.25, y: 0.468, width: 0.06, height: 0.024, page: 0, score: 0.97 },
  { text: '升', x: 0.38, y: 0.468, width: 0.025, height: 0.024, page: 0, score: 0.98 },
  { text: '58.01', x: 0.45, y: 0.468, width: 0.06, height: 0.024, page: 0, score: 0.98 },
  { text: '7.62765', x: 0.54, y: 0.468, width: 0.08, height: 0.024, page: 0, score: 0.97 },
  { text: '442.48', x: 0.65, y: 0.468, width: 0.07, height: 0.024, page: 0, score: 0.98 },
  { text: '13%', x: 0.76, y: 0.468, width: 0.045, height: 0.024, page: 0, score: 0.99 },
  { text: '57.52', x: 0.87, y: 0.468, width: 0.065, height: 0.024, page: 0, score: 0.98 },
  // 明细数据第 2 行
  { text: '*建筑材料*镀锌线管', x: 0.04, y: 0.515, width: 0.17, height: 0.024, page: 0, score: 0.95 },
  { text: 'DN20', x: 0.25, y: 0.515, width: 0.055, height: 0.024, page: 0, score: 0.96 },
  { text: '支', x: 0.38, y: 0.515, width: 0.025, height: 0.024, page: 0, score: 0.98 },
  { text: '10', x: 0.45, y: 0.515, width: 0.04, height: 0.024, page: 0, score: 0.98 },
  { text: '0.00', x: 0.54, y: 0.515, width: 0.05, height: 0.024, page: 0, score: 0.96 },
  { text: '0.00', x: 0.65, y: 0.515, width: 0.05, height: 0.024, page: 0, score: 0.96 },
  { text: '13%', x: 0.76, y: 0.515, width: 0.045, height: 0.024, page: 0, score: 0.99 },
  { text: '0.00', x: 0.87, y: 0.515, width: 0.05, height: 0.024, page: 0, score: 0.97 },
  // 合计行（间隔两字标签示范）
  { text: '合', x: 0.08, y: 0.638, width: 0.022, height: 0.022, page: 0, score: 0.99 },
  { text: '计', x: 0.13, y: 0.638, width: 0.022, height: 0.022, page: 0, score: 0.99 },
  { text: '¥442.48', x: 0.64, y: 0.638, width: 0.08, height: 0.022, page: 0, score: 0.98 },
  { text: '¥57.52', x: 0.86, y: 0.638, width: 0.075, height: 0.022, page: 0, score: 0.98 },
  // 价税合计行
  { text: '价税合计（大写）', x: 0.05, y: 0.678, width: 0.18, height: 0.026, page: 0, score: 0.99 },
  { text: '伍佰圆整', x: 0.27, y: 0.678, width: 0.12, height: 0.026, page: 0, score: 0.99 },
  { text: '（小写）¥500.00', x: 0.68, y: 0.678, width: 0.18, height: 0.026, page: 0, score: 0.99 },
  // 备注竖排栏头
  { text: '备', x: 0.03, y: 0.77, width: 0.022, height: 0.026, page: 0, score: 0.98 },
  { text: '注', x: 0.03, y: 0.835, width: 0.022, height: 0.026, page: 0, score: 0.98 },
  // 备注与开户行区
  { text: '销方开户银行：中国工商银行北京路支行；', x: 0.08, y: 0.745, width: 0.36, height: 0.024, page: 0, score: 0.95 },
  { text: '银行账号：36020009292002015794', x: 0.47, y: 0.745, width: 0.32, height: 0.024, page: 0, score: 0.94 },
  { text: '项目地址：广州市天河区示范工程B区', x: 0.08, y: 0.785, width: 0.34, height: 0.024, page: 0, score: 0.93 },
  { text: '（折行补充说明：含运费与装卸费）', x: 0.08, y: 0.816, width: 0.30, height: 0.024, page: 0, score: 0.91 },
  // 底部开票人
  { text: '开票人：张三', x: 0.08, y: 0.935, width: 0.13, height: 0.024, page: 0, score: 0.99 },
];

/** 虚拟送货单示意图上的模拟识别碎片。 */
export const VIRTUAL_DELIVERY_REGIONS: VirtualSampleRegion[] = [
  { text: '广州市大板东建材有限公司 送货单', x: 0.18, y: 0.055, width: 0.60, height: 0.044, page: 0, score: 0.97 },
  { text: '客户名称：广州力洋建筑劳务有限公司', x: 0.06, y: 0.12, width: 0.42, height: 0.026, page: 0, score: 0.96 },
  { text: '送货日期：2026-03-09', x: 0.06, y: 0.155, width: 0.25, height: 0.026, page: 0, score: 0.96 },
  { text: '单号：0005876', x: 0.68, y: 0.155, width: 0.22, height: 0.026, page: 0, score: 0.96 },
  { text: '品名', x: 0.08, y: 0.24, width: 0.12, height: 0.026, page: 0, score: 0.99 },
  { text: '规格', x: 0.28, y: 0.24, width: 0.10, height: 0.026, page: 0, score: 0.99 },
  { text: '单位', x: 0.44, y: 0.24, width: 0.06, height: 0.026, page: 0, score: 0.99 },
  { text: '数量', x: 0.55, y: 0.24, width: 0.07, height: 0.026, page: 0, score: 0.99 },
  { text: '单价', x: 0.67, y: 0.24, width: 0.07, height: 0.026, page: 0, score: 0.99 },
  { text: '金额', x: 0.80, y: 0.24, width: 0.08, height: 0.026, page: 0, score: 0.99 },
  { text: '镀锌线管', x: 0.08, y: 0.32, width: 0.14, height: 0.026, page: 0, score: 0.93 },
  { text: 'DN20', x: 0.28, y: 0.32, width: 0.09, height: 0.026, page: 0, score: 0.94 },
  { text: '支', x: 0.45, y: 0.32, width: 0.035, height: 0.026, page: 0, score: 0.96 },
  { text: '50', x: 0.56, y: 0.32, width: 0.05, height: 0.026, page: 0, score: 0.95 },
  { text: '17.00', x: 0.67, y: 0.32, width: 0.08, height: 0.026, page: 0, score: 0.94 },
  { text: '850.00', x: 0.80, y: 0.32, width: 0.09, height: 0.026, page: 0, score: 0.95 },
  { text: '热镀锌桥架直通', x: 0.08, y: 0.40, width: 0.16, height: 0.026, page: 0, score: 0.92 },
  { text: '200×100', x: 0.28, y: 0.40, width: 0.10, height: 0.026, page: 0, score: 0.93 },
  { text: '米', x: 0.45, y: 0.40, width: 0.035, height: 0.026, page: 0, score: 0.97 },
  { text: '20', x: 0.56, y: 0.40, width: 0.05, height: 0.026, page: 0, score: 0.95 },
  { text: '42.50', x: 0.67, y: 0.40, width: 0.08, height: 0.026, page: 0, score: 0.94 },
  { text: '850.00', x: 0.80, y: 0.40, width: 0.09, height: 0.026, page: 0, score: 0.95 },
  { text: '合计金额：¥1700.00', x: 0.58, y: 0.72, width: 0.30, height: 0.028, page: 0, score: 0.97 },
  { text: '制单人：王会计', x: 0.08, y: 0.815, width: 0.20, height: 0.026, page: 0, score: 0.93 },
  { text: '收货人签字：李工', x: 0.42, y: 0.815, width: 0.24, height: 0.026, page: 0, score: 0.91 },
];

export function parseKeywordList(raw: string): string[] {
  return [...new Set(
    String(raw || '')
      .split(/[\n,，;；、]+/)
      .map(s => s.trim())
      .filter(Boolean)
  )];
}

function clamp01(v: number) {
  return Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));
}

export function normalizeZone(raw: Partial<OcrRegionZone>, fallbackId: string): OcrRegionZone | null {
  if (!raw || typeof raw !== 'object') return null;
  const x = clamp01(Number(raw.x));
  const y = clamp01(Number(raw.y));
  const width = clamp01(Number(raw.width));
  const height = clamp01(Number(raw.height));
  if (width < 0.015 || height < 0.015) return null;
  const mode: OcrZoneMode =
    raw.mode === 'merge_block'
    || raw.mode === 'merge_paragraphs'
    || raw.mode === 'merge_lines'
    || raw.mode === 'split_cells'
      ? raw.mode
      : 'merge_block';
  const docKind: OcrZoneDocKind | undefined =
    raw.docKind === 'invoice' || raw.docKind === 'delivery' || raw.docKind === 'all'
      ? raw.docKind
      : undefined;
  const anchorText = typeof raw.anchorText === 'string' && raw.anchorText.trim() ? raw.anchorText.trim() : undefined;
  const anchorRef = raw.anchorRef && Number.isFinite(raw.anchorRef.x) && Number.isFinite(raw.anchorRef.y)
    ? { x: clamp01(raw.anchorRef.x), y: clamp01(raw.anchorRef.y) }
    : undefined;
  return {
    id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : fallbackId,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : '自定义区域',
    x,
    y,
    width: Math.min(1 - x, width),
    height: Math.min(1 - y, height),
    mode,
    ...(docKind ? { docKind } : {}),
    ...(raw.splitLabelValue ? { splitLabelValue: true } : {}),
    ...(anchorText ? { anchorText } : {}),
    ...(anchorRef ? { anchorRef } : {}),
    enabled: raw.enabled !== false,
  };
}

export function normalizeInlineSplit(raw: Partial<OcrInlineSplitRule>, fallbackId: string): OcrInlineSplitRule | null {
  if (!raw || typeof raw !== 'object') return null;
  const matchPrefix = typeof raw.matchPrefix === 'string' ? raw.matchPrefix.trim() : '';
  if (!matchPrefix) return null;
  const docKind: OcrZoneDocKind | undefined =
    raw.docKind === 'invoice' || raw.docKind === 'delivery' || raw.docKind === 'all'
      ? raw.docKind
      : undefined;
  const splitAt = typeof raw.splitAt === 'number' && Number.isInteger(raw.splitAt) && raw.splitAt > 0 ? raw.splitAt : undefined;
  const anchorRef = raw.anchorRef && Number.isFinite(raw.anchorRef.x) && Number.isFinite(raw.anchorRef.y)
    ? { x: clamp01(raw.anchorRef.x), y: clamp01(raw.anchorRef.y) }
    : undefined;
  return {
    id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : fallbackId,
    matchPrefix,
    ...(splitAt !== undefined ? { splitAt } : {}),
    ...(anchorRef ? { anchorRef } : {}),
    ...(docKind ? { docKind } : {}),
    enabled: raw.enabled !== false,
  };
}

export function normalizeComposeRule(raw: Partial<OcrComposeRule>, fallbackId: string): OcrComposeRule | null {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.members)) return null;
  const members: OcrComposeMember[] = raw.members
    .filter(m => m && typeof m === 'object' && Number.isFinite(Number(m.x)) && Number.isFinite(Number(m.y)))
    .map(m => {
      const x = clamp01(Number(m.x));
      const y = clamp01(Number(m.y));
      const width = Math.min(1 - x, Math.max(0.005, clamp01(Number(m.width))));
      const height = Math.min(1 - y, Math.max(0.005, clamp01(Number(m.height))));
      const anchorText = typeof m.anchorText === 'string' && m.anchorText.trim() ? m.anchorText.trim() : undefined;
      const role: OcrTokenRole | undefined =
        m.role === 'label' || m.role === 'value' || m.role === 'composed' || m.role === 'text' ? m.role : undefined;
      return { x, y, width, height, ...(anchorText ? { anchorText } : {}), ...(role ? { role } : {}) };
    });
  if (members.length < 2) return null;
  const separator: '' | ' ' | '\n' = raw.separator === ' ' || raw.separator === '\n' ? raw.separator : '';
  const docKind: OcrZoneDocKind | undefined =
    raw.docKind === 'invoice' || raw.docKind === 'delivery' || raw.docKind === 'all'
      ? raw.docKind
      : undefined;
  const badge = typeof raw.badge === 'string' && raw.badge.trim() ? raw.badge.trim() : undefined;
  return {
    id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : fallbackId,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : '自定义组合',
    ...(badge ? { badge } : {}),
    separator,
    members,
    ...(docKind ? { docKind } : {}),
    enabled: raw.enabled !== false,
  };
}

/**
 * 智能识别单个 OCR 文本块内部的「标签 + 数值/内容」边界（无需重新跑 OCR）。
 * 例：「（小写）¥500.00」→ 「（小写）」+「¥500.00」；「名称：广州力洋...」→ 「名称：」+「广州力洋...」
 */
export function detectLabelValueSplit(text: string): { left: string; right: string; splitAt: number } | null {
  const raw = String(text || '').trim();
  if (raw.length < 3) return null;
  const patterns = [
    /^(（[^）]{1,8}）|\([^)]{1,8}\))\s*(.+)$/,
    /^([^:：]{1,20}[:：])\s*(.+)$/,
    /^(价税合计|合计|小计|税额|金额|单价|数量)\s*([¥￥+-]?\d.*)$/,
    /^([⊗ⓧ⊕])\s*(.+)$/,
  ];
  for (const re of patterns) {
    const m = re.exec(raw);
    if (m && m[1] && m[2] && m[2].trim().length > 0) {
      const left = m[1];
      const right = m[2].trim();
      return { left, right, splitAt: left.length };
    }
  }
  return null;
}

function isLegacyUnmodifiedFourZoneDefault(zones: OcrRegionZone[]) {
  if (zones.length !== 4) return false;
  const legacyIds = ['zone-buyer-v', 'zone-seller-v', 'zone-items', 'zone-remark'];
  return zones.every((z, i) => z.id === legacyIds[i]) && zones[3]?.name === '备注与开户行（按行）';
}

export function normalizeOcrRegionRules(input?: Partial<OcrRegionRulesConfig> | null): OcrRegionRulesConfig {
  const src = input && typeof input === 'object' ? input : {};
  let zones = Array.isArray(src.zones)
    ? src.zones
      .map((z, i) => normalizeZone(z, `zone-${i + 1}`))
      .filter((z): z is OcrRegionZone => z !== null)
    : DEFAULT_INVOICE_ZONES.map(z => ({ ...z, ...(z.anchorRef ? { anchorRef: { ...z.anchorRef } } : {}) }));
  if ((!src.templateVersion || src.templateVersion < 2) && isLegacyUnmodifiedFourZoneDefault(zones)) {
    zones = DEFAULT_INVOICE_ZONES.map(z => ({ ...z, ...(z.anchorRef ? { anchorRef: { ...z.anchorRef } } : {}) }));
  }
  const inlineSplits = Array.isArray(src.inlineSplits)
    ? src.inlineSplits
      .map((s, i) => normalizeInlineSplit(s, `split-${i + 1}`))
      .filter((s): s is OcrInlineSplitRule => s !== null)
    : [];
  const composeRules = Array.isArray(src.composeRules)
    ? src.composeRules
      .map((c, i) => normalizeComposeRule(c, `compose-${i + 1}`))
      .filter((c): c is OcrComposeRule => c !== null)
    : [];
  return {
    templateVersion: 2,
    mergeVerticalLabels: src.mergeVerticalLabels !== false,
    isolateTableAndNumbers: src.isolateTableAndNumbers !== false,
    mergeWrappedParagraphs: src.mergeWrappedParagraphs !== false,
    splitLabelValue: Boolean(src.splitLabelValue),
    extraSplitKeywords: Array.isArray(src.extraSplitKeywords)
      ? [...new Set(src.extraSplitKeywords.map(s => String(s || '').trim()).filter(Boolean))]
      : [],
    extraSpacedLabels: Array.isArray(src.extraSpacedLabels)
      ? [...new Set(src.extraSpacedLabels.map(s => String(s || '').trim()).filter(Boolean))]
      : [],
    zones,
    inlineSplits,
    composeRules,
  };
}

/**
 * 从当前批次已识别的真实票据中聚类合成一份“虚拟参考版式”：
 * 统计每个常见方位上通常出现的文本内容、典型占位宽度/高度与覆盖率（coveragePct），
 * 方便用户直观参考本批票据的大致布局与文字占位长度，不必逐张对齐。
 */
export function synthesizeBatchVirtualRegions(
  docs: ReadonlyArray<{
    regions: ReadonlyArray<{ text: string; x: number; y: number; width: number; height: number; page?: number; score?: number }>;
  }>
): BatchVirtualSampleRegion[] {
  const validDocs = (docs || [])
    .map(doc =>
      (doc.regions || [])
        .filter(r => (r.page ?? 0) === 0 && String(r.text || '').trim().length > 0 && r.width > 0 && r.height > 0)
        .map(r => ({ ...r, text: String(r.text).trim() }))
    )
    .filter(list => list.length > 0);
  if (!validDocs.length) return [];

  interface Cluster {
    sumX: number;
    sumY: number;
    sumW: number;
    sumH: number;
    sumScore: number;
    scoreCount: number;
    cx: number;
    cy: number;
    docSet: Set<number>;
    texts: string[];
  }
  const clusters: Cluster[] = [];

  for (let docIdx = 0; docIdx < validDocs.length; docIdx++) {
    for (const r of validDocs[docIdx]!) {
      const cx = r.x + r.width / 2;
      const cy = r.y + r.height / 2;
      let best: Cluster | null = null;
      let bestDist = Infinity;
      for (const c of clusters) {
        const dx = Math.abs(cx - c.cx);
        const dy = Math.abs(cy - c.cy);
        if (dx <= 0.075 && dy <= 0.032) {
          const dist = Math.hypot(dx, dy * 2);
          if (dist < bestDist) {
            bestDist = dist;
            best = c;
          }
        }
      }
      if (best) {
        const n = best.texts.length + 1;
        best.sumX += r.x;
        best.sumY += r.y;
        best.sumW += r.width;
        best.sumH += r.height;
        best.cx = (best.sumX + best.sumW / 2) / n;
        best.cy = (best.sumY + best.sumH / 2) / n;
        if (typeof r.score === 'number') {
          best.sumScore += r.score;
          best.scoreCount++;
        }
        best.docSet.add(docIdx);
        best.texts.push(r.text);
      } else {
        clusters.push({
          sumX: r.x,
          sumY: r.y,
          sumW: r.width,
          sumH: r.height,
          sumScore: typeof r.score === 'number' ? r.score : 0,
          scoreCount: typeof r.score === 'number' ? 1 : 0,
          cx,
          cy,
          docSet: new Set([docIdx]),
          texts: [r.text],
        });
      }
    }
  }

  const totalDocs = validDocs.length;
  const minCount = totalDocs >= 4 ? 2 : 1;
  return clusters
    .filter(c => c.docSet.size >= minCount)
    .sort((a, b) => b.docSet.size - a.docSet.size || a.cy - b.cy || a.cx - b.cx)
    .slice(0, 60)
    .map(c => {
      const n = c.texts.length;
      const x = clamp01(c.sumX / n);
      const y = clamp01(c.sumY / n);
      const width = Math.min(1 - x, Math.max(0.015, c.sumW / n));
      const height = Math.min(1 - y, Math.max(0.014, c.sumH / n));
      // 选最接近中位长度且频次最高的典型文本作为示意
      const freq = new Map<string, number>();
      for (const t of c.texts) freq.set(t, (freq.get(t) || 0) + 1);
      const sortedLens = c.texts.map(t => t.length).sort((a, b) => a - b);
      const medianLen = sortedLens[Math.floor(sortedLens.length / 2)] || 1;
      const representative = [...freq.entries()]
        .sort((a, b) => b[1] - a[1] || Math.abs(a[0].length - medianLen) - Math.abs(b[0].length - medianLen))[0]?.[0] || c.texts[0]!;
      return {
        text: representative,
        x,
        y,
        width,
        height,
        page: 0,
        score: c.scoreCount ? c.sumScore / c.scoreCount : 0.96,
        coveragePct: Math.round((c.docSet.size / totalDocs) * 100),
        sampleCount: c.docSet.size,
      };
    })
    .sort((a, b) => a.y - b.y || a.x - b.x);
}

/**
 * 解析锚点区域在当前真实票面上的实际位置：
 * 若设置了 `anchorText` + `anchorRef`，则在附近（±0.18）搜索对应文字块并自动平移吸附（限幅 ±0.12），
 * 解决扫描件留白差异或轻微偏移问题；找不到锚点时平滑退回预设坐标。
 */
export function resolveZoneRect(
  zone: OcrRegionZone,
  regions: ReadonlyArray<{ text: string; x: number; y: number; width: number; height: number }>
): { x: number; y: number; width: number; height: number; snapped: boolean; dx: number; dy: number; anchorPoint?: { x: number; y: number } } {
  let dx = 0;
  let dy = 0;
  let snapped = false;
  let anchorPoint: { x: number; y: number } | undefined;
  const anchor = zone.anchorText?.trim();
  const ref = zone.anchorRef;
  if (anchor && ref && regions.length) {
    const candidates = anchor.split('|').map(s => s.trim()).filter(Boolean);
    let bestCenter: { x: number; y: number } | null = null;
    for (const kw of candidates) {
      let bestDist = Infinity;
      for (const r of regions) {
        if (!r.text.includes(kw)) continue;
        const cx = r.x + r.width / 2;
        const cy = r.y + r.height / 2;
        const dist = Math.hypot(cx - ref.x, cy - ref.y);
        if (dist <= 0.22 && dist < bestDist) {
          bestDist = dist;
          bestCenter = { x: cx, y: cy };
        }
      }
      if (bestCenter) break;
    }
    if (bestCenter) {
      dx = Math.max(-0.14, Math.min(0.14, bestCenter.x - ref.x));
      dy = Math.max(-0.14, Math.min(0.14, bestCenter.y - ref.y));
      snapped = true;
      anchorPoint = bestCenter;
    }
  }
  const x = clamp01(zone.x + dx);
  const y = clamp01(zone.y + dy);
  return {
    x,
    y,
    width: Math.min(1 - x, zone.width),
    height: Math.min(1 - y, zone.height),
    snapped,
    dx,
    dy,
    anchorPoint,
  };
}

export function isTableHeaderText(text: string) {
  const clean = text.replace(/\s+/g, '');
  return TABLE_HEADER_RE.test(clean);
}

export function isAtomicNumericOrUnit(text: string) {
  const clean = text.replace(/\s+/g, '');
  return NUMERIC_OR_UNIT_CELL_RE.test(clean);
}

export function isSpacedLabelPair(left: string, right: string, rules: OcrRegionRulesConfig = DEFAULT_OCR_REGION_RULES) {
  const pair = left + right;
  return left.length === 1 && right.length === 1 && (SPACED_TWO_CHAR_LABELS.has(pair) || rules.extraSpacedLabels.includes(pair));
}

export function matchesSplitKeyword(text: string, rules: OcrRegionRulesConfig = DEFAULT_OCR_REGION_RULES) {
  const clean = text.replace(/\s+/g, '');
  if (INDEPENDENT_FIELD_START_RE.test(clean)) return true;
  return rules.extraSplitKeywords.some(kw => clean === kw || clean.startsWith(kw));
}
