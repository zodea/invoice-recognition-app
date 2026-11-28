import { afterEach, beforeEach, expect, it } from 'vitest'
import { installAppStorage } from '../../src/lib/app-storage'
import { dailyJournalStore, saveDailyJournal, updateJournalAssignment } from '../../src/lib/daily-journal-store'
import { paymentStore } from '../../src/lib/payment-store'

const values = new Map<string,string>()
const initial = { id:'same-id', date:'2026-09-01', seller:'商户', total:'12.35', allocation:'待确认' }
const patch = { allocation:'指定工地', project:'南区' }
beforeEach(() => {
  values.clear()
  installAppStorage({getItem:key=>values.get(key) ?? null,setItem:(key,value)=>{values.set(key,value)},removeItem:key=>{values.delete(key)}})
  saveDailyJournal([initial])
  paymentStore.rows = [{...initial, seller:'另一个收款方'}]
})
afterEach(() => { installAppStorage(); dailyJournalStore.rows=[]; paymentStore.rows=[] })
it('保存速记归属时保留同 ID 垫资和其他字段', () => {
  updateJournalAssignment(initial.id, JSON.stringify(initial), patch)
  expect(JSON.parse(values.get('dailyJournal.v1')!)).toEqual([{...initial,...patch}])
  expect(paymentStore.rows[0]).toMatchObject({seller:'另一个收款方',allocation:'待确认'})
})
it('拒绝覆盖编辑期间已变更或转入垫资的速记', () => {
  const fingerprint = JSON.stringify(initial)
  saveDailyJournal([{...initial,total:'33.00'}])
  expect(() => updateJournalAssignment(initial.id,fingerprint,patch)).toThrow('已变更')
  const moved={...initial,transferredPaymentId:'payment'}
  saveDailyJournal([moved])
  expect(() => updateJournalAssignment(initial.id,JSON.stringify(moved),patch)).toThrow('已变更')
  expect(dailyJournalStore.rows).toEqual([moved])
})
