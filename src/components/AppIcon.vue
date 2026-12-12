<script setup lang="ts">
withDefaults(defineProps<{ name?: string; size?: number | string }>(), { name: 'invoice', size: 18 });

type Shape =
  | { t: 'p'; d: string }
  | { t: 'r'; x: number; y: number; w: number; h: number; rx?: number }
  | { t: 'c'; cx: number; cy: number; r: number };

const p = (d: string): Shape => ({ t: 'p', d });
const r = (x: number, y: number, w: number, h: number, rx?: number): Shape => ({ t: 'r', x, y, w, h, rx });
const c = (cx: number, cy: number, rVal: number): Shape => ({ t: 'c', cx, cy, r: rVal });

const icons: Record<string, Shape[]> = {
  invoice: [p('M6 3h12v18l-3-2-3 2-3-2-3 2V3Z'), p('M9 7h6M9 11h6M9 15h3')],
  book: [p('M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20'), p('M9 7h6M9 11h4')],
  ledger: [p('M4 4h16v16H4z'), p('M4 9h16M9 9v11M14 9v11M4 14h16')],
  building: [p('M4 21V5h10v16M14 10h6v11M2 21h20'), p('M7 8h4M7 12h4M7 16h4M17 13v2M17 17v2')],
  payment: [p('M3 6h18v14H3z'), p('M3 10h18M6 16h4M7 3h10')],
  delivery: [p('M3 5h11v13H3zM14 10h4l3 4v4h-7'), p('M6 21a2 2 0 1 0 0-4 2 2 0 0 0 0 4M18 21a2 2 0 1 0 0-4 2 2 0 0 0 0 4')],
  supplier: [p('M3 21V10l6 3V7l6 3V3h6v18H3Z'), p('M6 17h2M11 17h2M17 14h1M17 17h1')],
  settings: [p('M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8'), p('M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M5 19l2-2M17 7l2-2')],
  upload: [p('M12 16V3M7 8l5-5 5 5'), p('M4 15v6h16v-6')],
  folder: [p('M3 6h7l2 3h9v11H3V6Z')],
  scan: [p('M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2'), p('M7 12h10')],
  alert: [p('M12 3 2 21h20L12 3Z'), p('M12 9v5M12 17v1')],
  check: [p('M5 12l4 4L19 6')],
  close: [p('m6 6 12 12M6 18 18 6')],
  rotate: [p('M21 12a9 9 0 1 1-3-6.7L21 8'), p('M21 3v5h-5')],
  text: [p('M4 6h16M4 12h16M4 18h10')],
  frame: [p('M4 4h6v6H4zM14 14h6v6h-6z'), p('M14 4h6M4 20h6')],
  left: [p('m15 18-6-6 6-6')],
  right: [p('m9 18 6-6-6-6')],
  chevronRight: [p('m9 18 6-6-6-6')],
  edit: [p('m15 4 5 5M4 20l5-1L21 7l-5-5L4 14v6Z')],
  link: [p('m10 14 4-4M8 16l-1 1a4 4 0 0 1-6-6l5-5a4 4 0 0 1 6 0M16 8l1-1a4 4 0 0 1 6 6l-5 5a4 4 0 0 1-6 0')],
  plus: [p('M12 5v14M5 12h14')],
  filter: [p('M3 5h18l-7 8v6l-4 2v-8L3 5Z')],
  pin: [p('M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z'), p('M12 13a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z')],
  sidebar: [p('M3 3h18v18H3z'), p('M9 3v18')],
  paperclip: [p('m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48')],
  clip: [p('m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48')],
  calendar: [r(3, 5, 18, 16, 2), p('M3 10h18M8 3v4M16 3v4')],
  calendarRange: [r(3, 5, 18, 16, 2), p('M3 10h18M8 3v4M16 3v4M7 14h4M13 17h4')],
  search: [c(11, 11, 7), p('m21 21-5-5')],
  down: [p('m6 9 6 6 6-6')],
  up: [p('m18 15-6-6-6 6')],
  image: [r(3, 4, 18, 16, 2), c(9, 10, 2), p('m21 17-5-5-9 8')],
  receipt: [p('M5 3h14v18l-2.5-1.5L14 21l-2-1.5L10 21l-2.5-1.5L5 21V3Z'), p('M9 8h6M9 12h6')],
  medical: [r(3, 5, 18, 15, 2), p('M12 9v7M8.5 12.5h7')],
  transfer: [p('M4 8h14l-4-4M20 16H6l4 4')],
  truck: [p('M3 6h11v10H3zM14 10h4l3 3v3h-7'), c(7, 18, 2), c(17, 18, 2)],
  eye: [p('M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z'), c(12, 12, 3)],
  more: [c(5, 12, 1), c(12, 12, 1), c(19, 12, 1)],
  trash: [p('M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15'), p('M10 10v7M14 10v7')],
  sort: [p('M7 4v16M3 8l4-4 4 4M17 20V4M13 16l4 4 4-4')],
  download: [p('M12 3v13M7 11l5 5 5-5'), p('M4 21h16')],
  printer: [p('M6 9V3h12v6'), r(3, 9, 18, 8, 2), p('M6 14h12v7H6z')],
  grid: [p('M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z')],
  list: [p('M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01')],
  user: [c(12, 8, 4), p('M4 21a8 8 0 0 1 16 0')],
  map: [p('M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z'), c(12, 10, 3)],
  refresh: [p('M21 12a9 9 0 1 1-3-6.7L21 8'), p('M21 3v5h-5')],
  archive: [r(3, 4, 18, 5, 1), p('M5 9v11h14V9M10 13h4')],
  tag: [p('M3 12V3h9l9 9-9 9-9-9Z'), c(8, 8, 1.5)],
  merge: [p('M6 3v6a6 6 0 0 0 6 6h6M18 15l-3-3M18 15l-3 3M6 21v-6')],
  hand: [p('M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z')],
  chart: [p('M4 3v18h17'), p('M8 17v-5M13 17V6M18 17V9')],
  pie: [p('M21 12A9 9 0 1 1 12 3v9Z'), p('M15 3.5A9 9 0 0 1 20.5 9H15Z')],
  wallet: [p('M3 7h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Zm0 0 2-3h12'), c(16, 13.5, 1.3)],
  external: [p('M14 3h7v7M21 3l-9 9M19 14v6H4V5h6')],
  minimap: [r(3, 3, 18, 18, 2), r(12, 12, 6, 6)],
  collapse: [p('m7 15 5-5 5 5')],
  camera: [p('M4 8h3l2-3h6l2 3h3v12H4z'), c(12, 13, 3.5)],
};
</script>

<template>
  <svg
    class="app-icon"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.7"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <template v-for="(shape, i) in (icons[name] || icons.invoice)" :key="i">
      <path v-if="shape.t === 'p'" :d="shape.d" />
      <rect v-else-if="shape.t === 'r'" :x="shape.x" :y="shape.y" :width="shape.w" :height="shape.h" :rx="shape.rx" />
      <circle v-else :cx="shape.cx" :cy="shape.cy" :r="shape.r" />
    </template>
  </svg>
</template>

<style scoped>
.app-icon {
  display: inline-block;
  vertical-align: middle;
  flex: none;
}
</style>
