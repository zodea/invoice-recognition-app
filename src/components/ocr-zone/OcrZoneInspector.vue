<script setup lang="ts">
import type {
  OcrComposeRule,
  OcrInlineSplitRule,
  OcrRegionZone,
  OcrZoneDocKind,
  OcrZoneMode,
} from '../../lib/ocr-region-rules.ts';
import {
  DOC_KIND_OPTIONS,
  MODE_META,
  type ResolvedPreviewZone,
} from './zone-workbench-types.ts';

defineProps<{
  visibleZones: OcrRegionZone[];
  resolvedPreviewZones: ResolvedPreviewZone[];
  selectedId: string | null;
  selectedZone: OcrRegionZone | null;
  selectedZoneEntry: ResolvedPreviewZone | null;
  anchorCandidates: { label: string; text: string; ref: { x: number; y: number } }[];
  inlineSplits: OcrInlineSplitRule[];
  composeRules: OcrComposeRule[];
}>();

const emit = defineEmits<{
  'select-zone': [id: string];
  'toggle-zone-enabled': [id: string, enabled: boolean];
  'move-zone': [id: string, dir: -1 | 1];
  'remove-zone': [id: string];
  'load-invoice-preset': [];
  'load-delivery-preset': [];
  'patch-selected-zone': [patch: Partial<OcrRegionZone>];
  'pick-anchor': [cand: { text: string; ref: { x: number; y: number } }];
  'clear-anchor': [];
  'set-zone-coord': [axis: 'x' | 'y' | 'width' | 'height', pctVal: number];
  'auto-fit': [];
  'remove-inline-split': [id: string];
  'remove-compose-rule': [id: string];
}>();

function fmtPct(v: number) {
  return Number((v * 100).toFixed(1));
}

function fmtSignedPct(v: number) {
  const n = Number((v * 100).toFixed(1));
  return `${n >= 0 ? '+' : ''}${n}%`;
}
</script>

