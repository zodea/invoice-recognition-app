<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue';
import AppIcon from '../AppIcon.vue';
import EvidenceDocument from '../EvidenceDocument.vue';
import EvidenceThumbnail from '../EvidenceThumbnail.vue';
import FileDropInput from '../FileDropInput.vue';
import MiddleEllipsis from '../MiddleEllipsis.vue';
import TransactionNumber from '../TransactionNumber.vue';
import { usePaymentBatch } from '../../composables/usePaymentBatch.ts';
import { directory } from '../../lib/expense-directory.ts';
import { formatMoney } from '../../lib/format.ts';
import {
  buildRowEvidenceOptions,
  checkReimbursementEligibility,
  classifyImportRow,
  collectClaimedEvidenceMap,
  collectSavedEvidenceHashes,
} from '../../lib/bookkeeping.ts';
import { suggestedEvidenceKind } from '../../lib/payment-attachments.ts';
import {
  coveredTruncatedTransactions,
  paymentRange,
  reconcileEvidenceTransactions,
} from '../../lib/payment-transactions.ts';

import type { BatchEvidence, EvidenceChoice, PaymentBatchEntry } from '../../composables/usePaymentBatch.ts';
import type { PaymentCandidate, PaymentRow } from '../../lib/payment-types.ts';
type Choice = EvidenceChoice & {manual?:Record<number,boolean>};
const props = withDefaults(defineProps<{existingRows?:PaymentRow[],period?:string,saving?:boolean}>(), {existingRows:()=>[],period:''});
const emit = defineEmits<{commit:[entries:PaymentBatchEntry[]],evidence:[files:BatchEvidence[]],error:[message:string]}>();

const {
  queue,
  records,
  evidence,
  recognitionIssues,
  busy,
  loaded,
  progress,
  selections,
  excluded,
  confirmed,
  reviewed,
  importable,
  selectedFor,
  reset: clearBatch,
  prepare,
} = usePaymentBatch(props, emit);

const bucket = shallowRef('pending'); // 'pending' | 'ready' | 'existing'
const activeRowId = shallowRef('');
const activeFileIndex = shallowRef(-1);
const showUnassigned = shallowRef(false);
const inlineEditId = shallowRef('');
const batchStatus = shallowRef('未报销');
const issuesOpen = shallowRef(false);

const doneQueueCount = computed(
  () => queue.value.filter(t => t.state !== '等待读取' && t.state !== '识别中').length
);

const savedHashes = computed(() => collectSavedEvidenceHashes(props.existingRows));
const claimedByIndex = computed(() => collectClaimedEvidenceMap(reviewed.value, selectedFor));

const classifiedRows = computed(() =>
  reviewed.value.map((item, idx) => {
    const choices = selectedFor(item.record.id);
    const group = classifyImportRow(item, choices, evidence.value);
    const options = buildRowEvidenceOptions({
      record: item.record,
      candidates: item.candidates,
      choices,
      allFiles: evidence.value,
      claimedByIndex: claimedByIndex.value,
      savedHashes: savedHashes.value,
      showUnassigned: false,
    });
    return {
      item,
      sourceIndex: idx,
      sourceRecord: records.value[idx],
      choices,
      group,
      balanced: options.balanced,
      availableCandidateCount: options.matchedList.length,
    };
  })
);

const bucketCounts = computed(() => {
  const counts = { pending: 0, ready: 0, existing: 0 };
  for (const row of classifiedRows.value) {
    if (row.group === 'pending') counts.pending++;
    else if (row.group === 'ready') counts.ready++;
    else counts.existing++;
  }
  return counts;
});

watch(
  () => [bucketCounts.value.pending, bucketCounts.value.ready, loaded.value] as const,
  ([p, r, isLoaded]) => {
    if (!isLoaded) return;
    if (bucket.value === 'pending' && p === 0 && r > 0) {
      bucket.value = 'ready';
    }
  }
);

const visibleRows = computed(() =>
  classifiedRows.value.filter(r => {
    if (bucket.value === 'pending') return r.group === 'pending';
    if (bucket.value === 'ready') return r.group === 'ready';
    return r.group === 'existing' || r.group === 'skipped';
  })
);

const currentRowWrap = computed(
  () =>
    visibleRows.value.find(r => r.item.record.id === activeRowId.value) ||
    visibleRows.value[0] ||
    null
);

watch(
  visibleRows,
  rows => {
    if (rows.length && !rows.some(r => r.item.record.id === activeRowId.value)) {
      activeRowId.value = rows[0]!.item.record.id;
      activeFileIndex.value = -1;
      showUnassigned.value = false;
    }
  },
  { immediate: true }
);

