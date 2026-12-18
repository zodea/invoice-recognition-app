<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { UiModal } from './ui/modal'
import UiTabs from './ui/UiTabs.vue'
import UiDataTable from './ui/UiDataTable.vue'
import SupplierProfile from './SupplierProfile.vue'
import InvoiceLedgerDetail from './InvoiceLedgerDetail.vue'
import { materialColumns, purchaseColumns, paymentColumns } from './supplier-table-columns'
import { invoiceStore } from '../invoiceStore'
import { store } from '../store'
import { directory } from '../lib/expense-directory'
import { paymentStore } from '../lib/payment-store'
import { dailyJournalStore } from '../lib/daily-journal-store'
import { paymentInvoiceLinkStore } from '../lib/payment-invoice-links'
import { collectSupplierLedgerActivity, type SupplierInvoiceRow } from '../lib/site-reconciliation'
import { projectNames } from '../lib/invoice-allocation'
import { formatMoney } from '../lib/format'
import { aggregateSupplierDelivery, emptyPurchase, emptyPayment, companySearchUrl, supplierStore } from '../lib/supplier-directory'
import type { Supplier } from '../lib/supplier-types'
import { openExternal } from '../lib/open-external'
import { toast, toastError, toastWarn } from '../lib/toast'

const props = defineProps<{ open: boolean; supplier: Supplier | null }>()
const emit = defineEmits<{ 'update:open': [boolean]; changed: [next: Supplier]; edit: [supplier: Supplier] }>()
const tab = ref('profile')
const tabs = [
  { value: 'profile', label: '详细资料' }, { value: 'invoices', label: '收票登记' },
  { value: 'payments', label: '付款管理' }, { value: 'delivery', label: '送货与物资' },
]
const highlights = [
  ['category', '分供方类别'], ['rating', '评价等级'], ['contact', '主要联系人'],
  ['contactPhone', '主要联系人电话'], ['address', '详细地址'],
] as const
const coop = computed(() => props.supplier ? aggregateSupplierDelivery(props.supplier, store.files, store.partitions) : null)
const activity = computed(() => props.supplier && collectSupplierLedgerActivity(
  props.supplier, invoiceStore.ledger, paymentStore.rows, paymentInvoiceLinkStore.rows,
  { suppliers: supplierStore.list, journals: dailyJournalStore.rows },
))
const purchases = computed(() => props.supplier?.purchases ?? [])
const payments = computed(() => props.supplier?.payments ?? [])
const purchaseSum = computed(() => purchases.value.reduce((sum, row) => sum + Math.round((Number(row.total) || 0) * 100), 0) / 100)
const paySum = computed(() => payments.value.reduce((sum, row) => sum + Math.round((Number(row.amount) || 0) * 100), 0) / 100)
const coopStats = computed(() => activity.value && ({
  totalInvoiced: activity.value.totalInvoiced, totalPaid: activity.value.totalPaid, unpaidBalance: activity.value.unpaidBalance,
  netBalance: activity.value.netBalance, deliveryTotal: coop.value?.totalAmount ?? 0, purchaseTotal: purchaseSum.value,
}))

const invoiceKey = ref('')
const selectedInvoice = computed(() => {
  const entry = invoiceStore.ledger[invoiceKey.value]
  return entry && { ...entry, key: invoiceKey.value }
})
function invoiceStatus(row: SupplierInvoiceRow) {
  if (row.excludedReason) return row.excludedReason
  if (row.invoiced < 0) return '红字发票'
  if (row.netBalance < 0) return '已超付'
  if (!row.netBalance) return '已结清'
  return row.paid ? '部分支付' : '未支付'
}

