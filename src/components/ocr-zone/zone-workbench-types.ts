import type {
  OcrRegionZone,
  OcrTokenRole,
  OcrZoneDocKind,
  OcrZoneMode,
  resolveZoneRect,
} from '../../lib/ocr-region-rules.ts';
import type { InteractiveRegion } from '../../lib/recognition-regions.ts';

export interface ZoneEditorBatchSample {
  id: string;
  title: string;
  imageSrc?: string | null;
  regions: InteractiveRegion[];
}

export type CanvasSource = 'real' | 'batch-virtual' | 'virtual-invoice' | 'virtual-delivery';
export type DragKind = 'move' | 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'draw';
export type SidebarTab = 'zones' | 'blocks';

export interface ResolvedPreviewZone {
  zone: OcrRegionZone;
  resolved: ReturnType<typeof resolveZoneRect>;
  rawInside: InteractiveRegion[];
  groupedInside: InteractiveRegion[];
  hasShift: boolean;
}

export const MODE_META: Record<OcrZoneMode, { label: string; short: string; desc: string; color: string; bg: string }> = {
  merge_block: {
    label: '整块合并',
    short: '整块',
    desc: '框内所有碎片合为 1 整段（适合竖排栏头、多行抬头）',
    color: '#2563eb',
    bg: 'rgba(37, 99, 235, 0.13)',
  },
  merge_paragraphs: {
    label: '字段折行',
    short: '折行',
    desc: '按字段关键词拆分，同字段换行自动衔接（适合公司名、开户行、长备注）',
    color: '#7c3aed',
    bg: 'rgba(124, 58, 237, 0.13)',
  },
  merge_lines: {
    label: '同行合并',
    short: '同行',
    desc: '仅合并同行碎片，不同行保持独立（适合票号、开票日期等单行键值）',
    color: '#059669',
    bg: 'rgba(5, 150, 105, 0.13)',
  },
  split_cells: {
    label: '逐格独立',
    short: '独立',
    desc: '框内每个单元格/数字严格独立不连号（适合明细表、价税合计行）',
    color: '#d97706',
    bg: 'rgba(217, 119, 6, 0.13)',
  },
};

export const DOC_KIND_OPTIONS: { value: OcrZoneDocKind; label: string }[] = [
  { value: 'all', label: '全部单据' },
  { value: 'invoice', label: '仅发票' },
  { value: 'delivery', label: '仅送货单' },
];

export const ROLE_META: Record<OcrTokenRole, { label: string; badgeClass: string }> = {
  label: { label: '标签', badgeClass: 'bg-slate-200 text-slate-700' },
  value: { label: '数值', badgeClass: 'bg-emerald-100 text-emerald-800' },
  composed: { label: '🔗 组合', badgeClass: 'bg-violet-100 text-violet-800' },
  text: { label: '普通', badgeClass: 'bg-sky-100 text-sky-800' },
};
