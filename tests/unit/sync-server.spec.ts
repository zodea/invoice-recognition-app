import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import * as fs from 'node:fs'
import http from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { afterEach, expect, it, vi } from 'vitest'
import { HttpStorageAdapter } from '../../src/storage/http'

// The zero-dependency server is native ESM. Exercise its public http.Server interface.
interface OcrResult { engine: string, lines: string[], regions: object[], cached?: boolean }
interface LocalOcr { recognize: (body: Buffer, type: string, options?: Record<string, unknown>) => Promise<OcrResult>, close: () => void | Promise<unknown> }
interface Options { dataDir: string, distDir: string, allowLocalNoAuth?: boolean, password?: string, ocrRequest?: typeof http.request, localOcr?: LocalOcr }
type CreateLocalOcrService = (options: {
  dataDir: string, maxWorkers?: number, maxJobsPerWorker?: number, maxCacheEntries?: number, recognizeOverride?: LocalOcr['recognize'],
}) => LocalOcr
const { createSyncServer }: { createSyncServer: (options: Options) => http.Server } =
  await import(new URL('../../server/sync-server.mjs', import.meta.url).href)
const { createLocalOcrService }: { createLocalOcrService: CreateLocalOcrService } =
  await import(new URL('../../server/local-ocr.mjs', import.meta.url).href)

const servers = new Set<http.Server>()
const roots: string[] = []
function tempRoot(parent = fs.realpathSync(tmpdir())) {
  const root = fs.mkdtempSync(path.join(parent, 'shd-sync-test-'))
  roots.push(root)
  return root
}
function workspace() {
  const root = tempRoot()
  const dirs = { dataDir: path.join(root, '数据'), distDir: path.join(root, 'dist') }
  for (const dir of Object.values(dirs)) fs.mkdirSync(dir)
  fs.writeFileSync(path.join(dirs.distDir, 'index.html'), '<html>同步应用</html>')
  return dirs
}
async function listen(server: http.Server) {
  servers.add(server)
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('缺少测试端口')
  return 'http://127.0.0.1:' + address.port
}
async function close(server: http.Server) {
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  servers.delete(server)
}
afterEach(async () => {
  for (const server of servers) await close(server)
  for (const root of roots.splice(0)) fs.rmSync(root, { force: true, recursive: true })
})
async function boot(options: Partial<Options> = {}) {
  const dirs = options.dataDir && options.distDir ? { dataDir: options.dataDir, distDir: options.distDir } : workspace()
  const server = createSyncServer({ ...dirs, allowLocalNoAuth: true, ...options })
  const url = await listen(server)
  const api = url + '/api/v1'
  return { ...dirs, server, url, api, client: new HttpStorageAdapter(api) }
}
const file = (text = 'hello', name = '原件 #1.pdf') => new File([text], name, { type: 'application/pdf', lastModified: 123 })
const values = { 'invoiceLedger.v1': '{"001":{"number":"001"}}', 'legacy.flag': '原样保留' }
function put(url: string, method: string, body: unknown, headers: Record<string, string> = {}) {
  return fetch(url, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) })
}
function fnv(bytes: Buffer) {
  return bytes.reduce((v, b) => BigInt.asUintN(64, (v ^ BigInt(b)) * 1099511628211n), 14695981039346656037n)
    .toString(16).padStart(16, '0')
}

const startupScript = new URL('../../scripts/start-sync-server.ps1', import.meta.url)

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9WlFbWQAAAAASUVORK5CYII=', 'base64')
const result = { engine: 'local-onnx', lines: ['合成凭证'], regions: [{ text: '合成凭证', x: 0, y: 0, width: 1, height: 1, score: 1 }] }
it('本机 OCR 检查鉴权及来源，重复图片和重启后直接命中磁盘', async () => {
  const dirs = workspace()
  const recognizeOverride = vi.fn(async () => result)
  const service = createLocalOcrService({ ...dirs, recognizeOverride })
  const closed = vi.spyOn(service, 'close')
  const app = await boot({ ...dirs, localOcr: service, password: '合成口令', allowLocalNoAuth: false })
  const post = (headers: Record<string,string>) => fetch(app.api + '/ocr', { method: 'POST', headers: { 'Content-Type': 'image/png', ...headers }, body: png })
  expect(await (await fetch(app.api + '/health')).json()).toMatchObject({ localOcr: true })
  expect((await post({})).status).toBe(401)
  const login = await put(app.api + '/auth/login', 'POST', { password: '合成口令' })
  const cookie = login.headers.get('set-cookie')!.split(';')[0]!
  expect((await post({ cookie, Origin: 'https://elsewhere.invalid' })).status).toBe(403)
  expect(recognizeOverride).not.toHaveBeenCalled()
  const cacheDir = path.join(dirs.dataDir, 'ocr-cache')
  expect(fs.existsSync(cacheDir)).toBe(false)
  const first = await post({ cookie })
  expect(first.status).toBe(200)
  expect(await first.json()).toEqual({ ...result, cached: false })
  expect(await (await post({ cookie })).json()).toEqual({ ...result, cached: true })
  const key = createHash('sha256').update(png).digest('hex')
  expect(fs.readdirSync(cacheDir)).toEqual([key + '.json'])
  expect(JSON.parse(fs.readFileSync(path.join(cacheDir, key + '.json'), 'utf8'))).toEqual({ ...result, version: 2 })
  const relaxed = await post({
    cookie,
    'X-OCR-Enhance': 'contrast_upscale',
    'X-OCR-Box-Thresh': '0.45',
    'X-OCR-Unclip-Ratio': '1.8',
  })
  expect(relaxed.status).toBe(200)
  expect(await relaxed.json()).toEqual({ ...result, cached: false })
  expect(recognizeOverride).toHaveBeenLastCalledWith(png, 'image/png', {
    enhance: 'contrast_upscale',
    autoRotate: true,
    detectFrames: true,
    boxThresh: 0.45,
    unclipRatio: 1.8,
  })
  expect(fs.readdirSync(cacheDir)).toHaveLength(2)
  await close(app.server)
  expect(closed).toHaveBeenCalledOnce()
  const restored = createLocalOcrService({ ...dirs, recognizeOverride })
  try {
    expect(await restored.recognize(png, 'image/png')).toEqual({ ...result, cached: true })
    expect(recognizeOverride).toHaveBeenCalledTimes(2)
  } finally { await restored.close() }
})