const draftP = reactive(emptyPurchase())
const draftM = reactive(emptyPayment())
watch([() => props.open, () => props.supplier?.id], () => {
  tab.value = 'profile'
  invoiceKey.value = ''
  Object.assign(draftP, emptyPurchase())
  Object.assign(draftM, emptyPayment())
})
function recalcDraftTotal() {
  const q = parseFloat(String(draftP.quantity)), p = parseFloat(String(draftP.unitPrice))
  if (Number.isFinite(q) && Number.isFinite(p)) draftP.total = Math.round(q * p * 100) / 100
}
function addPurchase() {
  if (!props.supplier) return
  if (!draftP.date && !draftP.item) return toastWarn('采购记录至少填日期或材料。')
  emit('changed', { ...props.supplier, purchases: [...purchases.value, { ...draftP }] })
  Object.assign(draftP, emptyPurchase())
  toast('已添加采购记录。')
}
function delPurchase(id: string) {
  if (props.supplier) emit('changed', { ...props.supplier, purchases: purchases.value.filter(row => row.id !== id) })
}
function addPayment() {
  if (!props.supplier) return
  if (!draftM.date || !(Number(draftM.amount) > 0)) return toastWarn('支付记录需要日期和金额。')
  emit('changed', { ...props.supplier, payments: [...payments.value, { ...draftM }] })
  Object.assign(draftM, emptyPayment())
  toast('已添加支付记录。')
}
function delPayment(id: string) {
  if (props.supplier) emit('changed', { ...props.supplier, payments: payments.value.filter(row => row.id !== id) })
}
async function jumpSearch() {
  if (!props.supplier) return
  try { await openExternal(companySearchUrl(props.supplier.name)) }
  catch (error) { toastError('打开爱企查失败：' + (error instanceof Error ? error.message : String(error))) }
}
</script>

