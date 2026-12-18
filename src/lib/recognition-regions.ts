import type { TextContent } from 'pdfjs-dist/types/src/display/api'
import {
  CJK_CHAR_RE,
  DEFAULT_OCR_REGION_RULES,
  VERTICAL_LABEL_TOKEN_RE,
  detectLabelValueSplit,
  isAtomicNumericOrUnit,
  isSpacedLabelPair,
  isTableHeaderText,
  matchesSplitKeyword,
  resolveZoneRect,
  type OcrComposeRule,
  type OcrInlineSplitRule,
  type OcrRegionRulesConfig,
  type OcrRegionZone,
  type OcrTokenRole,
  type OcrZoneDocKind,
} from './ocr-region-rules.ts'
type Box = {x:number, y:number, width:number, height:number}
type TextRegion = Box & {text:string, page:number}
type Point = [number, number]
const FIELD_LABELS = { number: '发票号码', code: '发票代码', date: '开票日期', buyer: '购买方', seller: '销售方', amount: '金额', tax: '税额', total: '价税合计', rate: '税率' };
const normalize = (value:unknown) => String(value ?? '').normalize('NFKC').replace(/[\s,，￥¥]/g, '');

function bounds(points:Point[], width:number, height:number) {
  if (!(width > 0 && height > 0) || !points.length || points.some(point => !point.every(Number.isFinite))) return null;
  const left = Math.max(0, Math.min(...points.map(point => point[0])) / width);
  const top = Math.max(0, Math.min(...points.map(point => point[1])) / height);
  const right = Math.min(1, Math.max(...points.map(point => point[0])) / width);
  const bottom = Math.min(1, Math.max(...points.map(point => point[1])) / height);
  return right > left && bottom > top ? { x: left, y: top, width: right - left, height: bottom - top } : null;
}

export function ocrTextRegions(result:{text?:string[],points?:Point[][]}, width:number, height:number, page = 0) {
  if (!Array.isArray(result?.text) || !Array.isArray(result?.points)) return [];
  return result.text.flatMap((text, index) => {
    const box = bounds(result.points?.[index] || [], width, height);
    return box && String(text).trim() ? [{ ...box, text: String(text), page }] : [];
  });
}

export function pdfTextRegions(content:TextContent, viewport:{width:number,height:number,transform?:number[]}, page = 0) {
  const transform = viewport.transform || [1, 0, 0, -1, 0, viewport.height];
  const [sx=1,b=0,c=0,sy=-1,tx=0,ty=viewport.height]=transform;
  const toScreen = (x:number, y:number):Point => [sx*x+c*y+tx,b*x+sy*y+ty];
  return content.items.flatMap(item => {
    if (!('str' in item) || !item.str?.trim() || !item.transform) return [];
    const [a=1, b=0, c=0, d=1, x=0, y=0] = item.transform.map(Number);
    const length = Math.hypot(a, b) || 1;
    const height = item.height || Math.hypot(c, d);
    const vertical = Math.hypot(c, d) || 1;
    const style = content.styles?.[item.fontName];
    const ascent = (style?.ascent ?? 0.8) * height;
    const descent = (style?.descent ?? -0.2) * height;
    const point = (along:number, up:number) => toScreen(x + a / length * along + c / vertical * up, y + b / length * along + d / vertical * up);
    const box = bounds([point(0, descent), point(item.width, descent), point(item.width, ascent), point(0, ascent)], viewport.width, viewport.height);
    return box ? [{ ...box, text: item.str, page }] : [];
  });
}

function matchRange(text:string, key:string, value:unknown):[number,number] | null {
  const target = normalize(value);
  if (!target) return null;
  if (['amount', 'tax', 'total'].includes(key)) {
    for (const match of text.matchAll(/-?\d+(?:\.\d+)?/g)) {
      if (Number(match[0]) === Number(target)) return [match.index, match.index + match[0].length];
    }
    return null;
  }
  if (key === 'date') {
    const parts = target.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (parts) {
      const match = new RegExp(`${parts[1]}[-/.年]0?${Number(parts[2])}[-/.月]0?${Number(parts[3])}(?:日)?(?!\\d)`).exec(text);
      return match ? [match.index, match.index + match[0].length] : null;
    }
  }
  const index = text.indexOf(target);
  if (index < 0) return null;
  if (['number', 'code'].includes(key) && (/\d/.test(text[index - 1] || '') || /\d/.test(text[index + target.length] || ''))) return null;
  return [index, index + target.length];
}

