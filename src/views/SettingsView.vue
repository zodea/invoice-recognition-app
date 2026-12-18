<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { invoke } from '@tauri-apps/api/core';
import OcrZoneTemplateEditor from '../components/OcrZoneTemplateEditor.vue';
import { invoiceStore } from '../invoiceStore.ts';
import { appSettings, saveAppSettings, vlConfigured } from '../lib/app-settings.ts';
import { GROUP_DIMENSIONS } from '../lib/invoice-export-package.ts';
import { clearInvoiceArchiveDirectory, computeArchiveTarget, pickInvoiceArchiveDirectory } from '../lib/invoice-local-archive.ts';
import { flushLocalData } from '../lib/local-data.ts';
import { DEFAULT_OCR_REGION_RULES, normalizeOcrRegionRules, parseKeywordList } from '../lib/ocr-region-rules.ts';
import { vlParseDocument } from '../lib/ocr-vl.ts';
import { toast, toastError, toastInfo } from '../lib/toast.ts';

type SettingsTab = 'data' | 'archive' | 'ocr' | 'cloud';

const props = withDefaults(defineProps<{ active?: boolean }>(), { active: true });

const SETTINGS_TABS: { id: SettingsTab; label: string; desc: string }[] = [
  { id: 'data', label: '数据与备份', desc: '本地数据目录、完整备份与恢复' },
  { id: 'archive', label: '归档与提醒', desc: '发票自动归档命名模板与大额提醒' },
  { id: 'ocr', label: '识别版式规范', desc: '本地引擎状态、块内拆解与可视化框选工作台' },
  { id: 'cloud', label: '云识别配置', desc: '手写送货单云端大模型 API 与连接测试' },
];

const activeTab = ref<SettingsTab>('data');
const testing = ref(false);
const pickingDirectory = ref(false);
const localEngineInfo = ref<{ available: boolean; provider?: string; engine?: string; error?: string } | null>(null);

const archiveDraft = ref(archiveOptions());
const ocrRulesDraft = ref(ocrRuleOptions());

const enabledZoneCount = computed(() => (appSettings.ocrRegionRules?.zones || []).filter(z => z.enabled).length);
const inlineSplitCount = computed(() => (appSettings.ocrRegionRules?.inlineSplits || []).filter(s => s.enabled).length);
const composeRuleCount = computed(() => (appSettings.ocrRegionRules?.composeRules || []).filter(c => c.enabled).length);

const batchSamples = computed(() =>
  (invoiceStore.invoices || [])
    .filter(item => Array.isArray(item.recognitionRegions) && item.recognitionRegions.length > 0)
    .slice(0, 30)
    .map(item => ({
      id: item.id,
      title: item.name,
      imageSrc: item.renderedPages?.[0] || null,
      regions: item.recognitionRegions,
    }))
);

function archiveOptions() {
  return {
    autoSync: appSettings.invoiceArchiveAutoSync,
    filenameTemplate: appSettings.invoiceFilenameTemplate,
    dims: [...appSettings.invoiceArchiveDims],
    threshold: String(appSettings.majorSupplierThreshold),
  };
}

function ocrRuleOptions() {
  const cur = normalizeOcrRegionRules(appSettings.ocrRegionRules);
  return {
    mergeVerticalLabels: cur.mergeVerticalLabels,
    isolateTableAndNumbers: cur.isolateTableAndNumbers,
    mergeWrappedParagraphs: cur.mergeWrappedParagraphs,
    splitLabelValue: Boolean(cur.splitLabelValue),
    extraSplitText: cur.extraSplitKeywords.join('，'),
    extraSpacedText: cur.extraSpacedLabels.join('，'),
  };
}

async function refreshLocalEngineStatus() {
  if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) return;
  try {
    localEngineInfo.value = await invoke<{ available: boolean; provider?: string; engine?: string; error?: string }>('local_ocr_status');
  } catch {
    localEngineInfo.value = null;
  }
}

watch(() => props.active, active => {
  if (!active) return;
  archiveDraft.value = archiveOptions();
  ocrRulesDraft.value = ocrRuleOptions();
  void refreshLocalEngineStatus();
}, { immediate: true });

onMounted(() => {
  void refreshLocalEngineStatus();
});

const examplePath = computed(() => computeArchiveTarget({
  seller: '远山建材',
  buyer: '新城建设',
  project: '东区工地',
  date: '2026-05-08',
  number: '26000000000000001234',
  total: 6800,
  taxKind: '普通发票',
}, archiveDraft.value).relativePath);

function toggleDimension(key: string) {
  const dims = archiveDraft.value.dims;
  archiveDraft.value.dims = dims.includes(key) ? dims.filter(dim => dim !== key) : [...dims, key];
}