const currentOptions = computed(() => {
  const wrap = currentRowWrap.value;
  if (!wrap) return { balanced: false, matchedList: [], unassignedList: [], visibleList: [] };
  return buildRowEvidenceOptions({
    record: wrap.item.record,
    candidates: wrap.item.candidates,
    choices: wrap.choices,
    allFiles: evidence.value,
    claimedByIndex: claimedByIndex.value,
    savedHashes: savedHashes.value,
    showUnassigned: showUnassigned.value,
  });
});

const currentFileWrap = computed(
  () =>
    currentOptions.value.visibleList.find(f => f.index === activeFileIndex.value) ||
    currentOptions.value.visibleList[0] ||
    null
);

const isStageRow = computed(() => currentRowWrap.value?.item.record.recordType === '阶段汇总');

function transactionsOf(candidate?:PaymentCandidate) {
  return candidate?.transactions?.length
    ? candidate.transactions.map(item => item.fields || item)
    : [candidate?.fields || {}];
}

const selectedStageTransactions = computed(() => {
  const wrap = currentRowWrap.value;
  if (!wrap) return [];
  return wrap.choices
    .filter(sel => sel.kind === '付款凭证')
    .flatMap(sel =>
      transactionsOf(evidence.value[sel.index])
        .map((fields, idx) => ({ index: idx, fileIndex: sel.index, fields }))
        .filter(item => !(sel.omit || []).includes(item.index))
    );
});

const stageResult = computed(() => {
  const wrap = currentRowWrap.value;
  if (!wrap || !isStageRow.value) return null;
  return reconcileEvidenceTransactions(
    selectedStageTransactions.value,
    wrap.item.record.total,
    wrap.item.record.dateRange
  );
});

const currentCandidateTransactions = computed(() =>
  transactionsOf(currentFileWrap.value?.candidate)
);

const stageCoveredSet = computed(() =>
  coveredTruncatedTransactions(
    currentCandidateTransactions.value,
    selectedStageTransactions.value.map(t => t.fields)
  )
);

function selectRow(id:string) {
  activeRowId.value = id;
  activeFileIndex.value = -1;
  showUnassigned.value = false;
}

function updateRowSelections(rowId:string, isStage:boolean, nextList: Choice[]) {
  const corroborating = nextList
    .filter(sel => sel.kind === '付款凭证')
    .flatMap(sel =>
      transactionsOf(evidence.value[sel.index]).filter(
        (fields, pos) => fields.complete && !(sel.omit || []).includes(pos)
      )
    );
  selections.value = {
    ...selections.value,
    [rowId]: isStage
      ? nextList.map(sel => {
          const overlap = coveredTruncatedTransactions(
            transactionsOf(evidence.value[sel.index]),
            corroborating
          );
          const manual = sel.manual || {};
          return {
            ...sel,
            omit: transactionsOf(evidence.value[sel.index]).flatMap((_, pos) =>
              (manual[pos] ?? overlap.has(pos)) ? [pos] : []
            ),
          };
        })
      : nextList,
  };
}

function toggleFileChoice(fileEntry:{index:number,candidate:PaymentCandidate}, checked:boolean) {
  const wrap = currentRowWrap.value;
  if (!wrap) return;
  const rowId = wrap.item.record.id;
  const base = wrap.choices.filter(c => c.index !== fileEntry.index);
  if (checked) {
    base.push({
      index: fileEntry.index,
      kind: suggestedEvidenceKind(fileEntry.candidate),
      omit: [],
    });
  }
  updateRowSelections(rowId, isStageRow.value, base);
}

function changeChoiceKind(choice:Omit<Choice,'omit'> & {omit?:number[]}, nextKind:string) {
  const wrap = currentRowWrap.value;
  if (!wrap) return;
  const base = wrap.choices.filter(c => c.index !== choice.index);
  base.push({ ...choice, omit: choice.omit ?? [], kind: nextKind });
  updateRowSelections(wrap.item.record.id, isStageRow.value, base);
}

function toggleStageTx(choice:Omit<Choice,'omit'> & {omit?:number[]}, txIdx:number, checked:boolean) {
  const wrap = currentRowWrap.value;
  if (!wrap) return;
  const base = wrap.choices.filter(c => c.index !== choice.index);
  base.push({
    ...choice,
    manual: { ...choice.manual, [txIdx]: !checked },
    omit: checked
      ? (choice.omit || []).filter(v => v !== txIdx)
      : [...new Set([...(choice.omit || []), txIdx])],
  });
  updateRowSelections(wrap.item.record.id, true, base);
}

