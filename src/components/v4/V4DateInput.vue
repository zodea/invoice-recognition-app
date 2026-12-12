<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import AppIcon from '../AppIcon.vue';
import { calendarGrid, offsetIsoDate, parseFlexibleDate } from '../../lib/date-input.ts';

const props = withDefaults(defineProps<{
  modelValue?: string;
  placeholder?: string;
  showHint?: boolean;
  inputClass?: string;
  label?: string;
}>(), {
  modelValue: '',
  placeholder: 'YYYY-MM-DD',
  showHint: false,
  inputClass: '',
  label: '日期',
});

const emit = defineEmits<{
  'update:modelValue': [value: string];
}>();

const rootRef = ref<HTMLElement | null>(null);
const open = ref(false);
const draft = ref(props.modelValue || '');
const focused = ref(false);

watch(() => props.modelValue, val => {
  if (!focused.value) draft.value = val || '';
});

const parsed = computed(() => parseFlexibleDate(draft.value));

const viewYear = ref(new Date().getFullYear());
const viewMonth = ref(new Date().getMonth() + 1);

function syncCalendarFromValue() {
  const p = parseFlexibleDate(draft.value) || parseFlexibleDate(props.modelValue || '');
  if (p) {
    viewYear.value = p.year;
    viewMonth.value = p.month;
  } else {
    const now = new Date();
    viewYear.value = now.getFullYear();
    viewMonth.value = now.getMonth() + 1;
  }
}

const cells = computed(() => calendarGrid(viewYear.value, viewMonth.value));

function onInput(event: Event) {
  const val = (event.target as HTMLInputElement).value;
  draft.value = val;
  const p = parseFlexibleDate(val);
  if (p) {
    emit('update:modelValue', p.iso);
    viewYear.value = p.year;
    viewMonth.value = p.month;
  } else if (!val.trim()) {
    emit('update:modelValue', '');
  }
}

function onBlur() {
  focused.value = false;
  const p = parseFlexibleDate(draft.value);
  if (p) {
    draft.value = p.iso;
    emit('update:modelValue', p.iso);
  }
}

function toggleCalendar() {
  open.value = !open.value;
  if (open.value) syncCalendarFromValue();
}

function pick(iso: string) {
  draft.value = iso;
  emit('update:modelValue', iso);
  open.value = false;
}

function shiftMonth(delta: number) {
  let m = viewMonth.value + delta;
  let y = viewYear.value;
  if (m < 1) { m = 12; y--; }
  else if (m > 12) { m = 1; y++; }
  viewYear.value = y;
  viewMonth.value = m;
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
  <div ref="rootRef" class="v4-date-wrap">
    <div class="ifx rel">
      <input
        :value="draft"
        type="text"
        class="in mono"
        :class="inputClass"
        :placeholder="placeholder"
        :aria-label="label"
        @focus="focused = true"
        @blur="onBlur"
        @input="onInput"
        @keydown.enter.prevent="onBlur(); open = false"
        @keydown.escape="open = false"
      />
      <button
        type="button"
        class="sfx"
        title="打开日历选择日期"
        aria-label="打开日历"
        @click="toggleCalendar"
      >
        <AppIcon name="calendar" :size="16" />
      </button>

      <div v-if="open" class="cal" role="dialog" aria-label="选择日期">
        <div class="hd">
          <button type="button" class="v4-btn g s ico" aria-label="上个月" @click="shiftMonth(-1)">
            <AppIcon name="left" :size="14" />
          </button>
          <span>{{ viewYear }} 年 {{ viewMonth }} 月</span>
          <button type="button" class="v4-btn g s ico" aria-label="下个月" @click="shiftMonth(1)">
            <AppIcon name="right" :size="14" />
          </button>
        </div>
        <div class="g">
          <span v-for="w in ['一', '二', '三', '四', '五', '六', '日']" :key="w" class="w">{{ w }}</span>
          <button
            v-for="cell in cells"
            :key="cell.iso"
            type="button"
            :class="{ o: cell.outside, t: cell.iso === modelValue }"
            @click="pick(cell.iso)"
          >
            {{ cell.day }}
          </button>
        </div>
        <div class="qk">
          <button type="button" @click="pick(offsetIsoDate(0))">今天</button>
          <button type="button" @click="pick(offsetIsoDate(-1))">昨天</button>
          <button type="button" @click="pick(offsetIsoDate(-2))">前天</button>
        </div>
      </div>
    </div>
    <div v-if="showHint && (focused || open) && parsed" class="hint mt-1">
      已识别为 {{ parsed.iso }}（{{ parsed.weekday }}）· 可输入 1206、12.6、12-6、2026/12/6
    </div>
  </div>
</template>

<style scoped>
.v4-date-wrap {
  min-width: 0;
  width: 100%;
}
</style>
