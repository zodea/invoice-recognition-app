import { reactive, ref } from 'vue'
import type { AppSettings } from '../types/domain.ts'
import { appStorage, takeStoredJson } from './app-storage.ts'
import { DEFAULT_INVOICE_TEMPLATE, GROUP_DIMENSIONS } from './invoice-export-package.ts'
import { normalizeOcrRegionRules } from './ocr-region-rules.ts'

const KEY = 'appSettings.v1'
const TEMPLATE_KEY = 'invoiceFilenameTemplate'

function load(): Required<AppSettings> {
  let value: Partial<AppSettings> = {}
  try {
    const loaded = takeStoredJson<Partial<AppSettings>>(KEY)
    if (loaded && typeof loaded === 'object' && !Array.isArray(loaded)) value = loaded
  } catch { /* 使用默认设置 */ }
  const dims = Array.isArray(value.invoiceArchiveDims) ? value.invoiceArchiveDims : []
  return {
    vlApiUrl: typeof value.vlApiUrl === 'string' ? value.vlApiUrl : '',
    vlToken: typeof value.vlToken === 'string' ? value.vlToken : '',
    hoverZoom: value.hoverZoom !== false,
    invoiceArchiveDir: typeof value.invoiceArchiveDir === 'string' ? value.invoiceArchiveDir.trim() : '',
    invoiceArchiveAutoSync: value.invoiceArchiveAutoSync !== false,
    invoiceArchiveDims: [...new Set(dims.filter(dim => GROUP_DIMENSIONS.some(item => item.key === dim)))],
    invoiceFilenameTemplate: (typeof value.invoiceFilenameTemplate === 'string' && value.invoiceFilenameTemplate.trim()) || DEFAULT_INVOICE_TEMPLATE,
    majorSupplierThreshold: typeof value.majorSupplierThreshold === 'number' && Number.isFinite(value.majorSupplierThreshold) && value.majorSupplierThreshold >= 0
      ? value.majorSupplierThreshold : 5000,
    ocrRegionRules: normalizeOcrRegionRules(value.ocrRegionRules),
  }
}

const loaded = load()
const pendingTemplate = ref<string>()
export const appSettings = reactive({
  ...loaded,
  get invoiceFilenameTemplate() {
    const value = pendingTemplate.value ?? appStorage.getItem(TEMPLATE_KEY) ?? loaded.invoiceFilenameTemplate
    return value.trim() || DEFAULT_INVOICE_TEMPLATE
  },
  set invoiceFilenameTemplate(value: string) { pendingTemplate.value = value },
})

export function saveAppSettings(template = appSettings.invoiceFilenameTemplate) {
  const value = template.trim() || DEFAULT_INVOICE_TEMPLATE
  appStorage.setItem(TEMPLATE_KEY, value)
  appStorage.setItem(KEY, JSON.stringify({ ...appSettings, invoiceFilenameTemplate: value }))
  loaded.invoiceFilenameTemplate = value
  pendingTemplate.value = undefined
}

export function vlConfigured() {
  return Boolean(appSettings.vlApiUrl.startsWith('http') && appSettings.vlToken)
}
