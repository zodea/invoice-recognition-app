<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue';
import AppIcon from '../AppIcon.vue';
import PaymentLedgerEmpty from '../bookkeeping/PaymentLedgerEmpty.vue';
import ExpenseAssignmentImport from '../ExpenseAssignmentImport.vue';
import { useDebouncedFilter } from '../../composables/useDebouncedFilter.ts';
import {
  effectivePaymentMethod,
  filterBookkeepingRecords,
  paginateRecords,
  recordDisplayProject,
} from '../../lib/bookkeeping.ts';
import { resolveArchiveName } from '../../lib/expense-directory.ts';
import { formatMoney } from '../../lib/format.ts';
import type { paymentReconciliationStats } from '../../lib/payment-invoice-links.ts';
import type { PaymentRow } from '../../lib/payment-types.ts';

export interface ProjectPaymentViewRow {
  record: PaymentRow;
  stats: ReturnType<typeof paymentReconciliationStats>;
  status: string;
  voucher: string;
}

const props = defineProps<{
  projectPayments: PaymentRow[];
  allProjectPaymentRows: ProjectPaymentViewRow[];
  pendingVerifyCount: number;
  pendingVoucherCount: number;
}>();

const allBooks = defineModel<boolean>('allBooks', { required: true });

const emit = defineEmits<{
  'open-record': [record: PaymentRow];
  'open-supplier-detail': [seller: string];
}>();

const statusFilter = shallowRef('全部');
const projectFilter = shallowRef('');
const selectedMonth = shallowRef('');
const searchQuery = shallowRef('');
const { applied: appliedSearch } = useDebouncedFilter(searchQuery);
const page = shallowRef(1);
const pageSize = shallowRef(20);

const projectOptions = computed(() =>
  [...new Set(props.projectPayments.map(row => resolveArchiveName('projects', recordDisplayProject(row))))].sort()
);

const paymentRows = computed(() => {
  const filteredBase = filterBookkeepingRecords(props.projectPayments, {
    month: selectedMonth.value,
    projectFilter: projectFilter.value,
    query: appliedSearch.value,
    resolveProject: name => resolveArchiveName('projects', name),
  });
  const idSet = new Set(filteredBase.map(r => r.id));
  return props.allProjectPaymentRows
    .filter(r => idSet.has(r.record.id))
    .filter(row => statusFilter.value === '全部' || row.status === statusFilter.value || row.voucher === statusFilter.value)
    .sort((a, b) => (b.record.date || '').localeCompare(a.record.date || ''));
});

const paged = computed(() => paginateRecords(paymentRows.value, page.value, pageSize.value));

const payTotals = computed(() => {
  let total = 0;
  let allocated = 0;
  let remaining = 0;
  for (const r of paymentRows.value) {
    total += Math.round((Number(r.record.total) || 0) * 100);
    allocated += Math.round((Number(r.stats.allocatedTotal) || 0) * 100);
    remaining += Math.round((Number(r.stats.remainingPayment) || 0) * 100);
  }
  return { total: total / 100, allocated: allocated / 100, remaining: remaining / 100 };
});

watch([statusFilter, projectFilter, selectedMonth, appliedSearch, allBooks, pageSize], () => {
  page.value = 1;
});
</script>