it('非法图片在推理前拒绝，引擎不可用返回 503', async () => {
  const recognize = vi.fn().mockRejectedValue(Object.assign(Error('missing engine'), {status:503}))
  const { api } = await boot({ localOcr: { recognize, close: vi.fn() } })
  const post = (body: BodyInit, type = 'image/png') => fetch(api + '/ocr', { method: 'POST', headers: { 'Content-Type': type }, body })
  expect((await post(png, 'image/svg+xml')).status).toBe(415)
  expect((await post('')).status).toBe(400)
  expect((await post('invalid')).status).toBe(400)
  expect((await post(new Uint8Array(15 * 1024 * 1024 + 1))).status).toBe(413)
  const chunked = http.request(api + '/ocr', { method:'POST', headers:{'Content-Type':'image/png'} })
  const reply = once(chunked, 'response')
  const chunk = Buffer.alloc(1024 * 1024)
  for(let i=0;i<16;i++)chunked.write(chunk)
  chunked.end()
  const [response] = await reply as [http.IncomingMessage]
  expect(response.statusCode).toBe(413)
  for await(const part of response) expect(part.length).toBeGreaterThan(0)
  expect(recognize).not.toHaveBeenCalled()
  const unavailable = await post(png)
  expect(unavailable.status).toBe(503)
  expect(await unavailable.json()).toEqual({error:'本机服务端 OCR 引擎不可用'})
})

it('线程池限制并发、合并在途相同任务，关闭时释放执行中和排队请求', async () => {
  let release!: (value: OcrResult) => void
  const gate = new Promise<OcrResult>(resolve => { release = resolve })
  const recognizeOverride = vi.fn(() => gate)
  const service = createLocalOcrService({ ...workspace(), maxWorkers: 2, recognizeOverride })
  const jobs = ['a','a','b','c'].map(s => service.recognize(Buffer.from(s), 'image/png'))
  const settled = Promise.allSettled(jobs)
  await Promise.resolve()
  expect(recognizeOverride).toHaveBeenCalledTimes(2)
  expect(recognizeOverride.mock.calls.map(([buf]: unknown[]) => String(buf))).toEqual(['a','b'])
  await service.close()
  expect((await settled).every(job => job.status === 'rejected')).toBe(true)
  release(result)
  await expect(service.recognize(png, 'image/png')).rejects.toThrow('已关闭')
  expect(recognizeOverride).toHaveBeenCalledTimes(2)
})

it('关闭 HTTP 服务时结束尚在等待 OCR 的连接', async () => {
  let start!: () => void
  const started = new Promise<void>(resolve => { start = resolve })
  const dirs = workspace()
  const service = createLocalOcrService({ ...dirs, recognizeOverride: () => {
    start()
    return new Promise<OcrResult>(() => {})
  } })
  const { api, server } = await boot({ ...dirs, localOcr: service })
  const response = fetch(api + '/ocr', {method:'POST', headers:{'Content-Type':'image/png'}, body:png})
  await started
  await close(server)
  expect((await response).status).toBe(503)
})

