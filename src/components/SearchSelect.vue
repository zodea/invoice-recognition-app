<script setup lang="ts">
import { computed } from 'vue'
import UiCombobox from './ui/UiCombobox.vue'

const props = withDefaults(defineProps<{
  options?: readonly string[], placeholder?: string, label?: string, name?: string, allowCustom?: boolean, multiline?: boolean
}>(), { options: () => [], placeholder: '搜索并选择' })
const model = defineModel<string>({ default: '' })
const choices = computed(() => props.options.map(value => ({ value, label: value })))
</script>

<template>
  <div class="flex min-w-0 items-center gap-1">
    <UiCombobox class="min-w-0 flex-1" :model-value="model" :options="choices" :label="label || placeholder" :placeholder="placeholder"
      :name="name" :multiline="multiline" :allow-custom="allowCustom" @update:model-value="model = $event ?? ''" @custom="model = $event" />
    <button v-if="model" type="button" class="ui-btn-sm" :aria-label="'清空' + (label || '选择')" @pointerdown.prevent @click="model = ''">×</button>
  </div>
</template>