function toggleIncludeRow(id:string, checked:boolean) {
  excluded.value = checked
    ? excluded.value.filter(v => v !== id)
    : [...new Set([...excluded.value, id])];
}

function toggleManualConfirm(id:string, checked:boolean) {
  confirmed.value = checked
    ? [...new Set([...confirmed.value, id])]
    : confirmed.value.filter(v => v !== id);
}

function onSourceRecordCashToggle(sourceIdx:number, checked:boolean) {
  const target = records.value[sourceIdx];
  if (!target) return;
  target.cashWithoutEvidence = checked;
  target.recordType = checked ? '现金无凭证' : (target.recordType === '现金无凭证' ? '' : target.recordType);
  if (checked) target.paymentMethod = '现金';
}

function resetAll() {
  clearBatch();
  activeRowId.value = '';
  activeFileIndex.value = -1;
  showUnassigned.value = false;
  inlineEditId.value = '';
  bucket.value = 'pending';
}

function commitSafeBatch() {
  if (props.saving || busy.value || !importable.value.length) return;
  const owners = new Map<string,string>();
  for (const r of props.existingRows) {
    for (const hash of [r.evidenceHash, r.evidenceOriginalHash, ...(r.evidenceSelection || []).map(p => p.hash)].filter(Boolean)) {
      if (hash) owners.set(hash, r.id);
    }
  }
  const entries = [];
  for (const { record, existing } of importable.value) {
    const attachments = [];
    for (const { index, kind, omit } of selectedFor(record.id)) {
      const candidate = evidence.value[index];
      if (!candidate) {emit('error','凭证选择已失效，请重新核对');return}
      if (owners.has(candidate.hash) && owners.get(candidate.hash) !== record.id) {
        emit('error', candidate.file.name + ' 已关联到其他付款，请只保留一处');
        return;
      }
      owners.set(candidate.hash, record.id);
      attachments.push({ candidate, kind, omit: [...(omit || [])] });
    }
    const isCash = Boolean(record.cashWithoutEvidence || record.recordType === '现金无凭证');
    let desiredStatus = batchStatus.value === '沿用清单' ? (record.originalStatus || '未报销') : batchStatus.value;
    const candidateRec = {
      ...record,
      paymentMethod: isCash ? (record.paymentMethod || '现金') : (record.paymentMethod || ''),
      evidenceConfirmed: attachments.some(a => a.kind === '付款凭证'),
    };
    if (desiredStatus === '已报销' && !checkReimbursementEligibility(candidateRec).ok) {
      desiredStatus = '未报销';
    }
    entries.push({
      existing: !!existing,
      record: { ...candidateRec, reimbursement: desiredStatus },
      attachments,
    });
  }
  if (entries.length) emit('commit', entries);
}

const amountText = (v:unknown) =>
  v === '' || v == null || !Number.isFinite(Number(v)) ? '—' : `¥${formatMoney(v)}`;

defineExpose({ prepare, busy, loaded, reset: resetAll });
</script>