<template>
  <section class="card">
    <div class="sortbar" style="flex-wrap:wrap">
      <div class="segline" style="width:420px">
        <button type="button" :class="{ on: statusFilter === '全部' }" @click="statusFilter = '全部'">全部</button>
        <button type="button" :class="{ on: statusFilter === '待核销' }" @click="statusFilter = '待核销'">待核销 {{ pendingVerifyCount }}</button>
        <button type="button" :class="{ on: statusFilter === '部分支付' }" @click="statusFilter = '部分支付'">部分支付</button>
        <button type="button" :class="{ on: statusFilter === '已支付' }" @click="statusFilter = '已支付'">已支付</button>
        <button type="button" :class="{ on: statusFilter === '待补凭证' }" @click="statusFilter = '待补凭证'">待补凭证 {{ pendingVoucherCount }}</button>
      </div>
      <select v-model="projectFilter" class="sel" style="width:140px;height:34px" aria-label="筛选付款工地">
        <option value="">全部工地</option>
        <option v-for="name in projectOptions" :key="name" :value="name">{{ name }}</option>
      </select>
      <input v-model="selectedMonth" type="month" class="in mono" style="width:140px;height:34px" aria-label="筛选月份" />
      <input v-model="searchQuery" type="search" class="in sr" style="width:180px;height:34px" placeholder="搜索付款记录" aria-label="搜索付款记录" />
      <span class="sp1"></span>
      <ExpenseAssignmentImport label="批量导入归属" compact />
      <label class="row fs12 soft" style="cursor:pointer"><input v-model="allBooks" type="checkbox" />查看全部账本</label>
    </div>
    <div style="overflow:auto">
      <table v-if="paged.total" class="v4-table">
        <thead>
          <tr>
            <th>付款日期</th>
            <th>付款人 / 方式</th>
            <th>分供方</th>
            <th>工地</th>
            <th class="n">实付</th>
            <th class="n">已核销</th>
            <th class="n">待核销</th>
            <th>凭证</th>
            <th>核销状态</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="{ record, stats, voucher, status } in paged.items" :key="record.id" style="cursor:pointer" @click="emit('open-record', record)">
            <td>{{ record.date || record.dateRange || '—' }}</td>
            <td>
              <span class="cap payer"><AppIcon name="user" :size="12" />{{ record.payer || '未填' }}</span>
              <span class="s2">{{ effectivePaymentMethod(record) || '—' }}</span>
            </td>
            <td @click.stop>
              <button type="button" class="lk" @click="emit('open-supplier-detail', record.seller || '')">
                {{ record.seller || '—' }}<AppIcon name="right" :size="13" />
              </button>
            </td>
            <td><span class="cap site"><AppIcon name="map" :size="12" />{{ recordDisplayProject(record) }}</span></td>
            <td class="n">¥{{ formatMoney(record.total) }}</td>
            <td class="n soft">¥{{ formatMoney(stats.allocatedTotal) }}</td>
            <td class="n" :style="stats.remainingPayment > 0 ? 'color:var(--wn)' : ''">¥{{ formatMoney(stats.remainingPayment) }}</td>
            <td>
              <span v-if="voucher === '已有凭证'" class="pill o" style="height:22px">回单 / 截图</span>
              <span v-else-if="voucher === '现金免凭'" class="pill n" style="height:22px">现金免凭</span>
              <span v-else class="cap ghost">待补传</span>
            </td>
            <td>
              <span class="pill" :class="status === '已支付' ? 'o' : status === '部分支付' ? 'w' : 'n'"><i></i>{{ status }}</span>
            </td>
          </tr>
        </tbody>
      </table>
      <PaymentLedgerEmpty v-else title="当前没有匹配的付款记录" description="可调整筛选条件，或点右上角「登记付款」/「导入清单与配图核对」录入。" />
    </div>
    <div class="pager2">
      <span class="tot">
        <span>实付合计<b>¥{{ formatMoney(payTotals.total) }}</b></span>
        <span>已核销<b>¥{{ formatMoney(payTotals.allocated) }}</b></span>
        <span class="w">待核销<b>¥{{ formatMoney(payTotals.remaining) }}</b></span>
        <span class="muted">共 {{ paged.total }} 笔</span>
      </span>
      <span class="pgn">
        每页
        <select v-model.number="pageSize" class="sel" style="width:74px;height:30px" aria-label="每页付款数">
          <option v-for="size in [20, 50, 100]" :key="size" :value="size">{{ size }}</option>
        </select>
        <button type="button" class="v4-btn s" :disabled="paged.page <= 1" @click="page = paged.page - 1">上一页</button>
        <span class="mono">{{ paged.page }} / {{ paged.totalPages }}</span>
        <button type="button" class="v4-btn s" :disabled="paged.page >= paged.totalPages" @click="page = paged.page + 1">下一页</button>
      </span>
    </div>
  </section>
</template>

<style scoped>
.sortbar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 14px 20px;
  border-bottom: 1px solid var(--bd2);
}
.lk {
  color: var(--a-d);
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 0;
  background: transparent;
  padding: 0;
  cursor: pointer;
  font: inherit;
}
.lk:hover { text-decoration: underline; }
</style>
