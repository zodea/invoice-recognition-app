<script setup lang="ts">
import { computed, ref } from 'vue';
import { UiModal } from '../ui/modal';
import AppIcon from '../AppIcon.vue';
import V4DateInput from '../v4/V4DateInput.vue';
import { directory, resolveArchiveName } from '../../lib/expense-directory.ts';
import { formatMoney } from '../../lib/format.ts';
import { checkReimbursementEligibility } from '../../lib/bookkeeping.ts';
import { createReimbursementBatch, type ReimbursementBatchGroup } from '../../lib/reimbursement-batches.ts';
import { flushLocalData } from '../../lib/local-data.ts';
import { toast, toastError } from '../../lib/toast.ts';
import type { PaymentRow } from '../../lib/payment-types.ts';

const props = defineProps<{
  open: boolean;
  selectedRecords: PaymentRow[];
  ineligibleRecords: { record: PaymentRow; reason: string }[];
  keyFor: (row: PaymentRow) => string;
}>();

const emit = defineEmits<{
  'update:open': [value: boolean];
  created: [payload: { batchId: string; markReimbursed: boolean; exportPackage: boolean; splitByReadiness: boolean; date: string; name: string }];
  fixIneligible: [];
}>();

const today = new Date().toISOString().slice(0, 10);
const batchName = ref(`${today.slice(0, 4)} 年 ${Number(today.slice(5, 7))} 月工程报销 · 第 1 批`);
const batchDate = ref(today);
const reimburser = ref(directory.people[0] || props.selectedRecords[0]?.payer || '');
const templateId = ref('default');
const attachmentPattern = ref('YYYY-MM-DD-收款方-金额元');
const markReimbursed = ref(true);
const exportPackage = ref(true);
const splitByReadiness = ref(false);
const busy = ref(false);

const eligibleRecords = computed(() =>
  props.selectedRecords.filter(r => checkReimbursementEligibility(r).ok)
);

const totalAmount = computed(() =>
  eligibleRecords.value.reduce((sum, r) => sum + Math.round((Number(r.total) || 0) * 100), 0) / 100
);

const buyerGroups = computed<ReimbursementBatchGroup[]>(() => {
  const map = new Map<string, { rows: PaymentRow[]; cents: number }>();
  for (const row of eligibleRecords.value) {
    const buyer = row.buyer ? resolveArchiveName('buyers', row.buyer) : (row.project === '个人' ? `医疗 / 个人（${row.payer || '个人'}）` : '未归属公司');
    const cur = map.get(buyer) || { rows: [], cents: 0 };
    cur.rows.push(row);
    cur.cents += Math.round((Number(row.total) || 0) * 100);
    map.set(buyer, cur);
  }
  return [...map.entries()].map(([buyer, { rows, cents }]) => {
    const meta = directory.buyerMeta?.[buyer];
    const sheetName = meta?.sheetName || meta?.shortName || buyer.slice(0, 4);
    const vCounts = new Map<string, number>();
    for (const r of rows) {
      const label = r.voucherSubType || (r.voucherType === 'invoice' ? '发票' : '转账截图');
      vCounts.set(label, (vCounts.get(label) || 0) + 1);
    }
    return {
      buyer,
      sheetName,
      count: rows.length,
      total: cents / 100,
      voucherSummary: [...vCounts.entries()].map(([k, n]) => `${k} ${n}`),
    };
  });
});

