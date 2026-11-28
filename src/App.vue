<script setup>
import { computed, defineAsyncComponent, getCurrentInstance, nextTick, shallowRef, useTemplateRef, watch } from 'vue';
import BookkeepingView from './views/BookkeepingView.vue';
import InvoiceView from './views/InvoiceView.vue';
import { invoiceStore } from './invoiceStore.js';
import { loadBookkeepingPrefs, saveBookkeepingPrefs } from './lib/bookkeeping.js';
import { pendingInvoicePaymentCount, pendingPaymentCount } from './lib/payment-store.js';

const PaymentWorkbenchView = defineAsyncComponent(() => import('./views/PaymentWorkbenchView.vue'));
const DeliveryView = defineAsyncComponent(() => import('./views/DeliveryView.vue'));
const InvoiceLedgerView = defineAsyncComponent(() => import('./views/InvoiceLedgerView.vue'));
const ExpenseDirectoryView = defineAsyncComponent(() => import('./views/ExpenseDirectoryView.vue'));
const SettingsDialog = defineAsyncComponent(() => import('./components/SettingsDialog.vue'));
const SupplementMatchDialog = defineAsyncComponent(() => import('./components/SupplementMatchDialog.vue'));

const app = getCurrentInstance().appContext.app;
function tableView(loadView) {
  return defineAsyncComponent(async () => {
    const { installTableUi } = await import('./lib/table-ui.js');
    installTableUi(app);
    return loadView();
  });
}
const SupplierView = tableView(() => import('./views/SupplierView.vue'));
const PriceCompareView = tableView(() => import('./views/PriceCompareView.vue'));

const paymentWorkbenchRef = useTemplateRef('paymentWorkbenchRef');
const settingsOpen = shallowRef(false);
const initialPrefs = loadBookkeepingPrefs();
const sidebarCollapsed = shallowRef(initialPrefs.sidebarCollapsed);

function toggleSidebar() {
  sidebarCollapsed.value = !sidebarCollapsed.value;
  const latest = loadBookkeepingPrefs();
  saveBookkeepingPrefs({ ...latest, sidebarCollapsed: sidebarCollapsed.value });
}

const ledgerBuyerCheck = shallowRef('all');
const view = shallowRef('bookkeeping'); // 默认启动进入「每日记账」
watch(view, value => {
  if (value !== 'ledger') ledgerBuyerCheck.value = 'all';
});

function inspectBuyerIssues() {
  ledgerBuyerCheck.value = 'issues';
  view.value = 'ledger';
}

async function openPaymentTarget(payload = {}) {
  view.value = 'payments';
  await nextTick();
  await paymentWorkbenchRef.value?.openExternalFilesOrRecord(payload.files, payload.id);
}

const paymentTodoCount = computed(
  () => (pendingInvoicePaymentCount.value || 0) + (pendingPaymentCount.value || 0)
);

const navGroups = computed(() => [
  {
    id: 'finance',
    title: '日常账务',
    items: [
      { id: 'bookkeeping', label: '每日记账', icon: 'book', badge: 0 },
      { id: 'payments', label: '付款与报销', icon: 'payment', badge: paymentTodoCount.value },
      { id: 'invoice', label: '发票工作台', icon: 'invoice', badge: 0 },
      { id: 'ledger', label: '历史进项台账', icon: 'ledger', badge: 0 },
    ],
  },
  {
    id: 'materials',
    title: '工程物资',
    items: [
      { id: 'delivery', label: '送货单整理', icon: 'delivery', badge: 0 },
      { id: 'price', label: '单价对比', icon: 'chart', badge: 0 },
    ],
  },
  {
    id: 'archives',
    title: '汇总档案',
    items: [
      { id: 'expense-directory', label: '费用汇总与档案', icon: 'building', badge: 0 },
      { id: 'supplier', label: '分供方库', icon: 'supplier', badge: 0 },
    ],
  },
]);

const allTabs = computed(() => navGroups.value.flatMap(group => group.items));

function moveTabFocus(event) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const buttons = Array.from(event.currentTarget.querySelectorAll('[role=tab]'));
  const index = buttons.indexOf(event.target);
  if (index === -1) return;
  const targets = {
    Home: 0,
    End: buttons.length - 1,
    ArrowLeft: index - 1,
    ArrowRight: index + 1,
    ArrowUp: index - 1,
    ArrowDown: index + 1,
  };
  if (!(event.key in targets)) return;
  event.preventDefault();
  buttons[(targets[event.key] + buttons.length) % buttons.length].focus();
}
</script>

