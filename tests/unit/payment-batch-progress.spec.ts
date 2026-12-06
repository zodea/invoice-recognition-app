import { afterEach, expect, it, vi } from 'vitest'
import { usePaymentBatch } from '../../src/composables/usePaymentBatch.ts'
import { recognizePaymentEvidenceFile } from '../../src/lib/payment-evidence-import.ts'
import { hasFastOcr } from '../../src/lib/ocr.ts'

vi.mock('../../src/lib/payment-evidence-import.ts', () => ({
  recognizePaymentEvidenceFile: vi.fn(),
}))
vi.mock('../../src/lib/ocr.ts', () => ({ hasFastOcr: vi.fn(() => false), yieldToBackground: async () => {} }))
afterEach(() => { vi.useRealTimers(); vi.mocked(hasFastOcr).mockReturnValue(false) })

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

it('四路识别按批发布，暂停时立即发布并等待在途文件，继续后保留原件顺序', async () => {
  vi.mocked(hasFastOcr).mockReturnValue(true)
  vi.useFakeTimers({toFake:['Date','setTimeout','clearTimeout']})
  const files=Array.from({length:410},(_,i)=>new File([String(i)],i===0?'2026-11-10-合成商行-50.00元.png':i+'.png'))
  const gates=files.map(()=>latch()), four=latch(), fifth=latch()
  const started: File[]=[]
  let active=0,peak=0
  vi.mocked(recognizePaymentEvidenceFile).mockImplementation(async file=>{
    started.push(file)
    peak=Math.max(peak,++active)
    if(started.length===4)four.resolve()
    if(started.length===5)fifth.resolve()
    await gates[files.indexOf(file)]!.promise
    active--
    return {file,fields:{seller:'票面商行'},warnings:[],pages:[],transactions:[]}
  })
  const emit=vi.fn()
  const batch=usePaymentBatch({existingRows:[{id:'saved',date:'2026-11-10',seller:'合成商行',total:50}],period:'',saving:false},emit)
  const run=batch.prepare(files)
  try {
    await four.promise
    expect(started).toEqual(files.slice(1,5))
    gates[2]!.resolve()
    await fifth.promise
    expect(batch.evidence.value[2]?.fields).toEqual({})
    batch.pause()
    expect(batch.evidence.value[2]?.fields.seller).toBe('票面商行')
  } finally {gates.forEach(gate=>gate.resolve()); await run}
  expect(batch.stage.value).toBe('paused')
  expect(started).toHaveLength(5)
  const before=emit.mock.calls.length
  await batch.resume()
  expect(emit.mock.calls.length-before).toBe(34) // 405 remaining images, published in groups of 12
  expect(started.at(-1)).toBe(files[0])
  expect(new Set(started).size).toBe(files.length)
  expect(peak).toBe(4)
  expect(batch.stage.value).toBe('idle')
  expect(batch.evidence.value.map(x=>x.file)).toEqual(files)
  expect(batch.evidence.value.every(x=>x.fields.seller==='票面商行')).toBe(true)
})

it('长任务执行期间，已完成结果最多等待 400ms 即发布', async () => {
  vi.useFakeTimers({toFake:['Date','setTimeout','clearTimeout']})
  const files=Array.from({length:6},(_,i)=>new File([String(i)],i+'.png'))
  const started=latch(),release=latch()
  vi.mocked(recognizePaymentEvidenceFile).mockImplementation(async file=>{
    if(file===files[1]){started.resolve();await release.promise}
    return {file,fields:{seller:'合成商行'},warnings:[],pages:[],transactions:[]}
  })
  const batch=usePaymentBatch({existingRows:[],period:'',saving:false},vi.fn())
  const run=batch.prepare(files)
  try {
    await started.promise
    vi.advanceTimersByTime(399)
    expect(batch.evidence.value[0]?.fields).toEqual({})
    vi.advanceTimersByTime(1)
    expect(batch.evidence.value[0]?.fields.seller).toBe('合成商行')
    expect(batch.evidence.value[1]?.fields).toEqual({})
  } finally {release.resolve();await run}
})
