<script setup lang="ts">
import type { CurrentInvoice, WorkspaceStatus } from '../lib/invoice-ui-types.ts';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import AppIcon from './AppIcon.vue';
import { invoiceActions, invoiceStore } from '../invoiceStore.ts';
import { directory, saveDirectory } from '../lib/expense-directory.ts';
import { downloadBytes } from '../lib/file-utils.ts';
import { toast } from '../lib/toast.ts';

const props = defineProps<{ invoice?: CurrentInvoice | null; status?: WorkspaceStatus; empty?: boolean }>();
const emit = defineEmits<{
  'adopt-paper-total': [reason: string];
  remove: [id: string];
  classify: [id: string, kind: '其他票据' | '重核发票' | '行程及费用明细' | '付款凭证附件'];
}>();

const page = ref(0);
const zoomPercent = ref(100);
const showRegions = ref(false);
const showText = ref(false);
const showMinimap = ref(true);
const menuOpen = ref(false);
const menuRef = ref<HTMLElement | null>(null);

const pages = computed(() => props.invoice?.renderedPages || []);
watch(() => props.invoice?.id, () => {
  page.value = 0;
  showRegions.value = false;
  showText.value = false;
  menuOpen.value = false;
});
watch(() => pages.value.length, count => {
  if (page.value >= count) page.value = Math.max(0, count - 1);
});

const buyerNotInArchive = computed(() => {
  const buyer = props.invoice?.fields?.buyer?.trim();
  if (!buyer || !directory.buyers.length) return false;
  return !directory.buyers.includes(buyer);
});

function addBuyerToArchive() {
  const buyer = props.invoice?.fields?.buyer?.trim();
  if (!buyer || directory.buyers.includes(buyer)) return;
  saveDirectory({
    ...directory,
    buyers: [...directory.buyers, buyer],
    deletedArchives: directory.deletedArchives.filter(r => r.kind !== 'buyers' || r.value !== buyer),
  });
  toast(`已将「${buyer}」加入购买方档案`);
}

async function saveOriginalFile() {
  const inv = props.invoice;
  if (!inv?.blob) return;
  const bytes = new Uint8Array(await inv.blob.arrayBuffer());
  downloadBytes(bytes, inv.name || '发票原件.pdf', inv.blob.type || 'application/octet-stream');
  menuOpen.value = false;
}

function onDocClick(event: MouseEvent) {
  if (menuOpen.value && menuRef.value && !menuRef.value.contains(event.target as Node)) {
    menuOpen.value = false;
  }
}
onMounted(() => document.addEventListener('mousedown', onDocClick));
onBeforeUnmount(() => document.removeEventListener('mousedown', onDocClick));
</script>

