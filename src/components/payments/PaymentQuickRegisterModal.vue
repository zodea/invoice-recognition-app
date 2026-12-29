<script setup lang="ts">
import { reactive } from 'vue';
import { UiModal } from '../ui/modal.ts';
import AppIcon from '../AppIcon.vue';
import V4DateInput from '../v4/V4DateInput.vue';
import V4SiteCombobox from '../v4/V4SiteCombobox.vue';
import { buildDailyBookkeepingRecord } from '../../lib/bookkeeping.ts';
import { directory } from '../../lib/expense-directory.ts';
import { flushLocalData } from '../../lib/local-data.ts';
import { paymentStore, savePayments } from '../../lib/payment-store.ts';
import { supplierStore } from '../../lib/supplier-directory.ts';
import { toast, toastError, toastWarn } from '../../lib/toast.ts';

const open = defineModel<boolean>('open', { required: true });

const regForm = reactive({
  date: new Date().toISOString().slice(0, 10),
  seller: '',
  project: directory.projects[0] || '',
  buyer: directory.buyers[0] || '',
  payer: '公司账户',
  paymentMethod: '银行转账',
  amount: '',
  note: '',
});

async function submitRegPayment() {
  if (!regForm.seller.trim() || !(Number(regForm.amount) > 0)) {
    toastWarn('请填写分供方和实付金额');
    return;
  }
  try {
    const rec = buildDailyBookkeepingRecord({
      kind: 'site_expense',
      date: regForm.date,
      seller: regForm.seller.trim(),
      project: regForm.project,
      buyer: regForm.buyer,
      payer: regForm.payer,
      paymentMethod: regForm.paymentMethod,
      amount: regForm.amount,
      note: regForm.note,
      invoiceState: 'pending',
    });
    savePayments([rec, ...paymentStore.rows]);
    await flushLocalData();
    open.value = false;
    regForm.seller = '';
    regForm.amount = '';
    regForm.note = '';
    toast('已登记工程付款');
  } catch (err) {
    toastError(err instanceof Error ? err.message : String(err));
  }
}
</script>

<template>
  <UiModal.Root v-model="open">
    <UiModal.Content class="v4-scope reg-pay-modal">
      <div class="ch">
        <h3>登记工程付款</h3>
        <span class="sp1"></span>
        <UiModal.Close class="v4-btn g s ico"><AppIcon name="close" :size="16" /></UiModal.Close>
      </div>
      <div class="cb fg">
        <label class="f">付款日期<V4DateInput v-model="regForm.date" label="付款日期" /></label>
        <label class="f">实付金额<input v-model="regForm.amount" type="number" step=".01" class="in mono" placeholder="0.00" /></label>
        <label class="f w">
          分供方
          <input v-model="regForm.seller" list="reg-pay-suppliers" class="in" placeholder="输入或选择分供方" />
          <datalist id="reg-pay-suppliers"><option v-for="s in supplierStore.list" :key="s.id" :value="s.name" /></datalist>
        </label>
        <label class="f w">使用工地<V4SiteCombobox v-model="regForm.project" placeholder="搜索工地档案" /></label>
        <label class="f">付款账户 / 人<input v-model="regForm.payer" class="in" /></label>
        <label class="f">
          付款方式
          <select v-model="regForm.paymentMethod" class="sel">
            <option v-for="m in directory.paymentMethods" :key="m" :value="m">{{ m }}</option>
          </select>
        </label>
        <label class="f w">
          归属公司
          <input v-model="regForm.buyer" list="reg-pay-buyers" class="in" />
          <datalist id="reg-pay-buyers"><option v-for="b in directory.buyers" :key="b" :value="b" /></datalist>
        </label>
        <label class="f w">备注<input v-model="regForm.note" class="in" placeholder="可选" /></label>
      </div>
      <div class="dock">
        <button type="button" class="v4-btn g" @click="open = false">取消</button>
        <span class="sp1"></span>
        <button type="button" class="v4-btn p" @click="submitRegPayment">确认登记</button>
      </div>
    </UiModal.Content>
  </UiModal.Root>
</template>

<style scoped>
.reg-pay-modal {
  position: fixed;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  width: min(520px, 92vw);
  z-index: 61;
  background: #fff;
  border-radius: 16px;
  box-shadow: 0 30px 80px -20px #0f172a80;
  overflow: hidden;
  outline: none;
}
</style>
