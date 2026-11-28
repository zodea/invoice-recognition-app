<script setup lang="ts">
import { computed } from 'vue';
import { formatMoney } from '../../lib/format.ts';

type Summary = ReturnType<typeof import('../../lib/bookkeeping.ts').computeBookkeepingSummary>;
const props = withDefaults(defineProps<{summary:Summary,filter?:string,monthLabel?:string}>(),{filter:'all',monthLabel:'本月'});
const emit = defineEmits<{'update:filter':[filter:string]}>();

const filterTabs = computed(() => [
  { id: 'all', label: '全部', count: null, tone: 'neutral' },
  { id: 'pending_invoice', label: '待收票', count: props.summary.pendingInvoiceCount || 0, tone: 'warn' },
  { id: 'missing_evidence', label: '待补图', count: props.summary.missingEvidenceCount || 0, tone: 'danger' },
  { id: 'personal', label: '个人', count: null, tone: 'neutral' },
  { id: 'inflow', label: '流入', count: null, tone: 'ok' },
]);

function selectFilter(id:string) {
  emit('update:filter', props.filter === id && id !== 'all' ? 'all' : id);
}
</script>

<template>
  <section class="summary-strip" aria-label="账务统计与快速筛选">
    <div class="summary-metrics">
      <div class="metric-item">
        <span class="metric-label">{{ monthLabel }}工地支出</span>
        <strong class="metric-value ui-money">¥{{ formatMoney(summary.siteOut) }}</strong>
      </div>
      <div class="metric-item metric-clickable" role="button" tabindex="0" @click="selectFilter('personal')" @keydown.enter.prevent="selectFilter('personal')">
        <span class="metric-label">个人日常归集</span>
        <strong class="metric-value ui-money">¥{{ formatMoney(summary.personalOut) }}</strong>
      </div>
      <div class="metric-item metric-clickable" role="button" tabindex="0" @click="selectFilter('inflow')" @keydown.enter.prevent="selectFilter('inflow')">
        <span class="metric-label">备用金与回款</span>
        <strong class="metric-value metric-inflow ui-money">+¥{{ formatMoney(summary.inflowTotal) }}</strong>
      </div>
      <div class="metric-item" title="未报销支出合计减去备用金、报销回款与商家退款后的待报销净额">
        <span class="metric-label">垫资待报销净额</span>
        <strong class="metric-value ui-money" :class="summary.netAdvance < 0 ? 'metric-inflow' : 'metric-brand'">
          {{ summary.netAdvance >= 0 ? '¥' + formatMoney(summary.netAdvance) : '结余 ¥' + formatMoney(Math.abs(summary.netAdvance)) }}
        </strong>
      </div>
    </div>

    <div class="summary-capsules" role="group" aria-label="按状态筛选流水">
      <button
        v-for="tab in filterTabs"
        :key="tab.id"
        type="button"
        class="filter-capsule"
        :class="[
          filter === tab.id ? 'is-active' : '',
          tab.tone === 'warn' ? 'tone-warn' : '',
          tab.tone === 'danger' ? 'tone-danger' : '',
          tab.tone === 'ok' ? 'tone-ok' : '',
        ]"
        :aria-pressed="filter === tab.id"
        @click="selectFilter(tab.id)"
      >
        <span v-if="tab.count !== null" class="capsule-dot" aria-hidden="true"></span>
        <span>{{ tab.label }}</span>
        <span v-if="tab.count !== null" class="ui-money capsule-count">{{ tab.count }}</span>
      </button>
    </div>
  </section>
</template>

<style scoped>
.summary-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 12px 24px;
  border-bottom: 1px solid #e2e8f0;
  background: #fafbfd;
  flex-wrap: wrap;
}
.summary-metrics {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  row-gap: 8px;
}
.metric-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding-right: 28px;
  margin-right: 28px;
  border-right: 1px solid #e2e8f0;
}
.metric-item:last-child {
  padding-right: 0;
  margin-right: 0;
  border-right: 0;
}
.metric-clickable {
  cursor: pointer;
}
.metric-clickable:hover .metric-label {
  color: #2563eb;
}
.metric-label {
  font-size: 12px;
  color: #64748b;
  white-space: nowrap;
  transition: color 0.15s ease;
}
.metric-value {
  font-size: 18px;
  line-height: 1.25;
  font-weight: 650;
  color: #0f172a;
  letter-spacing: -0.01em;
}
.metric-inflow {
  color: #047857;
}
.metric-brand {
  color: #1e293b;
}
.summary-capsules {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px;
  border-radius: 999px;
  background: #f1f5f9;
  border: 1px solid #e2e8f0;
  flex-wrap: wrap;
}
.filter-capsule {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 11px;
  border-radius: 999px;
  border: 1px solid transparent;
  background: transparent;
  color: #475569;
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  transition: background-color 0.15s ease, color 0.15s ease, border-color 0.15s ease;
}
.filter-capsule:hover {
  color: #0f172a;
  background: rgba(255, 255, 255, 0.7);
}
.filter-capsule.is-active {
  background: #ffffff;
  color: #0f172a;
  border-color: #cbd5e1;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.06);
  font-weight: 600;
}
.capsule-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: #94a3b8;
}
.tone-warn .capsule-dot { background: #f59e0b; }
.tone-danger .capsule-dot { background: #f43f5e; }
.tone-ok .capsule-dot { background: #10b981; }
.filter-capsule.tone-warn.is-active {
  background: #fffbeb;
  color: #b45309;
  border-color: #fde68a;
}
.filter-capsule.tone-danger.is-active {
  background: #fff1f2;
  color: #be123c;
  border-color: #fecdd3;
}
.filter-capsule.tone-ok.is-active {
  background: #ecfdf5;
  color: #047857;
  border-color: #a7f3d0;
}
.capsule-count {
  font-weight: 600;
}
@media (max-width: 1100px) {
  .summary-strip { padding: 10px 16px; }
  .metric-item { padding-right: 18px; margin-right: 18px; }
}
</style>
