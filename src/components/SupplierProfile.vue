<script setup lang="ts">
import { computed } from 'vue'
import { formatMoney } from '../lib/format'
import { CONTACT_FIELDS, IMPORT_FIELDS, INVOICE_FIELDS, supplierFields } from '../lib/supplier-schema'
import type { Supplier, SupplierTextField } from '../lib/supplier-types'

interface CoopStats {
  totalInvoiced: number
  totalPaid: number
  unpaidBalance: number
  netBalance: number
  deliveryTotal: number
  purchaseTotal: number
}
const props = defineProps<{ supplier: Supplier; coopStats?: CoopStats }>()
type Field = readonly [SupplierTextField | 'aliases' | 'status', string]

const basicFields = computed<Field[]>(() => [
  ['type', '业务类型'], ...supplierFields(props.supplier.type).map(({ key, label }) => [key, label] as const),
  ['project', '档案工地'], ['status', '档案状态'],
])
const extraFields = computed<Field[]>(() => {
  const known = new Set([...basicFields.value, ...CONTACT_FIELDS, ...INVOICE_FIELDS].map(([key]) => key))
  return IMPORT_FIELDS.filter(([key]) => !known.has(key) && value(key)).map(([key, label]) => [key, label])
})
const sections = computed(() => [
  { title: '基础信息', label: '基础信息', fields: basicFields.value },
  { title: '联系人信息', label: '联系人', fields: CONTACT_FIELDS },
  { title: '开票与收款信息', label: '开票与收款信息', fields: INVOICE_FIELDS },
])
function value(key: Field[0]) {
  return key === 'aliases' ? (props.supplier.aliases ?? []).join('、') : String(props.supplier[key] ?? '').trim()
}
const figures = [
  ['totalInvoiced', '累计收票金额', 'text-brand'], ['totalPaid', '累计付款金额', 'text-ok'],
  ['unpaidBalance', '应付余额', 'text-warn'], ['deliveryTotal', '送货单合计', 'text-brand'],
  ['purchaseTotal', '手记采购合计', 'text-brand'],
] as const
</script>

<template>
  <div class="grid gap-3">
    <section v-for="section in sections" :key="section.title" class="profile-card" :aria-label="section.label">
      <h3>{{ section.title }}</h3>
      <dl class="grid grid-cols-3 lt-md:grid-cols-2 lt-sm:grid-cols-1 gap-x-6 gap-y-4">
        <div v-for="[key, label] in section.fields" :key="key">
          <dt>{{ label }}</dt><dd>{{ value(key) || '--' }}</dd>
        </div>
      </dl>
      <dl v-if="section.title === '基础信息' && extraFields.length" aria-label="补充资料"
        class="mt-4 grid grid-cols-3 lt-md:grid-cols-2 lt-sm:grid-cols-1 gap-x-6 gap-y-4 border-t border-line pt-4">
        <div v-for="[key, label] in extraFields" :key="key">
          <dt>{{ label }}</dt><dd>{{ value(key) }}</dd>
        </div>
      </dl>
    </section>
    <section v-if="coopStats" class="profile-card" aria-label="往期合作情况">
      <h3>往期合作情况</h3>
      <dl class="grid grid-cols-3 lt-md:grid-cols-2 lt-sm:grid-cols-1 gap-x-6 gap-y-4">
        <div v-for="[key, label, color] in figures" :key="key">
          <dt>{{ label }}</dt><dd><strong class="ui-money text-lg" :class="color">¥ {{ formatMoney(coopStats[key]) }}</strong></dd>
          <small v-if="key === 'unpaidBalance' && coopStats.netBalance < 0" class="text-ok">超付 ¥ {{ formatMoney(-coopStats.netBalance) }}</small>
        </div>
      </dl>
    </section>
  </div>
</template>

<style scoped>
.profile-card { min-width: 0; border: 1px solid #e5e7eb; border-radius: 10px; padding: 16px 20px; background: #fff; }
.profile-card h3 { margin: 0 0 16px; color: #1e293b; font-size: 14px; font-weight: 600; }
.profile-card dt { color: #64748b; font-size: 12px; }
.profile-card dd { margin: 4px 0 0; color: #0f172a; font-size: 13px; white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; }
</style>