<template>
  <section class="import-studio" aria-label="导入清单与配图核对工作台">
    <!-- 顶部工具栏（固定不滚） -->
    <div class="studio-toolbar">
      <FileDropInput
        class="compact-picker"
        label="选择清单 / 凭证"
        accept=".xlsx,.xls,.pdf,.png,.jpg,.jpeg,.webp,.bmp,.gif,.tif,.tiff"
        multiple
        folders
        :disabled="busy || saving"
        @files="prepare"
      />
      <slot name="tools" />

      <div v-if="queue.length" class="ocr-progress-chip">
        <span class="ui-money">凭证识别 {{ doneQueueCount }} / {{ queue.length }}</span>
        <span v-if="busy && progress.text" class="progress-filename" :title="progress.text">{{ progress.text }}</span>
      </div>

      <button
        v-if="recognitionIssues.length"
        type="button"
        class="issue-chip"
        @click="issuesOpen = !issuesOpen"
      >
        {{ recognitionIssues.length }} 条识别提示
      </button>

      <div class="studio-right-actions">
        <label v-if="loaded" class="default-status-label">
          <span>入库状态</span>
          <select v-model="batchStatus" class="studio-select">
            <option value="未报销">未报销</option>
            <option value="沿用清单">沿用原表</option>
            <option value="未核对">未核对</option>
          </select>
        </label>
        <button v-if="loaded" type="button" class="studio-btn" :disabled="busy || saving" @click="resetAll">
          清空预览
        </button>
        <button
          v-if="loaded"
          type="button"
          class="studio-btn-primary"
          :disabled="busy || saving || !importable.length"
          @click="commitSafeBatch"
        >
          {{ saving ? '正在入库…' : `确认入库保存 (${importable.length} 笔)` }}
        </button>
      </div>
    </div>

    <div v-if="issuesOpen && recognitionIssues.length" class="issues-drawer">
      <div v-for="(msg, i) in recognitionIssues" :key="i" class="text-xs text-amber-800">{{ msg }}</div>
    </div>

    <!-- 空态引导 -->
    <div v-if="!loaded && !busy" class="studio-empty">
      <AppIcon name="upload" :size="32" />
      <strong>导入 Excel 垫资清单与付款截图文件夹</strong>
      <span>自动完成 1 对 1 匹配；已关联的照片与已对上金额的记录会自动归类，不再重复干扰后续核对。</span>
    </div>

    <!-- 主核对分栏（左：分桶款项列表 1 个滚动条 | 右：排他配图画廊 + 单滚动条原件预览） -->
    <div v-else class="studio-split">
      <!-- 左栏：待核对 / 已配平 / 已存在 分桶清单 -->
      <aside class="rows-pane" aria-label="导入款项列表">
        <header class="bucket-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            :class="{ active: bucket === 'pending' }"
            @click="bucket = 'pending'"
          >
            <span>待核对 / 待配图</span>
            <span class="bucket-count warn ui-money">{{ bucketCounts.pending }}</span>
          </button>
          <button
            type="button"
            role="tab"
            :class="{ active: bucket === 'ready' }"
            @click="bucket = 'ready'"
          >
            <span>已配平就绪</span>
            <span class="bucket-count ok ui-money">{{ bucketCounts.ready }}</span>
          </button>
          <button
            type="button"
            role="tab"
            :class="{ active: bucket === 'existing' }"
            @click="bucket = 'existing'"
          >
            <span>已存在 / 跳过</span>
            <span class="bucket-count neutral ui-money">{{ bucketCounts.existing }}</span>
          </button>
        </header>

        <div class="rows-scroll">
          <article
            v-for="row in visibleRows"
            :key="row.item.record.id + '|' + row.sourceIndex"
            class="import-row-card"
            :class="{ 'is-active': currentRowWrap?.item.record.id === row.item.record.id }"
            @click="selectRow(row.item.record.id)"
          >
            <div class="row-card-top">
              <input
                type="checkbox"
                :disabled="!row.item.canImport"
                :checked="row.item.canImport && !excluded.includes(row.item.record.id)"
                aria-label="勾选入库"
                @click.stop
                @change="toggleIncludeRow(row.item.record.id, ($event.target as HTMLInputElement).checked)"
              />
              <span class="row-date ui-money">{{ row.item.record.date || row.item.record.dateRange || '日期待填' }}</span>
              <strong class="row-seller" :title="row.item.record.seller">{{ row.item.record.seller || '收款方待填' }}</strong>
              <span class="row-total ui-money">{{ amountText(row.item.record.total) }}</span>
            </div>

            <div class="row-card-mid">
              <span class="truncate">{{ row.item.record.purpose || '无明细说明' }}</span>
              <span class="row-site">{{ row.item.record.project || '未填工地' }}</span>
            </div>

            <div class="row-card-foot">
              <span v-if="row.balanced" class="mini-pill ok">
                {{ row.item.record.cashWithoutEvidence || row.item.record.recordType === '现金无凭证' ? '现金免凭' : `已配平 · 已选 ${row.choices.length}` }}
              </span>
              <span v-else-if="row.group === 'existing'" class="mini-pill neutral">已有记录无需重复处理</span>
              <span v-else class="mini-pill warn">
                {{ row.availableCandidateCount ? `${row.availableCandidateCount} 份未分配候选` : '待选凭证' }} · 已选 {{ row.choices.length }}
              </span>

              <span v-if="!row.item.existing" class="ml-auto flex items-center gap-2" @click.stop>
                <button
                  type="button"
                  class="tiny-link"
                  @click="inlineEditId = inlineEditId === row.item.record.id ? '' : row.item.record.id"
                >
                  {{ inlineEditId === row.item.record.id ? '收起微调' : '补全/调整' }}
                </button>
              </span>
            </div>

            <div v-if="row.item.issues.length && row.group === 'pending'" class="row-issues">
              <span v-for="iss in row.item.issues.slice(0, 2)" :key="iss">{{ iss }}</span>
            </div>

            <!-- 行内轻量补全（如补付款人、工地、勾选现金免凭或确认疑似重复） -->
            <div v-if="!row.item.existing && inlineEditId === row.item.record.id && row.sourceRecord" class="inline-row-editor" @click.stop>
              <div class="grid grid-cols-2 gap-2">
                <label><span>付款日期</span><input v-model="row.sourceRecord.date" type="date" class="studio-input ui-money" /></label>
                <label><span>实付金额</span><input v-model="row.sourceRecord.total" type="number" step="0.01" class="studio-input ui-money" @input="row.sourceRecord.manualTotal = true" /></label>
                <label><span>付款人</span><input v-model="row.sourceRecord.payer" placeholder="如：赵东" class="studio-input" /></label>
                <label>
                  <span>使用工地</span>
                  <input v-model="row.sourceRecord.project" list="import-projects-dl" placeholder="选择或输入工地" class="studio-input" />
                </label>
                <label class="col-span-2"><span>收款方</span><input v-model="row.sourceRecord.seller" class="studio-input" /></label>
              </div>
              <label class="mt-2 flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer">
                <input
                  type="checkbox"
                  :checked="row.sourceRecord.cashWithoutEvidence || row.sourceRecord.recordType === '现金无凭证'"
                  @change="onSourceRecordCashToggle(row.sourceIndex, ($event.target as HTMLInputElement).checked)"
                />
                <span>现金免凭（自动设为现金方式）</span>
              </label>
              <label
                v-if="['需人工核对', '疑似重复', '已人工核对'].includes(row.item.status)"
                class="mt-1.5 flex items-start gap-1.5 text-xs text-amber-800 cursor-pointer"
              >
                <input
                  type="checkbox"
                  :checked="confirmed.includes(row.item.record.id)"
                  @change="toggleManualConfirm(row.item.record.id, ($event.target as HTMLInputElement).checked)"
                />
                <span>已核对原始行及疑似重复项，确认作为独立款项入库</span>
              </label>
            </div>
          </article>

          <div v-if="!visibleRows.length" class="py-12 text-center text-xs text-slate-400">
            {{ bucket === 'pending' ? '当前没有待处理的异常或待配图款项，可切换到「已配平就绪」点击右上角确认入库！' : '该分类下暂无记录' }}
          </div>
        </div>
        <datalist id="import-projects-dl">
          <option v-for="p in directory.projects" :key="p" :value="p" />
        </datalist>
      </aside>

      <!-- 右栏：当前选中款项的排他凭证匹配器（仅原件画布 1 个滚动条） -->
      <main class="matcher-pane" aria-label="凭证匹配预览">
        <template v-if="currentRowWrap">
          <header class="matcher-header">
            <div class="min-w-0">
              <div class="matcher-title">
                <strong>{{ currentRowWrap.item.record.seller || '收款方待补' }}</strong>
                <span class="text-xs text-slate-500 ui-money">
                  {{ isStageRow ? paymentRange(currentRowWrap.item.record.dateRange).label : (currentRowWrap.item.record.date || '日期未知') }}
                </span>
              </div>
              <div class="matcher-amounts">
                <span>清单金额 <b class="ui-money">{{ amountText(currentRowWrap.item.record.total) }}</b></span>
                <template v-if="isStageRow && stageResult">
                  <span>已核实 <b class="ui-money">{{ amountText(stageResult.total) }}</b></span>
                  <span>差额 <b class="ui-money">{{ amountText(stageResult.total - Number(currentRowWrap.item.record.total)) }}</b></span>
                  <span :class="stageResult.matches ? 'mini-pill ok' : 'mini-pill warn'">{{ stageResult.matches ? '已平账' : '待核对' }}</span>
                </template>
                <span v-else-if="currentOptions.balanced" class="mini-pill ok">金额已对上</span>
              </div>
            </div>

            <label v-if="evidence.length" class="unassigned-toggle">
              <input v-model="showUnassigned" type="checkbox" />
              <span>显示其余未勾选文件 ({{ currentOptions.unassignedList.length }})</span>
            </label>
          </header>

          <!-- 候选缩略图横向画廊（已被其他行勾选或已在台账中的照片绝不重复出现） -->
          <div v-if="evidence.length" class="thumb-strip" aria-label="可用凭证列表">
            <button
              v-for="entry in currentOptions.visibleList"
              :key="entry.index"
              type="button"
              class="thumb-card"
              :class="{ 'is-selected': currentFileWrap?.index === entry.index, 'is-linked': !!entry.choice }"
              :title="entry.candidate.file.name"
              @click="activeFileIndex = entry.index"
            >
              <div class="thumb-img-box">
                <EvidenceThumbnail :file="entry.candidate.file" />
              </div>
              <MiddleEllipsis class="text-[11px] font-medium" :text="entry.candidate.file.name" :tail="10" />
              <span :class="entry.choice ? 'mini-pill ok' : 'mini-pill neutral'">
                {{ entry.choice ? '已关联 · ' + entry.choice.kind : suggestedEvidenceKind(entry.candidate) }}
              </span>
            </button>
            <div v-if="!currentOptions.visibleList.length" class="text-xs text-slate-500 py-2">
              {{ currentOptions.balanced ? '已选齐匹配凭证。如需改选可勾选右上角「显示其余未勾选文件」。' : '无自动匹配的空闲凭证，请勾选右上角「显示其余未勾选文件」从剩余图片中挑选。' }}
            </div>
          </div>

          <!-- 原件高清画布（单滚动条） + 右侧勾选关联面板 -->
          <div v-if="currentFileWrap" class="matcher-viewer">
            <div class="viewer-canvas-col">
              <EvidenceDocument :file="currentFileWrap.candidate.file" fill-height />
            </div>
            <div class="viewer-meta-col">
              <label class="link-check-btn" :class="{ checked: !!currentFileWrap.choice }">
                <input
                  type="checkbox"
                  :checked="!!currentFileWrap.choice"
                  @change="toggleFileChoice(currentFileWrap, ($event.target as HTMLInputElement).checked)"
                />
                <span>{{ currentFileWrap.choice ? '已关联这份凭证' : '关联这份凭证' }}</span>
              </label>

              <p class="text-xs text-slate-500 m-0">{{ currentFileWrap.hint }}</p>

              <dl class="ocr-summary-card">
                <div><dt>识别收款方</dt><dd>{{ currentFileWrap.candidate.fields?.seller || '未识别' }}</dd></div>
                <div><dt>识别金额</dt><dd class="ui-money font-semibold">{{ amountText(currentFileWrap.candidate.fields?.total) }}</dd></div>
                <div><dt>识别日期</dt><dd class="ui-money">{{ currentFileWrap.candidate.fields?.date || '未识别' }}</dd></div>
                <div>
                  <dt>交易 / 订单号</dt>
                  <dd>
                    <TransactionNumber
                      v-if="currentFileWrap.candidate.fields?.transactionId || currentFileWrap.candidate.fields?.orderId"
                      :value="currentFileWrap.candidate.fields?.transactionId || currentFileWrap.candidate.fields?.orderId"
                    />
                    <span v-else class="text-slate-400">未识别</span>
                  </dd>
                </div>
              </dl>

              <label v-if="currentFileWrap.choice" class="flex flex-col gap-1 text-xs text-slate-600">
                <span>附件性质</span>
                <select
                  class="studio-select w-full"
                  :value="currentFileWrap.choice.kind"
                  :disabled="currentFileWrap.candidate.fields?.kind === 'order'"
                  @change="changeChoiceKind(currentFileWrap.choice, ($event.target as HTMLSelectElement).value)"
                >
                  <option>付款凭证</option>
                  <option>订单详情</option>
                  <option>其他附件</option>
                </select>
              </label>

              <div v-if="isStageRow && currentFileWrap.choice?.kind === '付款凭证'" class="stage-tx-list">
                <div class="text-xs font-semibold text-slate-700">阶段汇总 · 逐笔勾选计入</div>
                <label
                  v-for="(tx, txIdx) in currentCandidateTransactions"
                  :key="txIdx"
                  class="stage-tx-item"
                >
                  <input
                    type="checkbox"
                    :checked="!(currentFileWrap.choice.omit || []).includes(txIdx)"
                    @change="toggleStageTx(currentFileWrap.choice, txIdx, ($event.target as HTMLInputElement).checked)"
                  />
                  <div class="min-w-0 flex-1 text-xs">
                    <div class="ui-money">{{ tx.date || '日期未知' }} · <b>{{ amountText(tx.total) }}</b></div>
                    <div class="text-[11px] text-slate-400 truncate">{{ tx.transactionId || tx.orderId || '单号未知' }}</div>
                    <span v-if="stageCoveredSet.has(txIdx)" class="mini-pill warn mt-0.5">疑似重叠已自动排除</span>
                  </div>
                </label>
              </div>
            </div>
          </div>

          <div v-else class="flex-1 grid place-items-center text-xs text-slate-400 p-6 text-center">
            {{ evidence.length ? '点击上方缩略图或勾选「显示其余未勾选文件」查看原件' : '当前仅导入了 Excel 清单，可继续选择付款截图文件夹进行自动匹配' }}
          </div>
        </template>

        <div v-else class="flex-1 grid place-items-center text-xs text-slate-400">
          请在左侧选择一条款项进行查看与核对
        </div>
      </main>
    </div>
  </section>
