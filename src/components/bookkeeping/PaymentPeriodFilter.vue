<script setup lang="ts">
defineProps<{ monthLabel: string, searchLabel: string }>()
const month = defineModel<string>('month', { required: true })
const search = defineModel<string>('search', { required: true })
</script>

<template>
  <div class="flex min-w-0 flex-wrap items-center gap-1.5">
    <input v-model="month" type="month" class="ui-input ui-money !w-34" :aria-label="monthLabel" />
    <button v-if="month" type="button" class="ui-btn-sm" @click="month = ''">全部月份</button>
    <input v-model="search" type="search" class="ui-input !w-52 max-w-full" :aria-label="searchLabel" placeholder="搜索收款方、材料、付款人…" />
  </div>
</template>
