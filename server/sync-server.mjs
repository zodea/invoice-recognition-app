import http from 'node:http'
import https from 'node:https'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { pipeline } from 'node:stream'
import { checkOrigin, createAuth, loginPage } from './auth.mjs'
import { createLocalOcrService } from './local-ocr.mjs'
import { MAX_MANIFEST, object, openDataStore, parseJson, plainPath, requireThat, uuidPattern } from './data-store.mjs'

const project = fileURLToPath(new URL('../', import.meta.url))
const version = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
const mime = {
  '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.html': 'text/html; charset=utf-8',
  '.wasm': 'application/wasm', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.bcmap': 'application/octet-stream',
  '.pfb': 'application/x-font-type1', '.icc': 'application/vnd.iccprofile',
}
function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type })
  res.end(type.startsWith('application/json') ? JSON.stringify(body) : body)
}
async function bytes(req, limit) {
  requireThat(!(Number(req.headers['content-length']) > limit), '请求体过大', 413)
  const chunks = []
  let length = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length
    if (length > limit) req.resume()
    requireThat(length <= limit, '请求体过大', 413)
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, length)
}
async function json(req, limit = MAX_MANIFEST) {
  const body = parseJson((await bytes(req, limit)).toString('utf8'))
  requireThat(object(body), '请求体应为 JSON 对象')
  return body
}
function decode(text) {
  try { return decodeURIComponent(text) } catch { requireThat(false, 'URL 编码无效') }
}
function getKey(url) {
  const keys = url.searchParams.getAll('key')
  requireThat(keys.length === 1 && keys[0].length > 0, '缺少唯一的原件标识')
  return keys[0]
}

