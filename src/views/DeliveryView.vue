<script setup lang="ts">
import UiDialog from '../components/ui/UiDialog.vue';
import AppIcon from '../components/AppIcon.vue';
import { computed, ref, watch } from 'vue';
import { store, actions, collectProblems, type DeliveryFile } from '../store.ts';
import { moneyCents } from '../lib/invoice-allocation.ts';
import { formatMoney } from '../lib/format.ts';

const projectDialogOpen = ref(false);
const partitionFiles = computed(() =>
  store.activePartitionId === 'all' ? store.files : store.files.filter(file => file.partitionId === store.activePartitionId)
);
const supplier = ref('');
const suppliers = computed(() =>
  [...new Set(partitionFiles.value.map(file => file.company).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-CN'))
);
watch(suppliers, values => { if (supplier.value && !values.includes(supplier.value)) supplier.value = ''; });
watch(() => store.activePartitionId, () => { supplier.value = ''; });
const visibleFiles = computed(() =>
  supplier.value ? partitionFiles.value.filter(file => file.company === supplier.value) : partitionFiles.value
);
const problemCount = computed(() => collectProblems().total);
const selectedFileId = ref('');
const projectsCollapsed = ref(false);
const selectedFile = computed(() => visibleFiles.value.find(file => file.id === selectedFileId.value) || visibleFiles.value[0]);
watch(selectedFile, file => { selectedFileId.value = file?.id || ''; });
const pending = computed(() => store.files.filter(file => file.ocrStatus !== 'done').length);

function fileStatus(file: DeliveryFile): { label: string; cls: string; dot: boolean } {
  if (file.rendering) return { label: '读取中', cls: 'n', dot: false };
  if (file.ocrStatus === 'error') return { label: '识别失败', cls: 'e', dot: true };
  if (file.ocrStatus === 'running') return { label: '识别中', cls: 'a', dot: true };
  if (file.companyConflict || file.ocrPartial || file.renderError) return { label: '待核对', cls: 'w', dot: true };
  if (file.ocrStatus === 'done') {
    const doc = file.docs[0];
    const paper = moneyCents(doc?.statedTotal);
    const sum = (doc?.items || []).reduce((acc, it) => acc + (moneyCents(it.total) ?? 0), 0);
    if (paper !== null && sum !== paper) {
      return { label: `差额 ¥${formatMoney(Math.abs(sum - paper) / 100)}`, cls: 'w', dot: true };
    }
    return { label: '平账', cls: 'o', dot: true };
  }
  return { label: '待识别', cls: 'n', dot: false };
}
</script>

<template>
  <section class="v4-page fill" aria-label="送货单整理">
    <header v-if="!store.staging" class="ph">
      <span class="hic"><AppIcon name="delivery" :size="22" /></span>
      <div>
        <h1>送货单整理</h1>
        <p>按红章核对供应商，逐单录入明细，导出按工地 / 公司归档的 PDF 与 Excel</p>
      </div>
      <div class="sp1"></div>
      <div class="acts">
        <button type="button" class="v4-btn" aria-haspopup="dialog" @click="projectDialogOpen = true">管理工地</button>
        <button type="button" class="v4-btn" :disabled="!store.files.length || store.ocrBusy" @click="actions.stageFromStore()">重新整理</button>
        <button type="button" class="v4-btn" :disabled="!pending || store.ocrBusy" @click="actions.runOcrAll">识别全部未识别 ({{ pending }})</button>
        <button v-if="problemCount" type="button" class="v4-btn" style="color:var(--wn)" @click="store.problemsOpen = true">问题 ({{ problemCount }})</button>
        <UploadZone compact />
      </div>
      <UiDialog v-model:open="projectDialogOpen" title="管理项目分区" description="新增、重命名或移除工地分区。" width="min(420px,94vw)" show-close>
        <ProjectSidebar v-model:collapsed="projectsCollapsed" />
      </UiDialog>
    </header>

    <p v-if="store.ocrMsg && !store.staging" class="fs12 soft px-1" role="status">{{ store.ocrMsg }}</p>
    <DeliveryTree />

    <template v-if="!store.staging">
      <div v-if="store.files.length" class="dv">
        <aside class="card queue" aria-label="送货单文件栏">
          <div class="qh">
            <div class="row">
              <h3 style="font-size:14.5px;margin:0;font-weight:650">送货单</h3>
              <span class="pill n">{{ visibleFiles.length }} 份</span>
            </div>
            <select
              :value="store.activePartitionId"
              class="sel"
              style="height:34px"
              aria-label="筛选工地"
              @change="actions.setActivePartition(($event.target as HTMLSelectElement).value)"
            >
              <option value="all">全部工地</option>
              <option v-for="part in store.partitions" :key="part.id" :value="part.id">{{ part.name }}</option>
            </select>
            <select v-model="supplier" class="sel" style="height:34px" aria-label="筛选供应商">
              <option value="">全部供应商</option>
              <option v-for="name in suppliers" :key="name" :value="name">{{ name }}</option>
            </select>
          </div>

          <div class="qlist">
            <button
              v-for="file in visibleFiles"
              :key="file.id"
              type="button"
              class="qi"
              :class="{ on: selectedFile?.id === file.id }"
              :aria-pressed="selectedFile?.id === file.id"
              @click="selectedFileId = file.id"
            >
              <div class="bd">
                <div class="t"><strong>{{ file.company || '未填写供应商' }}</strong></div>
                <div class="m">
                  <span class="truncate">{{ [file.docs[0]?.orderNo, file.docs[0]?.dateText].filter(Boolean).join(' · ') || file.name }}</span>
                </div>
                <div>
                  <span class="pill" :class="fileStatus(file).cls">
                    <i v-if="fileStatus(file).dot"></i>{{ fileStatus(file).label }}
                  </span>
                </div>
              </div>
            </button>
            <p v-if="!visibleFiles.length" class="empty">没有符合筛选的文件</p>
          </div>
        </aside>

        <div class="min-w-0 flex flex-col gap-3" style="min-height:0">
          <FileCard v-if="selectedFile" :key="selectedFile.id" :file="selectedFile" />
          <div v-else class="card empty" style="flex:1">没有符合筛选的文件</div>
          <ExportPanel />
        </div>
      </div>

      <div v-else class="card cb" style="flex:1;justify-content:center">
        <UploadZone />
      </div>
    </template>

    <ProblemDialog />
  </section>
</template>

<style scoped>
.dv {
  display: grid;
  grid-template-columns: 280px minmax(0, 1fr);
  gap: var(--gap);
  flex: 1;
  min-height: 0;
}
.queue { min-height: 0; height: 100%; }
.qh { padding: 14px 16px; border-bottom: 1px solid var(--bd2); display: flex; flex-direction: column; gap: 10px; flex: none; }
.qlist { flex: 1; overflow: auto; padding: 10px; }
.qi {
  display: flex;
  width: 100%;
  padding: 12px 14px;
  border-radius: 12px;
  border: 1px solid transparent;
  margin-bottom: 6px;
  position: relative;
  cursor: pointer;
  background: transparent;
  text-align: left;
}
.qi:hover { background: #f7f8fa; }
.qi.on { background: var(--a-s); border-color: var(--a-l); }
.qi.on::before {
  content: "";
  position: absolute;
  left: -1px;
  top: 12px;
  bottom: 12px;
  width: 3px;
  border-radius: 0 3px 3px 0;
  background: var(--a);
}
.qi .bd { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 5px; }
.qi .t strong { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13.5px; color: var(--tx); }
.qi .m { font-size: 12px; color: var(--tx3); }
@media (max-width: 860px) {
  .dv { grid-template-columns: 1fr; }
}
</style>
