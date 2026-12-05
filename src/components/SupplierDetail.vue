<script setup lang="ts">
import { UiModal } from "./ui/modal";
import UiDataTable from './ui/UiDataTable.vue';
import SupplierProfile from './SupplierProfile.vue';
import { materialColumns, purchaseColumns, paymentColumns } from './supplier-table-columns';
import { computed, reactive } from "vue";
import { directory } from "../lib/expense-directory.ts";
import { store } from "../store";
import { aggregateSupplierDelivery, emptyPurchase, emptyPayment, companySearchUrl } from "../lib/supplier-directory.ts";
import { openExternal } from "../lib/open-external";
import { toast, toastError, toastWarn } from "../lib/toast";

import type { Supplier } from '../lib/supplier-types';
const props=defineProps<{open:boolean,supplier:Supplier|null}>();
const emit = defineEmits<{'update:open':[boolean],changed:[next:Supplier],edit:[supplier:Supplier]}>();

// 合作数据：从送货单整理（分区=工地）实时聚合；送货单识别完成越多，这里越全
const coop = computed(() => {
  if (!props.supplier) return { sites: [], items: [], totalAmount: 0 };
  return aggregateSupplierDelivery(props.supplier, store.files, store.partitions);
});

const purchases = computed(() => props.supplier?.purchases || []);
const payments = computed(() => props.supplier?.payments || []);
const purchaseSum = computed(() => purchases.value.reduce((s, r) => s + (Number(r.total) || 0), 0));
const paySum = computed(() => payments.value.reduce((s, r) => s + (Number(r.amount) || 0), 0));
const balance = computed(() => Math.round((purchaseSum.value + coop.value.totalAmount - paySum.value) * 100) / 100);

const draftP = reactive(emptyPurchase());
const draftM = reactive(emptyPayment());

function recalcDraftTotal() {
  const q = parseFloat(String(draftP.quantity));
  const p = parseFloat(String(draftP.unitPrice));
  if (Number.isFinite(q) && Number.isFinite(p)) draftP.total = Math.round(q * p * 100) / 100;
}
function addPurchase() {
  if(!props.supplier) return;
  if (!draftP.date && !draftP.item) {
    toastWarn("采购记录至少填 日期 或 材料。");
    return;
  }
  emit("changed", { ...props.supplier, purchases: [...purchases.value, { ...draftP }] });
  Object.assign(draftP, emptyPurchase());
  toast("已添加采购记录。");
}
function delPurchase(id:string) {
  if (props.supplier) emit("changed", { ...props.supplier, purchases: purchases.value.filter(row => row.id !== id) });
}
function addPayment() {
  if(!props.supplier) return;
  if (!draftM.date || !(Number(draftM.amount) > 0)) {
    toastWarn("支付记录需要 日期 和 金额。");
    return;
  }
  emit("changed", { ...props.supplier, payments: [...payments.value, { ...draftM }] });
  Object.assign(draftM, emptyPayment());
  toast("已添加支付记录。");
}
function delPayment(id:string) {
  if (props.supplier) emit("changed", { ...props.supplier, payments: payments.value.filter(row => row.id !== id) });
}

async function jumpSearch() {
  if(!props.supplier) return;
  try {
    await openExternal(companySearchUrl(props.supplier.name));
  } catch (e) {
    toastError("打开爱企查失败：" + (e instanceof Error ? e.message : String(e)));
  }
}

const money = (v:unknown) => (Number(v) || 0).toFixed(2);
</script>

