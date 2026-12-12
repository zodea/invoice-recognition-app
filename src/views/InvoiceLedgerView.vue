<script setup lang="ts">
import { shallowRef, watch } from 'vue';
import LedgerReportOverview, { type LedgerDrillFilter, type LedgerMode } from '../components/ledger/LedgerReportOverview.vue';

const props = withDefaults(defineProps<{ initialBuyerCheck?: string }>(), { initialBuyerCheck: 'all' });
defineEmits<{ 'open-supplier': [nameOrId: string] }>();

const mode = shallowRef<LedgerMode>(props.initialBuyerCheck === 'issues' ? 'list' : 'report');
const drillFilter = shallowRef<LedgerDrillFilter | null>(null);

watch(() => props.initialBuyerCheck, value => {
  if (value === 'issues') {
    mode.value = 'list';
    drillFilter.value = { preset: 'buyer' };
  }
});

function handleDrill(filter: LedgerDrillFilter) {
  drillFilter.value = { ...filter };
  mode.value = 'list';
}
</script>

<template>
  <div class="v4-page">
    <InvoiceLedgerPanel />
    <LedgerReportOverview v-model:mode="mode" @drill="handleDrill" />
    <InvoiceLedgerViewer
      v-if="mode === 'list'"
      :initial-buyer-check="initialBuyerCheck"
      :drill-filter="drillFilter"
      @back-report="mode = 'report'"
    />
  </div>
</template>
