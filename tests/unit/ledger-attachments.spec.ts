import { beforeEach, expect, it, vi } from 'vitest'

const remote = vi.hoisted(() => ({
  getAttachment:vi.fn(), listAttachments:vi.fn(), putAttachment:vi.fn(), deleteAttachments:vi.fn(),
}))
const scope = vi.hoisted(()=>({finish:vi.fn(), flush:vi.fn()}))
vi.mock('../../src/lib/local-data.ts',()=>({
  remoteAttachments:()=>remote, beginFileWrite:()=>scope.finish, flushLocalData:scope.flush
}))
vi.mock('../../src/lib/invoice-supplements.ts',async (loadOriginal) => ({
  ...await loadOriginal<typeof import('../../src/lib/invoice-supplements.ts')>(),
  readInvoiceSupplements:()=>[{hash:'moved',fields:{},name:'凭证',ledgerKey:'new',previousLedgerKeys:['old']}]
}))
import { getLedgerAttachment, listLedgerAttachmentMetadata, saveLedgerAttachmentIfMissing, appendInvoiceSupplement, deleteUnusedLedgerAttachments } from '../../src/lib/ledger-attachments.ts'

beforeEach(()=>{vi.clearAllMocks()})
it('uses the configured backend for binary content, including suppressed supplements and create-only writes',async()=>{
  const file=new File(['合成样件'],'合成.pdf',{type:'application/pdf'})
  remote.getAttachment.mockResolvedValue({key:'old',blob:file,supplements:[{hash:'moved',blob:file},{hash:'visible',blob:file}]})
  remote.listAttachments.mockResolvedValue([{key:'old',hasOriginal:true,supplements:[{hash:'moved'},{hash:'visible'}]}])
  expect((await getLedgerAttachment('old'))?.supplements?.map(s=>s.hash)).toEqual(['visible'])
  expect((await listLedgerAttachmentMetadata())[0]?.supplements.map(s=>s.hash)).toEqual(['visible'])
  remote.putAttachment.mockResolvedValue(false)
  expect(await saveLedgerAttachmentIfMissing('old',file)).toBe(false)
  expect(remote.putAttachment).toHaveBeenCalledWith('old',file,'ifMissing',expect.objectContaining({name:'合成.pdf'}))
  remote.putAttachment.mockRejectedValueOnce(Error('版本已更新'))
  await expect(appendInvoiceSupplement('old',file,{hash:'s'})).rejects.toThrow('版本已更新')
  expect(scope.finish).toHaveBeenCalledTimes(2)
})
it('persists the recycle-bin transition before deleting only keys still unreferenced',async()=>{
  const order:string[]=[]
  scope.flush.mockImplementation(async()=>{order.push('flush')})
  remote.deleteAttachments.mockImplementation(async()=>{order.push('delete')})
  await deleteUnusedLedgerAttachments(['keep','gone','gone'],key=>key==='keep')
  expect(order).toEqual(['flush','delete'])
  expect(remote.deleteAttachments).toHaveBeenCalledWith(['gone'])
  scope.flush.mockRejectedValueOnce(Error('磁盘空间不足'))
  await expect(deleteUnusedLedgerAttachments(['other'],()=>false)).rejects.toThrow('磁盘空间不足')
  expect(remote.deleteAttachments).toHaveBeenCalledTimes(1)
})