async function submit(withExport: boolean) {
  if (busy.value || !eligibleRecords.value.length) return;
  busy.value = true;
  try {
    const batch = createReimbursementBatch({
      name: batchName.value,
      date: batchDate.value,
      reimburser: reimburser.value,
      templateId: templateId.value,
      attachmentPattern: attachmentPattern.value,
      recordKeys: eligibleRecords.value.map(props.keyFor),
      totalAmount: totalAmount.value,
      buyerGroups: buyerGroups.value,
      splitByReadiness: splitByReadiness.value,
    });
    await flushLocalData();
    toast(`已生成报销批次「${batch.name}」`);
    emit('created', {
      batchId: batch.id,
      markReimbursed: markReimbursed.value,
      exportPackage: withExport && exportPackage.value,
      splitByReadiness: splitByReadiness.value,
      date: batchDate.value,
      name: batch.name,
    });
    emit('update:open', false);
  } catch (err) {
    toastError(err instanceof Error ? err.message : String(err));
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <UiModal.Root :model-value="open" @update:model-value="emit('update:open', $event)">
    <UiModal.Content class="v4-scope v4-batch-modal">
      <div class="mh">
        <span class="hic"><AppIcon name="archive" :size="20" /></span>
        <div>
          <UiModal.Title class="batch-title">生成报销批次</UiModal.Title>
          <div class="fs12 muted" style="margin-top:2px">
            已选 {{ eligibleRecords.length }} 笔 · 合计 ¥{{ formatMoney(totalAmount) }} · 按购买方拆成报销表，导出报销包后可登记回款
          </div>
        </div>
        <span class="sp1"></span>
        <UiModal.Close class="v4-btn g ico"><AppIcon name="close" :size="18" /></UiModal.Close>
      </div>

      <div class="mb">
        <section class="mside" style="border-right:1px solid var(--bd2)">
          <div class="mscroll">
            <div class="sec">
              <h4><span class="bar"></span>批次内容<span class="pill n">按购买方拆表</span></h4>
              <div v-for="g in buyerGroups" :key="g.buyer" class="paycard">
                <div class="r1">
                  <span class="avt" style="width:36px;height:36px;font-size:13px">{{ g.sheetName.slice(0, 1) }}</span>
                  <div>
                    <b>{{ g.buyer }}</b>
                    <div class="fs12 muted">工作表「{{ g.sheetName }}」· {{ g.count }} 笔</div>
                  </div>
                  <span class="sp1"></span>
                  <b class="mono" style="font-size:15px">¥{{ formatMoney(g.total) }}</b>
                </div>
                <div class="row" style="gap:6px;flex-wrap:wrap">
                  <span v-for="vs in g.voucherSummary" :key="vs" class="pill n">{{ vs }}</span>
                </div>
              </div>
              <div v-if="!buyerGroups.length" class="empty">当前勾选记录中没有满足报销条件的项目</div>
            </div>

            <div v-if="ineligibleRecords.length" class="note warn mt-3">
              <AppIcon name="alert" :size="16" />
              <span>
                另有 {{ ineligibleRecords.length }} 笔不满足报销条件，未放入本批。
                <button type="button" class="link-inline" @click="emit('update:open', false); emit('fixIneligible')">去补齐</button>
              </span>
            </div>
          </div>
        </section>

        <section class="mside">
          <div class="mscroll">
            <div class="sec">
              <h4><span class="bar"></span>批次信息</h4>
              <div class="fg">
                <label class="f w">批次名称<input v-model="batchName" class="in" /></label>
                <label class="f">报销日期<V4DateInput v-model="batchDate" label="报销日期" /></label>
                <label class="f">
                  报销人
                  <input v-model="reimburser" list="batch-reimbursers" class="in" />
                  <datalist id="batch-reimbursers"><option v-for="p in directory.people" :key="p" :value="p" /></datalist>
                </label>
                <label class="f w">
                  报销模板
                  <select v-model="templateId" class="sel">
                    <option value="default">报销规范 2026（按购买方分表）</option>
                  </select>
                </label>
                <label class="f w">附件命名<input v-model="attachmentPattern" class="in mono" /></label>
              </div>
            </div>

            <div class="sec">
              <h4><span class="bar"></span>生成后</h4>
              <div class="col fs12 soft" style="gap:10px">
                <label class="row"><input v-model="markReimbursed" type="checkbox" />本批记录标记为「已报销」，报销日期 {{ batchDate }}</label>
                <label class="row"><input v-model="exportPackage" type="checkbox" />导出报销包（Excel 分表 + 发票 / 付款凭证附件目录）</label>
                <label class="row"><input v-model="splitByReadiness" type="checkbox" />拆分「可直接上传 / 需要调整」两份</label>
              </div>
            </div>

            <div class="note blue mt-3">
              <AppIcon name="link" :size="16" />
              <span>收到公司打款后，在「收款登记」里选择这个批次对冲，回款进度会自动更新。</span>
            </div>
          </div>
        </section>
      </div>

      <div class="dock" style="padding:16px 24px">
        <span class="fs12 muted">批次可在「报销批次」里撤销或补充</span>
        <span class="sp1"></span>
        <button type="button" class="v4-btn" :disabled="busy || !eligibleRecords.length" @click="submit(false)">仅保存批次</button>
        <button type="button" class="v4-btn p" :disabled="busy || !eligibleRecords.length" @click="submit(true)">
          <AppIcon name="download" :size="16" />生成并导出报销包
        </button>
      </div>
    </UiModal.Content>
  </UiModal.Root>
</template>

<style scoped>
.v4-batch-modal {
  position: fixed;
  inset: 40px 100px;
  z-index: 61;
  background: #fff;
  border-radius: 18px;
  box-shadow: 0 30px 80px -20px #0f172a80;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  outline: none;
}
.mh {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 16px 24px;
  border-bottom: 1px solid var(--bd2);
}
.mh .hic {
  width: 40px;
  height: 40px;
  border-radius: 11px;
  display: grid;
  place-items: center;
  background: var(--a-s);
  color: var(--a);
  border: 1px solid var(--a-l);
}
.batch-title { font-size: 17px; font-weight: 650; margin: 0; }
.mb { flex: 1; min-height: 0; display: grid; grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr); }
.mside { display: flex; flex-direction: column; min-height: 0; }
.mscroll { flex: 1; overflow: auto; padding: 20px 24px; }
.link-inline { border: 0; background: transparent; padding: 0; color: var(--a); cursor: pointer; font-weight: 600; }
@media (max-width: 960px) {
  .v4-batch-modal { inset: 16px; }
  .mb { grid-template-columns: 1fr; overflow: auto; }
}
</style>
