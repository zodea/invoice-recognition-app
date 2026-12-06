import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import * as fs from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { afterEach, expect, it, vi } from 'vitest'
import { HttpStorageAdapter } from '../../src/storage/http'

// The zero-dependency server is native ESM. Exercise its public http.Server interface.
interface Options { dataDir: string, distDir: string, allowLocalNoAuth?: boolean, password?: string, ocrRequest?: typeof http.request }
const { createSyncServer }: { createSyncServer: (options: Options) => http.Server } =
  await import(new URL('../../server/sync-server.mjs', import.meta.url).href)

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
  fs.copyFileSync(new URL('../../package.json', import.meta.url), path.join(project, 'package.json'))
  fs.writeFileSync(path.join(project, 'dist', 'index.html'), '<meta name="storage-api-base" content="/api/v1">')
  // Let the server close its data lock before PowerShell exits and the fixture is removed.
  const shutdownModule = path.join(root, 'shutdown.mjs')
  fs.writeFileSync(shutdownModule, `
process.stdin.once('end', () => {
  if (!process.emit('SIGTERM')) process.exit(0)
})
process.stdin.resume()
setTimeout(() => process.exit(1), 15_000).unref()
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
    env: { ...process.env, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${pathToFileURL(shutdownModule)}` },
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
    expect(await response.json()).toMatchObject({ ok: true })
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
  expect(await (await fetch(api + '/health')).json()).toEqual({ ok: true, local: true, authenticated: true, version: expect.any(String) })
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