async function recognizeImage(req, res, service) {
  const type = (req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase()
  requireThat(['image/png', 'image/jpeg', 'image/jpg', 'image/webp'].includes(type), '不支持的图片类型', 415)
  const image = await bytes(req, 15 * 1024 * 1024)
  const valid = type === 'image/png' ? image.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
    : type === 'image/webp' ? image.toString('ascii', 0, 4) === 'RIFF' && image.toString('ascii', 8, 12) === 'WEBP'
    : image[0] === 0xff && image[1] === 0xd8 && image[2] === 0xff
  requireThat(valid, '图片为空或与声明的格式不符')
  const enhanceHeader = String(req.headers['x-ocr-enhance'] ?? 'none').trim()
  const rawBoxThresh = Number(req.headers['x-ocr-box-thresh'])
  const rawUnclipRatio = Number(req.headers['x-ocr-unclip-ratio'])
  const options = {
    enhance: ['none', 'red_stamp_suppress', 'contrast_upscale'].includes(enhanceHeader) ? enhanceHeader : 'none',
    autoRotate: req.headers['x-ocr-auto-rotate'] !== 'false',
    detectFrames: req.headers['x-ocr-frames'] !== 'false',
    ...(Number(req.headers['x-ocr-max-edge']) > 0 ? { maxEdge: Number(req.headers['x-ocr-max-edge']) } : {}),
    ...(Number.isFinite(rawBoxThresh) && rawBoxThresh > 0 && rawBoxThresh < 1 ? { boxThresh: rawBoxThresh } : {}),
    ...(Number.isFinite(rawUnclipRatio) && rawUnclipRatio >= 1 && rawUnclipRatio <= 4 ? { unclipRatio: rawUnclipRatio } : {}),
  }
  try {
    const { lines, regions, frames, tables, rotation, provider, engine, cached = false } = await service.recognize(image, type, options)
    send(res, 200, {
      lines,
      regions,
      engine,
      cached,
      ...(frames !== undefined ? { frames } : {}),
      ...(tables !== undefined ? { tables } : {}),
      ...(rotation !== undefined ? { rotation } : {}),
      ...(provider !== undefined ? { provider } : {}),
    })
  } catch (error) {
    if (error.status === 503) return send(res, 503, { error: '本机服务端 OCR 引擎不可用' })
    if (error.status === 400) return send(res, 400, { error: '图片无法解码' })
    throw error
  }
}

async function storageRoute(req, res, url, store) {
  const route = url.pathname.slice('/api/v1'.length)
  const operation = req.method + ' ' + route
  const ifNone = req.headers['if-none-match'] === '*'
  switch (operation) {
    case 'GET /values':
      requireThat(store.values, '尚未初始化', 404)
      res.setHeader('ETag', store.etag)
      return send(res, 200, store.values)
    case 'PUT /values':
      store.saveValues(await json(req), req.headers)
      res.setHeader('ETag', store.etag)
      break
    case 'GET /original': {
      const file = store.getOriginal(getKey(url))
      requireThat(file, '找不到原件', 404)
      res.setHeader('X-File-Name', encodeURIComponent(file.name || '原件'))
      res.setHeader('X-Last-Modified', String(file.lastModified ?? 0))
      res.setHeader('Content-Disposition', 'attachment')
      res.writeHead(200, { 'Content-Type': file.type || 'application/octet-stream' })
      return res.end(file.bytes)
    }
    case 'PUT /original': {
      const name = decode(req.headers['x-file-name'] ?? '')
      const time = req.headers['x-last-modified']
      requireThat(name && /^-?\d+$/.test(time ?? '') && Number.isSafeInteger(Number(time)), '缺少原件名称或修改时间')
      const blob = { name, type: req.headers['content-type'] ?? '', lastModified: Number(time) }
      store.putAttachment(getKey(url), { mode: 'replace', blob }, ifNone, await bytes(req, MAX_MANIFEST))
      break
    }
    case 'GET /attachments': return send(res, 200, store.listAttachments())
    case 'GET /attachment': {
      const record = store.getAttachment(getKey(url))
      requireThat(record, '找不到附件', 404)
      return send(res, 200, record)
    }
    case 'PUT /attachment':
      store.putAttachment(getKey(url), await json(req), ifNone)
      break
    case 'POST /attachments/delete':
      store.deleteAttachments((await json(req)).keys)
      break
    default: {
      const match = /^\/migrations\/([^/]+)(?:\/(attachment|commit))?$/.exec(route)
      requireThat(match && uuidPattern.test(match[1]), '找不到资源', 404)
      const [, id, action = ''] = match
      if (req.method === 'PUT' && !action) store.initStage(id, (await json(req)).schemaVersion)
      else if (req.method === 'PUT' && action === 'attachment') store.stageAttachment(id, getKey(url), await json(req))
      else if (req.method === 'POST' && action === 'commit') store.commitStage(id, await json(req), req.headers)
      else if (req.method === 'DELETE' && !action) store.dropStage(id)
      else requireThat(false, '不支持的迁移操作', 405)
    }
  }
  res.writeHead(204).end()
}

function proxyOcr(req, res, url, auth, request) {
  const headers = {}
  for (const key of ['authorization', 'content-type', 'content-length', 'accept']) {
    if (req.headers[key]) headers[key] = req.headers[key]
  }
  requireThat(!auth.validToken(/^Bearer (\S+)$/i.exec(headers.authorization ?? '')?.[1]), '请使用 OCR 平台令牌', 400)
  const upstream = request({
    hostname: 'paddleocr.aistudio-app.com', method: req.method,
    path: (url.pathname.slice('/vl-api'.length) || '/') + url.search, headers,
  }, reply => {
    const outgoing = {}
    for (const name of ['content-type', 'content-encoding', 'content-length', 'retry-after']) {
      if (reply.headers[name]) outgoing[name] = reply.headers[name]
    }
    res.writeHead(reply.statusCode, outgoing)
    pipeline(reply, res, () => {})
  })
  upstream.setTimeout(120000, () => upstream.destroy(new Error('OCR 服务超时')))
  upstream.on('error', () => {
    if (!res.headersSent && !res.destroyed) send(res, 502, { error: '无法连接 OCR 服务' })
    else res.destroy()
  })
  req.on('error', () => upstream.destroy())
  res.on('close', () => upstream.destroy())
  req.pipe(upstream)
}

function staticFile(req, res, dist, pathname) {
  requireThat(['GET', 'HEAD'].includes(req.method), '不支持的请求方法', 405)
  const parts = pathname.split('/').filter(Boolean)
  requireThat(parts.every(p => !p.startsWith('.') && !/[.: ]$|[:\\\x00-\x1f]/.test(p)), '无效的静态路径', 400)
  requireThat(fs.lstatSync(dist, { throwIfNoEntry: false })?.isDirectory(), '请先运行 pnpm build:web', 503)
  let file = dist, stat
  for (const [i, part] of parts.entries()) {
    file = path.join(file, part)
    stat = fs.lstatSync(file, { throwIfNoEntry: false })
    requireThat(!stat?.isSymbolicLink(), '静态路径含链接', 403)
    if (!stat || (i < parts.length - 1 && !stat.isDirectory())) { stat = undefined; break }
  }
  if (!stat?.isFile()) {
    requireThat(!path.extname(parts.at(-1) ?? '') && parts[0] !== 'assets', '找不到静态资源', 404)
    file = path.join(dist, 'index.html')
    stat = fs.lstatSync(file, { throwIfNoEntry: false })
    requireThat(stat?.isFile(), '请先运行 pnpm build:web', 503)
  }
  const hashed = parts[0] === 'assets' && /[-.][\w-]{8,}\.[\w]+$/.test(path.basename(file))
  res.writeHead(200, { 'Content-Type': mime[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
    'Content-Length': stat.size, 'Cache-Control': hashed ? 'private, max-age=31536000, immutable' : 'no-cache' })
  if (req.method === 'HEAD') res.end()
  else pipeline(fs.createReadStream(file), res, () => {})
}

function contains(dir, candidate) {
  const relative = path.relative(dir, candidate)
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))
}
export function createSyncServer(options = {}) {
  const dataDir = plainPath(path.resolve(options.dataDir ?? process.env.SYNC_DATA_DIR ?? path.join(project, '../数据')))
  const dist = plainPath(path.resolve(options.distDir ?? path.join(project, 'dist')))
  requireThat(!contains(dist, dataDir) && !contains(dataDir, dist), '数据目录和静态站点目录必须独立')
  const store = openDataStore(dataDir)
  let auth
  try { auth = createAuth(dataDir, options) } catch (error) { store.close(); throw error }
  const localOcr = options.localOcr ?? createLocalOcrService({ dataDir })
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'same-origin')
    try {
      requireThat(req.url.startsWith('/') && !req.url.startsWith('//'), '无效的请求路径')
      const raw = decode(req.url.split('?')[0])
      requireThat(!raw.includes('\\') && !raw.includes('\0') && !raw.split('/').some(p => p === '..' || p === '.'), '无效的请求路径')
      const url = new URL(req.url, 'http://localhost')
      const api = url.pathname === '/api/v1' || url.pathname.startsWith('/api/v1/')
      const ocr = url.pathname === '/vl-api' || url.pathname.startsWith('/vl-api/')
      const status = auth.status(req, !ocr)
      if (api || ocr) checkOrigin(req)
      switch (req.method + ' ' + url.pathname) {
        case 'GET /api/v1/health': return send(res, 200, { ok: true, ...status, version, localOcr: true })
        case 'GET /api/v1/auth/status': return send(res, 200, status)
        case 'POST /api/v1/auth/login': {
          const { cookie, token } = auth.login((await json(req, 8192)).password)
          res.setHeader('Set-Cookie', cookie)
          return send(res, 200, { authenticated: true, token })
        }
        case 'POST /api/v1/auth/logout':
          res.setHeader('Set-Cookie', auth.clearCookie)
          return send(res, 200, { ok: true })
      }
      if (!status.authenticated) {
        if (req.method === 'GET' && !api && !ocr && (url.pathname === '/' || req.headers.accept?.includes('text/html'))) {
          return send(res, 200, loginPage, 'text/html; charset=utf-8')
        }
        return send(res, 401, { error: '需要登录访问口令' })
      }
      if (api && req.method === 'POST' && url.pathname === '/api/v1/ocr') await recognizeImage(req, res, localOcr)
      else if (api) await storageRoute(req, res, url, store)
      else if (ocr) proxyOcr(req, res, url, auth, options.ocrRequest ?? https.request)
      else staticFile(req, res, dist, raw)
    } catch (error) {
      if (res.headersSent || res.destroyed) return res.destroy()
      const status = error.status ?? (error.code === 'ENOSPC' ? 507 : 500)
      if (status >= 500) console.error('同步服务请求失败', error.message)
      send(res, status, { error: error.status ? error.message : '同步服务读写失败，请查看主机日志' })
    }
  })
  // Stop workers before HTTP drains: queued OCR requests otherwise keep close() waiting.
  let stopping
  const stopOcr = () => stopping ??= Promise.resolve(localOcr.close?.())
  const closeHttp = server.close.bind(server)
  server.close = callback => {
    const stopped = stopOcr()
    return closeHttp(error => {
      if (callback) stopped.then(() => callback.call(server, error), failure => callback.call(server, failure))
    })
  }
  server.once('close', () => { store.close(); void stopOcr() })
  return server
}

function run() {
  const port = Number(process.env.SYNC_PORT ?? 18765)
  requireThat(Number.isInteger(port) && port > 0 && port <= 65535, '同步服务端口无效')
  const dataDir = path.resolve(process.env.SYNC_DATA_DIR ?? path.join(project, '../数据'))
  const server = createSyncServer({ dataDir })
  server.once('error', error => {
    console.error('同步服务无法监听：' + error.message)
    process.exitCode = 1
    server.close()
  })
  server.listen(port, () => {
    console.log('本机访问：http://127.0.0.1:' + port)
    for (const nic of Object.values(os.networkInterfaces()).flat()) {
      if (nic?.family !== 'IPv4' || nic.internal) continue
      const [a, b] = nic.address.split('.').map(Number)
      console.log((a === 100 && b >= 64 && b <= 127 ? 'Tailscale 访问' : '局域网访问') + '：http://' + nic.address + ':' + port)
    }
    console.log('访问口令配置：' + path.join(dataDir, '同步服务配置.json') + '\n按 Ctrl+C 停止同步服务。')
  })
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close())
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { run() } catch (error) { console.error('启动失败：' + error.message); process.exitCode = 1 }
}
