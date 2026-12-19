<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue';
import ConfirmAction from '../ConfirmAction.vue';
import UiFileDropzone from '../ui/UiFileDropzone.vue';
import AppIcon from '../AppIcon.vue';
import V4DateInput from '../v4/V4DateInput.vue';
import V4SiteCombobox from '../v4/V4SiteCombobox.vue';
import { useConfirmation } from '../../composables/useConfirmation.ts';
import { directory } from '../../lib/expense-directory.ts';
import { formatMoney } from '../../lib/format.ts';
import { flushLocalData } from '../../lib/local-data.ts';
import { recognizePaymentEvidenceFile } from '../../lib/payment-evidence-import.ts';
import type { PaymentRow } from '../../lib/payment-types.ts';
import {
  addReimbursementReceipt,
  deleteReimbursementReceipt,
  reimbursementReceiptStore,
  summarizeReimbursementReceipts,
  updateReimbursementReceipt,
  type ReimbursementReceipt,
} from '../../lib/reimbursement-receipts.ts';
import { reimbursementBatchStore } from '../../lib/reimbursement-batches.ts';
import { toast, toastError, toastInfo, toastWarn } from '../../lib/toast.ts';

const props = defineProps<{ personalPayments: PaymentRow[] }>();
const { confirmation, requestConfirmation, answerConfirmation } = useConfirmation();
const summary = computed(() => summarizeReimbursementReceipts(reimbursementReceiptStore.rows, props.personalPayments));

const receivedPct = computed(() => {
  const total = summary.value.totalPersonalExpense;
  if (total <= 0) return 0;
  return Math.min(100, Math.round((summary.value.totalReceived / total) * 100));
});

const reimbursedPendingPct = computed(() => {
  const total = summary.value.totalPersonalExpense;
  if (total <= 0) return 0;
  const gap = Math.max(0, summary.value.totalReimbursed - summary.value.totalReceived);
  return Math.min(100 - receivedPct.value, Math.round((gap / total) * 100));
});

const years = computed(() => {
  const set = new Set<string>([String(new Date().getFullYear())]);
  for (const row of reimbursementReceiptStore.rows) {
    if (row.date?.length >= 4) set.add(row.date.slice(0, 4));
  }
  return [...set].sort((a, b) => b.localeCompare(a));
});

const selectedYear = shallowRef('');
const page = shallowRef(1);
const pageSize = 20;

function compareDesc(a: string, b: string) {
  return a === b ? 0 : b > a ? 1 : -1;
}

const filteredRows = computed(() => {
  const list = [...reimbursementReceiptStore.rows].sort(
    (a, b) => compareDesc(a.date, b.date) || compareDesc(a.createdAt, b.createdAt)
  );
  return selectedYear.value ? list.filter(r => r.date.startsWith(selectedYear.value)) : list;
});

const totalPages = computed(() => Math.max(1, Math.ceil(filteredRows.value.length / pageSize)));
const pagedRows = computed(() => filteredRows.value.slice((page.value - 1) * pageSize, page.value * pageSize));
const filteredReceivedTotal = computed(() =>
  filteredRows.value.reduce((sum, r) => sum + Math.round((Number(r.amount) || 0) * 100), 0) / 100
);

const activeBatches = computed(() => reimbursementBatchStore.rows.filter(b => b.status === 'active'));
const batchNameMap = computed(() => new Map(reimbursementBatchStore.rows.map(b => [b.id, b.name])));

function emptyForm() {
  const now = new Date();
  const date = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-');
  return {
    date,
    amount: '',
    payer: directory.buyers[0] || '',
    receiver: directory.people[0] || '',
    project: '',
    method: '银行转账',
    note: '',
    batchIds: [] as string[],
  };
}

const form = ref(emptyForm());
const editing = shallowRef('');
const saving = shallowRef(false);
const recognizing = shallowRef(false);

function reset() {
  editing.value = '';
  form.value = emptyForm();
}

