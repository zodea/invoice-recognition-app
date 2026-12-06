<script setup lang="ts">
import { computed } from 'vue';
import { CONTACT_FIELDS, IMPORT_FIELDS, INVOICE_FIELDS, supplierFields } from '../lib/supplier-schema.ts';
import type { Supplier, SupplierTextField } from '../lib/supplier-types.ts';

const props = defineProps<{ supplier: Supplier }>();

const taxAndBank: SupplierTextField[] = ['taxNo', 'invoiceName', 'bank', 'bankAccount', 'invoiceAddress', 'phone'];
const wideFields = new Set(['address', 'location', 'business', 'note', 'invoiceAddress', 'bank', 'otherNote', 'aliases']);
const sections = computed(() => {
  const record = props.supplier;
  const basic = supplierFields(record.type).filter(field => field.key !== 'name').map(({ key, label }) => [key, label] as const);
  const invoice = taxAndBank.map(key => INVOICE_FIELDS.find(([field]) => field === key)!);
  const known = new Set<string>(['type', 'name', 'aliases', 'project', ...basic.map(([key]) => key), ...CONTACT_FIELDS.map(([key]) => key), ...taxAndBank]);
  const extra = IMPORT_FIELDS.filter(([key]) => key !== 'aliases' && !known.has(key) && String(record[key] ?? '').trim());
  return [
    { title: '基础信息', fields: [...basic, ['project', '档案工地'] as const] },
    { title: '开票与收款信息', fields: invoice },
    { title: '联系人', fields: CONTACT_FIELDS },
    { title: '补充资料', fields: [
      ...extra,
      ...((record.aliases || []).length ? [['aliases', '识别别名'] as const] : []),
    ] },
  ].filter(section => section.fields.length).map(section => ({
    title: section.title,
    fields: section.fields.map(([key, label]) => ({
      key,
      label,
      wide: wideFields.has(key),
      value: key === 'aliases' ? (record.aliases || []).join('、') : String(record[key] ?? '').trim(),
    })),
  }));
});
</script>

<template>
  <div class="supplier-profile">
    <section v-for="section in sections" :key="section.title" class="panel profile-section" :aria-label="section.title">
      <h3 class="profile-title">{{ section.title }}</h3>
      <dl class="profile-fields">
        <div v-for="field in section.fields" :key="field.key" :class="{ 'profile-wide': field.wide }">
          <dt>{{ field.label }}</dt>
          <dd :class="{ 'profile-empty': !field.value }">{{ field.value || '未填写' }}</dd>
        </div>
      </dl>
    </section>
  </div>
</template>

<style scoped>
.supplier-profile { display: grid; grid-template-columns: 1fr 1fr; align-items: start; gap: 12px; margin-bottom: 12px; }
.profile-section { padding: 14px; min-width: 0; }
.profile-section:first-child { grid-row: span 2; }
.profile-title { margin: 0 0 12px; font-size: 14px; font-weight: 700; }
.profile-fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 11px 16px; margin: 0; }
.profile-fields dt, .profile-empty { opacity: .7; }
.profile-fields dt { font-size: 12px; }
.profile-fields dd { margin: 3px 0 0; font-size: 13px; white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; }
.profile-wide { grid-column: 1 / -1; }
@media (max-width: 700px) {
  .supplier-profile { grid-template-columns: minmax(0, 1fr); }
  .profile-section:first-child { grid-row: auto; }
}
</style>