<template>
  <div class="app-shell" :class="{ 'is-collapsed': sidebarCollapsed }">
    <header class="app-sidebar">
      <div class="app-brand">
        <span class="app-brand-mark" aria-hidden="true">
          <AppIcon name="invoice" :size="18" />
        </span>
        <div v-show="!sidebarCollapsed" class="app-brand-text">
          <strong>票据与记账</strong>
          <small>工程票据与日常账务</small>
        </div>
        <button
          type="button"
          class="sidebar-collapse-btn"
          :title="sidebarCollapsed ? '展开导航栏' : '收起导航栏'"
          :aria-label="sidebarCollapsed ? '展开导航栏' : '收起导航栏'"
          @click="toggleSidebar"
        >
          <AppIcon name="sidebar" :size="15" />
        </button>
      </div>

      <div class="app-navigation" role="tablist" aria-label="功能导航" @keydown="moveTabFocus">
        <div v-for="group in navGroups" :key="group.id" class="nav-group">
          <div v-if="!sidebarCollapsed" class="nav-group-label">{{ group.title }}</div>
          <div v-else class="nav-group-divider" aria-hidden="true"></div>
          <button
            v-for="tab in group.items"
            :key="tab.id"
            :id="'tab-' + tab.id"
            type="button"
            role="tab"
            class="app-nav-item"
            :title="sidebarCollapsed ? tab.label : undefined"
            :aria-controls="'panel-' + tab.id"
            :aria-selected="view === tab.id"
            :data-state="view === tab.id ? 'active' : 'inactive'"
            :tabindex="view === tab.id ? 0 : -1"
            @focus="view = tab.id"
            @click="view = tab.id"
          >
            <AppIcon :name="tab.icon" :size="17" class="nav-item-icon" />
            <span v-show="!sidebarCollapsed" class="nav-item-text">{{ tab.label }}</span>
            <small v-if="!sidebarCollapsed && tab.badge > 0" class="nav-badge ui-money">{{ tab.badge }}</small>
            <span v-else-if="sidebarCollapsed && tab.badge > 0" class="nav-dot" aria-hidden="true"></span>
          </button>
        </div>
      </div>

      <div class="app-sidebar-bottom">
        <LocalDataStatus :compact="sidebarCollapsed" />
        <button
          type="button"
          class="app-nav-item settings-item"
          title="云识别与数据备份设置"
          @click="settingsOpen = true"
        >
          <AppIcon name="settings" :size="17" class="nav-item-icon" />
          <span v-show="!sidebarCollapsed" class="nav-item-text">设置</span>
        </button>
      </div>
    </header>

    <main class="app-main" :class="{ 'flush-main': view === 'bookkeeping' || view === 'payments' }">
      <div
        v-for="tab in allTabs"
        :key="tab.id"
        :id="'panel-' + tab.id"
        role="tabpanel"
        :aria-labelledby="'tab-' + tab.id"
        :hidden="view !== tab.id"
        :data-state="view === tab.id ? 'active' : 'inactive'"
        tabindex="0"
        class="tab-panel outline-none"
      >
        <BookkeepingView
          v-if="tab.id === 'bookkeeping'"
          :active="view === 'bookkeeping'"
          @open-payments-tab="view = 'payments'"
        />
        <PaymentWorkbenchView
          v-else-if="tab.id === 'payments' && (view === 'payments' || paymentWorkbenchRef)"
          ref="paymentWorkbenchRef"
        />
        <InvoiceView
          v-else-if="tab.id === 'invoice'"
          :active="view === 'invoice'"
          @open-bookkeeping="openPaymentTarget"
        />
        <template v-else-if="view === tab.id">
          <InvoiceLedgerView v-if="view === 'ledger'" :initial-buyer-check="ledgerBuyerCheck" />
          <ExpenseDirectoryView v-else-if="view === 'expense-directory'" @inspect-buyers="inspectBuyerIssues" />
          <DeliveryView v-else-if="view === 'delivery'" />
          <SupplierView v-else-if="view === 'supplier'" />
          <PriceCompareView v-else-if="view === 'price'" />
        </template>
      </div>
    </main>

    <SupplementMatchDialog v-if="invoiceStore.matchSupplementHash" />
    <ToastHost />
    <SettingsDialog v-if="settingsOpen" v-model:open="settingsOpen" />
  </div>
</template>

