<script setup lang="ts">
import { computed, ref } from 'vue'
import type { summarizeSiteReconciliation } from '../lib/site-reconciliation'
import { formatMoney } from '../lib/format'
import { invoiceStore } from '../invoiceStore'
import InvoiceLedgerDetail from './InvoiceLedgerDetail.vue'
import { UiModal } from './ui/modal'

const props = defineProps<{ summary: ReturnType<typeof summarizeSiteReconciliation> }>()
const showAll = ref(false)
const chartLimit = 6
const chartSites = computed(() => showAll.value ? props.summary.sites : props.summary.sites.slice(0, chartLimit))
const chartMax = computed(() => props.summary.sites.reduce((max, site) => Math.max(max, Math.abs(site.invoiced), Math.abs(site.paid)), 1))
const expanded = ref(new Set<string>())
function toggle(project: string) {
  if (expanded.value.has(project)) expanded.value.delete(project)
  else expanded.value.add(project)
}
const selected = ref<{ project: string; supplier: string } | null>(null)
const detail = computed(() => {
  const site = props.summary.sites.find(row => row.project === selected.value?.project)
  return site?.suppliers.find(row => row.supplier === selected.value?.supplier)
})
const invoiceKey = ref('')
const invoice = computed(() => {
  const entry = invoiceStore.ledger[invoiceKey.value]
  return entry && { ...entry, key: invoiceKey.value }
})
function closeDetail() {
  selected.value = null
  invoiceKey.value = ''
}
const metrics = [
  ['invoiced', '累计开票（应付）', 'text-brand'], ['paid', '累计实付', 'text-ok'], ['unpaid', '待付余额', 'text-warn'],
] as const
const series = [['invoiced', '累计开票', 'bg-brand'], ['paid', '累计实付', 'bg-ok']] as const
const progressLabel = (invoiced: number, pct: number) => invoiced > 0 ? pct + '%' : '--'
</script>