async function changeDirectory(clear = false) {
  pickingDirectory.value = true;
  try {
    if (clear) await clearInvoiceArchiveDirectory();
    else await pickInvoiceArchiveDirectory();
    await flushLocalData();
  } catch (error) {
    toastError(error instanceof Error ? error.message : String(error));
  } finally {
    pickingDirectory.value = false;
  }
}

async function save(template?: string) {
  appSettings.vlApiUrl = (appSettings.vlApiUrl || '').trim();
  appSettings.vlToken = (appSettings.vlToken || '').trim();
  try {
    saveAppSettings(template);
    await flushLocalData();
    toast('设置已保存到本地。');
    return true;
  } catch (e) {
    toastError(String((e instanceof Error ? e.message : String(e)) || e));
    return false;
  }
}

async function saveArchiveOptions() {
  const { autoSync, filenameTemplate, dims, threshold } = archiveDraft.value;
  const amount = Number(threshold);
  if (!String(threshold).trim() || !Number.isFinite(amount) || amount < 0) {
    toastError('请输入大于或等于 0 的金额');
    return;
  }
  Object.assign(appSettings, {
    invoiceArchiveAutoSync: autoSync,
    invoiceArchiveDims: [...dims],
    majorSupplierThreshold: amount,
  });
  if (await save(filenameTemplate)) archiveDraft.value = archiveOptions();
}

async function saveOcrRules() {
  const existing = normalizeOcrRegionRules(appSettings.ocrRegionRules);
  appSettings.ocrRegionRules = normalizeOcrRegionRules({
    ...existing,
    mergeVerticalLabels: ocrRulesDraft.value.mergeVerticalLabels,
    isolateTableAndNumbers: ocrRulesDraft.value.isolateTableAndNumbers,
    mergeWrappedParagraphs: ocrRulesDraft.value.mergeWrappedParagraphs,
    splitLabelValue: ocrRulesDraft.value.splitLabelValue,
    extraSplitKeywords: parseKeywordList(ocrRulesDraft.value.extraSplitText),
    extraSpacedLabels: parseKeywordList(ocrRulesDraft.value.extraSpacedText),
  });
  if (await save()) ocrRulesDraft.value = ocrRuleOptions();
}

async function resetOcrRules() {
  appSettings.ocrRegionRules = normalizeOcrRegionRules(DEFAULT_OCR_REGION_RULES);
  if (await save()) ocrRulesDraft.value = ocrRuleOptions();
}

async function testConnection() {
  if (!await save()) return;
  if (!vlConfigured()) {
    toastError('请先填写 API 地址（https 开头）和访问令牌。');
    return;
  }
  testing.value = true;
  try {
    const c = document.createElement('canvas');
    c.width = 220;
    c.height = 90;
    const x = c.getContext('2d');
    if (!x) throw new Error('无法生成连接测试图片');
    x.fillStyle = '#fff';
    x.fillRect(0, 0, 220, 90);
    x.fillStyle = '#000';
    x.font = '32px sans-serif';
    x.fillText('测试123', 30, 55);
    const blob = await new Promise<Blob>((resolve, reject) =>
      c.toBlob(value => (value ? resolve(value) : reject(new Error('图片编码失败'))), 'image/png')
    );
    const res = await vlParseDocument({ blob });
    const text = (res.markdownPages || []).join(' ').replace(/\s+/g, '');
    if (text.includes('测试') || text.includes('123')) toast(`连接成功 ✓ 云识别返回：「${text.slice(0, 30)}」`);
    else toastInfo(`已连通，返回内容：「${text.slice(0, 40) || '(空)'}」`);
  } catch (e) {
    toastError(String(e instanceof Error ? e.message : String(e)));
  } finally {
    testing.value = false;
  }
}
</script>