</template>

<style scoped>
.import-studio {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: #ffffff;
  overflow: hidden;
}
.studio-toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 20px;
  border-bottom: 1px solid #e2e8f0;
  background: #fafbfd;
  flex-wrap: wrap;
  flex-shrink: 0;
}
.compact-picker { padding: 0; border: 0; background: none; flex-wrap: nowrap; }
.compact-picker :deep(> span) { display: none; }
.ocr-progress-chip {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 4px 10px;
  border-radius: 999px;
  background: #eff6ff;
  color: #1d4ed8;
  font-size: 12px;
  font-weight: 500;
  max-width: 300px;
}
.progress-filename { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 400; color: #3b82f6; }
.issue-chip {
  height: 28px; padding: 0 10px; border-radius: 999px; border: 1px solid #fde68a;
  background: #fffbeb; color: #b45309; font-size: 12px; white-space: nowrap;
}
.studio-right-actions { margin-left: auto; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.default-status-label { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: #475569; white-space: nowrap; }
.studio-select, .studio-input {
  height: 31px; padding: 0 8px; border-radius: 6px; border: 1px solid #cbd5e1;
  background: #ffffff; color: #0f172a; font-size: 12px;
}
.studio-btn {
  height: 32px; padding: 0 12px; border-radius: 7px; border: 1px solid #cbd5e1;
  background: #ffffff; color: #334155; font-size: 12px; font-weight: 500; white-space: nowrap;
}
.studio-btn:hover:not(:disabled) { background: #f8fafc; }
.studio-btn-primary {
  height: 32px; padding: 0 14px; border-radius: 7px; border: 0;
  background: #2563eb; color: #ffffff; font-size: 12px; font-weight: 600; white-space: nowrap;
}
.studio-btn-primary:hover:not(:disabled) { background: #1d4ed8; }
.studio-btn-primary:disabled, .studio-btn:disabled { opacity: 0.5; cursor: not-allowed; }
.issues-drawer {
  max-height: 110px; overflow-y: auto; padding: 8px 20px;
  background: #fffbeb; border-bottom: 1px solid #fde68a; display: grid; gap: 3px; flex-shrink: 0;
}
.studio-empty {
  flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: 8px; color: #94a3b8; text-align: center; padding: 32px;
}
.studio-empty strong { font-size: 15px; color: #1e293b; }
.studio-empty span { font-size: 12px; max-width: 460px; line-height: 1.6; }
.studio-split {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(360px, 0.92fr) minmax(420px, 1.35fr);
  overflow: hidden;
}
.rows-pane {
  display: flex; flex-direction: column; min-width: 0; min-height: 0;
  border-right: 1px solid #e2e8f0; background: #ffffff; overflow: hidden;
}
.bucket-tabs {
  display: grid; grid-template-columns: repeat(3, minmax(0, 1fr));
  border-bottom: 1px solid #e2e8f0; background: #f8fafc; flex-shrink: 0;
}
.bucket-tabs button {
  height: 38px; padding: 0 8px; border: 0; border-bottom: 2px solid transparent;
  background: transparent; color: #64748b; font-size: 12px; font-weight: 500;
  display: inline-flex; align-items: center; justify-content: center; gap: 5px; white-space: nowrap;
}
.bucket-tabs button.active {
  background: #ffffff; color: #1d4ed8; border-bottom-color: #2563eb; font-weight: 600;
}
.bucket-count { padding: 1px 6px; border-radius: 999px; font-size: 11px; font-weight: 600; }
.bucket-count.warn { background: #fffbeb; color: #b45309; }
.bucket-count.ok { background: #ecfdf5; color: #047857; }
.bucket-count.neutral { background: #e2e8f0; color: #475569; }
.rows-scroll {
  flex: 1; min-height: 0; overflow-y: auto; padding: 8px 10px;
  display: flex; flex-direction: column; gap: 6px; scrollbar-gutter: stable;
}
.import-row-card {
  padding: 10px 12px; border-radius: 8px; border: 1px solid #e2e8f0;
  background: #ffffff; cursor: pointer; display: flex; flex-direction: column; gap: 5px;
}
.import-row-card:hover { background: #f8fafc; }
.import-row-card.is-active { border-color: #3b82f6; background: #eff6ff; }
.row-card-top { display: flex; align-items: center; gap: 7px; min-width: 0; }
.row-date { font-size: 12px; color: #64748b; white-space: nowrap; flex-shrink: 0; }
.row-seller { font-size: 13px; color: #0f172a; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.row-total { margin-left: auto; font-size: 13px; font-weight: 650; color: #0f172a; white-space: nowrap; }
.row-card-mid { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 12px; color: #64748b; }
.row-site { flex-shrink: 0; padding: 1px 6px; border-radius: 999px; background: #f1f5f9; color: #475569; font-size: 11px; white-space: nowrap; }
.row-card-foot { display: flex; align-items: center; gap: 6px; margin-top: 2px; }
.mini-pill {
  display: inline-flex; align-items: center; height: 20px; padding: 0 7px;
  border-radius: 999px; font-size: 11px; font-weight: 550; white-space: nowrap;
}
.mini-pill.ok { background: #ecfdf5; color: #047857; }
.mini-pill.warn { background: #fffbeb; color: #b45309; }
.mini-pill.neutral { background: #f1f5f9; color: #475569; }
.tiny-link { border: 0; background: transparent; color: #2563eb; font-size: 11px; padding: 0; white-space: nowrap; }
.tiny-link:hover { text-decoration: underline; }
.row-issues { font-size: 11px; color: #b45309; display: grid; gap: 2px; }
.inline-row-editor {
  margin-top: 6px; padding: 10px; border-radius: 7px; background: #ffffff;
  border: 1px solid #cbd5e1; font-size: 12px; color: #475569;
}
.inline-row-editor label { display: flex; flex-direction: column; gap: 3px; }
.matcher-pane {
  display: flex; flex-direction: column; min-width: 0; min-height: 0; background: #ffffff; overflow: hidden;
}
.matcher-header {
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  padding: 10px 18px; border-bottom: 1px solid #e2e8f0; flex-shrink: 0; flex-wrap: wrap;
}
.matcher-title { display: flex; align-items: baseline; gap: 8px; font-size: 14px; color: #0f172a; }
.matcher-amounts { display: flex; align-items: center; gap: 12px; margin-top: 3px; font-size: 12px; color: #475569; flex-wrap: wrap; }
.unassigned-toggle {
  display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px;
  border-radius: 999px; background: #f1f5f9; font-size: 12px; color: #334155; cursor: pointer; white-space: nowrap;
}
.thumb-strip {
  display: flex; gap: 8px; overflow-x: auto; padding: 8px 18px;
  border-bottom: 1px solid #e2e8f0; background: #fafbfd; flex-shrink: 0;
}
.thumb-card {
  width: 126px; flex-shrink: 0; padding: 6px; border-radius: 7px;
  border: 1px solid #e2e8f0; background: #ffffff; text-align: left;
  display: flex; flex-direction: column; gap: 4px;
}
.thumb-card:hover { background: #f8fafc; }
.thumb-card.is-selected { border-color: #2563eb; background: #eff6ff; }
.thumb-card.is-linked { border-color: #10b981; }
.thumb-img-box { height: 54px; overflow: hidden; border-radius: 4px; background: #f8fafc; display: grid; place-items: center; }
.matcher-viewer {
  flex: 1; min-height: 0; display: grid;
  grid-template-columns: minmax(0, 1.45fr) 248px; overflow: hidden;
}
.viewer-canvas-col {
  display: flex; flex-direction: column; min-width: 0; min-height: 0;
  padding: 12px; border-right: 1px solid #e2e8f0; overflow: hidden;
}
.viewer-meta-col {
  overflow-y: auto; padding: 14px; display: flex; flex-direction: column; gap: 10px;
}
.link-check-btn {
  display: flex; align-items: center; gap: 8px; padding: 9px 12px;
  border-radius: 8px; border: 1px solid #cbd5e1; background: #f8fafc;
  font-size: 13px; font-weight: 600; color: #1e293b; cursor: pointer;
}
.link-check-btn.checked { border-color: #2563eb; background: #eff6ff; color: #1d4ed8; }
.ocr-summary-card {
  margin: 0; padding: 10px; border-radius: 8px; border: 1px solid #e2e8f0;
  background: #fafbfd; display: grid; gap: 7px; font-size: 12px;
}
.ocr-summary-card dt { color: #64748b; font-size: 11px; }
.ocr-summary-card dd { margin: 2px 0 0; color: #0f172a; overflow-wrap: anywhere; }
.stage-tx-list { display: flex; flex-direction: column; gap: 6px; padding-top: 6px; border-top: 1px solid #e2e8f0; }
.stage-tx-item { display: flex; align-items: flex-start; gap: 6px; padding: 6px 0; border-bottom: 1px solid #f1f5f9; cursor: pointer; }
@media (max-width: 960px) {
  .studio-split { grid-template-columns: minmax(0, 1fr); overflow-y: auto; }
  .matcher-viewer { grid-template-columns: minmax(0, 1fr); }
  .viewer-canvas-col { height: 340px; border-right: 0; border-bottom: 1px solid #e2e8f0; }
}
</style>