<template>
  <div class="zone-list-panel">
    <div class="flex flex-wrap items-center gap-1.5 mb-1">
      <strong class="text-xs mr-auto">快捷模板</strong>
      <button type="button" class="preset-btn" @click="emit('load-invoice-preset')">数电发票(9区)</button>
      <button type="button" class="preset-btn" @click="emit('load-delivery-preset')">送货单(3区)</button>
    </div>
    <div class="zone-list-scroll">
      <div v-if="!visibleZones.length" class="text-xs text-ink-soft py-3 text-center">
        当前单据暂无区域，可点上方模板或「＋ 拖拽画新框」
      </div>
      <div
        v-for="{ zone, groupedInside } in resolvedPreviewZones"
        :key="zone.id"
        class="zone-item"
        :class="{ on: selectedId === zone.id }"
        @click="emit('select-zone', zone.id)"
      >
        <input
          :checked="zone.enabled"
          type="checkbox"
          :aria-label="`启用 ${zone.name}`"
          @click.stop
          @change="emit('toggle-zone-enabled', zone.id, ($event.target as HTMLInputElement).checked)"
        />
        <span class="zone-dot" :style="{ backgroundColor: MODE_META[zone.mode].color }" />
        <span class="min-w-0 flex-1 truncate text-xs font-medium">{{ zone.name }}</span>
        <span class="zone-count-pill">{{ groupedInside.length }}块</span>
        <span class="text-[10px] text-ink-soft shrink-0">{{ MODE_META[zone.mode].short }}</span>
        <button type="button" class="zone-order" :aria-label="`上移 ${zone.name}`" title="提高优先级" @click.stop="emit('move-zone', zone.id, -1)">↑</button>
        <button type="button" class="zone-order" :aria-label="`下移 ${zone.name}`" title="降低优先级" @click.stop="emit('move-zone', zone.id, 1)">↓</button>
        <button type="button" class="zone-del" :aria-label="`删除 ${zone.name}`" @click.stop="emit('remove-zone', zone.id)">✕</button>
      </div>
    </div>
  </div>

  <div v-if="selectedZone" class="zone-inspector">
    <div class="grid grid-cols-[minmax(0,1fr)_92px] gap-1.5">
      <label class="field-label">区域名称
        <input
          :value="selectedZone.name"
          class="field-input text-xs"
          @input="emit('patch-selected-zone', { name: ($event.target as HTMLInputElement).value })"
        />
      </label>
      <label class="field-label">适用单据
        <select
          :value="selectedZone.docKind || 'all'"
          class="field-input text-xs"
          @change="emit('patch-selected-zone', { docKind: (($event.target as HTMLSelectElement).value as OcrZoneDocKind) })"
        >
          <option v-for="opt in DOC_KIND_OPTIONS" :key="opt.value" :value="opt.value">{{ opt.label }}</option>
        </select>
      </label>
    </div>

    <div class="field-label">
      合并方式
      <div class="grid grid-cols-4 gap-1 mt-1">
        <button
          v-for="(meta, key) in MODE_META"
          :key="key"
          type="button"
          class="mode-btn"
          :class="{ on: selectedZone.mode === key }"
          :style="selectedZone.mode === key ? { borderColor: meta.color, color: meta.color, backgroundColor: meta.bg } : undefined"
          @click="emit('patch-selected-zone', { mode: key as OcrZoneMode })"
        >
          {{ meta.label }}
        </button>
      </div>
      <p class="m-0 mt-1 text-[11px] text-ink-soft leading-snug">{{ MODE_META[selectedZone.mode].desc }}</p>
      <label class="flex items-center gap-1.5 mt-1.5 text-[11px] text-ink cursor-pointer">
        <input
          :checked="Boolean(selectedZone.splitLabelValue)"
          type="checkbox"
          @change="emit('patch-selected-zone', { splitLabelValue: ($event.target as HTMLInputElement).checked })"
        />
        自动拆开本区「标签与数值」（如 （小写）¥500.00 → 两块）
      </label>
    </div>

    <div class="field-label">
      <div class="flex items-center justify-between gap-1">
        <span>定位锚点词（自动偏移吸附）</span>
        <span
          v-if="selectedZone.anchorText && selectedZoneEntry"
          class="text-[10.5px] font-medium"
          :class="selectedZoneEntry.resolved.snapped ? 'text-emerald-700' : 'text-amber-700'"
        >
          {{ selectedZoneEntry.resolved.snapped
            ? `✓ 已吸附 (${fmtSignedPct(selectedZoneEntry.resolved.dx)}, ${fmtSignedPct(selectedZoneEntry.resolved.dy)})`
            : '未命中，按预设方位' }}
        </span>
      </div>
      <div class="flex items-center gap-1.5 mt-1">
        <input
          :value="selectedZone.anchorText || ''"
          class="field-input text-xs flex-1"
          placeholder="如：税率、购、销、开户|备"
          @input="emit('patch-selected-zone', { anchorText: ($event.target as HTMLInputElement).value })"
        />
        <button v-if="selectedZone.anchorText" type="button" class="btn px-2 py-1 text-[11px]" @click="emit('clear-anchor')">清除</button>
      </div>
    </div>

    <div v-if="anchorCandidates.length" class="flex flex-wrap items-center gap-1">
      <span class="text-[11px] text-ink-soft">框内候选：</span>
      <button
        v-for="cand in anchorCandidates"
        :key="cand.label"
        type="button"
        class="anchor-chip"
        :class="{ on: selectedZone.anchorText === cand.text }"
        @click="emit('pick-anchor', cand)"
      >
        ⚓ {{ cand.label }}
      </button>
    </div>

    <div class="pt-1 border-t border-line">
      <div class="flex items-center justify-between mb-1">
        <span class="text-[11px] font-medium text-ink-soft">精细方位（%）</span>
        <button type="button" class="preset-btn" @click="emit('auto-fit')">紧贴框内文字</button>
      </div>
      <div class="grid grid-cols-4 gap-1">
        <label class="coord-cell">X
          <input type="number" step="0.5" min="0" max="98" :value="fmtPct(selectedZone.x)" @change="emit('set-zone-coord', 'x', Number(($event.target as HTMLInputElement).value))" />
        </label>
        <label class="coord-cell">Y
          <input type="number" step="0.5" min="0" max="98" :value="fmtPct(selectedZone.y)" @change="emit('set-zone-coord', 'y', Number(($event.target as HTMLInputElement).value))" />
        </label>
        <label class="coord-cell">宽
          <input type="number" step="0.5" min="2" max="100" :value="fmtPct(selectedZone.width)" @change="emit('set-zone-coord', 'width', Number(($event.target as HTMLInputElement).value))" />
        </label>
        <label class="coord-cell">高
          <input type="number" step="0.5" min="2" max="100" :value="fmtPct(selectedZone.height)" @change="emit('set-zone-coord', 'height', Number(($event.target as HTMLInputElement).value))" />
        </label>
      </div>
    </div>

    <div v-if="selectedZoneEntry" class="zone-live-preview">
      <div class="flex items-center justify-between text-[11px] mb-1">
        <strong class="text-ink">本区实时效果</strong>
        <span class="text-ink-soft">
          {{ selectedZoneEntry.rawInside.length }} 碎片 → <b>{{ selectedZoneEntry.groupedInside.length }}</b> 块
        </span>
      </div>
      <div v-if="!selectedZoneEntry.groupedInside.length" class="text-[11px] text-ink-soft">
        当前画布此区域内未落入文字碎片
      </div>
      <div v-else class="flex flex-wrap gap-1 max-h-24 overflow-auto">
        <span
          v-for="(blk, bi) in selectedZoneEntry.groupedInside.slice(0, 8)"
          :key="bi"
          class="preview-text-chip"
          :title="blk.text"
        >
          {{ blk.text.length > 22 ? blk.text.slice(0, 22) + '…' : blk.text }}
        </span>
        <span v-if="selectedZoneEntry.groupedInside.length > 8" class="text-[10.5px] text-ink-soft self-center">
          …共 {{ selectedZoneEntry.groupedInside.length }} 块
        </span>
      </div>
    </div>

    <details v-if="inlineSplits.length || composeRules.length" class="text-[11px] pt-1 border-t border-line">
      <summary class="cursor-pointer font-medium text-ink-soft select-none">
        已配置拆解/组合规则（{{ inlineSplits.length + composeRules.length }} 条）
      </summary>
      <div class="flex flex-col gap-1 mt-1.5">
        <div v-for="sp in inlineSplits" :key="sp.id" class="flex items-center gap-1 bg-amber-50 rounded px-1.5 py-0.5">
          <span class="text-amber-800 font-medium">✂ 拆</span>
          <span class="truncate flex-1">「{{ sp.matchPrefix }}」</span>
          <button type="button" class="zone-del" @click="emit('remove-inline-split', sp.id)">✕</button>
        </div>
        <div v-for="cp in composeRules" :key="cp.id" class="flex items-center gap-1 bg-violet-50 rounded px-1.5 py-0.5">
          <span class="text-violet-800 font-medium">🔗 合</span>
          <span class="truncate flex-1">{{ cp.name }}（{{ cp.members.length }}块）</span>
          <button type="button" class="zone-del" @click="emit('remove-compose-rule', cp.id)">✕</button>
        </div>
      </div>
    </details>
  </div>