<template>
  <div class="grid min-w-0 gap-4 py-4">
    <section aria-label="工地对账指标" class="grid grid-cols-4 lt-lg:grid-cols-2 lt-sm:grid-cols-1 gap-3">
      <div v-for="[key, label, color] in metrics" :key="key" class="ui-section px-4 py-3">
        <h3 class="text-xs font-medium text-ink-secondary">{{ label }}</h3>
        <p class="mt-2 break-all text-xl font-semibold tabular-nums" :class="color">¥ {{ formatMoney(summary.totals[key]) }}</p>
        <p v-if="key === 'unpaid' && summary.totals.netBalance < 0" class="mt-1 text-xs text-ok">超付 ¥ {{ formatMoney(-summary.totals.netBalance) }}</p>
      </div>
      <div class="ui-section px-4 py-3">
        <h3 class="text-xs font-medium text-ink-secondary">工地 / 分供方数</h3>
        <p class="mt-2 text-xl font-semibold tabular-nums">{{ summary.totals.siteCount }} <span class="text-ink-muted">/</span> {{ summary.totals.supplierCount }}</p>
      </div>
    </section>

    <section class="ui-panel p-4" aria-label="各工地开票与实付对比">
      <header class="mb-4 flex flex-wrap items-center gap-3">
        <h2 class="text-sm font-semibold">各工地开票与实付</h2>
        <div class="ml-auto flex items-center gap-3 text-xs text-ink-secondary">
          <span v-for="[key, label, color] in series" :key="key" class="flex items-center gap-1.5">
            <i aria-hidden="true" class="h-2 w-3 rounded-sm" :class="color" />{{ label }}
          </span>
        </div>
        <button v-if="summary.sites.length > chartLimit" type="button" class="ui-btn-sm" :aria-expanded="showAll" @click="showAll = !showAll">
          {{ showAll ? '收起' : '查看全部 ' + summary.sites.length + ' 个工地' }}
        </button>
      </header>
      <ul class="grid gap-3">
        <li v-for="site in chartSites" :key="site.project" class="chart-row">
          <strong class="break-words text-[13px] font-medium">{{ site.project }}</strong>
          <div class="grid gap-1">
            <div v-for="[key, label, color] in series" :key="key" class="bar-line">
              <div class="bar-track" aria-hidden="true"><i :class="color" :style="{ width: Math.abs(site[key]) / chartMax * 100 + '%' }" /></div>
              <span class="ui-money text-right text-xs"><span class="sr-only">{{ label }}</span>¥ {{ formatMoney(site[key]) }}</span>
            </div>
          </div>
          <span class="text-right text-xs text-ink-secondary">已付 {{ progressLabel(site.invoiced, site.progressPct) }}</span>
        </li>
      </ul>
      <p v-if="!chartSites.length" class="py-4 text-sm text-ink-soft">暂无工地开票或付款记录。</p>
    </section>

    <section class="ui-panel overflow-hidden" aria-label="工地与分供方对账">
      <header class="ui-section-header px-4 py-3"><h2 class="text-sm font-semibold">工地与分供方对账</h2><small class="text-ink-soft">金额单位：元</small></header>
      <div class="overflow-x-auto">
        <table class="recon-table">
          <thead><tr><th scope="col">工地 / 分供方</th><th scope="col">开票笔数</th><th scope="col">累计开票</th><th scope="col">累计实付</th><th scope="col">待付余额</th><th scope="col">付款进度</th><th scope="col">明细</th></tr></thead>
          <tbody>
            <template v-for="site in summary.sites" :key="site.project">
              <tr class="site-row" @click="toggle(site.project)">
                <th scope="row">
                  <button type="button" class="ui-focus text-left" :aria-expanded="expanded.has(site.project)" @click.stop="toggle(site.project)">
                    <span aria-hidden="true" class="inline-block w-4 text-brand">{{ expanded.has(site.project) ? '▾' : '▸' }}</span>{{ site.project }}
                  </button>
                </th>
                <td>{{ site.invoiceCount }}</td><td>{{ formatMoney(site.invoiced) }}</td><td>{{ formatMoney(site.paid) }}</td>
                <td>{{ formatMoney(site.unpaid) }}<small v-if="site.netBalance < 0">超付 {{ formatMoney(-site.netBalance) }}</small></td>
                <td>{{ progressLabel(site.invoiced, site.progressPct) }}</td><td>{{ site.suppliers.length }} 家</td>
              </tr>
              <template v-if="expanded.has(site.project)">
                <tr v-for="row in site.suppliers" :key="row.supplier" class="supplier-row">
                  <th scope="row">{{ row.supplier }}</th><td>{{ row.invoiceCount }}</td><td>{{ formatMoney(row.invoiced) }}</td>
                  <td>{{ formatMoney(row.paid) }}</td><td>{{ formatMoney(row.unpaid) }}<small v-if="row.netBalance < 0">超付 {{ formatMoney(-row.netBalance) }}</small></td>
                  <td>{{ progressLabel(row.invoiced, row.progressPct) }}</td>
                  <td><button type="button" class="ui-focus text-brand" :aria-label="'查看' + row.supplier + '的对账明细'" @click="selected = { project: site.project, supplier: row.supplier }">查看明细</button></td>
                </tr>
              </template>
            </template>
            <tr v-if="!summary.sites.length"><td colspan="7" class="text-center! text-ink-soft">暂无对账记录</td></tr>
          </tbody>
        </table>
      </div>
    </section>

    <UiModal.Root :model-value="!!detail" @update:model-value="value => { if (!value) closeDetail() }">
      <UiModal.Content class="ui-dialog flex max-h-[88dvh] w-[min(860px,94vw)] flex-col overflow-hidden p-0">
        <template v-if="detail">
          <header class="shrink-0 flex items-start justify-between gap-3 border-b border-line bg-panel px-5 py-4">
            <div><UiModal.Title class="text-base font-semibold">{{ detail.supplier }} · 对账明细</UiModal.Title>
              <UiModal.Description class="mt-1 text-xs text-ink-soft">{{ selected?.project }} · 金额按本工地分摊</UiModal.Description>
            </div>
            <UiModal.Close class="ui-btn">关闭</UiModal.Close>
          </header>
          <div class="min-h-0 flex-1 overflow-y-auto px-5 py-4">
            <h3 class="mb-2 text-sm font-semibold">发票 <small class="text-ink-soft">{{ detail.invoiceCount }} 张</small></h3>
            <div class="overflow-x-auto">
              <table class="recon-table detail-table" aria-label="本工地发票">
                <thead><tr><th>发票号码</th><th>开票日期</th><th>本工地开票</th><th>已核销</th></tr></thead>
                <tbody><tr v-for="row in detail.invoices" :key="row.key">
                  <th scope="row"><button type="button" class="ui-focus text-brand" @click="invoiceKey = row.key">{{ row.entry.number || row.key }}</button></th>
                  <td>{{ row.entry.date || '--' }}</td><td>{{ formatMoney(row.invoiced) }}</td><td>{{ formatMoney(row.paid) }}</td>
                </tr><tr v-if="!detail.invoiceCount"><td colspan="4">暂无发票</td></tr></tbody>
              </table>
            </div>
            <h3 class="mb-2 mt-5 text-sm font-semibold">付款 <small class="text-ink-soft">{{ detail.paymentCount }} 笔</small></h3>
            <div class="overflow-x-auto">
              <table class="recon-table detail-table" aria-label="本工地付款">
                <thead><tr><th>收款方</th><th>付款日期</th><th>用途 / 备注</th><th>流水金额</th><th>归入本工地</th></tr></thead>
                <tbody><tr v-for="{ payment, paid } in detail.payments" :key="payment.id">
                  <th scope="row">{{ payment.seller || '--' }}</th><td>{{ payment.date || '--' }}</td><td>{{ payment.purpose || payment.note || '--' }}</td>
                  <td>{{ formatMoney(payment.total) }}</td><td>{{ formatMoney(paid) }}</td>
                </tr><tr v-if="!detail.paymentCount"><td colspan="5">暂无付款</td></tr></tbody>
              </table>
            </div>
          </div>
          <UiModal.Root :model-value="!!invoice" @update:model-value="value => { if (!value) invoiceKey = '' }">
            <UiModal.Content class="ui-dialog flex h-[86dvh] w-[min(1280px,94vw)] flex-col overflow-hidden">
              <UiModal.Title class="sr-only">发票详情</UiModal.Title>
              <InvoiceLedgerDetail v-if="invoice" :key="invoice.key" :entry="invoice" :version="invoiceStore.attachmentVersion"
                @select-entry="invoiceKey = $event" @close="invoiceKey = ''" />
            </UiModal.Content>
          </UiModal.Root>
        </template>
      </UiModal.Content>
    </UiModal.Root>
  </div>
