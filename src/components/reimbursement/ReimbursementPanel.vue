<script setup lang="ts">
import { Dialog, Tabs } from '@vuetify/v0'
import { computed, onMounted, ref, shallowRef } from 'vue'
import ConfirmAction from '../ConfirmAction.vue'
import { useConfirmation } from '../../composables/useConfirmation.ts'
import { isTauri } from '../../lib/platform.ts'
import { downloadArchive } from '../../lib/reimbursement-export/download-archive'
import { downloadBytes } from '../../lib/file-utils.ts'
import { pickPaymentExportWriter } from '../../lib/payment-evidence-export.ts'
import { openTemplates } from '../../storage/template-repository'
import { fields, layoutLabels, layouts } from '../../types/reimbursement'
import type { Kind, Layout, Field, ReimbursementTemplate } from '../../types/reimbursement'
import { parseTemplate, preset } from '../../lib/reimbursement-export/template'
import { planBooks, safePart } from '../../lib/reimbursement-export/plan'
import type { BatchItem, BusinessInput } from '../../lib/reimbursement-export/plan'
import { exportBatch, prepareBatch } from '../../lib/reimbursement-export/batch'
import TemplatePreview from './TemplatePreview.vue'

const props = defineProps<{ kind: Kind, records: readonly BusinessInput[] }>()
const emit = defineEmits<{ close: [] }>()
const repo = shallowRef<Awaited<ReturnType<typeof openTemplates>>>()
const catalog = shallowRef<Awaited<ReturnType<typeof openTemplates>>['initial']>()
const draft = ref<ReimbursementTemplate>()
const items = shallowRef<BatchItem[]>([])
const message = ref(''), busy = ref(false), ready = ref(false)
const tab = ref<string|string[]|undefined>('字体行高'), layout = ref<Layout>(props.kind), pageKind = ref<Kind>(props.kind)
const baseName = ref(props.kind==='invoice'?'发票报销表':'垫资清单')
const sheetIndex = ref(0)
const options = computed(() => draft.value ? planBooks(draft.value,items.value,baseName.value).flatMap(book => book.sheets.map(sheet => ({book:book.name,sheet}))) : [])
const selected = computed(() => options.value[sheetIndex.value] ?? options.value[0])
const page = computed(() => draft.value?.page[pageKind.value])
const dirty = computed(() => draft.value && JSON.stringify(draft.value)!==JSON.stringify(catalog.value?.templates.find(t=>t.id===draft.value?.id)))
const metrics = {size:'正文字号',titleSize:'标题字号',titleHeight:'标题行高',headerHeight:'表头行高',baseHeight:'明细基础行高',maxHeight:'明细最大行高',totalHeight:'合计行高',freezeRows:'冻结行数',freezeCols:'冻结列数'} as const
const colors = {border:'明细边框',header:'表头底色',extra:'补充列表头',problem:'问题单元格',link:'附件链接'} as const
function showError(error: unknown) { message.value=error instanceof Error ? error.message : String(error) }
async function run(action:()=>Promise<void>) {
  if(busy.value) return
  busy.value=true; message.value=''
  try { await action() } catch(error) { showError(error) } finally { busy.value=false }
}
onMounted(()=>run(async()=>{
  repo.value=await openTemplates()
  const initial=repo.value.initial
  catalog.value=initial
  draft.value=parseTemplate(initial.templates.find(t=>t.id===initial.active))
  items.value=await prepareBatch(props.kind,props.records)
  ready.value=true
}))
const { confirmation, requestConfirmation, answerConfirmation } = useConfirmation()
async function canDiscard() {
  return !dirty.value || await requestConfirmation('放弃未保存修改', '放弃尚未保存的模板修改？', '放弃修改')
}
async function close() { if(!busy.value && await canDiscard()) emit('close') }
function cancel(event:Event) {
  event.preventDefault()
  event.stopImmediatePropagation()
  void close()
}
async function persist(templates:ReimbursementTemplate[], active:string) {
  if(!repo.value) throw Error('模板目录尚未加载')
  const normalized=templates.map(parseTemplate)
  const next={schemaVersion:1 as const,active,templates:normalized}
  const selectedTemplate=parseTemplate(normalized.find(t=>t.id===active))
  await repo.value.save(next)
  catalog.value=next; draft.value=selectedTemplate; sheetIndex.value=0
}
function save(copy=false) { return run(async()=>{
  if(!draft.value || !catalog.value) return
  const t=parseTemplate(draft.value)
  if(copy) {
    t.id=crypto.randomUUID()
    if(catalog.value.templates.some(it=>it.name===t.name)) {
      const base=t.name+' 副本'; t.name=base
      for(let n=2;catalog.value.templates.some(it=>it.name===t.name);n++) t.name=base+' '+n
    }
  }
  if(catalog.value.templates.some(it=>it.id!==t.id && it.name===t.name)) throw Error('已有同名模板，请修改名称')
  await persist(copy?[...catalog.value.templates,t]:catalog.value.templates.map(it=>it.id===t.id?t:it),t.id)
  message.value='已保存 '+t.name
}) }
function change(event:Event) {
  if(!(event.target instanceof HTMLSelectElement) || !catalog.value) return
  const element=event.target, next=element.value
  element.value=catalog.value.active
  const apply = () => void run(async()=>{if(catalog.value) await persist(catalog.value.templates,next)})
  if(!dirty.value) apply()
  else void canDiscard().then(ok => { if (ok) apply() })
}
async function reset() {
  if(!draft.value || !['batch','finance'].includes(draft.value.id)) return
  if(!await requestConfirmation('重置预设模板', '恢复此预设的默认参数并保存？', '恢复默认')) return
  const t=preset(draft.value.id==='finance'?'finance':'batch')
  await run(async()=>{if(catalog.value) await persist(catalog.value.templates.map(it=>it.id===t.id?t:it),t.id)})
}
async function remove() {
  const id=draft.value?.id
  if(!id || ['batch','finance'].includes(id)) return
  if(!await requestConfirmation('删除模板', '删除此自定义模板？', '确认删除')) return
  await run(async()=>{if(catalog.value) await persist(catalog.value.templates.filter(t=>t.id!==id),'batch')})
}
async function importFile(event:Event) {
  const input=event.target
  if(!(input instanceof HTMLInputElement)) return
  const file=input.files?.[0]; input.value=''
  if(!file || !await canDiscard()) return
  void run(async()=>{
    if(!catalog.value) return
    if(file.size>512*1024) throw Error('模板文件超过 512 KiB')
    const t=parseTemplate(JSON.parse(await file.text())); t.id=crypto.randomUUID()
    const base=t.name
    for(let n=2;catalog.value.templates.some(it=>it.name===t.name);n++) t.name=base+' ('+n+')'
    await persist([...catalog.value.templates,t],t.id)
  })
}
function downloadTemplate() {
  try {
    const t=parseTemplate(draft.value)
    downloadBytes(new TextEncoder().encode(JSON.stringify(t,null,2)),safePart(t.name)+'.json','application/json')
  } catch(error) { showError(error) }
}
function reorder(index:number,delta:number) {
  const cols=draft.value?.columns[layout.value]
  if(!cols || !cols[index+delta]) return
  const moved=cols.splice(index,1)[0]
  if(moved) cols.splice(index+delta,0,moved)
}
function resize(field:Field,width:number) {
  const selectedSheet=selected.value?.sheet
  const col=selectedSheet && draft.value?.columns[selectedSheet.layout].find(c=>c.field===field)
  if(col) col.wch=width
}
function exportFiles() { return run(async()=>{
  const t=parseTemplate(draft.value)
  const archive=!isTauri() && typeof window.showDirectoryPicker!=='function' ? downloadArchive() : undefined
  const write=archive?.write ?? await pickPaymentExportWriter()
  if(!write) return
  const result=await exportBatch(t,items.value,baseName.value,write)
  if(archive) downloadBytes(await archive.finish(),safePart(baseName.value)+'.zip','application/zip')
  message.value='已生成 '+result.workbooks.length+' 份工作簿和 '+result.attachments.length+' 份附件副本'
}) }
</script>