<template>
  <section class="settings-page" aria-label="系统设置">
    <!-- Fixed top page header + 4 tabs -->
    <header class="settings-header">
      <div class="flex flex-wrap items-center gap-2.5">
        <div class="min-w-0">
          <div class="flex items-center gap-2">
            <h1 class="m-0 text-lg font-700 text-ink">系统设置</h1>
            <span class="ui-badge-brand font-mono">v0.5.0</span>
          </div>
          <p class="m-0 mt-0.5 text-xs text-ink-soft">
            {{ SETTINGS_TABS.find(t => t.id === activeTab)?.desc }}
          </p>
        </div>

        <nav class="settings-tabs ml-auto" role="tablist" aria-label="设置分类">
          <button
            v-for="tab in SETTINGS_TABS"
            :key="tab.id"
            type="button"
            role="tab"
            class="settings-tab-btn"
            :class="{ on: activeTab === tab.id }"
            :aria-selected="activeTab === tab.id"
            @click="activeTab = tab.id"
          >
            {{ tab.label }}
          </button>
        </nav>
      </div>
    </header>

    <!-- Independently scrollable tab content -->
    <div class="settings-body">
      <!-- Tab 1: 本地数据与备份 -->
      <div v-if="activeTab === 'data'" class="settings-narrow">
        <LocalDataPanel />
      </div>

      <!-- Tab 2: 归档与提醒 -->
      <div v-else-if="activeTab === 'archive'" class="settings-narrow">
        <form class="panel p-4 flex flex-col gap-3" @submit.prevent="saveArchiveOptions">
          <h2 class="m-0 text-sm font-700">本地发票自动归档与大额分供方</h2>
          <div class="field-label">
            本地归档目录
            <div class="flex flex-wrap items-center gap-2 mt-1">
              <span class="text-xs break-all text-ink">{{ appSettings.invoiceArchiveDir || '尚未选择目录' }}</span>
              <button type="button" class="btn px-2.5 py-1 text-xs" :disabled="pickingDirectory" @click="changeDirectory()">选择目录</button>
              <button v-if="appSettings.invoiceArchiveDir" type="button" class="btn px-2.5 py-1 text-xs" :disabled="pickingDirectory" @click="changeDirectory(true)">清除</button>
            </div>
          </div>
          <label class="flex items-center gap-2 text-sm text-ink">
            <input v-model="archiveDraft.autoSync" type="checkbox" />
            保存及修改发票后自动按模板同步本地文件名
          </label>
          <label class="field-label">
            文件名模板
            <input v-model="archiveDraft.filenameTemplate" class="field-input" aria-describedby="archive-tokens" />
          </label>
          <p id="archive-tokens" class="m-0 text-xs text-ink-soft">可用字段　{销售方}　{日期}　{金额}　{购买方}　{发票号码}　{工地}</p>
          <fieldset class="border-0 p-0 m-0">
            <legend class="field-label mb-1.5">子目录层级（按选择顺序）</legend>
            <div class="flex flex-wrap gap-1.5">
              <button
                v-for="dim in GROUP_DIMENSIONS"
                :key="dim.key"
                type="button"
                :aria-pressed="archiveDraft.dims.includes(dim.key)"
                :class="archiveDraft.dims.includes(dim.key) ? 'btn-primary' : 'btn'"
                class="rounded-full px-2.5 py-1 text-xs"
                @click="toggleDimension(dim.key)"
              >
                {{ dim.key === 'type' ? '发票类型' : dim.label }}
              </button>
            </div>
          </fieldset>
          <p class="m-0 text-xs break-all rounded-md bg-surface px-3 py-2 border border-line">
            <span class="text-ink-soft">归档预览：</span>
            <output class="font-mono text-ink">{{ examplePath }}</output>
          </p>
          <label class="field-label">
            大额分供方提示门槛（元）
            <input v-model="archiveDraft.threshold" class="field-input max-w-60" type="number" min="0" step="any" required />
          </label>
          <div class="pt-1">
            <button type="submit" class="btn-primary px-3.5 py-1.5 text-xs">保存归档与提示设置</button>
          </div>
        </form>
      </div>

      <!-- Tab 3: 识别版式规范（全宽空间 + 直接内嵌可视化工作台） -->
      <div v-else-if="activeTab === 'ocr'" class="settings-wide">
        <form class="panel p-3.5 flex flex-col gap-2.5" @submit.prevent="saveOcrRules">
          <div class="flex flex-wrap items-center gap-2">
            <h2 class="m-0 text-sm font-700">识别基础规则与引擎状态</h2>
            <span v-if="localEngineInfo?.available" class="ui-badge-ok">
              本地引擎就绪 · {{ localEngineInfo.provider || 'DirectML/CPU' }}
            </span>
            <span class="ui-badge-neutral">已启用 {{ enabledZoneCount }} 个版式区域</span>
            <span v-if="inlineSplitCount" class="ui-badge-warn">{{ inlineSplitCount }} 条块内拆解</span>
            <span v-if="composeRuleCount" class="ui-badge-brand">{{ composeRuleCount }} 条自定义组合</span>
            <div class="ml-auto flex items-center gap-2">
              <button type="submit" class="btn-primary px-3 py-1 text-xs">保存基础开关</button>
              <button type="button" class="btn px-3 py-1 text-xs" @click="resetOcrRules">恢复默认规范</button>
            </div>
          </div>

          <div class="grid grid-cols-2 lt-md:grid-cols-1 gap-x-6 gap-y-1.5 text-xs text-ink">
            <label class="flex items-center gap-2 cursor-pointer">
              <input v-model="ocrRulesDraft.mergeVerticalLabels" type="checkbox" />
              合并竖排中文栏头（如 购/买/方/信/息 → 购买方信息）
            </label>
            <label class="flex items-center gap-2 cursor-pointer">
              <input v-model="ocrRulesDraft.isolateTableAndNumbers" type="checkbox" />
              隔离明细表头与数字/单位单元格（防止 数量/单价/金额/税率 误连）
            </label>
            <label class="flex items-center gap-2 cursor-pointer">
              <input v-model="ocrRulesDraft.mergeWrappedParagraphs" type="checkbox" />
              合并同栏折行连续段落（如两行长公司名、折行备注与账号）
            </label>
            <label class="flex items-center gap-2 cursor-pointer">
              <input v-model="ocrRulesDraft.splitLabelValue" type="checkbox" />
              自动拆开单块「标签与数值」（如 （小写）¥500.00 → 标签 + 数值）
            </label>
          </div>

          <details class="text-xs">
            <summary class="cursor-pointer text-ink-soft select-none">高级：手动补充切分 / 间隔标签关键词（可选）</summary>
            <div class="grid grid-cols-2 lt-md:grid-cols-1 gap-3 mt-2">
              <label class="field-label">额外禁止合并的列名 / 字段前缀（逗号或换行分隔）
                <textarea v-model="ocrRulesDraft.extraSplitText" rows="2" class="field-input" placeholder="内置已包含标准发票表头及开户行/账号等；可追加特殊单据字段，如：车牌号，收货人" />
              </label>
              <label class="field-label">额外允许合并的间隔两字标签（逗号或换行分隔）
                <textarea v-model="ocrRulesDraft.extraSpacedText" rows="2" class="field-input" placeholder="内置已包含：合计、小计、名称、备注、单价、金额、税率等；可追加如：经办，制单" />
              </label>
            </div>
          </details>
        </form>

        <!-- Full-width inline Visual Anchor-Zone & Block Composition Studio -->
        <OcrZoneTemplateEditor
          inline
          :open="activeTab === 'ocr'"
          :batch-samples="batchSamples"
          @saved="ocrRulesDraft = ocrRuleOptions()"
        />
      </div>

      <!-- Tab 4: 云识别配置 -->
      <div v-else class="settings-narrow">
        <div class="panel p-4 flex flex-col gap-3">
          <div class="flex items-center gap-2">
            <h2 class="m-0 text-sm font-700">云识别（PaddleOCR-VL）</h2>
            <span class="ml-auto text-xs font-medium" :class="vlConfigured() ? 'text-ok' : 'text-ink-soft'">
              {{ vlConfigured() ? '送货单：优先云识别' : '送货单：本地识别' }}
            </span>
          </div>
          <p class="m-0 text-ink-soft text-xs leading-relaxed">
            手写送货单识别需要云端大模型。到
            <b class="text-brand">aistudio.baidu.com/paddleocr/task</b>
            登录后，在「API 调用示例」里复制下面两项。配置后，送货单优先使用云识别，云端失败时回退本地。发票与付款凭证优先使用本机 PP-OCRv5 引擎提取。
          </p>
          <label class="field-label">
            API 地址（官方异步接口，…/api/v2/ocr/jobs）
            <input v-model="appSettings.vlApiUrl" class="field-input" placeholder="https://paddleocr.aistudio-app.com/api/v2/ocr/jobs" />
          </label>
          <label class="field-label">
            访问令牌 Access Token
            <input v-model="appSettings.vlToken" class="field-input font-mono" placeholder="40 位字符" />
          </label>
          <div class="flex items-center gap-2 pt-1">
            <button type="button" class="btn-primary px-3.5 py-1.5 text-xs" @click="save()">保存</button>
            <button type="button" class="btn px-3.5 py-1.5 text-xs" :disabled="testing" @click="testConnection">
              {{ testing ? '测试中…' : '测试连接' }}
            </button>
          </div>
          <p class="m-0 text-ink-soft text-[11px]">
            桌面版令牌保存在本地数据目录并随完整备份携带。使用云识别时，所选送货单会发送到百度星河平台处理。
          </p>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.settings-page {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 14px;
  overflow: hidden;
}
.settings-header {
  flex-shrink: 0;
  padding: 14px 18px;
  border-radius: 12px;
  border: 1px solid var(--bd, #e2e8f0);
  background: var(--panel, #fff);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04);
}
.settings-tabs {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 4px;
  padding: 3px;
  border-radius: 9px;
  border: 1px solid var(--bd, #e2e8f0);
  background: var(--surface, #f8fafc);
}
.settings-tab-btn {
  padding: 6px 13px;
  border-radius: 7px;
  border: 0;
  background: transparent;
  color: var(--ink-soft, #64748b);
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}
.settings-tab-btn:hover {
  color: var(--ink, #0f172a);
}
.settings-tab-btn.on {
  background: var(--panel, #fff);
  color: var(--brand, #2563eb);
  font-weight: 650;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.08);
}
.settings-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding-right: 2px;
}
.settings-narrow {
  max-width: 780px;
}
.settings-wide {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
</style>
