<script setup lang="ts">
import { Atom } from '@vuetify/v0'
import type { VNode } from 'vue'
import type { TagTone } from './options'

withDefaults(defineProps<{ tone?: TagTone }>(), { tone: 'neutral' })
defineSlots<{ default(): VNode[] }>()
const classes: Record<TagTone, string> = {
  neutral: 'ui-badge-neutral', brand: 'ui-badge-brand', ok: 'ui-badge-ok',
  warn: 'ui-badge-warn', danger: 'ui-badge-danger',
  blue: 'ui-badge-brand', green: 'ui-badge-ok', amber: 'ui-badge-warn', red: 'ui-badge-danger',
}
</script>

<template>
  <Atom as="span" class="ui-tag" :class="[classes[tone], 'ui-tag--' + tone]"><slot /></Atom>
</template>
