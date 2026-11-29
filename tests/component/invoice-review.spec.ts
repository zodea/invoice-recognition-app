import { mount } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import InvoiceReviewEditor from '../../src/components/InvoiceReviewEditor.vue'
import UiTooltip from '../../src/components/ui/UiTooltip.vue'
import InvoiceMoneyField from '../../src/components/InvoiceMoneyField.vue'
import type { KeyedInvoice } from '../../src/lib/invoice-ui-types.ts'
import { invoiceActions } from '../../src/invoiceStore.ts'

vi.mock('../../src/invoiceStore.ts', () => ({ invoiceStore:{ledger:{}}, invoiceActions:{saveReviewedInvoice:vi.fn(() => ({ok:true}))} }))
vi.mock('../../src/lib/expense-directory', () => ({directory:{buyers:[],projects:[]}}))
vi.mock('../../src/composables/useExpenseOptions', async () => {
  const { computed } = await import('vue')
  return {useExpenseOptions:() => computed(() => ({project:[],buyer:[],payer:[],payment:[],reimburser:[],purpose:[],tags:[]}))}
})
const entry: KeyedInvoice = {key:'00123456789012345678', number:'00123456789012345678',date:'2024-05-31',type:'增值税普通发票',
  seller:'供方材料公司', buyer:'购方建设公司', amount:100, tax:6, total:106}

it('修改票面后重新核对，保存已校正草稿并保持原台账条目不变', async () => {
  const wrapper = mount(InvoiceReviewEditor,{props:{entry},global:{
    components:{InvoiceMoneyField,UiTooltip},
    stubs:{UiDisclosure:true,SupplierMatch:true,SearchSelect:true,ExpenseAllocationSelect:true},
  }})
  const save = wrapper.get('button.ui-btn-primary')
  const confirm = wrapper.get('input[type="checkbox"]')
  expect(save.attributes('disabled')).toBeDefined()
  await confirm.setValue(true)
  expect(save.attributes('disabled')).toBeUndefined()

  await wrapper.get('input[type="date"]').setValue('2024-06-01')
  expect(save.attributes('disabled')).toBeDefined()
  const total = wrapper.findAllComponents(InvoiceMoneyField).find(field => field.props('label') === '价税合计')!
  await total.get('input').setValue('99')
  await confirm.setValue(true)
  expect(wrapper.text()).toContain('金额加税额与价税合计不一致')
  expect(save.attributes('disabled')).toBeDefined()
  await total.get('input').setValue('106.00')
  await confirm.setValue(true)
  await save.trigger('click')
  expect(invoiceActions.saveReviewedInvoice).toHaveBeenCalledWith(entry.key,expect.objectContaining({date:'2024-06-01',total:'106.00'}))
  expect(wrapper.emitted('close')).toHaveLength(1)
  expect(entry).toMatchObject({date:'2024-05-31',total:106})
  wrapper.unmount()
})