<template>
  <Dialog.Root :model-value="true" @update:model-value="value=>{if(!value)close()}">
    <Dialog.Content v-bind="{onCancelCapture:cancel}" class="ui-panel editor m-auto text-ink backdrop:bg-slate-900/40">
      <header class="flex items-center justify-between gap-3 border-b border-line p-4">
        <Dialog.Title as="h2" class="text-lg font-semibold">报销模板与排版</Dialog.Title>
        <button class="ui-btn" :disabled="busy" @click="close">关闭</button>
      </header>
      <p v-if="message" role="status" class="mx-4 my-2 break-words">{{message}}</p>
      <div v-if="draft && catalog" class="grid gap-4 overflow-y-auto p-4">
        <div class="flex flex-wrap items-end gap-2">
          <label class="ui-label">报销模板<select class="ui-input w-52" :value="catalog.active" :disabled="busy" @change="change"><option v-for="t in catalog.templates" :key="t.id" :value="t.id">{{t.name}}</option></select></label>
          <label class="ui-label">模板名称<input v-model="draft.name" class="ui-input w-52"></label>
          <button class="ui-btn-primary" :disabled="busy" @click="save()">保存更新</button>
          <button class="ui-btn" :disabled="busy" @click="save(true)">另存为新模板</button>
          <button class="ui-btn" :disabled="busy" @click="downloadTemplate">导出模板 JSON</button>
          <label class="ui-btn cursor-pointer">导入模板 JSON<input type="file" accept=".json,application/json" class="sr-only" :disabled="busy" @change="importFile"></label>
          <button v-if="['batch','finance'].includes(draft.id)" class="ui-btn" :disabled="busy" @click="reset">重置预设</button>
          <button v-else class="ui-btn" :disabled="busy" @click="remove">删除模板</button>
        </div>
        <Tabs.Root v-model="tab">
          <Tabs.List label="排版设置" class="flex flex-wrap gap-1 border-b border-line">
            <Tabs.Item v-for="t in ['字体行高','颜色边框','列宽与顺序','拆表与命名']" :key="t" :value="t" class="ui-focus border-b-2 border-transparent px-3 py-2 text-sm aria-selected:border-brand aria-selected:font-semibold aria-selected:text-brand">{{t}}</Tabs.Item>
          </Tabs.List>
          <Tabs.Panel value="字体行高">
            <div v-if="page" class="controls">
              <label class="ui-label">表格<select v-model="pageKind" class="ui-input"><option value="invoice">发票</option><option value="payment">付款</option></select></label>
              <label class="ui-label">正文字体<input v-model="page.font" class="ui-input"></label><label class="ui-label">标题字体<input v-model="page.titleFont" class="ui-input"></label>
              <label v-for="(label,key) in metrics" :key="key" class="ui-label">{{label}}<input v-model.number="page[key]" class="ui-input" type="number"></label>
              <label class="flex items-center gap-2 self-end pb-1.5 text-xs text-ink"><input v-model="page.titleBold" type="checkbox"> 标题加粗</label><label class="flex items-center gap-2 self-end pb-1.5 text-xs text-ink"><input v-model="page.wrap" type="checkbox"> 自动换行</label>
            </div>
          </Tabs.Panel>
          <Tabs.Panel value="颜色边框"><div class="controls">
            <label v-for="(label,key) in colors" :key="key" class="ui-label">{{label}}<input v-model="draft.colors[key]" class="h-8 w-full cursor-pointer rounded border border-line-strong bg-panel p-0.5" type="color"></label>
            <label class="ui-label">边框线型<select v-model="draft.borderStyle" class="ui-input"><option value="thin">细实线</option><option value="medium">中实线</option><option value="dashed">虚线</option><option value="dotted">点线</option></select></label>
            <label class="flex items-center gap-2 self-end pb-1.5 text-xs text-ink"><input v-model="draft.underline" type="checkbox"> 附件链接下划线</label>
          </div></Tabs.Panel>
          <Tabs.Panel value="列宽与顺序" class="overflow-auto pt-3">
            <label class="ui-label w-52">编辑工作表<select v-model="layout" class="ui-input"><option v-for="l in layouts" :key="l" :value="l">{{layoutLabels[l]}}</option></select></label>
            <table class="columns"><thead><tr><th>显示</th><th>字段映射</th><th>列标题</th><th>列宽 wch</th><th>对齐</th><th>单元格格式</th><th>列顺序</th></tr></thead>
            <tbody><tr v-for="(col,i) in draft.columns[layout]" :key="i">
              <td><input v-model="col.visible" type="checkbox" :aria-label="'显示'+col.label"></td>
              <td><select v-model="col.field" class="ui-input" :aria-label="'字段 '+(i+1)"><option v-for="field in fields" :key="field" :value="field" :disabled="draft.columns[layout].some(c=>c!==col && c.field===field)">{{field}}</option></select></td>
              <td><input v-model="col.label" class="ui-input" :aria-label="'列标题 '+(i+1)"></td><td><input v-model.number="col.wch" class="ui-input w-24" :aria-label="col.label+'列宽'" type="number" min="3" max="255" step="0.1"></td>
              <td><select v-model="col.align" class="ui-input w-20" :aria-label="col.label+'对齐'"><option value="left">左</option><option value="center">中</option><option value="right">右</option></select></td>
              <td><select v-model="col.format" class="ui-input w-32" :aria-label="col.label+'格式'"><option v-for="f in ['@','#,##0.00','yyyy-mm-dd','General']" :key="f">{{f}}</option></select></td>
              <td><div class="flex gap-1"><button class="ui-btn-sm" :disabled="!i" @click="reorder(i,-1)">上移</button><button class="ui-btn-sm" :disabled="i===draft.columns[layout].length-1" @click="reorder(i,1)">下移</button></div></td>
            </tr></tbody></table>
          </Tabs.Panel>
          <Tabs.Panel value="拆表与命名"><div class="controls">
            <label class="ui-label">工作表分组<select v-model="draft.archive.mode" class="ui-input"><option value="buyer">按购买方和医疗分组</option><option value="handover">按公司生成财务交接单和分类明细</option></select></label>
            <label class="flex items-center gap-2 self-end pb-1.5 text-xs text-ink"><input v-model="draft.archive.split" type="checkbox"> 拆分可直接上传与需要调整</label>
            <label class="ui-label">发票附件目录<input v-model="draft.archive.invoiceDirs" class="ui-input"></label><label class="ui-label">付款附件目录<input v-model="draft.archive.paymentDirs" class="ui-input"></label>
            <label class="ui-label">附件文件名<input v-model="draft.archive.filename" class="ui-input"></label>
          </div><p class="text-xs text-ink-secondary">可用字段为 {日期}、{购买方}、{销售方}、{收款方}、{金额}、{票号}、{原月份}、{原日期目录}。用 / 分隔目录。</p></Tabs.Panel>
        </Tabs.Root>
        <div class="flex flex-wrap items-end gap-3">
          <label class="ui-label">工作簿名称<input v-model="baseName" class="ui-input w-52"></label>
          <label v-if="options.length" class="ui-label">预览工作表<select v-model.number="sheetIndex" class="ui-input w-64"><option v-for="(opt,i) in options" :key="opt.book+'/'+opt.sheet.name" :value="i">{{opt.book}} / {{opt.sheet.name}}</option></select></label>
          <button class="ui-btn-primary" :disabled="busy || !ready || !items.length || !baseName.trim()" @click="exportFiles">导出报销包</button>
        </div>
        <TemplatePreview v-if="selected" :sheet="selected.sheet" :template="draft" @resize="resize"/>
      </div>
    </Dialog.Content>
  </Dialog.Root>
  <ConfirmAction :request="confirmation" @answer="answerConfirmation" />
</template>
<style scoped>
.editor {width:min(1180px,96vw);max-height:94dvh;overflow:auto;padding:0;box-shadow:0 20px 60px rgba(15,23,42,.22)}
.controls {display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:.75rem;padding-block:.85rem}
.columns {width:100%;min-width:760px;border-collapse:separate;border-spacing:0;font-size:12px;text-align:left;margin-top:.75rem;border:1px solid #e2e8f0;border-radius:6px;overflow:hidden}
.columns th {background:#f9fafb;color:#4b5563;font-weight:600;padding:8px 10px;border-bottom:1px solid #e2e8f0;white-space:nowrap}
.columns td {padding:6px 10px;border-bottom:1px solid #eef0f3;vertical-align:middle}
.columns tbody tr:last-child td {border-bottom:0}
</style>