function union(regions:Box[]) {
  const x = Math.min(...regions.map(region => region.x));
  const y = Math.min(...regions.map(region => region.y));
  return { x, y, width: Math.max(...regions.map(region => region.x + region.width)) - x, height: Math.max(...regions.map(region => region.y + region.height)) - y };
}

export function rotateRegion<T extends Box>(region:T, rotation = 0) {
  const angle = ((rotation % 360) + 360) % 360;
  if (angle === 90) return { ...region, x: 1 - region.y - region.height, y: region.x, width: region.height, height: region.width };
  if (angle === 180) return { ...region, x: 1 - region.x - region.width, y: 1 - region.y - region.height };
  if (angle === 270) return { ...region, x: region.y, y: 1 - region.x - region.width, width: region.height, height: region.width };
  return region;
}

// 仅标记与当前字段值吻合的真实文字区域。文件名补录或人工改值找不到原文时不猜位置。
export function keyFieldRegions(fields: Record<string, unknown>, regions:TextRegion[], page = 0, rotation = 0) {
  const source = (regions || []).filter(region => region.page === page);
  const rows: TextRegion[][] = [];
  for (const region of source.slice().sort((a, b) => a.y - b.y || a.x - b.x)) {
    let row = rows.find(items => Math.abs((items[0]?.y ?? 0) + (items[0]?.height ?? 0) / 2 - region.y - region.height / 2) < Math.max(items[0]?.height ?? 0, region.height) / 2);
    if (!row) { row = []; rows.push(row); }
    row.push(region);
  }
  const result = [];
  for (const [key, label] of Object.entries(FIELD_LABELS)) {
    const value = fields?.[key];
    if (value == null || value === '') continue;
    let hits = source.filter(region => matchRange(normalize(region.text), key, value));
    if (!hits.length) {
      hits = rows.flatMap(row => {
        const parts = row.slice().sort((a, b) => a.x - b.x);
        const range = matchRange(parts.map(part => normalize(part.text)).join(''), key, value);
        if (!range) return [];
        let offset = 0;
        const selected = parts.filter(part => {
          const start = offset; offset += normalize(part.text).length;
          return offset > range[0] && start < range[1];
        });
        return [{ ...union(selected), text: selected.map(part => part.text).join(''), page }];
      });
    }
    for (const hit of hits) result.push(rotateRegion({ ...hit, key, label, value: String(value) }, rotation));
  }
  return result;
}

export type InteractiveRegion = TextRegion & {
  score?: number;
  lowConfidence?: boolean;
  blockId?: number;
  tableId?: number;
  row?: number;
  col?: number;
  /** 由多少个原始 OCR 碎片合并而成 */
  sourceCount?: number;
  /** 命中的版式区域 ID 与名称（未命中区域时为空） */
  zoneId?: string;
  zoneName?: string;
  /** 语义/视觉区分角色：标签 / 数值 / 自定义组合 / 普通文本 */
  tokenRole?: OcrTokenRole;
  /** 命中的自定义组合规则 */
  composeId?: string;
  composeName?: string;
  /** 命中的块内拆解规则 */
  inlineSplitId?: string;
};

function joinInline(a: string, b: string, gap: number, charH: number) {
  const left = a.trimEnd();
  const right = b.trimStart();
  if (!left) return right;
  if (!right) return left;
  const last = left[left.length - 1] || '';
  const first = right[0] || '';
  if (/[:：]$/.test(left) || (CJK_CHAR_RE.test(last) && CJK_CHAR_RE.test(first))) return left + right;
  if (gap > charH * 0.25 && /[A-Za-z0-9]/.test(last) && /[A-Za-z0-9]/.test(first)) return `${left} ${right}`;
  return gap > charH * 0.6 ? `${left} ${right}` : left + right;
}

function joinWrapped(upper: string, lower: string) {
  const a = upper.trimEnd();
  const b = lower.trimStart();
  if (!a) return b;
  if (!b) return a;
  const last = a[a.length - 1] || '';
  const first = b[0] || '';
  if (/[A-Za-z0-9]/.test(last) && /[A-Za-z0-9]/.test(first)) return `${a}\n${b}`;
  if (CJK_CHAR_RE.test(last) && CJK_CHAR_RE.test(first)) return a + b;
  return `${a}\n${b}`;
}