function edit(row: ReimbursementReceipt) {
  editing.value = row.id;
  form.value = {
    date: row.date,
    amount: String(row.amount),
    payer: row.payer,
    receiver: row.receiver,
    project: row.project,
    method: row.method,
    note: row.note,
    batchIds: [...(row.batchIds || [])],
  };
}

function toggleBatch(batchId: string) {
  const idx = form.value.batchIds.indexOf(batchId);
  if (idx >= 0) form.value.batchIds.splice(idx, 1);
  else form.value.batchIds.push(batchId);
}

async function recognizeReceipt(files: File[]) {
  const file = files[0];
  if (!file || recognizing.value) return;
  recognizing.value = true;
  try {
    const candidate = await recognizePaymentEvidenceFile(file);
    const f = candidate.fields || {};
    if (f.date) form.value.date = f.date;
    if (f.total !== '' && f.total != null && Number.isFinite(Number(f.total))) {
      form.value.amount = Number(f.total).toFixed(2);
    }
    if (f.seller || f.counterparty) {
      form.value.payer = f.seller || f.counterparty || form.value.payer;
    }
    toastInfo('已识别回单信息，请核对后保存');
  } catch (err) {
    toastWarn('回单识别未完成：' + (err instanceof Error ? err.message : String(err)));
  } finally {
    recognizing.value = false;
  }
}

async function save() {
  if (saving.value) return;
  saving.value = true;
  try {
    const data = {
      ...form.value,
      amount: Number(form.value.amount),
      payer: form.value.payer.trim(),
      receiver: form.value.receiver.trim(),
      batchIds: form.value.batchIds.length ? [...form.value.batchIds] : undefined,
    };
    if (editing.value) updateReimbursementReceipt(editing.value, data);
    else addReimbursementReceipt(data);
    reset();
    await flushLocalData();
    toast('已保存收款记录');
  } catch (err) {
    toastError(err instanceof Error ? err.message : String(err));
  } finally {
    saving.value = false;
  }
}

async function remove(row: ReimbursementReceipt) {
  if (!await requestConfirmation('删除收款记录', `${row.date} ${row.receiver} 实收 ¥${formatMoney(row.amount)}`, '确认删除')) return;
  try {
    deleteReimbursementReceipt(row.id);
    if (editing.value === row.id) reset();
    await flushLocalData();
    toast('已删除收款记录');
  } catch (err) {
    toastError(err instanceof Error ? err.message : String(err));
  }
}
</script>

