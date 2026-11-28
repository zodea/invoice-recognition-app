<script setup lang="ts">
import { computed, useTemplateRef, watch } from 'vue';
import { toChineseUpper } from '../lib/chinese-money.ts';

import { flashAcceptedField } from '../lib/field-feedback.ts';

const props = defineProps<{label?:string;paperReason?:string}>();
const value = defineModel<string|number>({ default: '' });
const anchor = useTemplateRef('anchor');
const upper = computed(() => toChineseUpper(value.value));
watch(() => props.paperReason, reason => {
  if (reason) flashAcceptedField(anchor.value);
}, { flush: 'post' });
</script>

<template>
  <label ref="anchor" class="ui-label">{{ label }}
    <UiTooltip activator="input" :label="label || '金额'" :text="upper" :input="value" @update:input="value = $event ?? ''"
      class="ui-input ui-money" inputmode="decimal" :hint-disabled="!upper" />
  </label>
</template>
