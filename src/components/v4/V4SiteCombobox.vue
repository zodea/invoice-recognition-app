<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import AppIcon from '../AppIcon.vue';
import { directory, saveDirectory } from '../../lib/expense-directory.ts';
import { dailyJournalStore } from '../../lib/daily-journal-store.ts';
import { paymentStore } from '../../lib/payment-store.ts';

const props = withDefaults(defineProps<{
  modelValue?: string;
  placeholder?: string;
  ariaLabel?: string;
  allowCreate?: boolean;
}>(), {
  modelValue: '',
  placeholder: '搜索工地档案',
  ariaLabel: '使用工地',
  allowCreate: true,
});

const emit = defineEmits<{
  'update:modelValue': [value: string];
  select: [value: string];
}>();

const rootRef = ref<HTMLElement | null>(null);
const open = ref(false);
const query = ref(props.modelValue || '');

watch(() => props.modelValue, val => {
  if (!open.value) query.value = val || '';
});

const monthPrefix = computed(() => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
});

const monthlyCountMap = computed(() => {
  const map = new Map<string, number>();
  for (const row of [...dailyJournalStore.rows, ...paymentStore.rows]) {
    if (!row.project || !(row.date || '').startsWith(monthPrefix.value)) continue;
    map.set(row.project, (map.get(row.project) || 0) + 1);
  }
  return map;
});

const trimmed = computed(() => query.value.trim());

const matchedProjects = computed(() => {
  const q = trimmed.value.toLowerCase();
  const list = directory.projects;
  if (!q) return list;
  return list.filter(name => name.toLowerCase().includes(q));
});

const matchedAliases = computed(() => {
  const q = trimmed.value.toLowerCase();
  if (!q) return [];
  return directory.aliases.filter(
    a => a.kind === 'projects' && a.name.toLowerCase().includes(q)
  );
});

const exactExists = computed(() => {
  const q = trimmed.value.toLowerCase();
  if (!q) return true;
  return directory.projects.some(name => name.toLowerCase() === q);
});

function highlightParts(text: string): { text: string; hit: boolean }[] {
  const q = trimmed.value;
  if (!q) return [{ text, hit: false }];
  const idx = text.toLowerCase().indexOf(q.toLowerCase());
  if (idx < 0) return [{ text, hit: false }];
  return [
    { text: text.slice(0, idx), hit: false },
    { text: text.slice(idx, idx + q.length), hit: true },
    { text: text.slice(idx + q.length), hit: false },
  ].filter(part => part.text);
}

function projectMetaHint(name: string): string {
  const status = directory.projectMeta?.[name]?.status;
  const count = monthlyCountMap.value.get(name) || 0;
  if (count > 0) return `本月 ${count} 笔`;
  return status || '';
}

function choose(name: string) {
  query.value = name;
  emit('update:modelValue', name);
  emit('select', name);
  open.value = false;
}

function createAndChoose() {
  const name = trimmed.value;
  if (!name) return;
  if (!directory.projects.includes(name)) {
    saveDirectory({
      ...directory,
      projects: [...directory.projects, name],
      deletedArchives: directory.deletedArchives.filter(r => r.kind !== 'projects' || r.value !== name),
    });
  }
  choose(name);
}

function onInput(event: Event) {
  query.value = (event.target as HTMLInputElement).value;
  open.value = true;
  emit('update:modelValue', query.value);
}

function onDocClick(event: MouseEvent) {
  if (open.value && rootRef.value && !rootRef.value.contains(event.target as Node)) {
    open.value = false;
  }
}

onMounted(() => document.addEventListener('mousedown', onDocClick));
onBeforeUnmount(() => document.removeEventListener('mousedown', onDocClick));
</script>

<template>
  <div ref="rootRef" class="ifx rel">
    <input
      :value="query"
      type="text"
      class="in"
      :placeholder="placeholder"
      :aria-label="ariaLabel"
      role="combobox"
      :aria-expanded="open"
      @focus="open = true"
      @input="onInput"
      @keydown.escape="open = false"
      @keydown.enter.prevent="matchedProjects[0] ? choose(matchedProjects[0]) : (allowCreate && !exactExists ? createAndChoose() : open = false)"
    />
    <span class="sfx" aria-hidden="true" @click="open = !open">
      <AppIcon name="search" :size="16" />
    </span>

    <div v-if="open" class="dd" role="listbox">
      <div class="gh">工地档案 · 匹配 {{ matchedProjects.length }} 个</div>
      <button
        v-for="name in matchedProjects.slice(0, 12)"
        :key="name"
        type="button"
        class="op"
        :class="{ on: name === modelValue }"
        role="option"
        :aria-selected="name === modelValue"
        @click="choose(name)"
      >
        <AppIcon name="map" :size="15" />
        <span>
          <template v-for="(part, idx) in highlightParts(name)" :key="idx">
            <mark v-if="part.hit">{{ part.text }}</mark>
            <template v-else>{{ part.text }}</template>
          </template>
        </span>
        <small v-if="projectMetaHint(name)">{{ projectMetaHint(name) }}</small>
      </button>

      <template v-if="matchedAliases.length">
        <div class="gh">别名命中</div>
        <button
          v-for="alias in matchedAliases"
          :key="alias.name + '->' + alias.target"
          type="button"
          class="op"
          role="option"
          @click="choose(alias.target)"
        >
          <AppIcon name="tag" :size="15" />
          <span>“{{ alias.name }}” → {{ alias.target }}</span>
        </button>
      </template>

      <button
        v-if="allowCreate && trimmed && !exactExists"
        type="button"
        class="ft"
        @click="createAndChoose"
      >
        + 新建工地「{{ trimmed }}」并写入档案
      </button>
    </div>
  </div>
</template>