<template>
  <div class="col" style="gap:var(--gap);flex:1;min-height:0">
    <ConfirmAction :request="confirmation" @answer="answerConfirmation" />

    <!-- 顶部 5 列总览 + 双色回款进度条 -->
    <section class="card" style="flex:none">
      <div class="cb receipt-metrics-grid">
        <div>
          <div class="fs12 soft">累计个人垫资</div>
          <div class="mono b" style="font-size:22px;margin-top:4px">¥{{ formatMoney(summary.totalPersonalExpense) }}</div>
        </div>
        <div>
          <div class="fs12 soft">已标记报销</div>
          <div class="mono b" style="font-size:22px;margin-top:4px">¥{{ formatMoney(summary.totalReimbursed) }}</div>
        </div>
        <div>
          <div class="fs12 soft">已登记收款</div>
          <div class="mono b" style="font-size:22px;margin-top:4px;color:var(--ok)">¥{{ formatMoney(summary.totalReceived) }}</div>
        </div>
        <div>
          <div class="fs12 soft">未回款差额</div>
          <div class="mono b" style="font-size:22px;margin-top:4px;color:var(--wn)">¥{{ formatMoney(summary.unreceivedBalance) }}</div>
        </div>
        <div>
          <div class="row fs12 soft" style="margin-bottom:8px">
            <span>回款进度</span>
            <span class="sp1"></span>
            <b class="mono" style="color:var(--tx)">{{ receivedPct }}%</b>
          </div>
          <div class="progbig">
            <i :style="{ width: receivedPct + '%', background: '#10b981' }"></i>
            <i :style="{ width: reimbursedPendingPct + '%', background: '#fcd34d' }"></i>
          </div>
          <div class="row fs11 muted" style="margin-top:6px;gap:14px">
            <span style="color:#10b981">■ 已收款</span>
            <span style="color:#ca8a04">■ 已报销未到账</span>
          </div>
        </div>
      </div>
    </section>

    <!-- 下方双栏：左登记表单 + 右收款记录 -->
    <div class="rcv">
      <section class="card">
        <UiFileDropzone
          v-slot="{ pickFiles }"
          class="flex min-h-0 flex-1 flex-col"
          accept="image/*,.pdf"
          :disabled="recognizing || saving"
          @files="recognizeReceipt"
          @invalid="toastWarn"
        >
          <div class="ch">
            <h3>{{ editing ? '编辑收款记录' : '登记一笔收款' }}</h3>
            <span class="sp1"></span>
            <button type="button" class="v4-btn s l" :disabled="recognizing" @click="pickFiles">
              <AppIcon name="image" :size="15" />{{ recognizing ? '识别中…' : '贴回单识别' }}
            </button>
          </div>
          <form class="cb col" style="gap:16px;overflow:auto;flex:1" @submit.prevent="save">
            <div class="slot" style="min-height:96px;cursor:pointer" @click="pickFiles">
              <AppIcon name="upload" :size="22" />
              <div style="margin-top:6px">
                拖入银行回单 / 转账截图（选填）<br />
                <span class="fs11">识别日期、金额、打款方</span>
              </div>
            </div>
            <div class="fg">
              <label class="f">收款日期<V4DateInput v-model="form.date" label="收款日期" /></label>
              <label class="f">实收金额<input v-model="form.amount" type="number" step=".01" min=".01" required class="in mono" style="font-weight:700" placeholder="0.00" /></label>
              <label class="f w">
                打款公司 / 人
                <div class="ifx">
                  <input v-model.trim="form.payer" list="receipt-payers-v4" required class="in" placeholder="输入或选择打款方" />
                  <span class="sfx" aria-hidden="true"><AppIcon name="search" :size="15" /></span>
                  <datalist id="receipt-payers-v4"><option v-for="b in directory.buyers" :key="b" :value="b" /></datalist>
                </div>
              </label>
              <label class="f">
                收款人
                <div class="ifx">
                  <input v-model.trim="form.receiver" list="receipt-receivers-v4" required class="in" placeholder="如：赵东" />
                  <span class="sfx" aria-hidden="true"><AppIcon name="down" :size="15" /></span>
                  <datalist id="receipt-receivers-v4"><option v-for="p in directory.people" :key="p" :value="p" /></datalist>
                </div>
              </label>
              <label class="f">
                方式
                <select v-model="form.method" class="sel">
                  <option v-for="m in (directory.paymentMethods.length ? directory.paymentMethods : ['银行转账', '微信', '支付宝', '现金'])" :key="m" :value="m">{{ m }}</option>
                </select>
              </label>
              <label class="f w">
                工地（选填）
                <V4SiteCombobox v-model="form.project" placeholder="搜索工地档案" :allow-create="false" />
              </label>
              <label v-if="activeBatches.length" class="f w">
                对冲的报销批次（选填）
                <div class="row" style="flex-wrap:wrap;gap:6px">
                  <button
                    v-for="b in activeBatches"
                    :key="b.id"
                    type="button"
                    class="cap"
                    :class="form.batchIds.includes(b.id) ? 'site' : 'ghost'"
                    style="cursor:pointer"
                    @click="toggleBatch(b.id)"
                  >
                    <AppIcon v-if="form.batchIds.includes(b.id)" name="check" :size="12" />
                    {{ b.name }} · ¥{{ formatMoney(b.totalAmount) }}
                  </button>
                </div>
              </label>
              <label class="f w">备注<input v-model.trim="form.note" class="in" placeholder="例如：11 月报销款第一笔" /></label>
            </div>
          </form>
          <div class="dock">
            <button type="button" class="v4-btn g" @click="reset">{{ editing ? '取消编辑' : '重置' }}</button>
            <span class="sp1"></span>
            <button type="button" class="v4-btn p" style="width:150px" :disabled="saving" @click="save">
              {{ editing ? '保存修改' : '登记收款' }}
            </button>
          </div>
        </UiFileDropzone>
      </section>

      <section class="card">
        <div class="ch">
          <h3>收款记录</h3>
          <small>{{ filteredRows.length }} 笔</small>
          <span class="sp1"></span>
          <select v-model="selectedYear" class="sel" style="width:130px;height:32px" aria-label="按年份筛选收款" @change="page = 1">
            <option value="">全部年份</option>
            <option v-for="y in years" :key="y" :value="y">{{ y }} 年</option>
          </select>
        </div>
        <div style="flex:1;overflow:auto">
          <table class="v4-table">
            <thead>
              <tr>
                <th>收款日期</th>
                <th>打款方</th>
                <th>收款人</th>
                <th>工地 / 对冲批次</th>
                <th class="n">金额</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in pagedRows" :key="row.id">
                <td>{{ row.date }}<span class="s2">{{ row.method || '—' }}</span></td>
                <td><b>{{ row.payer }}</b><span class="s2">{{ row.note || '—' }}</span></td>
                <td><span class="cap payer"><AppIcon name="user" :size="12" />{{ row.receiver }}</span></td>
                <td>
                  <div class="row" style="gap:4px;flex-wrap:wrap">
                    <span v-for="bid in (row.batchIds || [])" :key="bid" class="cap site">
                      <AppIcon name="check" :size="12" />{{ batchNameMap.get(bid) || '报销批次' }}
                    </span>
                    <span v-if="row.project" class="cap site"><AppIcon name="map" :size="12" />{{ row.project }}</span>
                    <span v-if="!row.project && !(row.batchIds?.length)" class="muted">—</span>
                  </div>
                </td>
                <td class="n" style="color:var(--ok)">+¥{{ formatMoney(row.amount) }}</td>
                <td>
                  <div class="row" style="gap:4px;justify-content:flex-end">
                    <button type="button" class="v4-btn s g" @click="edit(row)">编辑</button>
                    <button type="button" class="v4-btn s g d" @click="remove(row)">删除</button>
                  </div>
                </td>
              </tr>
              <tr v-if="!pagedRows.length">
                <td colspan="6" class="empty">暂无收款记录</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div class="pager2">
          <span class="tot">
            <span>{{ selectedYear ? `${selectedYear} 年` : '累计' }}收款<b>¥{{ formatMoney(filteredReceivedTotal) }}</b></span>
            <span class="w">未回款<b>¥{{ formatMoney(summary.unreceivedBalance) }}</b></span>
          </span>
          <span class="pgn">
            <button type="button" class="v4-btn s" :disabled="page <= 1" @click="page--">上一页</button>
            <span class="mono">{{ page }} / {{ totalPages }}</span>
            <button type="button" class="v4-btn s" :disabled="page >= totalPages" @click="page++">下一页</button>
          </span>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.receipt-metrics-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr)) 1.4fr;
  gap: 24px;
  align-items: center;
}
.progbig {
  height: 12px;
  border-radius: 99px;
  background: #eef1f5;
  overflow: hidden;
  display: flex;
}
.progbig i { display: block; height: 100%; }
.rcv {
  display: grid;
  grid-template-columns: 380px minmax(0, 1fr);
  gap: var(--gap);
  flex: 1;
  min-height: 0;
}
.slot {
  border: 1.5px dashed #cbd5e1;
  border-radius: 12px;
  background: #fafbfc;
  display: grid;
  place-items: center;
  text-align: center;
  color: var(--tx3);
  font-size: 12px;
  padding: 14px;
}
@media (max-width: 1100px) {
  .receipt-metrics-grid { grid-template-columns: repeat(2, 1fr); }
  .rcv { grid-template-columns: 1fr; }
}
</style>