<template>
  <datalist id="supplier-projects"><option v-for="p in directory.projects" :key="p" :value="p" /></datalist>
  <UiModal.Root :model-value="open" @update:model-value="emit('update:open', $event)">
    
      
      <UiModal.Content
        class="fixed z-51 top-[4vh] left-1/2 -translate-x-1/2 w-[min(1100px,94vw)] max-h-[92vh] overflow-auto bg-bg rounded-card shadow-pop p-4 outline-none"
      >
        <div class="supplier-detail-heading">
          <div>
            <UiModal.Title class="m-0 text-lg font-700">{{ supplier?.name || "分供方详情" }}</UiModal.Title>
            <div v-if="supplier" class="text-ink-soft text-xs mt-1">
              {{ [supplier.type, supplier.status || '待补全'].filter(Boolean).join(' · ') }}
            </div>
          </div>
          <div class="supplier-detail-actions">
            <template v-if="supplier">
              <button type="button" class="btn px-2.5 py-1" @click="jumpSearch">爱企查</button>
              <button type="button" class="btn px-2.5 py-1" @click="emit('edit', supplier)">编辑档案</button>
            </template>
            <UiModal.Close class="btn px-2.5 py-1">关闭 ✕</UiModal.Close>
          </div>
        </div>

        <SupplierProfile v-if="supplier" :supplier="supplier" />

        <!-- 对账汇总 -->
        <div class="panel p-2.5 mb-3 flex gap-5 flex-wrap text-ink-soft text-[13px]">
          <span>送货单合计 <b class="text-ink text-[15px]">{{ money(coop.totalAmount) }}</b></span>
          <span>手记采购合计 <b class="text-ink text-[15px]">{{ money(purchaseSum) }}</b></span>
          <span>已支付合计 <b class="text-ok text-[15px]">{{ money(paySum) }}</b></span>
          <span>差额(应付) <b :class="balance > 0 ? 'text-danger' : 'text-ok'" class="text-[15px]">{{ money(balance) }}</b></span>
        </div>

        <!-- 合作工地 -->
        <div class="panel p-2.5 mb-3">
          <h3 class="m-0 mb-2 text-sm font-700">合作工地（来自送货单整理，自动汇总）</h3>
          <div v-if="coop.sites.length" class="flex gap-2 flex-wrap">
            <span v-for="s in coop.sites" :key="s.name" class="chip border border-line bg-white px-2.5 py-1">
              {{ s.name }} · {{ s.fileCount }} 份 · ¥{{ money(s.amount) }}
            </span>
          </div>
          <div v-else class="text-ink-soft text-xs">暂无。到「送货单整理」上传并识别该公司的送货单后，这里自动汇总工地与材料。</div>
        </div>

        <!-- 材料明细 -->
        <div class="panel p-2.5 mb-3">
          <h3 class="m-0 mb-2 text-sm font-700">材料与单价（{{ coop.items.length }} 条）</h3>
          <UiDataTable label="材料与单价" :columns="materialColumns" v-if="coop.items.length" :rows="coop.items" :row-key="(_, index) => index" :height="260">
        
      </UiDataTable>
          <div v-else class="text-ink-soft text-xs">暂无材料明细。</div>
        </div>

        <!-- 采购记录 -->
        <div class="panel p-2.5 mb-3">
          <h3 class="m-0 mb-2 text-sm font-700">采购记录（手动补记，送货单之外的）</h3>
          <div class="grid grid-cols-8 lt-lg:grid-cols-4 gap-1.5 mb-2">
            <input class="field-input" v-model="draftP.date" placeholder="日期 2026-06-12" />
            <input class="field-input" list="supplier-projects" v-model="draftP.site" placeholder="工地" />
            <input class="field-input col-span-2" v-model="draftP.item" placeholder="材料/事项" />
            <input class="field-input" v-model="draftP.quantity" @input="recalcDraftTotal" placeholder="数量" inputmode="decimal" />
            <input class="field-input" v-model="draftP.unitPrice" @input="recalcDraftTotal" placeholder="单价" inputmode="decimal" />
            <input class="field-input" v-model="draftP.total" placeholder="总价" inputmode="decimal" />
            <button class="btn-primary px-2 py-1" @click="addPurchase">＋ 添加</button>
          </div>
          <UiDataTable label="采购记录" :columns="purchaseColumns" v-if="purchases.length" :rows="purchases" :row-key="row => row.id" :height="200">
        <template #cell-actions="{ row }">
                <button class="btn-danger px-1.5 py-0.5 text-xs" @click="delPurchase(row.id)">删</button>
              </template>
      </UiDataTable>
          <div v-else class="text-ink-soft text-xs">暂无采购记录。</div>
        </div>

        <!-- 支付记录 -->
        <div class="panel p-2.5">
          <h3 class="m-0 mb-2 text-sm font-700">支付记录</h3>
          <div class="grid grid-cols-6 lt-lg:grid-cols-3 gap-1.5 mb-2">
            <input class="field-input" v-model="draftM.date" placeholder="日期 2026-06-12" />
            <input class="field-input" list="supplier-projects" v-model="draftM.site" placeholder="工地" />
            <input class="field-input" v-model="draftM.amount" placeholder="金额" inputmode="decimal" />
            <input class="field-input" v-model="draftM.method" placeholder="方式(转账/现金/承兑)" />
            <input class="field-input" v-model="draftM.note" placeholder="备注" />
            <button class="btn-primary px-2 py-1" @click="addPayment">＋ 添加</button>
          </div>
          <UiDataTable label="支付记录" :columns="paymentColumns" v-if="payments.length" :rows="payments" :row-key="row => row.id" :height="180">
        <template #cell-actions="{ row }">
                <button class="btn-danger px-1.5 py-0.5 text-xs" @click="delPayment(row.id)">删</button>
              </template>
      </UiDataTable>
          <div v-else class="text-ink-soft text-xs">暂无支付记录。</div>
        </div>
      </UiModal.Content>
    
  </UiModal.Root>
</template>

<style scoped>
.supplier-detail-heading { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 12px; }
.supplier-detail-actions { display: flex; gap: 8px; flex-wrap: wrap; margin-left: auto; }
</style>
