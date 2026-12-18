<script setup lang="ts">
import { computed, defineAsyncComponent, h, nextTick, ref, shallowRef, watch } from 'vue';
import BookkeepingView from './views/BookkeepingView.vue';
import { Tabs } from '@vuetify/v0';
import type { Component, ComponentPublicInstance } from 'vue';
import { matchSupplementHash } from './composables/supplement-dialog.ts';
import WorkspaceSkeleton from './components/WorkspaceSkeleton.vue';
import { loadBookkeepingPrefs, saveBookkeepingPrefs } from './lib/bookkeeping.ts';
import { pendingInvoicePaymentCount, pendingPaymentCount } from './lib/payment-store.ts';

const loaders = {
  payments: () => import('./views/PaymentWorkbenchView.vue'),
  invoice: () => import('./views/InvoiceView.vue'),
  delivery: () => import('./views/DeliveryView.vue'),
  ledger: () => import('./views/InvoiceLedgerView.vue'),
  'expense-directory': () => import('./views/ExpenseDirectoryView.vue'),
  supplier: () => import('./views/SupplierView.vue'),
  price: () => import('./views/PriceCompareView.vue'),
  settings: () => import('./views/SettingsView.vue'),
};
type LazyView = keyof typeof loaders;
type View = LazyView | 'bookkeeping';

function lazy(load: () => Promise<{ default: Component }>, variant: 'stream' | 'table' | 'split') {
  return defineAsyncComponent({ loader: load, loadingComponent: () => h(WorkspaceSkeleton, { variant }), delay: 0 });
}

const PaymentWorkbenchView = lazy(loaders.payments, 'stream');
const InvoiceView = lazy(loaders.invoice, 'split');
const DeliveryView = lazy(loaders.delivery, 'split');
const InvoiceLedgerView = lazy(loaders.ledger, 'table');
const ExpenseDirectoryView = lazy(loaders['expense-directory'], 'table');
const SupplierView = lazy(loaders.supplier, 'table');
const PriceCompareView = lazy(loaders.price, 'table');
const SettingsView = lazy(loaders.settings, 'stream');
const SupplementMatchDialog = defineAsyncComponent(() => import('./components/SupplementMatchDialog.vue'));

function preload(id: string) {
  if (Object.hasOwn(loaders, id)) void loaders[id as LazyView]().catch(() => {});
}

interface PaymentTarget { files?: File[]; id?: string }
interface PaymentHandle { openExternalFilesOrRecord(files?: File[], id?: string): Promise<void> }
const paymentWorkbenchRef = shallowRef<PaymentHandle>();
const pendingTarget = shallowRef<PaymentTarget>();

function bindPayment(instance: Element | ComponentPublicInstance | null) {
  if (instance && 'openExternalFilesOrRecord' in instance && typeof instance.openExternalFilesOrRecord === 'function') {
    paymentWorkbenchRef.value = instance as PaymentHandle;
    void deliverTarget();
  }
}

async function deliverTarget() {
  const pending = pendingTarget.value;
  const handle = paymentWorkbenchRef.value;
  if (!pending || !handle) return;
  pendingTarget.value = undefined;
  await nextTick();
  await handle.openExternalFilesOrRecord(pending.files, pending.id);
}

const initialPrefs = loadBookkeepingPrefs();
const sidebarCollapsed = shallowRef(initialPrefs.sidebarCollapsed);

function toggleSidebar() {
  sidebarCollapsed.value = !sidebarCollapsed.value;
  const latest = loadBookkeepingPrefs();
  saveBookkeepingPrefs({ ...latest, sidebarCollapsed: sidebarCollapsed.value });
}

const ledgerBuyerCheck = shallowRef('all');
const archiveSiteTarget = shallowRef('');
const supplierTarget = shallowRef('');
const bookkeepingSiteTarget = shallowRef('');

const view = shallowRef<View>('bookkeeping');
const visited = ref(new Set<View>(['bookkeeping']));

watch(view, value => {
  visited.value.add(value);
  if (value !== 'ledger') ledgerBuyerCheck.value = 'all';
});

function inspectBuyerIssues() {
  ledgerBuyerCheck.value = 'issues';
  view.value = 'ledger';
}

function openArchiveSite(project: string) {
  archiveSiteTarget.value = project;
  view.value = 'expense-directory';
}

function openSupplier(nameOrId: string) {
  supplierTarget.value = nameOrId;
  view.value = 'supplier';
}

function openBookkeepingSite(project: string) {
  bookkeepingSiteTarget.value = project;
  view.value = 'bookkeeping';
}

async function openPaymentTarget(payload: PaymentTarget = {}) {
  pendingTarget.value = payload;
  view.value = 'payments';
  await deliverTarget();
}

const paymentTodoCount = computed(
  () => (pendingInvoicePaymentCount.value || 0) + (pendingPaymentCount.value || 0)
);

