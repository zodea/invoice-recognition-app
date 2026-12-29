<script setup lang="ts">
import { shallowRef } from 'vue';
import { detectLabelValueSplit } from '../../lib/ocr-region-rules.ts';
import type { InteractiveRegion } from '../../lib/recognition-regions.ts';
import { ROLE_META } from './zone-workbench-types.ts';

defineProps<{
  liveGroupedRegions: InteractiveRegion[];
  hoveredBlockIdx: number | null;
  selectedBlockIndices: number[];
}>();

const splitLabelValue = defineModel<boolean>('splitLabelValue', { required: true });
const composeSeparator = defineModel<'' | ' ' | '\n'>('composeSeparator', { required: true });

const emit = defineEmits<{
  'hover-block': [idx: number | null];
  'toggle-block-select': [idx: number];
  'clear-block-selection': [];
  'compose-selected': [];
  'remove-compose-rule': [id: string];
  'split-merged-block': [block: InteractiveRegion];
  'split-label-value': [block: InteractiveRegion];
  'split-at': [block: InteractiveRegion, splitAt: number];
  'create-zone-from-block': [block: InteractiveRegion];
}>();

const customSplitIdx = shallowRef<number | null>(null);

function handleSplitAt(block: InteractiveRegion, splitAt: number) {
  customSplitIdx.value = null;
  emit('split-at', block, splitAt);
}
</script>