<style scoped>
.app-shell {
  display: grid;
  grid-template-columns: 208px minmax(0, 1fr);
  height: 100dvh;
  min-height: 0;
  align-items: stretch;
  overflow: hidden;
  background: #f8fafc;
  transition: grid-template-columns 0.16s ease;
}
.app-shell.is-collapsed {
  grid-template-columns: 60px minmax(0, 1fr);
}
.app-sidebar {
  position: relative;
  width: 100%;
  height: 100dvh;
  display: flex;
  flex-direction: column;
  padding: 0;
  background: #f8fafc;
  border-right: 1px solid #e2e8f0;
  overflow: hidden;
}
.app-brand {
  height: 54px;
  padding: 0 12px;
  border-bottom: 1px solid #e2e8f0;
  display: flex;
  align-items: center;
  gap: 9px;
  flex-shrink: 0;
}
.app-shell.is-collapsed .app-brand { justify-content: center; padding: 0 6px; }
.app-shell.is-collapsed .app-brand-mark { display: none; }
.app-brand-mark {
  width: 28px; height: 28px; border-radius: 7px;
  background: #eff6ff; border: 1px solid #dbeafe; color: #2563eb;
  display: grid; place-items: center; flex-shrink: 0;
}
.app-brand-text { min-width: 0; flex: 1; display: flex; flex-direction: column; line-height: 1.2; }
.app-brand-text strong { font-size: 14px; font-weight: 650; color: #0f172a; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.app-brand-text small { font-size: 11px; color: #64748b; font-weight: 400; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sidebar-collapse-btn {
  width: 28px; height: 28px; border: 0; border-radius: 6px;
  background: transparent; color: #64748b; display: grid; place-items: center; flex-shrink: 0;
}
.sidebar-collapse-btn:hover { background: #e2e8f0; color: #0f172a; }
.app-navigation {
  flex: 1; min-height: 0; overflow-y: auto; padding: 12px 10px;
  display: flex; flex-direction: column; gap: 14px;
}
.nav-group { display: flex; flex-direction: column; gap: 3px; }
.nav-group-label { padding: 0 10px 4px; font-size: 11px; font-weight: 550; color: #94a3b8; letter-spacing: 0.02em; }
.nav-group-divider { height: 1px; margin: 2px 6px 6px; background: #e2e8f0; }
.app-nav-item {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 36px;
  padding: 0 10px;
  border: 0;
  border-radius: 8px;
  color: #475569;
  background: transparent;
  font-size: 13px;
  font-weight: 500;
  text-align: left;
  white-space: nowrap;
  transition: background-color 0.15s ease, color 0.15s ease;
}
.app-shell.is-collapsed .app-nav-item { justify-content: center; padding: 0; }
.app-nav-item:hover { background: #eef2f6; color: #0f172a; }
.app-nav-item[data-state="active"] { background: #eff6ff; color: #1d4ed8; font-weight: 600; }
.nav-item-icon { flex-shrink: 0; }
.nav-item-text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; font-size: 13px; }
.nav-badge {
  margin-left: auto;
  padding: 1px 7px;
  border-radius: 999px;
  background: #fffbeb;
  border: 1px solid #fde68a;
  color: #b45309;
  font-size: 11px;
  font-weight: 600;
  flex-shrink: 0;
}
.app-nav-item[data-state="active"] .nav-badge { background: #dbeafe; border-color: #bfdbfe; color: #1d4ed8; }
.nav-dot { position: absolute; top: 7px; right: 9px; width: 6px; height: 6px; border-radius: 999px; background: #f59e0b; }
.app-sidebar-bottom { padding: 8px 10px 10px; border-top: 1px solid #e2e8f0; display: flex; flex-direction: column; gap: 2px; flex-shrink: 0; }
.app-main {
  min-width: 0; min-height: 0; height: 100dvh; padding: 12px;
  background: #f8fafc; display: flex; flex-direction: column; overflow-y: auto; box-sizing: border-box;
}
.app-main.flush-main { padding: 0; background: #ffffff; overflow: hidden; }
.tab-panel[data-state="active"] { flex: 1 0 0; min-height: 0; display: flex; flex-direction: column; }
.tab-panel[data-state="inactive"] { display: none; }
@media (max-width: 760px) {
  .app-shell, .app-shell.is-collapsed { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(0, 1fr); }
  .app-sidebar { height: auto; border-right: 0; border-bottom: 1px solid #e2e8f0; }
  .app-navigation { flex-direction: row; overflow-x: auto; padding: 6px 10px; gap: 8px; }
  .nav-group { flex-direction: row; align-items: center; }
  .nav-group-label, .nav-group-divider, .sidebar-collapse-btn, .app-sidebar-bottom { display: none; }
  .app-main { height: auto; }
}
</style>
