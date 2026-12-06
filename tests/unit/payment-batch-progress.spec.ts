import { expect, it, vi } from 'vitest'
import { usePaymentBatch } from '../../src/composables/usePaymentBatch.ts'
import { recognizePaymentEvidenceFile } from '../../src/lib/payment-evidence-import.ts'

vi.mock('../../src/lib/payment-evidence-import.ts', () => ({
  recognizePaymentEvidenceFile: vi.fn(),
}))
vi.mock('../../src/lib/ocr.ts', () => ({ yieldToBackground: async () => {} }))

function latch() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

it('先提供全部原件，暂停后可保留已选索引并继续识别剩余凭证', async () => {
  const first = new File(['first'], '2026-11-10-第一商行-50.00元.pdf')
  const second = new File(['second'], '剩余凭证.png')
  const started = latch()
  const release = latch()
  const recognize = vi.mocked(recognizePaymentEvidenceFile)
  recognize.mockImplementation(async file => {
    if (file === first) {
      started.resolve()
      await release.promise
    }
    return {file,fields:{seller:'票面商行',total:50},warnings:[],pages:[],transactions:[]}
  })
  const batch = usePaymentBatch({existingRows:[],period:'',saving:false}, vi.fn())
  const run = batch.prepare([first,second])
  await started.promise
  expect(batch.evidence.value.map(item => item.file)).toEqual([first,second])
  expect(batch.evidence.value[0]).toMatchObject({fields:{},filenameDraft:{seller:'第一商行'}})
  batch.selections.value['payment'] = [{index:1,kind:'付款凭证',omit:[]}]
  batch.pause()
  release.resolve()
  await run
  expect(batch.busy.value).toBe(false)
  expect(batch.stage.value).toBe('paused')
  expect(recognize).toHaveBeenCalledOnce()
  expect(batch.evidence.value[0]?.fields.seller).toBe('票面商行')
  await batch.resume()
  expect(batch.stage.value).toBe('idle')
  expect(batch.evidence.value[1]?.file).toBe(second)
  expect(batch.selectedFor('payment')[0]?.index).toBe(1)
  expect(recognize).toHaveBeenCalledTimes(2)
})