<template>
  <UiDocumentViewport
    v-model:zoom="zoomPercent"
    :ready="!!invoice && !!pages[page]"
    :minimap-src="showMinimap ? pages[page] : undefined"
    :reset-zoom-key="invoice?.id"
    :reset-key="page + ':' + (invoice?.rotation || 0)"
    class="card viewer rel invoice-document"
    page-class="grid grid-cols-[minmax(0,1fr)] [&>*]:[grid-area:1/1] [&>*]:min-w-0"
    canvas-class="v4-doc-canvas"
    label="票面预览，按住拖动平移，使用工具栏缩放"
  >
    <template #toolbar="{ changeZoom, resetZoom }">
      <div class="ch" style="padding:12px 16px">
        <div style="min-width:0">
          <h3>原件预览</h3>
          <small v-if="invoice">
            <MiddleEllipsis :text="invoice.name" :tail="14" /> · {{ pages.length ? `${page + 1}/${pages.length}` : '0/0' }} 页
          </small>
        </div>
        <span class="sp1"></span>
        <div v-if="invoice" class="tgrp" role="group" aria-label="预览与识别操作">
          <button
            type="button"
            :disabled="invoice.rendering || invoiceStore.busy || invoice.status === 'running'"
            @click="invoiceActions.recognizeOne(invoice, { force: invoice.status === 'done' || invoice.status === 'error' })"
          >
            <AppIcon name="scan" :size="15" />{{ invoice.status === 'running' ? '识别中…' : '重识别' }}
          </button>
          <button
            v-if="invoice.rawText"
            type="button"
            :class="{ on: showText }"
            :aria-expanded="showText"
            @click="showText = !showText"
          >
            <AppIcon name="text" :size="15" />文本
          </button>
          <button
            type="button"
            :disabled="invoice.rendering || ['queued', 'running'].includes(invoice.previewStatus)"
            @click="invoiceActions.rotateInvoice(invoice)"
          >
            <AppIcon name="rotate" :size="15" />旋转<span v-if="invoice.rotation"> {{ invoice.rotation }}°</span>
          </button>
          <button
            type="button"
            :class="{ on: showRegions }"
            :disabled="invoice.status !== 'done'"
            :aria-pressed="showRegions"
            @click="showRegions = !showRegions"
          >
            <AppIcon name="frame" :size="15" />区域
          </button>
        </div>

        <div v-if="invoice" ref="menuRef" class="rel">
          <button
            type="button"
            class="v4-btn s ico"
            :class="{ l: menuOpen }"
            style="width:32px"
            title="更多：移除、标记…"
            aria-label="更多操作"
            @click="menuOpen = !menuOpen"
          >
            <AppIcon name="more" :size="16" />
          </button>
          <div v-if="menuOpen" class="v4-menu" role="menu">
            <button type="button" class="mi2" role="menuitem" @click="emit('classify', invoice.id, '行程及费用明细'); menuOpen = false">
              <AppIcon name="clip" :size="16" />作为发票附件保存
            </button>
            <button type="button" class="mi2" role="menuitem" @click="emit('classify', invoice.id, '其他票据'); menuOpen = false">
              <AppIcon name="receipt" :size="16" />标记为其他票据
            </button>
            <button type="button" class="mi2" role="menuitem" @click="emit('classify', invoice.id, '付款凭证附件'); menuOpen = false">
              <AppIcon name="wallet" :size="16" />保存为付款凭证
            </button>
            <button
              v-if="invoice.lastRecognition?.remainingPages?.length"
              type="button"
              class="mi2"
              role="menuitem"
              @click="invoiceActions.recognizeOne(invoice, { remaining: true }); menuOpen = false"
            >
              <AppIcon name="scan" :size="16" />补扫剩余页面（{{ invoice.lastRecognition.remainingPages.length }}）
            </button>
            <div class="sep"></div>
            <button type="button" class="mi2" role="menuitem" @click="saveOriginalFile">
              <AppIcon name="download" :size="16" />另存原件
            </button>
            <div class="sep"></div>
            <button type="button" class="mi2 d" role="menuitem" @click="emit('remove', invoice.id); menuOpen = false">
              <AppIcon name="trash" :size="16" />从本批移除<small>Del</small>
            </button>
          </div>
        </div>
      </div>

      <!-- 警告横幅 -->
      <div v-if="status?.reason || buyerNotInArchive" class="v4-banner" role="status">
        <AppIcon name="alert" :size="16" />
        <span>
          <b>{{ status?.label || '需要核对' }}</b>
          <span class="ml-2">{{ status?.reason || '购买方不在档案' }}</span>
        </span>
        <span class="sp1"></span>
        <button v-if="buyerNotInArchive" type="button" class="v4-btn s" @click="addBuyerToArchive">加入档案</button>
        <button v-else-if="invoice?.status === 'error'" type="button" class="v4-btn s" :disabled="invoiceStore.busy" @click="invoiceActions.recognizeOne(invoice, { force: true })">重新识别</button>
        <button v-else-if="invoice?.duplicateReason" type="button" class="v4-btn s" @click="emit('remove', invoice.id)">移除当前票据</button>
        <button v-else-if="status?.netDifference" type="button" class="v4-btn s" @click="emit('adopt-paper-total', status.reason)">采用票面价税合计</button>
      </div>

      <section v-if="showText && invoice?.rawText" id="invoice-recognized-text" class="document-text" aria-label="识别文本">
        <pre>{{ invoice.rawText }}</pre>
      </section>

      <!-- 悬浮缩放与翻页栏 -->
      <div v-if="invoice && pages.length" class="floatbar">
        <button type="button" aria-label="缩小" @click="changeZoom(-25)">−</button>
        <button type="button" class="mono" title="复位缩放" @click="resetZoom">{{ zoomPercent }}%</button>
        <button type="button" aria-label="放大" @click="changeZoom(25)">＋</button>
        <span class="dv"></span>
        <button type="button" @click="resetZoom">适宽</button>
        <button type="button" :title="showMinimap ? '隐藏鸟瞰图' : '显示鸟瞰图'" @click="showMinimap = !showMinimap">
          <AppIcon name="minimap" :size="15" />
        </button>
        <span class="dv"></span>
        <button type="button" :disabled="page === 0" aria-label="上一页" @click="page--"><AppIcon name="left" :size="15" /></button>
        <span class="mono fs12 px-1">{{ page + 1 }} / {{ pages.length }}</span>
        <button type="button" :disabled="page >= pages.length - 1" aria-label="下一页" @click="page++"><AppIcon name="right" :size="15" /></button>
      </div>
    </template>

    <template v-if="invoice" #default>
      <DocumentImage
        :file="invoice.blob"
        :name="invoice.name"
        :src="pages[page]"
        :page-number="page + 1"
        :rotation="invoice.rotation"
        style="width:100%"
        :alt="`发票预览：${invoice.name}，第 ${page + 1} 页`"
        draggable="false"
        @dragstart.prevent
      />
      <RecognitionOverlay
        v-if="showRegions"
        :fields="{ ...invoice.fields }"
        :regions="invoice.recognitionRegions"
        :page="page"
        :rotation="invoice.rotation"
      />
    </template>

    <template #empty>
      <div class="empty">
        <strong>{{ invoice?.rendering || invoice?.previewStatus === 'running' || invoice?.previewStatus === 'queued' ? '正在加载票面…' : invoice ? '暂无票面预览' : empty ? '还没有导入票据' : '请选择发票' }}</strong>
        <span v-if="empty" class="fs12">将 PDF、图片或文件夹拖入窗口，或使用上方导入区。</span>
      </div>
    </template>
  </UiDocumentViewport>
