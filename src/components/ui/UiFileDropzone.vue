<script setup lang="ts">
import { Button } from '@vuetify/v0'
import { computed, ref } from 'vue'
import type { ButtonHTMLAttributes, VNode } from 'vue'
import { filesFromDrop } from '../../lib/upload.ts'
import { isSystemFile } from '../../lib/fileIntake.ts'

const props = withDefaults(defineProps<{
  accept: string, multiple?: boolean, folders?: boolean, disabled?: boolean, filterAccept?: boolean,
  label?: string, pickFolder?: () => Promise<readonly File[] | null>, canDrop?: (data: DataTransfer) => boolean,
}>(), { label: '选择文件', filterAccept: true })
const emit = defineEmits<{ files: [files: File[]], invalid: [reason: string] }>()
defineSlots<{ default?(controls: {
  pickFiles(): void, pickDirectory(): void, over: boolean, rejected: boolean, reading: boolean
}): VNode[] }>()
const picker = ref<HTMLInputElement | null>(null), folder = ref<HTMLInputElement | null>(null)
const over = ref(false), rejected = ref(false), reading = ref(false)
const locked = computed(() => props.disabled || reading.value)
const tokens = computed(() => props.accept.toLowerCase().split(',').map(s => s.trim()).filter(Boolean))
function supported(file: File) {
  return !props.filterAccept || !tokens.value.length || tokens.value.some(t => t.startsWith('.')
    ? file.name.toLowerCase().endsWith(t) : t.endsWith('/*') ? file.type.startsWith(t.slice(0, -1)) : file.type === t)
}
function submit(files: readonly File[]) {
  if (props.disabled) return
  const selected = files.filter(file => !isSystemFile(file.name) && supported(file))
  if (!selected.length) emit('invalid', '请选择支持的文件：' + props.accept)
  else if (!props.multiple && selected.length !== 1) emit('invalid', '此处请一次导入一个文件。')
  else emit('files', selected)
}
function pickFiles() { if (!locked.value) picker.value?.click() }
async function read(source: () => Promise<readonly File[] | null>) {
  if (locked.value) return
  reading.value = true
  try {
    const files = await source()
    if (files?.length) submit(files)
  } catch (error) { emit('invalid', '读取文件失败：' + (error instanceof Error ? error.message : String(error))) }
  finally { reading.value = false }
}
function pickDirectory() {
  if (locked.value || !props.folders) return
  if (props.pickFolder) void read(props.pickFolder)
  else folder.value?.click()
}
function picked(event: Event) {
  if (!(event.currentTarget instanceof HTMLInputElement)) return
  const files = Array.from(event.currentTarget.files ?? [])
  event.currentTarget.value = ''
  if (!locked.value && files.length) submit(files)
}
function drag(event: DragEvent) {
  if (!event.dataTransfer?.types.includes('Files')) return
  event.preventDefault()
  event.stopPropagation()
  over.value = true
  rejected.value = locked.value || props.canDrop?.(event.dataTransfer) === false
  event.dataTransfer.dropEffect = rejected.value ? 'none' : 'copy'
}
function leave(event: DragEvent) {
  if (event.currentTarget instanceof Node && event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return
  over.value = false
  rejected.value = false
}
function drop(event: DragEvent) {
  if (!event.dataTransfer?.types.includes('Files')) return
  event.preventDefault()
  event.stopPropagation()
  over.value = false
  rejected.value = false
  const data = event.dataTransfer
  void read(() => filesFromDrop(data))
}
const directoryAttrs = { type: 'file' as const, webkitdirectory: '' }
const fileButton = computed(() => ({ type: 'button', onClick: pickFiles } satisfies ButtonHTMLAttributes))
const folderButton = computed(() => ({ type: 'button', onClick: pickDirectory } satisfies ButtonHTMLAttributes))
</script>

<template>
  <div :data-over="over || undefined" :data-rejected="rejected || undefined" @dragenter="drag" @dragover="drag" @dragleave="leave" @drop="drop">
    <input ref="picker" type="file" hidden :disabled="locked" :accept="accept" :multiple="multiple" @change="picked" />
    <input v-if="folders" ref="folder" v-bind="directoryAttrs" hidden multiple :disabled="locked" @change="picked" />
    <slot :pick-files="pickFiles" :pick-directory="pickDirectory" :over="over" :rejected="rejected" :reading="reading">
      <span class="text-xs text-ink-secondary">{{ over ? '松开以读取文件' : multiple || folders ? '拖入文件或文件夹' : '拖入一个文件' }}</span>
      <Button.Root v-bind="fileButton" class="btn" :disabled="locked">{{ label }}</Button.Root>
      <Button.Root v-if="folders" v-bind="folderButton" class="btn" :disabled="locked">选择文件夹</Button.Root>
    </slot>
  </div>
</template>