function sameTableCell(a: InteractiveRegion, b: InteractiveRegion) {
  return a.tableId === b.tableId && a.row === b.row && a.col === b.col;
}

function mergeGroup(
  items: InteractiveRegion[],
  text: string,
  zoneMeta?: { zoneId: string; zoneName: string }
): InteractiveRegion {
  const box = union(items);
  const scores = items.map(i => i.score).filter((s): s is number => typeof s === 'number');
  const minScore = scores.length ? Math.min(...scores) : undefined;
  const low = items.some(i => Boolean(i.lowConfidence || (i.score != null && i.score < 0.85)));
  const sourceCount = items.reduce((sum, i) => sum + (i.sourceCount ?? 1), 0);
  const first = items[0]!;
  const zoneId = zoneMeta?.zoneId ?? first.zoneId;
  const zoneName = zoneMeta?.zoneName ?? first.zoneName;
  return {
    ...box,
    text,
    page: first.page,
    ...(minScore !== undefined ? { score: minScore } : {}),
    lowConfidence: low,
    sourceCount,
    ...(zoneId ? { zoneId, zoneName } : {}),
    ...(first.tableId !== undefined ? { tableId: first.tableId, row: first.row, col: first.col } : {}),
  };
}

/**
 * 按《发票/单据识别合并规范》（ocr-region-rules.ts）聚合碎片文本块：
 * 1) 仅纯中文 1~2 字竖排栏头合并（如 购/买/方/信/息 -> 购买方信息）
 * 2) 严格隔离明细表头与独立数字/单位单元格（单位/数量/单价/金额/税率及 58.01/7.62/442.48/13% 绝不误连）
 * 3) 仅合并紧邻同句碎片、标准两字间隔标签（合 计）与左对齐折行连续段落
 */
