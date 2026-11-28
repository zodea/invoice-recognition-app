<script setup lang="ts">
import AppIcon from '../AppIcon.vue';
import { formatMoney } from '../../lib/format.ts';
import {
  formatLinesSummary,
  formatPayerMethod,
  isInflowPayment,
  recordDisplayProject,
  recordStatusCapsule,
} from '../../lib/bookkeeping.ts';

import type { PaymentRow } from '../../lib/payment-types.ts';
type Groups = ReturnType<typeof import('../../lib/bookkeeping.ts').groupRecordsByDate>;
withDefaults(defineProps<{groups?:Groups,activeId?:string,today?:string,hasAnyRecords?:boolean}>(),{groups:()=>[]});
const emit = defineEmits<{select:[record:PaymentRow],resetFilter:[]}>();
</script>

<template>
  <section class="daily-stream-pane" aria-label="按日流水">
    <div v-if="groups.length" class="stream-container">
      <div v-for="group in groups" :key="group.date" class="day-group">
        <header class="day-header">
          <div class="day-title-wrap">
            <span class="day-date ui-money">{{ group.date }}</span>
            <span v-if="group.date === today" class="day-today">今天</span>
          </div>
          <div class="day-totals ui-money">
            <span v-if="group.dayOut > 0">支出 ¥{{ formatMoney(group.dayOut) }}</span>
            <span v-if="group.dayIn > 0" class="inflow-text">流入 +¥{{ formatMoney(group.dayIn) }}</span>
          </div>
        </header>

        <div class="day-rows">
          <article
            v-for="item in group.items"
            :key="item.id"
            class="ledger-row"
            :class="{ 'is-selected': activeId === item.id }"
            tabindex="0"
            role="button"
            @click="emit('select', item)"
            @keydown.enter.prevent="emit('select', item)"
          >
            <!-- 左列：收款方 + 工地胶囊（第一行），完整宽度的材料明细说明（第二行，绝不被挤压成单字） -->
            <div class="row-main">
              <div class="row-top-line">
                <strong class="row-seller" :title="item.seller">{{ item.seller || '未填收款方' }}</strong>
                <span class="site-capsule" :title="recordDisplayProject(item)">{{ recordDisplayProject(item) }}</span>
                <span v-if="item.evidenceName || item.evidenceHash" class="attach-icon" title="已附支付凭证">
                  <AppIcon name="paperclip" :size="13" />
                </span>
              </div>
              <div class="row-purpose" :title="formatLinesSummary(item.lines, item.purpose)">
                {{ formatLinesSummary(item.lines, item.purpose) }}
              </div>
            </div>

            <!-- 中右列：柔和语义胶囊 + 付款人与方式（独立对齐，不挤压左侧材料说明） -->
            <div class="row-meta">
              <span
                v-if="recordStatusCapsule(item)"
                class="status-capsule"
                :class="'tone-' + recordStatusCapsule(item)?.tone"
              >
                <span class="status-dot" aria-hidden="true"></span>
                <span>{{ recordStatusCapsule(item)?.label }}</span>
              </span>
              <span class="payer-meta" :title="formatPayerMethod(item.payer, item.paymentMethod, item)">
                {{ formatPayerMethod(item.payer, item.paymentMethod, item) }}
              </span>
            </div>

            <!-- 右列：严格等宽右对齐金额 -->
            <div class="row-amount ui-money" :class="{ 'is-inflow': isInflowPayment(item) }">
              {{ isInflowPayment(item) ? '+' : '-' }}¥{{ formatMoney(item.total) }}
            </div>
          </article>
        </div>
      </div>
    </div>

    <div v-else class="stream-empty">
      <AppIcon name="book" :size="30" />
      <strong>{{ hasAnyRecords ? '当前筛选下没有匹配的流水' : '还没有记账记录' }}</strong>
      <span>{{ hasAnyRecords ? '可切换上方筛选胶囊或清空搜索词' : '在左侧填写明细或直接 Ctrl+V 粘贴付款截图即可记第一笔' }}</span>
      <button v-if="hasAnyRecords" type="button" class="reset-btn" @click="emit('resetFilter')">查看全部流水</button>
    </div>
  </section>
</template>

