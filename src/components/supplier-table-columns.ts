import type { TableColumn } from './ui/data-table'

import type { Supplier as SupplierRow, SupplierPurchase as PurchaseRow, SupplierPayment as PaymentRow } from '../lib/supplier-types'
import type { buildPriceCompare } from '../lib/material-prices'
import type { aggregateSupplierDelivery } from '../lib/supplier-directory'
type PriceRow = ReturnType<typeof buildPriceCompare>['rows'][number]
type MaterialRow = ReturnType<typeof aggregateSupplierDelivery>['items'][number]

export const supplierColumns = [
  { key: 'seq', label: '#', width: 52, fixed: 'left' },
  { key: 'name', label: '公司全称', width: 230, field: 'name', fixed: 'left', grow: true },
  { key: 'aliases', label: '简称/别名', width: 130 },
  { key: 'type', label: '类型 / 资料', width: 160 },
  { key: 'taxNo', label: '税号', width: 185, field: 'taxNo' },
  { key: 'bank', label: '开户行', width: 150, field: 'bank' },
  { key: 'bankAccount', label: '银行账号', width: 175, field: 'bankAccount' },
  { key: 'contact', label: '联系人/电话', width: 150 },
  { key: 'note', label: '备注', width: 120, field: 'note' },
  { key: 'actions', label: '操作', width: 190, fixed: 'right' },
] satisfies TableColumn<SupplierRow>[]

export const paymentColumns = [
  { key: 'date', label: '日期', width: 100, field: 'date', fixed: 'left' },
  { key: 'site', label: '工地', width: 110, field: 'site' },
  { key: 'amount', label: '金额', width: 100, field: 'amount', align: 'right' },
  { key: 'method', label: '方式', width: 110, field: 'method' },
  { key: 'note', label: '备注', width: 120, field: 'note', grow: true },
  { key: 'actions', label: '操作', width: 60, fixed: 'right' },
] satisfies TableColumn<PaymentRow>[]

export const purchaseColumns = [
  { key: 'date', label: '日期', width: 100, field: 'date', fixed: 'left' },
  { key: 'site', label: '工地', width: 110, field: 'site' },
  { key: 'item', label: '材料/事项', width: 180, field: 'item', grow: true },
  { key: 'quantity', label: '数量', width: 70, field: 'quantity', align: 'right' },
  { key: 'unitPrice', label: '单价', width: 80, field: 'unitPrice', align: 'right' },
  { key: 'total', label: '总价', width: 90, field: 'total', align: 'right' },
  { key: 'note', label: '备注', width: 100, field: 'note' },
  { key: 'actions', label: '操作', width: 60, fixed: 'right' },
] satisfies TableColumn<PurchaseRow>[]

export const materialColumns = [
  { key: 'date', label: '日期', width: 100, field: 'date', fixed: 'left' },
  { key: 'site', label: '工地', width: 120, field: 'site' },
  { key: 'name', label: '材料名称', width: 200, field: 'name', grow: true },
  { key: 'unit', label: '单位', width: 60, field: 'unit' },
  { key: 'quantity', label: '数量', width: 80, field: 'quantity', align: 'right' },
  { key: 'unitPrice', label: '单价', width: 90, field: 'unitPrice', align: 'right' },
  { key: 'total', label: '总价', width: 100, field: 'total', align: 'right' },
] satisfies TableColumn<MaterialRow>[]

export function priceColumns(suppliers: readonly string[]): TableColumn<PriceRow>[] {
  return [
    { key: 'seq', label: '#', width: 48, fixed: 'left' },
    { key: 'name', label: '材料（归组）', width: 220, field: 'name', fixed: 'left', grow: true },
    { key: 'unit', label: '单位', width: 64, field: 'unit' },
      ...suppliers.map(name => ({ key: 'supplier:' + name, label: name, width: 120, align: 'right' as const })),
    { key: 'lowest', label: '最低价供应商', width: 130, fixed: 'right' },
    { key: 'actions', label: '操作', width: 84, fixed: 'right' },
  ]
}