it('每两张轮换一个真实线程，空闲时释放引擎，队列按序完成', async () => {
  const root = tempRoot()
  for (const file of ['local-ocr.mjs', 'ocr-worker.mjs', 'data-store.mjs'])
    fs.copyFileSync(new URL('../../server/' + file, import.meta.url), path.join(root, file))
  fs.writeFileSync(path.join(root, 'paddle-onnx.mjs'), `
    import { threadId } from 'node:worker_threads'
    import { writeFile } from 'node:fs/promises'
    export function createPaddleOnnxOcr() {
      return {
        detect(bytes) {
          if (!Buffer.isBuffer(bytes)) throw Error('需要内存图片')
          return { texts: [{ text: threadId + '/' + bytes.toString() }], resizedImageWidth: 1, resizedImageHeight: 1 }
        },
        dispose() { return writeFile(new URL('./released-' + threadId, import.meta.url), '') },
      }
    }
  `)
  const { createLocalOcrService: create }: { createLocalOcrService: CreateLocalOcrService } =
    await import(pathToFileURL(path.join(root, 'local-ocr.mjs')).href)
  const service = create({ dataDir: root, maxWorkers: 1, maxJobsPerWorker: 2 })
  let threads: string[]
  try {
    const jobs = ['a', 'b', 'c', 'd', 'e']
    const results = await Promise.all(jobs.map(job => service.recognize(Buffer.from(job), 'image/png')))
    const pairs = results.map(result => result.lines[0]!.split('/'))
    expect(pairs.map(pair => pair[1])).toEqual(jobs)
    threads = pairs.map(pair => pair[0]!)
    expect(threads[0]).toBe(threads[1])
    expect(threads[2]).toBe(threads[3])
    expect(new Set(threads).size).toBe(3)
    expect(fs.readdirSync(root).filter(f => f.startsWith('released-'))).toHaveLength(2)
  } finally { await service.close() }
  for (const thread of threads) expect(fs.existsSync(path.join(root, 'released-' + thread))).toBe(true)
})

it('本机模型从内存读取合成文字，正常识别和裁剪异常均释放轮廓', async () => {
  // Synthetic 1-bit PNG reading "TEST 2345"; independent of fonts on the test host.
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAL4AAAA6AQMAAAA0m3EQAAAABlBMVEUiIiL+/v4xWUvRAAAACXBIWXMAAAsTAAALEwEAmpwYAAABEklEQVR4nO3SMW7DMAwFUBYB6qUAj8CjaOw1epAgMrp49JUCeOAxGkMXcDYGVfQL1rWtoNmLFuWi4Q3E/yLh/mT6h19fyYkaotiGlgRHnCI0U1zhQOJA4SjorII9cUtSnuSVV4BCkGMHRg7MHRr7Wu5gcXCIvWi5BaQNzvcAmp9vIAIMoIea1pBlgf6i510Fuxkk81knWoAIFByKmCSdXpYcRGjZIQdj1dEqsMbBIjrV9xzWHcDOYQKGXlFq8OQYgSQ3cMHoMACJqIZphu4b2AxcQiJKNUTvqkiRBE15+w8Ln7UHyAAdVyDaP3qOTNx00GnaKjmQJzfilqH2sEFsZYaTQL3R9a6u9fv280d9f/4+fAAx7MXS7NFlMAAAAABJRU5ErkJggg==', 'base64')
  // Load the native libraries in Node's module graph, as in the worker.
  // Vite's async loader otherwise assimilates OpenCV's self-resolving thenable.
  const requireNative = createRequire(import.meta.url)
  const { createPaddleOnnxOcr } = requireNative('../../server/paddle-onnx.mjs')
  const engine = await createPaddleOnnxOcr()
  const cv: typeof import('@techstark/opencv-js') = requireNative('@techstark/opencv-js')
  const get: (index: number) => InstanceType<typeof cv.Mat> = cv.MatVector.prototype.get
  const contours: ReturnType<typeof get>[] = []
  const handles = vi.spyOn(cv.MatVector.prototype, 'get').mockImplementation(function (this: InstanceType<typeof cv.MatVector>, index: number) {
    const mat = get.call(this, index)
    contours.push(mat)
    return mat
  })
  try {
    const recognized = await engine.detect(new Uint8Array(bytes))
    expect(recognized.texts.map((line: { text: string }) => line.text).join('').replace(/\s/g, '')).toBe('TEST2345')
    expect(contours.length).toBeGreaterThan(0)
    expect(contours.every(mat => mat.isDeleted())).toBe(true)
    contours.length = 0
    const fault = vi.spyOn(cv, 'warpPerspective').mockImplementationOnce(() => { throw Error('合成裁剪异常') })
    try { await expect(engine.detect(bytes)).rejects.toThrow('合成裁剪异常') }
    finally { fault.mockRestore() }
    expect(contours.length).toBeGreaterThan(0)
    expect(contours.every(mat => mat.isDeleted())).toBe(true)
  } finally { handles.mockRestore(); await engine.dispose() }
  await expect(engine.detect(bytes)).rejects.toThrow('已关闭')
}, 20_000)

it('超时回收线程后继续处理队首，并丢弃迟到结果和超过上限的缓存项', async () => {
  vi.useFakeTimers({toFake:['setTimeout','clearTimeout']})
  const dirs = workspace()
  let release!: (result: OcrResult) => void
  const recognizeOverride = vi.fn<LocalOcr['recognize']>()
    .mockImplementationOnce(() => new Promise(resolve => {release=resolve})).mockResolvedValue(result)
  const service = createLocalOcrService({ ...dirs, maxWorkers:1, maxCacheEntries:1, recognizeOverride })
  try {
    const timeout = expect(service.recognize(Buffer.from('slow'),'image/png')).rejects.toMatchObject({status:504})
    const second = service.recognize(Buffer.from('next'),'image/png')
    await vi.advanceTimersByTimeAsync(60_000)
    await timeout
    expect(await second).toMatchObject({cached:false})
    release(result)
    await service.recognize(png,'image/png')
    expect(fs.readdirSync(path.join(dirs.dataDir,'ocr-cache'))).toEqual([createHash('sha256').update(png).digest('hex')+'.json'])
    expect(recognizeOverride).toHaveBeenCalledTimes(3)
  } finally {await service.close();vi.useRealTimers()}
})