<template>
  <UiModal.Root :model-value="open" @update:model-value="emit('update:open', $event)">
    <UiModal.Content class="ui-dialog flex max-h-[92dvh] w-[min(1160px,95vw)] flex-col overflow-hidden bg-[#f5f7fa] shadow-pop">
      <header class="shrink-0 border-b border-line bg-panel px-5 py-3.5">
        <div class="flex flex-wrap items-center gap-2">
          <UiModal.Title class="min-w-0 break-words text-lg font-semibold">{{ supplier?.name || '分供方详情' }}</UiModal.Title>
          <span v-if="supplier" class="ui-badge-brand">{{ supplier.type || '分供方' }}</span>
          <div class="ml-auto flex flex-wrap gap-2">
            <button v-if="supplier" type="button" class="ui-btn" @click="jumpSearch">爱企查</button>
            <button v-if="supplier" type="button" class="ui-btn" @click="emit('edit', supplier)">编辑档案</button>
            <UiModal.Close class="ui-btn">关闭</UiModal.Close>
          </div>
        </div>
      </header>
      <div class="min-h-0 flex-1 overflow-y-auto">
        <dl v-if="supplier" class="summary-strip border-b border-line bg-panel px-5 py-3.5 grid grid-cols-5 lt-md:grid-cols-2 lt-sm:grid-cols-1 gap-y-3">
          <div v-for="[key, label] in highlights" :key="key">
            <dt class="text-xs text-ink-soft">{{ label }}</dt><dd class="mt-1 text-[13px]">{{ supplier[key]?.trim() || '--' }}</dd>
          </div>
        </dl>
        <UiTabs v-if="supplier && coop && activity && coopStats" v-model="tab" :items="tabs" label="分供方业务">
        <template #default="{ item }">
          <div v-if="item.value === tab" class="grid gap-3 p-3 sm:p-4">
            <SupplierProfile v-if="item.value === 'profile'" :supplier="supplier" :coop-stats="coopStats" />
            <section v-else-if="item.value === 'invoices'" class="business-card">
              <h3>收票登记 <small>{{ activity.invoices.length }} 张</small></h3>
              <div v-if="activity.invoices.length" class="overflow-x-auto">
                <table class="activity-table" aria-label="分供方收票登记">
                  <thead><tr><th>开票日期</th><th>发票号码</th><th>工地</th><th class="amount">价税合计</th><th class="amount">已付</th><th class="amount">待付</th><th>状态</th></tr></thead>
                  <tbody><tr v-for="row in activity.invoices" :key="row.key" class="cursor-pointer hover:bg-brand-soft" @click="invoiceKey = row.key">
                    <td>{{ row.entry.date || '--' }}</td><td><button type="button" class="ui-focus text-brand" @click.stop="invoiceKey = row.key">{{ row.entry.number || row.key }}</button></td>
                    <td>{{ projectNames(row.entry) || (row.entry.allocation === '多工地分配' ? '待分配' : '未指定工地') }}</td>
                    <td class="amount">{{ formatMoney(row.invoiced) }}</td><td class="amount">{{ formatMoney(row.paid) }}</td><td class="amount">{{ row.excludedReason ? '--' : formatMoney(row.unpaid) }}</td>
                    <td><span :class="row.excludedReason ? 'ui-badge-neutral' : row.unpaid > 0 ? 'ui-badge-warn' : 'ui-badge-ok'">{{ invoiceStatus(row) }}</span></td>
                  </tr></tbody>
                </table>
              </div>
              <p v-else class="empty">暂无匹配的发票。</p>
            </section>
            <template v-else-if="item.value === 'payments'">
              <section class="business-card">
                <h3>付款流水 <small>{{ activity.payments.length }} 笔</small></h3>
                <div v-if="activity.payments.length" class="overflow-x-auto">
                  <table class="activity-table" aria-label="分供方付款流水">
                    <thead><tr><th>付款日期</th><th>收款方</th><th>流水工地</th><th>方式</th><th class="amount">流水金额</th><th class="amount">归入本户</th><th>用途 / 备注</th></tr></thead>
                    <tbody><tr v-for="row in activity.payments" :key="row.id">
                      <td>{{ row.date || '--' }}</td><td>{{ row.seller || '--' }}</td><td>{{ projectNames(row) || '--' }}</td><td>{{ row.paymentMethod || '--' }}</td>
                      <td class="amount">{{ formatMoney(row.total) }}</td><td class="amount text-ok">{{ formatMoney(activity.paymentAmounts.get(row.id)) }}</td><td>{{ row.purpose || row.note || '--' }}</td>
                    </tr></tbody>
                  </table>
                </div>
                <p v-else class="empty">暂无匹配的付款流水。</p>
              </section>
              <section class="business-card">
                <h3>手记付款记录 <small>单独合计 ¥ {{ formatMoney(paySum) }}</small></h3>
                <form class="mb-3 grid grid-cols-6 lt-lg:grid-cols-3 lt-sm:grid-cols-2 gap-2" @submit.prevent="addPayment">
                  <input v-model="draftM.date" class="ui-input" type="date" aria-label="付款日期" />
                  <input v-model="draftM.site" class="ui-input" list="supplier-projects" placeholder="工地" aria-label="付款工地" />
                  <input v-model="draftM.amount" class="ui-input" inputmode="decimal" placeholder="金额" aria-label="付款金额" />
                  <input v-model="draftM.method" class="ui-input" placeholder="付款方式" aria-label="付款方式" />
                  <input v-model="draftM.note" class="ui-input" placeholder="备注" aria-label="付款备注" />
                  <button class="ui-btn-primary" type="submit">添加付款</button>
                </form>
                <UiDataTable v-if="payments.length" label="支付记录" :columns="paymentColumns" :rows="payments" :row-key="row => row.id" :height="180">
                  <template #cell-actions="{ row }"><button type="button" class="ui-btn-danger" @click="delPayment(row.id)">删除</button></template>
                </UiDataTable>
                <p v-else class="empty">暂无手记付款记录。</p>
              </section>
            </template>
            <template v-else>
              <section class="business-card">
                <h3>合作工地 <small>来自送货单</small></h3>
                <div v-if="coop.sites.length" class="flex flex-wrap gap-2">
                  <span v-for="site in coop.sites" :key="site.name" class="ui-badge-neutral">{{ site.name }} · {{ site.fileCount }} 份 · ¥ {{ formatMoney(site.amount) }}</span>
                </div>
                <p v-else class="empty">暂无关联送货单。</p>
              </section>
              <section class="business-card">
                <h3>材料与单价 <small>{{ coop.items.length }} 条</small></h3>
                <UiDataTable v-if="coop.items.length" label="材料与单价" :columns="materialColumns" :rows="coop.items" :row-key="(_, index) => index" :height="260" />
                <p v-else class="empty">暂无材料明细。</p>
              </section>
              <section class="business-card">
                <h3>手记采购记录 <small>合计 ¥ {{ formatMoney(purchaseSum) }}</small></h3>
                <form class="mb-3 grid grid-cols-8 lt-lg:grid-cols-4 lt-sm:grid-cols-2 gap-2" @submit.prevent="addPurchase">
                  <input v-model="draftP.date" type="date" class="ui-input" aria-label="采购日期" />
                  <input v-model="draftP.site" class="ui-input" list="supplier-projects" placeholder="工地" aria-label="采购工地" />
                  <input v-model="draftP.item" class="ui-input col-span-2" placeholder="材料 / 事项" aria-label="材料或事项" />
                  <input v-model="draftP.quantity" class="ui-input" inputmode="decimal" placeholder="数量" aria-label="采购数量" @input="recalcDraftTotal" />
                  <input v-model="draftP.unitPrice" class="ui-input" inputmode="decimal" placeholder="单价" aria-label="采购单价" @input="recalcDraftTotal" />
                  <input v-model="draftP.total" class="ui-input" inputmode="decimal" placeholder="总价" aria-label="采购总价" />
                  <button class="ui-btn-primary" type="submit">添加采购</button>
                </form>
                <UiDataTable v-if="purchases.length" label="采购记录" :columns="purchaseColumns" :rows="purchases" :row-key="row => row.id" :height="200">
                  <template #cell-actions="{ row }"><button type="button" class="ui-btn-danger" @click="delPurchase(row.id)">删除</button></template>
                </UiDataTable>
                <p v-else class="empty">暂无手记采购记录。</p>
              </section>
            </template>
          </div>
        </template>
        </UiTabs>
      </div>
      <datalist id="supplier-projects"><option v-for="p in directory.projects" :key="p" :value="p" /></datalist>
      <UiModal.Root :model-value="!!selectedInvoice" @update:model-value="value => { if (!value) invoiceKey = '' }">
        <UiModal.Content class="ui-dialog flex h-[86dvh] w-[min(1280px,94vw)] flex-col overflow-hidden">
          <UiModal.Title class="sr-only">发票详情</UiModal.Title>
          <InvoiceLedgerDetail v-if="selectedInvoice" :key="selectedInvoice.key" :entry="selectedInvoice" :version="invoiceStore.attachmentVersion"
            @select-entry="invoiceKey = $event" @close="invoiceKey = ''" />
        </UiModal.Content>
      </UiModal.Root>
    </UiModal.Content>
  </UiModal.Root>
</template>

<style scoped>
.summary-strip > div { padding: 0 16px; border-left: 1px solid #e5e7eb; overflow-wrap: anywhere; }
.summary-strip > div:first-child { padding-left: 0; border: 0; }
:deep([role="tablist"]) { padding-inline: 12px; overflow-x: auto; background: #fff; white-space: nowrap; }
.business-card { min-width: 0; border: 1px solid #e5e7eb; border-radius: 10px; padding: 16px 20px; background: #fff; }
.business-card h3 { display: flex; align-items: baseline; gap: 10px; margin: 0 0 14px; font-size: 14px; font-weight: 600; }
.business-card small, .empty { color: #64748b; font-size: 12px; font-weight: 400; }
.activity-table { width: 100%; border-collapse: collapse; font-size: 13px; text-align: left; }
.activity-table :is(th, td) { padding: 9px 10px; border-bottom: 1px solid #eef0f3; }
.activity-table th { background: #f8fafc; color: #475569; font-size: 12px; white-space: nowrap; }
.activity-table .amount { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
@media (max-width: 767px) { .summary-strip > div { padding: 0; border: 0; } }
</style>