function processZoneBucket(
  items: InteractiveRegion[],
  zone: OcrRegionZone,
  resolved: { width: number; height: number },
  rules: OcrRegionRulesConfig
): InteractiveRegion[] {
  if (!items.length) return [];
  const meta = { zoneId: zone.id, zoneName: zone.name };
  if (zone.mode === 'split_cells') {
    const sorted = items.slice().sort((a, b) => a.y - b.y || a.x - b.x);
    const out: InteractiveRegion[] = [];
    for (let i = 0; i < sorted.length; i++) {
      const cur = sorted[i]!;
      const next = sorted[i + 1];
      if (next) {
        const midYDiff = Math.abs((cur.y + cur.height / 2) - (next.y + next.height / 2));
        const charH = Math.max(cur.height, next.height, 0.012);
        const gap = next.x - (cur.x + cur.width);
        if (
          midYDiff <= Math.min(cur.height, next.height) * 0.55
          && gap >= -0.005
          && gap <= Math.max(charH * 4.8, 0.085)
          && isSpacedLabelPair(cur.text, next.text, rules)
        ) {
          out.push(mergeGroup([cur, next], cur.text + next.text, meta));
          i++;
          continue;
        }
      }
      out.push({ ...cur, sourceCount: cur.sourceCount ?? 1, ...meta });
    }
    return out;
  }
  if (zone.mode === 'merge_block') {
    if (items.length === 1) return [{ ...items[0]!, sourceCount: items[0]!.sourceCount ?? 1, ...meta }];
    const isTallVertical = resolved.height > resolved.width * 1.8;
    if (isTallVertical) {
      const sorted = items.slice().sort((a, b) => a.y - b.y || a.x - b.x);
      const protectedCells = sorted.filter(i => isTableHeaderText(i.text) || /\d/.test(i.text));
      const verticalTokens = sorted.filter(i => !isTableHeaderText(i.text) && !/\d/.test(i.text));
      const result: InteractiveRegion[] = [];
      if (verticalTokens.length) {
        result.push(mergeGroup(verticalTokens, verticalTokens.map(i => i.text).join(''), meta));
      }
      for (const cell of protectedCells) {
        result.push({ ...cell, sourceCount: cell.sourceCount ?? 1 });
      }
      return result;
    }
    const rows: InteractiveRegion[][] = [];
    for (const item of items.slice().sort((a, b) => a.y - b.y || a.x - b.x)) {
      const midY = item.y + item.height / 2;
      const row = rows.find(r => Math.abs((r[0]!.y + r[0]!.height / 2) - midY) <= Math.min(r[0]!.height, item.height) * 0.55);
      if (row) row.push(item);
      else rows.push([item]);
    }
    const lineTexts = rows.map(row => {
      row.sort((a, b) => a.x - b.x);
      let text = row[0]!.text;
      for (let i = 1; i < row.length; i++) {
        const prev = row[i - 1]!, cur = row[i]!;
        text = joinInline(text, cur.text, cur.x - (prev.x + prev.width), Math.max(prev.height, cur.height, 0.012));
      }
      return text;
    });
    let combined = lineTexts[0]!;
    for (let i = 1; i < lineTexts.length; i++) combined = joinWrapped(combined, lineTexts[i]!);
    return [mergeGroup(items, combined, meta)];
  }
  // merge_lines & merge_paragraphs: merge fragments on the same horizontal row while respecting distinct field prefixes
  const rows: InteractiveRegion[][] = [];
  for (const item of items.slice().sort((a, b) => a.y - b.y || a.x - b.x)) {
    const midY = item.y + item.height / 2;
    const row = rows.find(r => Math.abs((r[0]!.y + r[0]!.height / 2) - midY) <= Math.min(r[0]!.height, item.height) * 0.55);
    if (row) row.push(item);
    else rows.push([item]);
  }
  const lineBlocks: InteractiveRegion[] = [];
  for (const row of rows) {
    row.sort((a, b) => a.x - b.x);
    let bucket: InteractiveRegion[] = [row[0]!];
    let text = row[0]!.text;
    for (let i = 1; i < row.length; i++) {
      const prev = bucket[bucket.length - 1]!, cur = row[i]!;
      const gap = cur.x - (prev.x + prev.width);
      const charH = Math.max(prev.height, cur.height, 0.012);
      const spacedPair = isSpacedLabelPair(prev.text, cur.text, rules);
      const maxGap = spacedPair
        ? Math.max(charH * 4.8, 0.085)
        : /[:：]$/.test(prev.text)
          ? Math.max(charH * 2.2, 0.032)
          : Math.max(charH * 1.6, 0.024);
      const blocked = !spacedPair && (
        matchesSplitKeyword(cur.text, rules)
        || gap > maxGap
        || (rules.isolateTableAndNumbers && (
          isTableHeaderText(prev.text)
          || isTableHeaderText(cur.text)
          || isAtomicNumericOrUnit(cur.text)
        ))
      );
      if (blocked) {
        lineBlocks.push(mergeGroup(bucket, text, meta));
        bucket = [cur];
        text = cur.text;
      } else {
        text = joinInline(text, cur.text, gap, charH);
        bucket.push(cur);
      }
    }
    lineBlocks.push(mergeGroup(bucket, text, meta));
  }
  if (zone.mode === 'merge_lines') return lineBlocks;

  // merge_paragraphs: additionally fold wrapped continuation lines under the same labeled/paragraph field
  const sorted = lineBlocks.sort((a, b) => a.y - b.y || a.x - b.x);
  const merged: InteractiveRegion[] = [];
  for (const block of sorted) {
    const targetIdx = merged.findIndex(upper => {
      if (matchesSplitKeyword(block.text, rules)) return false;
      if (rules.isolateTableAndNumbers && (
        isTableHeaderText(upper.text)
        || isTableHeaderText(block.text)
        || isAtomicNumericOrUnit(upper.text)
        || isAtomicNumericOrUnit(block.text)
      )) return false;
      const dy = block.y - (upper.y + upper.height);
      const lineH = Math.min(upper.height, block.height);
      if (dy < -lineH * 0.25 || dy > lineH * 0.95) return false;
      const hRatio = block.height / Math.max(upper.height, 0.005);
      if (hRatio < 0.65 || hRatio > 1.55) return false;
      const leftAligned = Math.abs(block.x - upper.x) <= Math.max(lineH * 1.4, 0.028);
      const colonIndented = /[:：]/.test(upper.text) && block.x >= upper.x - 0.015 && block.x <= upper.x + 0.14;
      return leftAligned || colonIndented;
    });
    if (targetIdx >= 0) {
      const upper = merged[targetIdx]!;
      merged[targetIdx] = mergeGroup([upper, block], joinWrapped(upper.text, block.text), meta);
    } else {
      merged.push(block);
    }
  }
  return merged;
}