<style scoped>
.daily-stream-pane {
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow-y: auto;
  padding: 20px 28px;
  background: #ffffff;
}
.stream-container {
  max-width: 960px;
  display: flex;
  flex-direction: column;
  gap: 24px;
}
.day-group {
  display: flex;
  flex-direction: column;
}
.day-header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  padding: 6px 4px 10px;
  border-bottom: 1px solid #e2e8f0;
  background: #ffffff;
  position: sticky;
  top: -20px;
  z-index: 2;
}
.day-title-wrap {
  display: flex;
  align-items: baseline;
  gap: 8px;
  white-space: nowrap;
}
.day-date {
  font-size: 13px;
  font-weight: 650;
  color: #0f172a;
}
.day-today {
  font-size: 12px;
  color: #2563eb;
  font-weight: 500;
}
.day-totals {
  display: flex;
  align-items: center;
  gap: 14px;
  font-size: 12px;
  color: #64748b;
  white-space: nowrap;
}
.inflow-text {
  color: #047857;
}
.day-rows {
  display: flex;
  flex-direction: column;
}
.ledger-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto 116px;
  align-items: center;
  gap: 16px;
  padding: 13px 10px;
  margin: 0 -10px;
  border-bottom: 1px solid #f1f5f9;
  border-radius: 8px;
  cursor: pointer;
  transition: background-color 0.14s ease;
}
.ledger-row:hover {
  background: #f8fafc;
}
.ledger-row.is-selected {
  background: #eff6ff;
}
.row-main {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.row-top-line {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.row-seller {
  font-size: 14px;
  font-weight: 600;
  color: #1e293b;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.site-capsule {
  flex-shrink: 0;
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 2px 8px;
  border-radius: 999px;
  background: #f1f5f9;
  color: #475569;
  font-size: 11px;
  font-weight: 500;
}
.attach-icon {
  flex-shrink: 0;
  color: #94a3b8;
  display: inline-flex;
}
.row-purpose {
  font-size: 12px;
  color: #64748b;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.row-meta {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 4px;
  flex-shrink: 0;
}
.status-capsule {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding: 0 9px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 550;
  white-space: nowrap;
  border: 1px solid transparent;
}
.status-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
}
.tone-warn {
  background: #fffbeb;
  color: #b45309;
  border-color: #fde68a;
}
.tone-warn .status-dot { background: #f59e0b; }
.tone-ok {
  background: #ecfdf5;
  color: #047857;
  border-color: #a7f3d0;
}
.tone-ok .status-dot { background: #10b981; }
.tone-brand {
  background: #eff6ff;
  color: #1d4ed8;
  border-color: #bfdbfe;
}
.tone-brand .status-dot { background: #3b82f6; }
.tone-danger {
  background: #fff1f2;
  color: #be123c;
  border-color: #fecdd3;
}
.tone-danger .status-dot { background: #f43f5e; }
.tone-neutral {
  background: #f1f5f9;
  color: #475569;
  border-color: #e2e8f0;
}
.tone-neutral .status-dot { background: #94a3b8; }
.payer-meta {
  font-size: 11px;
  color: #94a3b8;
  white-space: nowrap;
  max-width: 160px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.row-amount {
  font-size: 15px;
  font-weight: 650;
  color: #0f172a;
  text-align: right;
  white-space: nowrap;
}
.row-amount.is-inflow {
  color: #047857;
}
.stream-empty {
  min-height: 280px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  color: #94a3b8;
  text-align: center;
}
.stream-empty strong {
  font-size: 14px;
  color: #334155;
}
.stream-empty span {
  font-size: 12px;
}
.reset-btn {
  margin-top: 6px;
  height: 30px;
  padding: 0 12px;
  border-radius: 999px;
  border: 1px solid #cbd5e1;
  background: #ffffff;
  color: #2563eb;
  font-size: 12px;
  font-weight: 500;
}
@media (max-width: 720px) {
  .daily-stream-pane { padding: 14px 16px; }
  .ledger-row {
    grid-template-columns: minmax(0, 1fr) auto;
    row-gap: 6px;
  }
  .row-meta {
    grid-column: 1 / -1;
    flex-direction: row;
    justify-content: space-between;
    align-items: center;
  }
}
</style>
