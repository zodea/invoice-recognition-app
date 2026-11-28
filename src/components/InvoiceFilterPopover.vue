<script setup lang="ts">
defineSlots<{default():import('vue').VNode[]}>()
const open = defineModel<boolean>('open', { required: true });
</script>

<template>
  <UiPopover v-model:open="open" label="筛选与入账" class="workspace-popover">
        <slot />
      </UiPopover>
</template>

<style scoped>
.workspace-popover { z-index: 52; width: min(570px, calc(100vw - 24px)); max-height: min(76dvh, 76dvh); overflow: auto; }
</style>