</template>

<style scoped>
.viewer {
  min-height: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
}
.v4-banner {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 12px 16px 0;
  padding: 10px 14px;
  border-radius: 10px;
  background: var(--wnb);
  border: 1px solid var(--wnl);
  color: var(--wn);
  font-size: 12.5px;
  flex: none;
}
:deep(.v4-doc-canvas) {
  flex: 1;
  min-height: 0;
  margin: 14px 16px 16px;
  border-radius: 12px;
  background: #eef1f5 radial-gradient(#dfe4ea 1px, transparent 1px) 0 0 / 16px 16px;
  overflow: auto;
  display: flex;
  align-items: flex-start;
  padding: 18px 18px 64px;
}
:deep(.v4-doc-canvas img) {
  display: block;
  margin: auto;
  background: #fff;
  box-shadow: 0 10px 30px -10px #0f172a40, 0 2px 6px #0f172a14;
}
.v4-menu {
  position: absolute;
  right: 0;
  top: calc(100% + 6px);
  z-index: 40;
  width: 230px;
  background: #fff;
  border: 1px solid var(--bd);
  border-radius: 12px;
  box-shadow: 0 18px 40px -14px #0f172a55;
  padding: 6px;
}
.v4-menu .mi2 {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 9px 10px;
  border-radius: 8px;
  font-size: 13px;
  border: 0;
  background: transparent;
  text-align: left;
  cursor: pointer;
  color: var(--tx);
}
.v4-menu .mi2:hover { background: #f5f7fa; }
.v4-menu .mi2 small { margin-left: auto; color: var(--tx3); font-size: 11px; }
.v4-menu .sep { height: 1px; background: var(--bd2); margin: 5px 0; }
.v4-menu .d { color: var(--er); }
.document-text { padding: 10px 16px; background: #f8fafc; border-bottom: 1px solid var(--bd2); flex: none; }
.document-text pre { margin: 0; max-height: 160px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; font-size: 12px; }
</style>