<template>
  <div class="blocks-panel">
    <div class="flex flex-col gap-1.5 pb-1.5 border-b border-line">
      <label class="flex items-center gap-1.5 text-xs font-medium text-ink cursor-pointer">
        <input v-model="splitLabelValue" type="checkbox" />
        自动拆开「标签与数值」（无需重识）
      </label>
      <div class="flex flex-wrap items-center gap-1 text-[10px]">
        <span class="status-pill bg-slate-200 text-slate-700">标签</span>
        <span class="status-pill bg-emerald-100 text-emerald-800">数值</span>
        <span class="status-pill bg-violet-100 text-violet-800">🔗 自定义组合</span>
        <span class="status-pill bg-sky-100 text-sky-800">普通块</span>
        <span class="text-ink-soft ml-auto">勾选多块可自由组合</span>
      </div>
    </div>

    <div v-if="selectedBlockIndices.length >= 2" class="compose-bar">
      <span class="text-[11px] font-semibold text-violet-900">已选 {{ selectedBlockIndices.length }} 块</span>
      <select v-model="composeSeparator" class="compose-sep-select" aria-label="组合拼接符">
        <option value="">无缝</option>
        <option value=" ">空格</option>
        <option value="\n">换行</option>
      </select>
      <button type="button" class="compose-go-btn" @click="emit('compose-selected')">🔗 组合为 1 块</button>
      <button type="button" class="zone-del" title="清空已选" @click="emit('clear-block-selection')">✕</button>
    </div>

    <div class="blocks-scroll">
      <div
        v-for="(g, idx) in liveGroupedRegions"
        :key="'blk-' + idx"
        class="block-row"
        :class="{
          on: hoveredBlockIdx === idx,
          'is-picked': selectedBlockIndices.includes(idx),
          'is-composed': g.tokenRole === 'composed',
        }"
        @pointerenter="emit('hover-block', idx)"
        @pointerleave="emit('hover-block', null)"
      >
        <input
          type="checkbox"
          class="mt-0.5 shrink-0 cursor-pointer"
          :checked="selectedBlockIndices.includes(idx)"
          :aria-label="`选择第 ${idx + 1} 块用于组合`"
          @change="emit('toggle-block-select', idx)"
        />
        <span class="block-idx">#{{ idx + 1 }}</span>
        <div class="min-w-0 flex-1">
          <div class="text-xs text-ink break-all leading-snug">{{ g.text }}</div>
          <div class="flex flex-wrap items-center gap-1 mt-0.5 text-[10px] text-ink-soft">
            <span v-if="g.tokenRole" class="status-pill" :class="ROLE_META[g.tokenRole].badgeClass">
              {{ ROLE_META[g.tokenRole].label }}
            </span>
            <span v-else class="status-pill" :class="(g.sourceCount ?? 1) > 1 ? 'bg-blue-50 text-blue-700' : 'bg-slate-100 text-slate-600'">
              {{ (g.sourceCount ?? 1) > 1 ? `合并 ${g.sourceCount} 碎片` : '独立' }}
            </span>
            <span v-if="g.zoneName" class="truncate max-w-24">{{ g.zoneName }}</span>
            <span v-else class="text-amber-700">默认规则</span>
            <span v-if="g.score != null" class="ml-auto font-mono">{{ Math.round(g.score * 100) }}%</span>
          </div>
          <div v-if="customSplitIdx === idx" class="char-split-bar">
            <span class="text-[10px] text-ink-soft w-full">点击字间「|」即可从该处拆成两块：</span>
            <template v-for="(ch, ci) in g.text.split('')" :key="ci">
              <span class="char-tok">{{ ch }}</span>
              <button
                v-if="ci < g.text.length - 1"
                type="button"
                class="char-cut"
                :title="`从「${g.text.slice(0, ci + 1)}」后切开`"
                @click.stop="handleSplitAt(g, ci + 1)"
              >
                |
              </button>
            </template>
          </div>
        </div>
        <div class="flex flex-col items-end gap-1 shrink-0">
          <button
            v-if="g.composeId"
            type="button"
            class="preset-btn is-dissolve"
            title="解散此自定义组合，还原为原原子块"
            @click="emit('remove-compose-rule', g.composeId)"
          >
            解散
          </button>
          <button
            v-else-if="(g.sourceCount ?? 1) > 1"
            type="button"
            class="preset-btn is-split"
            title="为此合并块添加最高优先级独立区，立即拆开"
            @click="emit('split-merged-block', g)"
          >
            ✂ 拆碎片
          </button>
          <button
            v-else-if="detectLabelValueSplit(g.text)"
            type="button"
            class="preset-btn is-split"
            title="按标签与数值边界直接拆成两块（无需重识）"
            @click="emit('split-label-value', g)"
          >
            ✂ 拆开
          </button>
          <button
            v-else-if="!g.zoneId"
            type="button"
            class="preset-btn"
            title="围绕此文字块创建专属版式区域"
            @click="emit('create-zone-from-block', g)"
          >
            ＋建区
          </button>
          <button
            v-if="!g.composeId && g.text.length >= 2"
            type="button"
            class="char-cut-toggle"
            :title="customSplitIdx === idx ? '收起字符切点' : '按任意字符位置切开'"
            @click="customSplitIdx = customSplitIdx === idx ? null : idx"
          >
            {{ customSplitIdx === idx ? '收起' : '自定切点' }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.blocks-panel {
  border: 1px solid var(--bd, #e2e8f0); border-radius: 10px; background: var(--panel, #fff);
  padding: 9px 10px; display: flex; flex-direction: column; gap: 7px;
  flex: 1; min-height: 0; overflow: hidden;
}
.blocks-scroll { flex: 1; min-height: 0; overflow: auto; display: flex; flex-direction: column; gap: 5px; }
.status-pill { padding: 1px 6px; border-radius: 999px; font-size: 10px; font-weight: 600; white-space: nowrap; }
.block-row {
  display: flex; gap: 6px; padding: 6px 7px; border-radius: 7px;
  border: 1px solid #e2e8f0; background: #fcfdff; transition: border-color 0.1s ease, background 0.1s ease;
}
.block-row.on { border-color: #0284c7; background: #f0f9ff; }
.block-row.is-picked { border-color: #7c3aed; background: #f5f3ff; }
.block-row.is-composed { border-left: 3px solid #7c3aed; }
.compose-bar {
  display: flex; align-items: center; gap: 5px; padding: 5px 7px;
  border-radius: 7px; background: #f5f3ff; border: 1px solid #c4b5fd;
}
.compose-sep-select { padding: 2px 4px; font-size: 11px; border-radius: 5px; border: 1px solid #c4b5fd; background: #fff; color: #4c1d95; }
.compose-go-btn {
  margin-left: auto; padding: 3px 8px; border-radius: 5px; border: 0;
  background: #7c3aed; color: #fff; font-size: 11px; font-weight: 600; cursor: pointer;
}
.compose-go-btn:hover { background: #6d28d9; }
.zone-del { border: 0; background: transparent; color: #94a3b8; cursor: pointer; padding: 0 3px; font-size: 11px; }
.zone-del:hover { color: #dc2626; }
.preset-btn { padding: 2px 7px; border-radius: 5px; border: 1px solid #cbd5e1; background: #f8fafc; color: #334155; font-size: 11px; cursor: pointer; }
.preset-btn:hover { background: #eff6ff; border-color: #93c5fd; color: #1d4ed8; }
.preset-btn.is-split { border-color: #f59e0b; background: #fffbeb; color: #b45309; font-weight: 600; }
.preset-btn.is-split:hover { background: #fef3c7; color: #92400e; }
.preset-btn.is-dissolve { border-color: #c4b5fd; background: #f5f3ff; color: #6d28d9; }
.preset-btn.is-dissolve:hover { background: #ede9fe; }
.char-cut-toggle { border: 0; background: transparent; color: #64748b; font-size: 10px; cursor: pointer; padding: 0 2px; }
.char-cut-toggle:hover { color: #2563eb; text-decoration: underline; }
.char-split-bar {
  margin-top: 4px; padding: 4px 5px; border-radius: 6px; background: #f8fafc;
  border: 1px dashed #94a3b8; display: flex; flex-wrap: wrap; align-items: center; gap: 1px;
}
.char-tok { font-size: 11px; color: #1e293b; }
.char-cut { border: 0; background: transparent; color: #cbd5e1; font-size: 11px; font-weight: 700; padding: 0 2px; cursor: pointer; line-height: 1.1; }
.char-cut:hover { color: #d97706; background: #fef3c7; border-radius: 3px; }
.block-idx { font-size: 10.5px; font-family: ui-monospace, monospace; color: #64748b; padding-top: 1px; flex-shrink: 0; }
</style>
