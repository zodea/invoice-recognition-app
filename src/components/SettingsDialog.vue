<script setup lang="ts">
import { UiModal } from "./ui/modal";
import { computed, ref, watch } from "vue";
import { appSettings, saveAppSettings, vlConfigured } from "../lib/app-settings";
import { clearInvoiceArchiveDirectory, computeArchiveTarget, pickInvoiceArchiveDirectory } from '../lib/invoice-local-archive.ts';
import { GROUP_DIMENSIONS } from '../lib/invoice-export-package.ts';
import { vlParseDocument } from "../lib/ocr-vl";
import { toast, toastError, toastInfo } from "../lib/toast";
import { flushLocalData } from '../lib/local-data.ts';

const props = defineProps<{open:boolean}>();
const emit = defineEmits<{'update:open':[boolean]}>();

const testing = ref(false);
const archiveDraft = ref(archiveOptions());
const pickingDirectory = ref(false);
function archiveOptions() {
  return { autoSync: appSettings.invoiceArchiveAutoSync, filenameTemplate: appSettings.invoiceFilenameTemplate,
    dims: [...appSettings.invoiceArchiveDims], threshold: String(appSettings.majorSupplierThreshold) };
}
watch(() => props.open, open => { if (open) archiveDraft.value = archiveOptions(); });
const examplePath = computed(() => computeArchiveTarget({
  seller: '远山建材', buyer: '新城建设', project: '东区工地', date: '2026-05-08',
  number: '26000000000000001234', total: 6800, taxKind: '普通发票',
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
  } catch (error) { toastError(error instanceof Error ? error.message : String(error)); }
  finally { pickingDirectory.value = false; }
}
async function saveArchiveOptions() {
  const { autoSync, filenameTemplate, dims, threshold } = archiveDraft.value;
  const amount = Number(threshold);
  if (!String(threshold).trim() || !Number.isFinite(amount) || amount < 0) { toastError('请输入大于或等于 0 的金额'); return; }
  Object.assign(appSettings, { invoiceArchiveAutoSync: autoSync,
    invoiceArchiveDims: [...dims], majorSupplierThreshold: amount });
  if (await save(filenameTemplate)) archiveDraft.value = archiveOptions();
}

async function save(template?: string) {
  appSettings.vlApiUrl = (appSettings.vlApiUrl || "").trim();
  appSettings.vlToken = (appSettings.vlToken || "").trim();
  try { saveAppSettings(template); await flushLocalData(); toast("设置已保存到本地。"); return true; }
  catch (e) { toastError(String((e instanceof Error ? e.message : String(e)) || e)); return false; }
}

// 用一张小测试图实测一次云识别，验证 地址+令牌+网络 三件事
async function testConnection() {
  if (!await save()) return;
  if (!vlConfigured()) {
    toastError("请先填写 API 地址（https 开头）和访问令牌。");
    return;
  }
  testing.value = true;
  try {
    const c = document.createElement("canvas");
    c.width = 220;
    c.height = 90;
    const x = c.getContext("2d");
    if (!x) throw new Error("无法生成连接测试图片");
    x.fillStyle = "#fff";
    x.fillRect(0, 0, 220, 90);
    x.fillStyle = "#000";
    x.font = "32px sans-serif";
    x.fillText("测试123", 30, 55);
    const blob = await new Promise<Blob>((resolve,reject) => c.toBlob(value => value ? resolve(value) : reject(new Error("图片编码失败")), "image/png"));
    const res = await vlParseDocument({ blob });
    const text = (res.markdownPages || []).join(" ").replace(/\s+/g, "");
    if (text.includes("测试") || text.includes("123")) toast(`连接成功 ✓ 云识别返回：「${text.slice(0, 30)}」`);
    else toastInfo(`已连通，返回内容：「${text.slice(0, 40) || "(空)"}」`);
  } catch (e) {
    toastError(String(e instanceof Error ? e.message : String(e)));
  } finally {
    testing.value = false;
  }
}
</script>

<template>
  <UiModal.Root :model-value="open" @update:model-value="emit('update:open', $event)">
    
      
      <UiModal.Content class="fixed z-51 top-[5vh] left-1/2 -translate-x-1/2 w-[min(680px,94vw)] max-h-[90vh] overflow-y-auto bg-bg rounded-card shadow-pop p-4 outline-none">
        <div class="flex items-center mb-3">
          <UiModal.Title class="m-0 text-base font-700">设置</UiModal.Title>
          <UiModal.Close class="ml-auto btn px-2.5 py-1">关闭 ✕</UiModal.Close>
        </div>

        <LocalDataPanel />
        <form class="panel p-3 mt-3 flex flex-col gap-2.5" @submit.prevent="saveArchiveOptions">
          <h3 class="m-0 text-sm">本地发票自动归档与大额分供方</h3>
          <div class="field-label">
            本地归档目录
            <div class="flex flex-wrap items-center gap-2">
              <span class="text-xs break-all">{{ appSettings.invoiceArchiveDir || '尚未选择目录' }}</span>
              <button type="button" class="btn px-2 py-1" :disabled="pickingDirectory" @click="changeDirectory()">选择目录</button>
              <button v-if="appSettings.invoiceArchiveDir" type="button" class="btn px-2 py-1" :disabled="pickingDirectory" @click="changeDirectory(true)">清除</button>
            </div>
          </div>
          <label class="flex items-center gap-2 text-sm">
            <input type="checkbox" v-model="archiveDraft.autoSync" />保存及修改发票后自动按模板同步本地文件名
          </label>
          <label class="field-label">文件名模板
            <input class="field-input" v-model="archiveDraft.filenameTemplate" aria-describedby="archive-tokens" />
          </label>
          <p id="archive-tokens" class="m-0 text-xs text-ink-soft">可用字段　{销售方}　{日期}　{金额}　{购买方}　{发票号码}　{工地}</p>
          <fieldset class="m-0 p-0 border-0">
            <legend class="field-label mb-1">子目录层级（按选择顺序）</legend>
            <div class="flex flex-wrap gap-1">
              <button v-for="dim in GROUP_DIMENSIONS" :key="dim.key" type="button"
                :aria-pressed="archiveDraft.dims.includes(dim.key)" :class="archiveDraft.dims.includes(dim.key) ? 'btn-primary' : 'btn'"
                class="rounded-full px-2 py-1 text-xs" @click="toggleDimension(dim.key)">{{ dim.key === 'type' ? '发票类型' : dim.label }}</button>
            </div>
          </fieldset>
          <p class="m-0 text-xs break-all">归档预览　<output>{{ examplePath }}</output></p>
          <label class="field-label">大额分供方提示门槛（元）
            <input class="field-input" type="number" min="0" step="any" required v-model="archiveDraft.threshold" />
          </label>
          <button type="submit" class="btn-primary self-start px-3 py-1.5">保存归档与提示设置</button>
        </form>
        <div class="panel p-3 mt-3 flex flex-col gap-2.5">
          <h3 class="m-0 text-sm">云识别（PaddleOCR-VL）</h3>
          <p class="m-0 text-ink-soft text-xs leading-relaxed">
            手写送货单识别需要云端大模型。到
            <b class="text-brand">aistudio.baidu.com/paddleocr/task</b>
            登录后，在「API 调用示例」里复制下面两项。配置后，送货单优先使用云识别，云端失败时回退本地。发票与付款凭证在本机提取 PDF 文字或进行图片识别。
          </p>
          <label class="field-label">API 地址（官方异步接口，…/api/v2/ocr/jobs）
            <input class="field-input" v-model="appSettings.vlApiUrl" placeholder="https://paddleocr.aistudio-app.com/api/v2/ocr/jobs" />
          </label>
          <label class="field-label">访问令牌 Access Token
            <input class="field-input font-mono" v-model="appSettings.vlToken" placeholder="40 位字符" />
          </label>
          <div class="flex gap-2">
            <button class="btn-primary px-3 py-1.5" @click="save()">保存</button>
            <button class="btn px-3 py-1.5" :disabled="testing" @click="testConnection">{{ testing ? "测试中…" : "测试连接" }}</button>
            <span class="ml-auto self-center text-xs" :class="vlConfigured() ? 'text-ok' : 'text-ink-soft'">
              {{ vlConfigured() ? "送货单：优先云识别" : "送货单：本地识别" }}
            </span>
          </div>
          <p class="m-0 text-ink-soft text-[11px]">桌面版令牌保存在本地数据目录并随完整备份携带。使用云识别时，所选送货单会发送到百度星河平台处理。</p>
        </div>
      </UiModal.Content>
    
  </UiModal.Root>
</template>