function displayCharWeight(text: string): number {
  let w = 0;
  for (const ch of text) {
    w += /[\u3000-\u9fff\uff00-\uffef]/.test(ch) ? 2 : 1;
  }
  return Math.max(1, w);
}

/** 纯前端按字符显示宽度比例把单个识别块切分为左右两块（无需重新跑 OCR）。 */
export function splitRegionAtIndex(
  region: InteractiveRegion,
  splitAt: number,
  leftRole: OcrTokenRole = 'label',
  rightRole: OcrTokenRole = 'value',
  inlineSplitId?: string
): [InteractiveRegion, InteractiveRegion] | null {
  const raw = region.text;
  if (splitAt <= 0 || splitAt >= raw.length) return null;
  const leftText = raw.slice(0, splitAt).trim();
  const rightText = raw.slice(splitAt).trim();
  if (!leftText || !rightText) return null;
  const wLeft = displayCharWeight(leftText);
  const wRight = displayCharWeight(rightText);
  const ratio = Math.max(0.12, Math.min(0.88, wLeft / (wLeft + wRight)));
  const leftWidth = region.width * ratio;
  const rightWidth = Math.max(0.004, region.width - leftWidth);
  const leftBox: InteractiveRegion = {
    ...region,
    width: leftWidth,
    text: leftText,
    sourceCount: 1,
    tokenRole: leftRole,
    ...(inlineSplitId ? { inlineSplitId } : {}),
  };
  const rightBox: InteractiveRegion = {
    ...region,
    x: region.x + leftWidth,
    width: rightWidth,
    text: rightText,
    sourceCount: 1,
    tokenRole: rightRole,
    ...(inlineSplitId ? { inlineSplitId } : {}),
  };
  return [leftBox, rightBox];
}