</template>

<style scoped>
.zone-list-panel,
.zone-inspector {
  border: 1px solid var(--bd, #e2e8f0); border-radius: 10px; background: var(--panel, #fff);
  padding: 9px 10px; display: flex; flex-direction: column; gap: 7px;
}
.zone-list-scroll { max-height: 152px; overflow: auto; display: flex; flex-direction: column; gap: 2px; }
.zone-inspector { flex: 1; min-height: 0; overflow: auto; }
.zone-item { display: flex; align-items: center; gap: 5px; padding: 4px 6px; border-radius: 6px; cursor: pointer; border: 1px solid transparent; }
.zone-item:hover { background: #f8fafc; }
.zone-item.on { background: #eff6ff; border-color: #93c5fd; }
.zone-dot { width: 8px; height: 8px; border-radius: 999px; flex: none; }
.zone-count-pill { padding: 0 5px; border-radius: 999px; background: #f1f5f9; color: #475569; font-size: 10px; font-family: ui-monospace, monospace; }
.zone-order { border: 0; background: transparent; color: #94a3b8; cursor: pointer; padding: 0 2px; font-size: 10.5px; }
.zone-order:hover { color: #2563eb; }
.zone-del { border: 0; background: transparent; color: #94a3b8; cursor: pointer; padding: 0 3px; font-size: 11px; }
.zone-del:hover { color: #dc2626; }
.preset-btn { padding: 2px 7px; border-radius: 5px; border: 1px solid #cbd5e1; background: #f8fafc; color: #334155; font-size: 11px; cursor: pointer; }
.preset-btn:hover { background: #eff6ff; border-color: #93c5fd; color: #1d4ed8; }
.mode-btn { padding: 4px 3px; font-size: 11px; border-radius: 6px; border: 1px solid #cbd5e1; background: #fff; color: #334155; cursor: pointer; font-weight: 500; }
.anchor-chip { padding: 2px 6px; border-radius: 999px; border: 1px solid #cbd5e1; background: #f8fafc; font-size: 10.5px; color: #334155; cursor: pointer; }
.anchor-chip.on { border-color: #ef4444; background: #fef2f2; color: #b91c1c; }
.coord-cell { display: flex; flex-direction: column; gap: 2px; font-size: 10px; color: #64748b; }
.coord-cell input { width: 100%; padding: 3px 4px; border: 1px solid #cbd5e1; border-radius: 5px; font-size: 11px; font-family: ui-monospace, monospace; color: #0f172a; background: #fff; }
.zone-live-preview { padding: 7px 8px; border-radius: 8px; background: #f8fafc; border: 1px solid #e2e8f0; }
.preview-text-chip { display: inline-block; padding: 2px 6px; border-radius: 4px; background: #fff; border: 1px solid #cbd5e1; font-size: 10.5px; color: #1e293b; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
