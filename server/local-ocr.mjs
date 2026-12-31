import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import { atomicWrite, normalFile } from './data-store.mjs'

const closedError = () => Object.assign(new Error('本机 OCR 服务已关闭'), { status: 503 })

async function disposeIdleWorker(worker) {
  if (worker.threadId === -1) return
  const exited = new Promise(resolve => worker.once('exit', resolve))
  const timer = setTimeout(() => worker.terminate(), 3000)
  try {
    try { worker.postMessage({ type: 'dispose' }) }
    catch { await worker.terminate() }
    await exited
  } finally { clearTimeout(timer) }
}

export function createLocalOcrService({ dataDir, maxWorkers = process.env.SYNC_OCR_WORKERS, maxCacheEntries = 5000,
  maxJobsPerWorker = 200, recognizeOverride }) {
  if (!Number.isSafeInteger(maxJobsPerWorker) || maxJobsPerWorker < 1) throw RangeError('maxJobsPerWorker 必须为正整数')
  const defaultSize = Math.min(4, Math.max(2, Math.floor(os.cpus().length / 2)))
  const requested = Number(maxWorkers ?? defaultSize)
  const limit = Number.isFinite(requested) ? Math.min(6, Math.max(1, Math.floor(requested))) : defaultSize
  const cacheDir = path.join(dataDir, 'ocr-cache')
  const slots = new Set(), inFlight = new Map(), queue = []
  let cacheKeys, closing

  function readCache(key) {
    try {
      if (!fs.lstatSync(cacheDir, { throwIfNoEntry: false })?.isDirectory()) return
      const file = path.join(cacheDir, key + '.json')
      if (!normalFile(file)) return
      const entry = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (entry.version === 2 && typeof entry.engine === 'string' && Array.isArray(entry.lines) && Array.isArray(entry.regions))
        return {
          engine: entry.engine,
          lines: entry.lines,
          regions: entry.regions,
          ...(entry.provider !== undefined ? { provider: entry.provider } : {}),
          ...(entry.rotation !== undefined ? { rotation: entry.rotation } : {}),
          ...(Array.isArray(entry.frames) ? { frames: entry.frames } : {}),
          ...(Array.isArray(entry.tables) ? { tables: entry.tables } : {}),
          cached: true,
        }
    } catch { /* A damaged or inaccessible cache is a miss. */ }
  }

  function writeCache(key, result) {
    if (maxCacheEntries <= 0) return
    try {
      fs.mkdirSync(cacheDir, { recursive: true, mode: 0o700 })
      if (!fs.lstatSync(cacheDir).isDirectory()) return
      cacheKeys ??= new Set(fs.readdirSync(cacheDir).filter(name => /^[0-9a-f]{64}\.json$/.test(name)))
      const name = key + '.json'
      atomicWrite(path.join(cacheDir, name), path.join(cacheDir, key + '.' + process.pid + '.' + randomUUID() + '.tmp'),
        fd => fs.writeFileSync(fd, JSON.stringify({ ...result, version: 2 })))
      cacheKeys.add(name)
      while (cacheKeys.size > maxCacheEntries) {
        const oldest = cacheKeys.values().next().value
        fs.rmSync(path.join(cacheDir, oldest), { force: true })
        cacheKeys.delete(oldest)
      }
    } catch { /* Recognition remains usable on a full/read-only disk. */ }
  }

  function finish(slot, job, error, result) {
    if (slot.job !== job || !job) return
    clearTimeout(job.timer)
    slot.job = undefined
    if (error) job.reject(error)
    else job.resolve(result)
    slot.completed++
    if (!slot.stopping && slot.completed >= maxJobsPerWorker) retire(slot)
    dispatch()
  }

  function retire(slot, error) {
    if (slot.stopping) return slot.stopping
    // Reserve the slot until the old thread exits, including while its ONNX sessions are released.
    slot.stopping = Promise.resolve().then(() => {
      if (slot.worker) return error ? slot.worker.terminate() : disposeIdleWorker(slot.worker)
    }).catch(() => console.warn('本机 OCR 线程清理失败')).finally(() => {
      slots.delete(slot)
      dispatch()
    })
    finish(slot, slot.job, error)
    return slot.stopping
  }

  function spawnSlot() {
    const slot = { completed: 0 }
    if (!recognizeOverride) {
      // Native ONNX Runtime reads the process environment when the first session opens.
      process.env.ORT_DISABLE_TELEMETRY = '1'
      const worker = new Worker(new URL('./ocr-worker.mjs', import.meta.url), { execArgv: [] })
      slot.worker = worker
      worker.on('message', message => {
        if (slot.job?.id !== message.id) return
        const error = message.ok ? null : Object.assign(new Error(message.error), { status: message.status })
        finish(slot, slot.job, error, message.result)
      })
      worker.once('error', error => retire(slot, error))
      worker.once('exit', () => retire(slot, new Error('OCR 工作线程已退出')))
    }
    slots.add(slot)
    return slot
  }

  function dispatch() {
    while (!closing && queue.length) {
      let slot = [...slots].find(s => !s.job && !s.stopping)
      if (!slot && slots.size >= limit) return
      const job = queue.shift()
      try {
        slot ??= spawnSlot()
        slot.job = job
        job.timer = setTimeout(() => retire(slot, Object.assign(new Error('本机 OCR 识别超时'), { status: 504 })), 60_000)
        if (recognizeOverride) {
          Promise.resolve().then(() => job.isDefaultOpts ? recognizeOverride(job.bytes, job.type) : recognizeOverride(job.bytes, job.type, job.options))
            .then(result => finish(slot, job, null, result), error => finish(slot, job, error))
        } else {
          slot.worker.postMessage({ id: job.id, bytes: job.bytes, options: job.options })
        }
      } catch (error) {
        if (slot) retire(slot, error)
        else job.reject(error)
      }
    }
  }

  async function recognize(bytes, type, options = {}) {
    if (closing) throw closedError()
    const isDefaultOpts = (!options?.enhance || options.enhance === 'none')
      && options?.autoRotate !== false
      && options?.detectFrames !== false
      && !options?.maxEdge
      && options?.boxThresh === undefined
      && options?.unclipRatio === undefined
    const hash = createHash('sha256')
    if (!isDefaultOpts) {
      hash.update('v2|').update(JSON.stringify({
        enhance: options?.enhance || 'none',
        autoRotate: options?.autoRotate !== false,
        detectFrames: options?.detectFrames !== false,
        maxEdge: options?.maxEdge || 2400,
        ...(options?.boxThresh !== undefined ? { boxThresh: options.boxThresh } : {}),
        ...(options?.unclipRatio !== undefined ? { unclipRatio: options.unclipRatio } : {}),
      })).update('|')
    }
    const key = hash.update(bytes).digest('hex')
    if (inFlight.has(key)) return inFlight.get(key)
    const cached = readCache(key)
    if (cached) return cached
    const pending = new Promise((resolve, reject) => {
      queue.push({ id: randomUUID(), bytes, type, options, isDefaultOpts, resolve, reject })
      dispatch()
    }).then(result => {
      writeCache(key, result)
      return { ...result, cached: false }
    }).finally(() => inFlight.delete(key))
    inFlight.set(key, pending)
    return pending
  }

  function close() {
    if (!closing) {
      closing = Promise.resolve()
      for (const job of queue.splice(0)) job.reject(closedError())
      closing = Promise.allSettled([...slots].map(slot => retire(slot, slot.job ? closedError() : undefined)))
    }
    return closing
  }
  return { recognize, close }
}