function applyInlineSplitsAndCompose(
  blocks: InteractiveRegion[],
  rules: OcrRegionRulesConfig,
  docKind: OcrZoneDocKind,
  zoneMap: Map<string, OcrRegionZone>
): InteractiveRegion[] {
  const enabledSplits: OcrInlineSplitRule[] = (rules.inlineSplits || []).filter(s =>
    s.enabled && (docKind === 'all' || !s.docKind || s.docKind === 'all' || s.docKind === docKind)
  );
  const afterSplit: InteractiveRegion[] = [];

  for (const block of blocks) {
    const cx = block.x + block.width / 2;
    const cy = block.y + block.height / 2;
    const matchedSplit = enabledSplits.find(s => {
      if (!block.text.startsWith(s.matchPrefix)) return false;
      const cut = s.splitAt ?? s.matchPrefix.length;
      if (cut <= 0 || cut >= block.text.length) return false;
      if (s.anchorRef && Math.hypot(cx - s.anchorRef.x, cy - s.anchorRef.y) > 0.24) return false;
      return true;
    });
    if (matchedSplit) {
      const cut = matchedSplit.splitAt ?? matchedSplit.matchPrefix.length;
      const leftPart = block.text.slice(0, cut).trim();
      const looksLabel = /[:：）)⊗ⓧ⊕]$/.test(leftPart) || Boolean(detectLabelValueSplit(block.text));
      const pair = splitRegionAtIndex(
        block,
        cut,
        looksLabel ? 'label' : 'text',
        looksLabel ? 'value' : 'text',
        matchedSplit.id
      );
      if (pair) {
        afterSplit.push(pair[0], pair[1]);
        continue;
      }
    }

    const zone = block.zoneId ? zoneMap.get(block.zoneId) : undefined;
    if (rules.splitLabelValue || zone?.splitLabelValue) {
      const detected = detectLabelValueSplit(block.text);
      if (detected) {
        const pair = splitRegionAtIndex(block, detected.splitAt, 'label', 'value');
        if (pair) {
          afterSplit.push(pair[0], pair[1]);
          continue;
        }
      }
    }

    afterSplit.push(
      !block.tokenRole && isTableHeaderText(block.text)
        ? { ...block, tokenRole: 'label' }
        : block
    );
  }

  const enabledCompose: OcrComposeRule[] = (rules.composeRules || []).filter(c =>
    c.enabled && c.members.length >= 2 && (docKind === 'all' || !c.docKind || c.docKind === 'all' || c.docKind === docKind)
  );
  if (!enabledCompose.length) {
    return afterSplit.sort((a, b) => a.y - b.y || a.x - b.x);
  }

  const consumed = new Set<number>();
  const composedOutputs: InteractiveRegion[] = [];
  for (const rule of enabledCompose) {
    const matchedIndices: number[] = [];
    const localUsed = new Set<number>();
    for (const member of rule.members) {
      const mcx = member.x + member.width / 2;
      const mcy = member.y + member.height / 2;
      let bestIdx = -1;
      let bestDist = Infinity;
      // Pass 1: anchorText + nearby center
      if (member.anchorText) {
        for (let i = 0; i < afterSplit.length; i++) {
          if (consumed.has(i) || localUsed.has(i)) continue;
          const cand = afterSplit[i]!;
          if (!cand.text.includes(member.anchorText)) continue;
          const dist = Math.hypot((cand.x + cand.width / 2) - mcx, (cand.y + cand.height / 2) - mcy);
          if (dist <= 0.18 && dist < bestDist) {
            bestDist = dist;
            bestIdx = i;
          }
        }
      }
      // Pass 2: pure geometric proximity fallback
      if (bestIdx < 0) {
        for (let i = 0; i < afterSplit.length; i++) {
          if (consumed.has(i) || localUsed.has(i)) continue;
          const cand = afterSplit[i]!;
          if (member.role && cand.tokenRole && cand.tokenRole !== member.role) continue;
          const dist = Math.hypot((cand.x + cand.width / 2) - mcx, (cand.y + cand.height / 2) - mcy);
          if (dist <= 0.075 && dist < bestDist) {
            bestDist = dist;
            bestIdx = i;
          }
        }
      }
      if (bestIdx >= 0) {
        localUsed.add(bestIdx);
        matchedIndices.push(bestIdx);
      }
    }
    if (matchedIndices.length >= 2) {
      for (const idx of matchedIndices) consumed.add(idx);
      const pieces = matchedIndices.map(i => afterSplit[i]!);
      const joined = pieces.map(p => p.text).join(rule.separator);
      const merged = mergeGroup(pieces, joined, { zoneId: rule.id, zoneName: rule.badge || rule.name });
      composedOutputs.push({
        ...merged,
        tokenRole: 'composed',
        composeId: rule.id,
        composeName: rule.name,
      });
    }
  }

  const remaining = afterSplit.filter((_, idx) => !consumed.has(idx));
  return [...remaining, ...composedOutputs].sort((a, b) => a.y - b.y || a.x - b.x);
}