const navGroups = computed(() => [
  {
    id: 'finance',
    title: '日常账务',
    items: [
      { id: 'bookkeeping', label: '工人费用报销', icon: 'book', badge: 0 },
      { id: 'payments', label: '工程付款管理', icon: 'payment', badge: paymentTodoCount.value },
      { id: 'invoice', label: '发票工作台', icon: 'scan', badge: 0 },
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

function activate(value: unknown) {
  if (typeof value === 'string' && (value === 'settings' || allTabs.value.some(tab => tab.id === value))) {
    view.value = value as View;
  }
}
</script>

<template>
  <Tabs.Root :model-value="view" @update:model-value="activate" orientation="vertical" activation="manual">
    <div class="app-shell v4-scope" :class="{ 'is-collapsed': sidebarCollapsed }">
      <aside class="app-sidebar">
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

        <Tabs.List class="app-navigation" label="功能导航">
          <div v-for="group in navGroups" :key="group.id" class="nav-group">
            <div v-if="!sidebarCollapsed" class="nav-group-label">{{ group.title }}</div>
            <div v-else class="nav-group-divider" aria-hidden="true"></div>
            <Tabs.Item
              v-for="tab in group.items"
              :key="tab.id"
              :value="tab.id"
              class="app-nav-item"
              v-bind="{ title: sidebarCollapsed ? tab.label : undefined, onPointerenter: () => preload(tab.id) }"
            >
              <span class="nav-icon-box">
                <AppIcon :name="tab.icon" :size="16" class="nav-item-icon" />
              </span>
              <span v-show="!sidebarCollapsed" class="nav-item-text">{{ tab.label }}</span>
              <small v-if="!sidebarCollapsed && tab.badge > 0" class="nav-badge mono">{{ tab.badge }}</small>
              <span v-else-if="sidebarCollapsed && tab.badge > 0" class="nav-dot" aria-hidden="true"></span>
            </Tabs.Item>
          </div>
        </Tabs.List>

        <div class="app-sidebar-bottom">
          <LocalDataStatus :compact="sidebarCollapsed" />
          <Tabs.Item
            value="settings"
            class="app-nav-item settings-item"
            v-bind="{ title: sidebarCollapsed ? '设置' : '数据备份、归档、识别规范与云识别设置', onPointerenter: () => preload('settings') }"
          >
            <span class="nav-icon-box">
              <AppIcon name="settings" :size="16" class="nav-item-icon" />
            </span>
            <span v-show="!sidebarCollapsed" class="nav-item-text">设置</span>
          </Tabs.Item>
        </div>
      </aside>

      <main class="app-main">
        <Tabs.Panel v-for="tab in allTabs" :key="tab.id" :value="tab.id" class="tab-panel">
          <BookkeepingView
            v-if="tab.id === 'bookkeeping'"
            :active="view === 'bookkeeping'"
            :initial-site="bookkeepingSiteTarget"
            @open-payments-tab="view = 'payments'"
          />
          <PaymentWorkbenchView
            v-else-if="tab.id === 'payments' && visited.has('payments')"
            :ref="bindPayment"
            @open-archive-site="openArchiveSite"
            @open-supplier="openSupplier"
          />
          <InvoiceView
            v-else-if="tab.id === 'invoice' && visited.has('invoice')"
            :active="view === 'invoice'"
            @open-bookkeeping="openPaymentTarget"
          />
          <KeepAlive v-else>
            <InvoiceLedgerView
              v-if="tab.id === 'ledger' && view === tab.id"
              :initial-buyer-check="ledgerBuyerCheck"
              @open-supplier="openSupplier"
            />
            <ExpenseDirectoryView
              v-else-if="tab.id === 'expense-directory' && view === tab.id"
              :initial-site="archiveSiteTarget"
              @inspect-buyers="inspectBuyerIssues"
              @open-bookkeeping-site="openBookkeepingSite"
            />
            <DeliveryView v-else-if="tab.id === 'delivery' && view === tab.id" />
            <SupplierView
              v-else-if="tab.id === 'supplier' && view === tab.id"
              :initial-supplier="supplierTarget"
            />
            <PriceCompareView v-else-if="tab.id === 'price' && view === tab.id" />
          </KeepAlive>
        </Tabs.Panel>
        <Tabs.Panel value="settings" class="tab-panel">
          <SettingsView v-if="visited.has('settings')" :active="view === 'settings'" />
        </Tabs.Panel>
      </main>

      <SupplementMatchDialog v-if="matchSupplementHash" />
      <ToastHost />
    </div>
  </Tabs.Root>
</template>

<style scoped>
.app-shell {
  display: grid;
  grid-template-columns: 232px minmax(0, 1fr);
  height: 100dvh;
  min-height: 0;
  align-items: stretch;
  overflow: hidden;
  background: var(--bg);
  transition: grid-template-columns 0.16s ease;
}
.app-shell.is-collapsed {
  grid-template-columns: 64px minmax(0, 1fr);
}
.app-sidebar {
  position: relative;
  width: 100%;
  height: 100dvh;
  display: flex;
  flex-direction: column;
  background: #fbfbfc;
  border-right: 1px solid var(--bd);
  overflow: hidden;
}
.app-brand {
  height: 64px;
  padding: 0 14px 0 18px;
  border-bottom: 1px solid var(--bd2);
  display: flex;
  align-items: center;
  gap: 11px;
  flex-shrink: 0;
}
.app-shell.is-collapsed .app-brand {
  justify-content: center;
  padding: 0 8px;
}
.app-shell.is-collapsed .app-brand-mark {
  display: none;
}
.app-brand-mark {
  width: 34px;
  height: 34px;
  border-radius: 10px;
  background: linear-gradient(135deg, #3b82f6, #1d4ed8);
  color: #fff;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}
.app-brand-text {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  line-height: 1.25;
}
.app-brand-text strong {
  font-size: 15px;
  font-weight: 700;
  color: var(--tx);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.app-brand-text small {
  font-size: 11.5px;
  color: #64748b;
  font-weight: 400;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.sidebar-collapse-btn {
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: #94a3b8;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}
.sidebar-collapse-btn:hover {
  background: #eef1f5;
  color: var(--tx);
}
.app-navigation {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 16px 12px;
  display: flex;
  flex-direction: column;
  gap: 18px;
}
.nav-group {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.nav-group-label {
  padding: 0 12px 6px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--tx3);
  letter-spacing: 0.04em;
}
.nav-group-divider {
  height: 1px;
  margin: 2px 6px 6px;
  background: var(--bd2);
}
.app-nav-item {
  position: relative;
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  height: 42px;
  padding: 0 12px;
  border: 0;
  border-radius: 10px;
  color: var(--tx2);
  background: transparent;
  font-size: 13.5px;
  font-weight: 500;
  text-align: left;
  white-space: nowrap;
  transition: background-color 0.15s ease, color 0.15s ease;
}
.app-shell.is-collapsed .app-nav-item {
  justify-content: center;
  padding: 0;
}
.nav-icon-box {
  width: 28px;
  height: 28px;
  border-radius: 8px;
  display: grid;
  place-items: center;
  color: #64748b;
  background: transparent;
  flex-shrink: 0;
  transition: background-color 0.15s ease, color 0.15s ease, box-shadow 0.15s ease;
}
.app-nav-item:hover {
  background: #f1f3f6;
  color: var(--tx);
}
.app-nav-item:hover .nav-icon-box {
  color: var(--a);
}
.app-nav-item[aria-selected="true"] {
  background: var(--a-s);
  color: var(--a-d);
  font-weight: 650;
}
.app-nav-item[aria-selected="true"] .nav-icon-box {
  background: var(--a);
  color: #fff;
  box-shadow: 0 4px 10px -4px var(--a);
}
.nav-item-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.nav-badge {
  margin-left: auto;
  padding: 1px 8px;
  border-radius: 99px;
  background: var(--wnb);
  border: 1px solid var(--wnl);
  color: var(--wn);
  font-size: 11px;
  font-weight: 600;
  flex-shrink: 0;
}
.nav-dot {
  position: absolute;
  top: 8px;
  right: 10px;
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: #f59e0b;
}
.app-sidebar-bottom {
  padding: 12px;
  border-top: 1px solid var(--bd2);
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex-shrink: 0;
}
.app-main {
  min-width: 0;
  min-height: 0;
  height: 100dvh;
  padding: 24px;
  background: var(--bg);
  display: flex;
  flex-direction: column;
  overflow-y: auto;
  box-sizing: border-box;
}
.tab-panel {
  outline: 0;
}
.tab-panel:not([hidden]) {
  flex: 1 0 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.tab-panel[hidden] {
  display: none;
}
@media (max-width: 760px) {
  .app-shell,
  .app-shell.is-collapsed {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: auto minmax(0, 1fr);
  }
  .app-sidebar {
    height: auto;
    border-right: 0;
    border-bottom: 1px solid var(--bd);
  }
  .app-navigation {
    flex-direction: row;
    overflow-x: auto;
    padding: 8px 10px;
    gap: 8px;
  }
  .nav-group {
    flex-direction: row;
    align-items: center;
  }
  .nav-group-label,
  .nav-group-divider,
  .sidebar-collapse-btn,
  .app-sidebar-bottom {
    display: none;
  }
  .app-main {
    height: auto;
    padding: 12px;
  }
}
@media (prefers-reduced-motion: no-preference) {
  .tab-panel:not([hidden]) {
    animation: reveal-view 120ms ease-out;
  }
  @keyframes reveal-view {
    from { opacity: .7 }
    to { opacity: 1 }
  }
}
</style>