it('启动脚本保留 UTF-8 BOM，参数默认值不读取 $PSScriptRoot', () => {
  const bytes = fs.readFileSync(startupScript)
  expect(bytes.subarray(0, 3)).toEqual(Buffer.from([0xEF, 0xBB, 0xBF]))
  const paramBlock = bytes.toString('utf8').match(/^param\([\s\S]*?^\)/m)?.[0]
  expect(paramBlock).toBeDefined()
  expect(paramBlock).not.toMatch(/\$PSScriptRoot\b/i)
})

it.skipIf(process.platform !== 'win32').each([
  { mode: '显式指定 -DataDir', explicit: true },
  { mode: '省略 -DataDir', explicit: false },
])('Windows PowerShell 5.1 启动同步服务（$mode）', { timeout: 20_000 }, async ({ explicit }) => {
  const temp = new URL('../../.tmp/', import.meta.url)
  fs.mkdirSync(temp, { recursive: true })
  const root = tempRoot(fs.realpathSync(temp))
  const project = path.join(root, 'source-stable')
  const script = path.join(project, 'scripts', 'start-sync-server.ps1')
  const dataDir = path.join(root, explicit ? '指定数据目录' : '数据')
  // Keep the real script and server entry point in an isolated project with a prebuilt index.
  fs.mkdirSync(path.dirname(script), { recursive: true })
  fs.mkdirSync(path.join(project, 'dist'))
  fs.copyFileSync(startupScript, script)
  fs.cpSync(new URL('../../server/', import.meta.url), path.join(project, 'server'), { recursive: true })
  // Mask ancestor node_modules when this isolated fixture lives under the real project.
  const manifest = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ ...manifest, name: 'onnxruntime-node', exports: './missing-engine.mjs' }))
  fs.writeFileSync(path.join(project, 'dist', 'index.html'), '<meta name="storage-api-base" content="/api/v1">')
  // Let the server close its data lock before PowerShell exits and the fixture is removed.
  const shutdownModule = path.join(root, 'shutdown.mjs')
  fs.writeFileSync(shutdownModule, `
import { isMainThread } from 'node:worker_threads'
if (isMainThread) {
  process.stdin.once('end', () => {
    if (!process.emit('SIGTERM')) process.exit(0)
  })
  process.stdin.resume()
  setTimeout(() => process.exit(1), 15_000).unref()
}
`)

  const reservation = http.createServer()
  const url = new URL(await listen(reservation))
  await close(reservation)
  const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
    explicit ? '.\\scripts\\start-sync-server.ps1' : script,
    ...(explicit ? ['-DataDir', dataDir] : []),
    '-Port', url.port,
  ], {
    cwd: explicit ? project : root,
    env: { ...process.env, ALLOW_LOCAL_NO_AUTH: 'true', NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${pathToFileURL(shutdownModule)}` },
    windowsHide: true,
  })
  let output = ''
  let spawnError: Error | undefined
  child.once('error', (error) => { spawnError = error })
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8').on('data', chunk => { output += chunk })
  }

  try {
    const deadline = Date.now() + 10_000
    while (!output.includes(url.origin) && !spawnError && child.exitCode === null && child.signalCode === null && Date.now() < deadline) {
      await delay(50)
    }
    if (spawnError) throw spawnError
    expect(output).toContain(url.origin)
    const response = await fetch(new URL('/api/v1/health', url), { signal: AbortSignal.timeout(2_000) })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ ok: true, localOcr: true })
    const unavailable = await fetch(new URL('/api/v1/ocr', url), {
      method:'POST', headers:{'Content-Type':'image/png'}, body:png, signal:AbortSignal.timeout(2_000),
    })
    expect(unavailable.status, output).toBe(503)
    expect(await unavailable.json()).toEqual({error:'本机服务端 OCR 引擎不可用'})
    expect(fs.existsSync(path.join(dataDir, '同步服务配置.json'))).toBe(true)
  } finally {
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      const closed = once(child, 'close', { signal: AbortSignal.timeout(5_000) })
      child.stdin.end()
      const [code] = await closed
      expect(code, output).toBe(0)
    }
  }
})

it('从 404 迁移真实适配器，备份和清单均可按 Rust 格式逐字节读取，重启后可写', async () => {
  const app = await boot()
  expect(await app.client.loadValues()).toBeNull()
  const record = { key: '付款/a?中文', kind: '凭证', custom: { preserved: true }, blob: file(),
    supplements: [{ hash: 'trip', note: '扩展', blob: file('补件', '行程单.png') }] }
  expect(await app.client.migrate(values, [record])).toEqual(values)
  const actual = await app.client.getAttachment(record.key)
  expect(actual).toMatchObject({ key: record.key, custom: record.custom, supplements: [{ hash: 'trip', note: '扩展' }] })
  expect(await actual?.blob?.text()).toBe('hello')
  expect(await actual?.supplements?.[0]?.blob.text()).toBe('补件')
  const snapshot = JSON.parse(fs.readFileSync(path.join(app.dataDir, '业务数据.json'), 'utf8'))
  expect(snapshot).toEqual({ format: 'songhuodan-local-data', version: 1, migrated: true, values, attachments: {
    [record.key]: expect.objectContaining({ key: record.key, blob: { name: file().name, type: file().type,
      lastModified: 123, $localFile: { path: expect.stringMatching(/^blobs\/[\da-f-]+\.bin$/), size: 5, checksum: 'a430d84680aabd0b' } } }),
  } })
  const backups = fs.readdirSync(path.join(app.dataDir, '自动备份'))
  expect(backups).toHaveLength(1)
  const archive = fs.readFileSync(path.join(app.dataDir, '自动备份', backups[0]!))
  expect(archive.subarray(0, 9).toString()).toBe('SDLOCAL1\n')
  let offset = 33 + Number(archive.readBigUInt64LE(9))
  const header = archive.subarray(33, offset)
  expect(fnv(header)).toBe(archive.subarray(17, 33).toString())
  const index = JSON.parse(header.toString())
  expect(index.snapshot).toEqual(snapshot)
  expect(index.files).toHaveLength(2)
  for (const entry of index.files) {
    const content = archive.subarray(offset, offset + entry.size)
    expect(fnv(content)).toBe(entry.checksum)
    expect(content).toEqual(fs.readFileSync(path.join(app.dataDir, entry.path)))
    offset += entry.size
  }
  expect(offset).toBe(archive.length)
  expect(fs.readdirSync(app.dataDir).filter(p => p.startsWith('.sync-stage-'))).toEqual([])
  await close(app.server)
  const reopened = await boot({ dataDir: app.dataDir, distDir: app.distDir })
  expect(await reopened.client.loadValues()).toEqual(values)
  expect(await (await reopened.client.readOriginal(record.key))?.text()).toBe('hello')
  await reopened.client.saveValues({})
})

it('验证暂存计数、值类型与提交前置条件，两个并发迁移只发布一个版本', async () => {
  const { api, client, dataDir } = await boot()
  const stage = api + '/migrations/' + randomUUID()
  expect((await put(stage, 'PUT', { schemaVersion: 1 })).status).toBe(204)
  for (const [payload, expected] of [[{ records: 1, values }, 400], [{ records: 0, values: { x: 0 } }, 400],
    [{ records: 0, values: { 'dailyJournal.v1': '{}' } }, 400]] as const) {
    expect((await put(stage + '/commit', 'POST', payload, { 'If-None-Match': '*' })).status).toBe(expected)
  }
  expect((await put(stage + '/commit', 'POST', { records: 0, values })).status).toBe(412)
  expect(await client.loadValues()).toBeNull()
  const commits: number[] = []
  const other = () => new HttpStorageAdapter(api, async (url, init) => {
    const reply = await fetch(url, init)
    if (String(url).endsWith('/commit')) commits.push(reply.status)
    return reply
  })
  const [a, b] = await Promise.all([other().migrate(values, [{ key: 'A', blob: file() }]),
    other().migrate({ edition: 'B' }, [{ key: 'B', blob: file() }])])
  expect(a).toEqual(b)
  expect(commits.sort()).toEqual([204, 412])
  expect(await client.listAttachments()).toHaveLength(1)
  expect(fs.readdirSync(path.join(dataDir, 'blobs'))).toHaveLength(1)
  expect(fs.readdirSync(path.join(dataDir, '自动备份'))).toHaveLength(1)
  for (let i = 0; i < 2; i++) expect((await fetch(stage, { method: 'DELETE' })).status).toBe(204)
})

it('验证首次写入及强 ETag，拒绝缺失、弱版本和另一客户端的过期版本', async () => {
  const { client, api } = await boot()
  const other = new HttpStorageAdapter(api)
  expect((await put(api + '/values', 'PUT', {})).status).toBe(412)
  expect(await client.loadValues()).toBeNull()
  expect(await other.loadValues()).toBeNull()
  await client.saveValues(values)
  await expect(other.saveValues({})).rejects.toThrow('账套已更新')
  expect(await other.loadValues()).toEqual(values)
  const etag = (await fetch(api + '/values')).headers.get('etag')
  expect(etag).toMatch(/^"[^"]+"$/)
  expect((await put(api + '/values', 'PUT', {})).status).toBe(412)
  expect((await put(api + '/values', 'PUT', {}, { 'If-Match': 'W/' + etag })).status).toBe(412)
  await client.saveValues({ ...values, edition: '新版本' })
  await expect(other.saveValues({})).rejects.toThrow('账套已更新')
  expect((await other.loadValues())?.edition).toBe('新版本')
})

it('上传和原子发布失败时保留可重试的暂存，同长度的损坏文件也会被拒绝', async () => {
  const { api, client, dataDir } = await boot()
  const id = randomUUID(), stage = api + '/migrations/' + id
  const dir = path.join(dataDir, '.sync-stage-' + id)
  const blob = { name: '空.pdf', type: 'application/pdf', lastModified: 0, dataBase64: 'YQ==' }
  const upload = (record: unknown) => put(stage + '/attachment?key=a', 'PUT', record)
  const commit = () => put(stage + '/commit', 'POST', { records: 1, values }, { 'If-None-Match': '*' })
  await put(stage, 'PUT', { schemaVersion: 1 })
  expect((await upload({ key: 'a', blob, supplements: [{ blob: { ...blob, dataBase64: '!' } }] })).status).toBe(400)
  expect(fs.readdirSync(dir)).toEqual([])
  expect((await upload({ key: 'a', blob })).status).toBe(204)
  const binary = path.join(dir, fs.readdirSync(dir)[0]!)
  fs.writeFileSync(binary, 'b')
  expect((await commit()).status).toBe(500)
  expect(await client.loadValues()).toBeNull()
  fs.writeFileSync(binary, 'a')
  const manifest = path.join(dataDir, '业务数据.json')
  fs.mkdirSync(manifest)
  expect((await commit()).status).toBe(500)
  expect(fs.readdirSync(path.join(dataDir, '自动备份'))).toEqual([])
  expect(fs.readdirSync(path.join(dataDir, 'blobs'))).toEqual([])
  expect(fs.readFileSync(binary, 'utf8')).toBe('a')
  fs.rmdirSync(manifest)
  expect((await commit()).status).toBe(204)
  await fetch(stage, { method: 'DELETE' })
  expect(await (await client.readOriginal('a'))?.text()).toBe('a')
})

it('原件与附件共用记录，保留补件及扩展字段，重复补件与条件写入不增加文件', async () => {
  const { client, dataDir } = await boot()
  await client.migrate({}, [])
  const key = '单据/后续'
  expect(await client.readOriginal(key)).toBeNull()
  expect(await client.getAttachment(key)).toBeUndefined()
  await client.putAttachment(key, file('trip'), 'supplement', { hash: 'H', custom: 12 })
  expect(await client.putAttachment(key, file(), 'ifMissing', { kind: '旧凭证' })).toBe(true)
  await client.putAttachment(key, file('duplicate'), 'supplement', { hash: 'H' })
  expect(await client.writeOriginal(key, file('wrong'), 'ifMissing')).toBe(false)
  expect(await client.putAttachment(key, file('wrong'), 'ifMissing')).toBe(false)
  expect(fs.readdirSync(path.join(dataDir, 'blobs'))).toHaveLength(2)
  const original = await client.readOriginal(key)
  expect(original).toMatchObject({ name: file().name, type: file().type, lastModified: 123 })
  expect(await original?.text()).toBe('hello')
  expect(await client.writeOriginal(key, file('updated', '新 %(件).pdf'), 'replace')).toBe(true)
  const record = await client.getAttachment(key)
  expect(await record?.blob?.text()).toBe('updated')
  expect(record).toMatchObject({ kind: '旧凭证', name: '新 %(件).pdf', supplements: [{ hash: 'H', custom: 12 }] })
  expect(await client.listAttachments()).toEqual([{ key, hasOriginal: true, supplements: [{ hash: 'H', custom: 12 }] }])
  expect(await record?.supplements?.[0]?.blob.text()).toBe('trip')
})

it('从七个业务键核对引用，删除游离附件并回收磁盘上所有失去引用的原件', async () => {
  const { client, dataDir } = await boot()
  const keys = ['invoice', 'trash', 'payment:p1', 'payment:j1', 'supplement:s1', 'supplier:1:2', 'linked', 'payment:p2']
  const ledger = {
    'invoiceLedger.v1': '{"invoice":{}}', 'invoiceLedgerTrash.v1': '[{"key":"trash"}]',
    'paymentRecords.v1': '[{"id":"p1"}]', 'dailyJournal.v1': '[{"id":"j1"}]',
    'invoiceSupplements.v1': '[{"hash":"s1"}]', 'supplierDb.v1': '[{"attachments":[{"key":"supplier:1:2"}]}]',
    'paymentInvoiceLinks.v1': '[{"ledgerKey":"linked","paymentId":"p2","note":"unused"}]',
  }
  await client.migrate(ledger, [...keys, 'unused'].map(key => ({ key, blob: file(key) })))
  await client.writeOriginal('invoice', file('2nd edition'), 'replace')
  await client.deleteAttachments([...keys, 'unused'])
  expect((await client.listAttachments()).map(r => r.key).sort()).toEqual(keys.sort())
  expect(fs.readdirSync(path.join(dataDir, 'blobs'))).toHaveLength(keys.length)
  expect(await client.readOriginal('unused')).toBeNull()
  await client.saveValues({})
  await client.deleteAttachments(keys)
  expect(fs.readdirSync(path.join(dataDir, 'blobs'))).toEqual([])
})

it('本机免密仅用于直连回环地址，转发头、外部 Host 和跨站写入均无法借用', async () => {
  const { api } = await boot()
  expect(await (await fetch(api + '/health')).json()).toEqual({ ok: true, local: true, authenticated: true, version: expect.any(String), localOcr: true })
  const headersList: Record<string, string>[] = [{ 'X-Forwarded-For': '127.0.0.1' }, { Forwarded: 'for=127.0.0.1' }]
  for (const headers of headersList) {
    expect((await fetch(api + '/values', { headers })).status).toBe(401)
  }
  // Fetch owns the Host header. Use the wire-level client to send a different authority.
  const status = await new Promise<number | undefined>((resolve, reject) => {
    http.get(api + '/values', { headers: { Host: 'foreign.example' } }, res => { res.resume(); resolve(res.statusCode) })
      .on('error', reject)
  })
  expect(status).toBe(401)
  expect((await put(api + '/values', 'PUT', {}, { Origin: 'https://foreign.example', 'If-None-Match': '*' })).status).toBe(403)
})

it('远端登录页、Cookie、Bearer、篡改校验、跨重启会话、注销和口令轮换', async () => {
  const app = await boot({ password: '合成口令', allowLocalNoAuth: false })
  const forbidden = await fetch(app.api + '/values')
  expect(forbidden.status).toBe(401)
  expect(await forbidden.json()).toEqual({ error: '需要登录访问口令' })
  expect(await (await fetch(app.url)).text()).toContain('30 天')
  expect((await fetch(app.url + '/vl-api/jobs')).status).toBe(401)
  expect(await (await fetch(app.api + '/auth/status')).json()).toMatchObject({ authenticated: false })
  expect((await put(app.api + '/auth/login', 'POST', { password: 'wrong' })).status).toBe(401)
  const login = await put(app.api + '/auth/login', 'POST', { password: '合成口令' })
  expect(login.status).toBe(200)
  const setCookie = login.headers.get('set-cookie')!
  for (const attr of ['shd_sync_session=', 'Max-Age=2592000', 'HttpOnly', 'Path=/', 'SameSite=Lax']) expect(setCookie).toContain(attr)
  const cookie = setCookie.split(';')[0]!
  const { token } = await login.json()
  expect((await put(app.api + '/values', 'PUT', values, { 'If-None-Match': '*', Authorization: 'Bearer ' + token })).status).toBe(204)
  expect(await (await fetch(app.api + '/values', { headers: { cookie } })).json()).toEqual(values)
  expect((await fetch(app.api + '/values', { headers: { cookie: cookie + 'x' } })).status).toBe(401)
  const logout = await fetch(app.api + '/auth/logout', { method: 'POST', headers: { cookie } })
  expect(logout.headers.get('set-cookie')).toContain('Max-Age=0')
  await close(app.server)
  const options = { dataDir: app.dataDir, distDir: app.distDir, password: '合成口令', allowLocalNoAuth: false }
  const restored = await boot(options)
  expect((await fetch(restored.api + '/values', { headers: { cookie } })).status).toBe(200)
  await close(restored.server)
  const rotated = await boot({ ...options, password: '替换口令' })
  expect((await fetch(rotated.api + '/values', { headers: { cookie } })).status).toBe(401)
})

it('同一数据目录独占到服务关闭，已有桌面清单可以直接打开，非法引用不能越界', async () => {
  const dirs = workspace()
  const lockPath = path.join(dirs.dataDir, '使用锁')
  if (process.platform === 'win32') {
    const desktop = fs.openSync(lockPath, 'a+')
    try { expect(() => createSyncServer(dirs)).toThrow('独占') } finally { fs.closeSync(desktop) }
  }
  fs.mkdirSync(path.join(dirs.dataDir, 'blobs'))
  fs.writeFileSync(path.join(dirs.dataDir, 'blobs', 'abc-12-f.bin'), 'hello')
  const ref = { path: 'blobs/abc-12-f.bin', size: 5, checksum: 'a430d84680aabd0b' }
  const snapshot = { format: 'songhuodan-local-data', version: 1, migrated: true, values,
    attachments: { old: { key: 'old', blob: { $localFile: ref, name: '旧票', lastModified: 0, type: '' } } } }
  const manifest = path.join(dirs.dataDir, '业务数据.json')
  fs.writeFileSync(manifest, JSON.stringify(snapshot))
  const app = await boot(dirs)
  expect(await app.client.loadValues()).toEqual(values)
  expect(await (await app.client.readOriginal('old'))?.text()).toBe('hello')
  expect(() => createSyncServer(dirs)).toThrow('独占')
  if (process.platform === 'win32') expect(() => fs.openSync(lockPath, 'r+')).toThrow()
  await close(app.server)
  expect(fs.existsSync(lockPath)).toBe(true)
  ref.path = 'blobs/../外部.bin'
  fs.writeFileSync(manifest, JSON.stringify(snapshot))
  expect(() => createSyncServer(dirs)).toThrow('路径')
  expect(JSON.parse(fs.readFileSync(manifest, 'utf8'))).toEqual(snapshot)
})

it('首次生成的口令可用于登录，满 30 天后 Cookie 和令牌同时过期', async () => {
  vi.stubEnv('SYNC_PASSWORD', undefined)
  try {
    const { api, dataDir } = await boot({ allowLocalNoAuth: false })
    const config = JSON.parse(fs.readFileSync(path.join(dataDir, '同步服务配置.json'), 'utf8'))
    const login = await put(api + '/auth/login', 'POST', { password: config.password })
    const { token } = await login.json()
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 30 * 86400000)
    try {
      expect((await fetch(api + '/values', { headers: { cookie } })).status).toBe(401)
      expect((await fetch(api + '/values', { headers: { Authorization: 'Bearer ' + token } })).status).toBe(401)
    } finally { clock.mockRestore() }
  } finally { vi.unstubAllEnvs() }
})

it('静态资源 MIME、缓存、SPA 和链接边界', async () => {
  const { url, dataDir, distDir } = await boot()
  fs.mkdirSync(path.join(distDir, 'assets'))
  for (const [ext, type] of Object.entries({ js: 'javascript', mjs: 'javascript', css: 'text/css', wasm: 'application/wasm',
    json: 'application/json', png: 'image/png', svg: 'image/svg+xml', bcmap: 'octet-stream', pfb: 'font-type1', icc: 'iccprofile' })) {
    fs.writeFileSync(path.join(distDir, 'assets/app-a1B2c3D4.' + ext), 'asset')
    const response = await fetch(url + '/assets/app-a1B2c3D4.' + ext)
    expect(response.headers.get('content-type')).toContain(type)
    expect(response.headers.get('cache-control')).toContain('immutable')
    expect(await response.text()).toBe('asset')
  }
  const spa = await fetch(url + '/ledger/1')
  expect(spa.headers.get('cache-control')).toBe('no-cache')
  expect(await spa.text()).toContain('同步应用')
  expect((await fetch(url + '/assets/missing.js')).status).toBe(404)
  expect((await fetch(url + '/%2e%2e%2fsecret')).status).toBe(400)
  fs.symlinkSync(dataDir, path.join(distDir, 'linked'), 'junction')
  expect((await fetch(url + '/linked/' + encodeURIComponent('同步服务配置.json'))).status).toBe(403)
})

it('磁盘暂存与链接边界：重启回收中断的迁移，拒绝链接的 blobs 目录', async () => {
  const dirs = workspace()
  const abandoned = path.join(dirs.dataDir, '.sync-stage-' + randomUUID())
  fs.mkdirSync(abandoned)
  fs.writeFileSync(path.join(abandoned, '01.bin'), 'abandoned')
  const blobs = path.join(dirs.dataDir, 'blobs')
  fs.symlinkSync(dirs.distDir, blobs, 'junction')
  expect(() => createSyncServer(dirs)).toThrow('目录')
  expect(fs.readdirSync(dirs.distDir)).toEqual(['index.html'])
  fs.unlinkSync(blobs)
  const app = await boot(dirs)
  expect(fs.existsSync(abandoned)).toBe(false)
  expect(await app.client.loadValues()).toBeNull()
  const stage = app.api + '/migrations/' + randomUUID()
  await put(stage, 'PUT', { schemaVersion: 1 })
  const body = { key: 'x', blob: { name: 'x', type: '', lastModified: 0, $localFile: { path: '../secret.bin' } } }
  expect((await put(stage + '/attachment?key=x', 'PUT', body)).status).toBe(400)
  expect(fs.readdirSync(blobs)).toEqual([])
})

it('OCR 双向流式代理保持路径、查询、令牌、状态与字节，隔离本站 Cookie', async () => {
  let seenHeaders: http.IncomingHttpHeaders = {}
  let firstChunk = ''
  let received!: () => void
  const started = new Promise<void>(resolve => { received = resolve })
  const upstream = http.createServer((req, res) => {
    expect(req.url).toBe('/api/v2/ocr/jobs?lang=zh')
    seenHeaders = req.headers
    req.once('data', chunk => { firstChunk = chunk.toString(); received() })
    res.writeHead(202, { 'Content-Type': 'application/octet-stream', 'Set-Cookie': 'upstream=private' })
    req.pipe(res)
  })
  const upstreamUrl = new URL(await listen(upstream))
  const { url, api } = await boot({ allowLocalNoAuth: false, password: 'test',
    ocrRequest: ((options: http.RequestOptions, callback: (res: http.IncomingMessage) => void) => {
      expect(options.hostname).toBe('paddleocr.aistudio-app.com')
      return http.request({ ...options, hostname: upstreamUrl.hostname, port: upstreamUrl.port }, callback)
    }) as typeof http.request })
  const login = await put(api + '/auth/login', 'POST', { password: 'test' })
  const cookie = login.headers.get('set-cookie')!.split(';')[0]!
  const req = http.request(url + '/vl-api/api/v2/ocr/jobs?lang=zh', { method: 'POST', headers: {
    Authorization: 'Bearer ocr-test', 'Content-Type': 'application/octet-stream', cookie,
  } })
  const done = new Promise<string>((resolve, reject) => {
    req.once('error', reject)
    req.once('response', async res => {
      expect(res.statusCode).toBe(202)
      expect(res.headers['set-cookie']).toBeUndefined()
      const chunks = []
      for await (const chunk of res) chunks.push(chunk)
      resolve(Buffer.concat(chunks).toString())
    })
  })
  req.write('first')
  await started
  expect(firstChunk).toBe('first')
  req.end('last')
  expect(await done).toBe('firstlast')
  expect(seenHeaders.cookie).toBeUndefined()
  expect(seenHeaders.authorization).toBe('Bearer ocr-test')
  expect(seenHeaders['content-type']).toBe('application/octet-stream')
})