export function groupInteractiveRegions(
  regions: InteractiveRegion[],
  page = 0,
  rules: OcrRegionRulesConfig = DEFAULT_OCR_REGION_RULES,
  docKind: OcrZoneDocKind = 'all'
): InteractiveRegion[] {
  const allSource = (regions || [])
    .filter(r => (r.page ?? 0) === page && String(r.text || '').trim().length > 0)
    .map(r => ({ ...r, text: String(r.text).trim(), page: r.page ?? 0, sourceCount: r.sourceCount ?? 1 }));
  if (!allSource.length) return [];

  // Step 0: Apply user/default visual anchor zones first (with automatic anchor-text shift snapping)
  const enabledZones = (rules.zones || []).filter(z =>
    z.enabled && (docKind === 'all' || !z.docKind || z.docKind === 'all' || z.docKind === docKind)
  );
  const zoneMap = new Map(enabledZones.map(z => [z.id, z]));
  const finalize = (blocks: InteractiveRegion[]) => applyInlineSplitsAndCompose(blocks, rules, docKind, zoneMap);
  if (allSource.length === 1) return finalize(allSource);
  const resolvedZones = enabledZones.map(zone => ({ zone, rect: resolveZoneRect(zone, allSource) }));
  const zoneBuckets: InteractiveRegion[][] = enabledZones.map(() => []);
  const source: InteractiveRegion[] = [];

  for (const item of allSource) {
    const cx = item.x + item.width / 2;
    const cy = item.y + item.height / 2;
    const zIdx = resolvedZones.findIndex(({ rect }) =>
      cx >= rect.x && cx <= rect.x + rect.width && cy >= rect.y && cy <= rect.y + rect.height
    );
    if (zIdx >= 0) zoneBuckets[zIdx]!.push(item);
    else source.push(item);
  }

  const zoneOutputs: InteractiveRegion[] = [];
  for (let i = 0; i < resolvedZones.length; i++) {
    zoneOutputs.push(...processZoneBucket(zoneBuckets[i]!, resolvedZones[i]!.zone, resolvedZones[i]!.rect, rules));
  }

  if (source.length <= 1) {
    return finalize([...zoneOutputs, ...source]);
  }

  // Pass 1: 竖排栏头单字列合并（仅纯中文 1~2 字，排除数字/单位/有同行邻居的块）
  const afterVertical: InteractiveRegion[] = [];
  if (rules.mergeVerticalLabels) {
    const hasHorizontalNeighbor = (idx: number) => {
      const a = source[idx]!;
      const aMidY = a.y + a.height / 2;
      return source.some((b, j) => {
        if (j === idx || !sameTableCell(a, b)) return false;
        const bMidY = b.y + b.height / 2;
        if (Math.abs(aMidY - bMidY) > Math.min(a.height, b.height) * 0.55) return false;
        const gap = Math.max(b.x - (a.x + a.width), a.x - (b.x + b.width));
        return gap >= -0.005 && gap <= Math.max(a.height, b.height) * 1.8;
      });
    };

    const used = new Array<boolean>(source.length).fill(false);
    const verticalOrder = source.map((_, i) => i).sort((a, b) => source[a]!.y - source[b]!.y || source[a]!.x - source[b]!.x);

    for (const startIdx of verticalOrder) {
      if (used[startIdx]) continue;
      const seed = source[startIdx]!;
      if (
        VERTICAL_LABEL_TOKEN_RE.test(seed.text)
        && !isTableHeaderText(seed.text)
        && !hasHorizontalNeighbor(startIdx)
      ) {
        const chainIndices = [startIdx];
        let tail = seed;
        for (;;) {
          const tailCx = tail.x + tail.width / 2;
          const tailBottom = tail.y + tail.height;
          let nextIdx = -1;
          let bestDy = Infinity;
          for (const candIdx of verticalOrder) {
            if (used[candIdx] || chainIndices.includes(candIdx)) continue;
            const cand = source[candIdx]!;
            if (
              !VERTICAL_LABEL_TOKEN_RE.test(cand.text)
              || isTableHeaderText(cand.text)
              || !sameTableCell(tail, cand)
              || hasHorizontalNeighbor(candIdx)
            ) continue;
            const candCx = cand.x + cand.width / 2;
            const maxW = Math.max(tail.width, cand.width);
            const maxH = Math.max(tail.height, cand.height);
            const dy = cand.y - tailBottom;
            if (Math.abs(candCx - tailCx) <= Math.max(maxW * 0.75, 0.012) && dy >= -maxH * 0.25 && dy <= maxH * 1.6) {
              if (dy < bestDy) { bestDy = dy; nextIdx = candIdx; }
            }
          }
          if (nextIdx < 0) break;
          chainIndices.push(nextIdx);
          tail = source[nextIdx]!;
        }
        if (chainIndices.length >= 2) {
          for (const i of chainIndices) used[i] = true;
          const chain = chainIndices.map(i => source[i]!);
          afterVertical.push(mergeGroup(chain, chain.map(c => c.text).join('')));
          continue;
        }
      }
      used[startIdx] = true;
      afterVertical.push(seed);
    }
  } else {
    afterVertical.push(...source);
  }

  // Pass 2: 同行语义合并（严格保护表头列、数字/单位单元格与独立字段起点）
  const verticalFlags = new Set<InteractiveRegion>(
    afterVertical.filter(r => r.height > r.width * 2.2 && r.text.length >= 2)
  );
  const horizCandidates = afterVertical.filter(r => !verticalFlags.has(r)).sort((a, b) => a.y - b.y || a.x - b.x);
  const rows: InteractiveRegion[][] = [];
  for (const item of horizCandidates) {
    const midY = item.y + item.height / 2;
    const row = rows.find(items => {
      const ref = items[0]!;
      const refMidY = ref.y + ref.height / 2;
      return sameTableCell(ref, item) && Math.abs(refMidY - midY) <= Math.min(ref.height, item.height) * 0.55;
    });
    if (row) row.push(item);
    else rows.push([item]);
  }

  const afterHorizontal: InteractiveRegion[] = [...verticalFlags];
  for (const row of rows) {
    row.sort((a, b) => a.x - b.x);
    let bucket: InteractiveRegion[] = [row[0]!];
    let text = row[0]!.text;
    for (let i = 1; i < row.length; i++) {
      const prev = bucket[bucket.length - 1]!;
      const cur = row[i]!;
      const gap = cur.x - (prev.x + prev.width);
      const charH = Math.max(prev.height, cur.height, 0.012);
      const crossesMidSplit = (prev.x + prev.width) < 0.49 && cur.x > 0.50 && gap > 0.025;
      const spacedPair = isSpacedLabelPair(prev.text, cur.text, rules);
      const prevCustomHeader = rules.extraSplitKeywords.includes(prev.text.replace(/\s+/g, ''));
      const blockedBySpec =
        !spacedPair && (
          matchesSplitKeyword(cur.text, rules)
          || prevCustomHeader
          || (rules.isolateTableAndNumbers && (
            isTableHeaderText(prev.text)
            || isTableHeaderText(cur.text)
            || isAtomicNumericOrUnit(prev.text)
            || isAtomicNumericOrUnit(cur.text)
          ))
        );
      const isLabelColon = /[:：]$/.test(prev.text);
      const maxGap = spacedPair
        ? Math.max(charH * 4.8, 0.085)
        : isLabelColon
          ? Math.max(charH * 1.8, 0.022)
          : Math.max(charH * 1.15, 0.014);
      if (!crossesMidSplit && !blockedBySpec && gap <= maxGap) {
        text = joinInline(text, cur.text, gap, charH);
        bucket.push(cur);
      } else {
        afterHorizontal.push(mergeGroup(bucket, text));
        bucket = [cur];
        text = cur.text;
      }
    }
    afterHorizontal.push(mergeGroup(bucket, text));
  }

  if (!rules.mergeWrappedParagraphs) {
    return finalize([...zoneOutputs, ...afterHorizontal]);
  }

  // Pass 3: 同栏折行连续段落合并（仅针对长文本行，严禁表头/数字/单位行纵向误连）
  const sortedBlocks = afterHorizontal.sort((a, b) => a.y - b.y || a.x - b.x);
  const mergedParagraphs: InteractiveRegion[] = [];
  for (const block of sortedBlocks) {
    if (verticalFlags.has(block)) {
      mergedParagraphs.push(block);
      continue;
    }
    const targetIdx = mergedParagraphs.findIndex(upper => {
      if (verticalFlags.has(upper) || !sameTableCell(upper, block)) return false;
      if (rules.isolateTableAndNumbers && (
        isTableHeaderText(upper.text)
        || isTableHeaderText(block.text)
        || isAtomicNumericOrUnit(upper.text)
        || isAtomicNumericOrUnit(block.text)
      )) return false;
      if (matchesSplitKeyword(block.text, rules)) return false;
      if (upper.width < 0.12) return false;
      const dy = block.y - (upper.y + upper.height);
      const lineH = Math.min(upper.height, block.height);
      if (dy < -lineH * 0.2 || dy > lineH * 0.75) return false;
      const hRatio = block.height / Math.max(upper.height, 0.005);
      if (hRatio < 0.7 || hRatio > 1.45) return false;
      const leftAligned = Math.abs(block.x - upper.x) <= Math.max(lineH * 1.2, 0.022);
      if (!leftAligned) return false;
      const upperLeftHalf = (upper.x + upper.width) <= 0.51;
      const blockSpansRight = (block.x + block.width) > 0.54;
      if (upperLeftHalf && blockSpansRight) return false;
      return true;
    });
    if (targetIdx >= 0) {
      const upper = mergedParagraphs[targetIdx]!;
      mergedParagraphs[targetIdx] = mergeGroup([upper, block], joinWrapped(upper.text, block.text));
    } else {
      mergedParagraphs.push(block);
    }
  }
  return finalize([...zoneOutputs, ...mergedParagraphs]);
}