</template>

<style scoped>
.chart-row { display: grid; grid-template-columns: minmax(90px, 1fr) minmax(0, 4fr) 84px; align-items: center; gap: 16px; }
.bar-line { display: grid; grid-template-columns: minmax(0, 1fr) minmax(92px, max-content); align-items: center; gap: 10px; }
.bar-track { height: 7px; overflow: hidden; border-radius: 3px; background: #f1f5f9; }
.bar-track i { display: block; height: 100%; border-radius: inherit; }
.recon-table { width: 100%; border-collapse: collapse; font-size: 13px; font-variant-numeric: tabular-nums; }
.recon-table :is(td, th) { padding: 10px 14px; text-align: right; border-bottom: 1px solid #eef0f3; white-space: nowrap; }
.recon-table th:first-child { text-align: left; white-space: normal; min-width: 120px; overflow-wrap: anywhere; }
.recon-table thead th { background: #f8fafc; color: #475569; font-size: 12px; font-weight: 600; }
.recon-table small { display: block; color: #047857; }
.site-row { cursor: pointer; }
.site-row:hover { background: #eff6ff; }
.supplier-row { background: #fafbfd; }
.supplier-row th:first-child { padding-left: 36px; font-weight: 400; }
.detail-table tbody th { font-weight: 500; }
@media (max-width: 640px) {
  .chart-row { grid-template-columns: 1fr auto; gap: 4px 8px; }
  .chart-row > div { grid-row: 2; grid-column: 1 / -1; }
}
</style>
