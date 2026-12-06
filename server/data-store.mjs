import * as fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'

export const MAX_MANIFEST = 256 * 1024 * 1024
const format = 'songhuodan-local-data'
export const uuidPattern = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i
const blobName = /^[a-fA-F\d-]+\.bin$/
const arrayKeys = new Set(['paymentRecords.v1', 'supplierDb.v1', 'invoiceLedgerTrash.v1',
  'invoiceSupplements.v1', 'invoiceLedgerTrashCleanup.v1', 'deliveryPartitions.v1', 'dailyJournal.v1', 'paymentInvoiceLinks.v1'])
const objectKeys = new Set(['invoiceLedger.v1', 'expenseDirectory.v1', 'priceCompareManualGroups',
  'expenseAssignmentBackup.v1', 'appSettings.v1', 'bookkeepingPrefs.v1', 'reimbursementTemplates.v1'])
const referenceKeys = ['invoiceLedger.v1', 'invoiceLedgerTrash.v1', 'paymentRecords.v1', 'dailyJournal.v1',
  'invoiceSupplements.v1', 'supplierDb.v1', 'paymentInvoiceLinks.v1']

export function requireThat(condition, message, status = 400) {
  if (!condition) throw Object.assign(new Error(message), { status })
}
export const object = v => v !== null && typeof v === 'object' && !Array.isArray(v)
export function parseJson(raw) {
  try { return JSON.parse(raw) }
  catch { throw Object.assign(new Error('JSON 格式错误'), { status: 400 }) }
}

function validateValues(values) {
  requireThat(object(values), '业务清单必须是字符串字典')
  for (const [key, raw] of Object.entries(values)) {
    requireThat(typeof raw === 'string', '无效的业务数据值')
    if (arrayKeys.has(key)) requireThat(Array.isArray(parseJson(raw)), key + ' 应为数组')
    if (objectKeys.has(key)) requireThat(object(parseJson(raw)), key + ' 应为对象')
  }
}

export function normalFile(file) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false })
  requireThat(!stat || stat.isFile(), '数据文件不能是链接或特殊文件', 500)
  return stat
}
function directory(dir, create = false) {
  if (create) fs.mkdirSync(dir, { recursive: true })
  requireThat(fs.lstatSync(dir).isDirectory(), '数据目录不能是链接或特殊文件', 500)
  return dir
}
// Reject junctions in ancestors too. An absent tail is safe to create only below
// a checked parent. This also keeps dist and data disjoint through aliases.
export function plainPath(dir) {
  let existing
  for (let part = dir; ; part = path.dirname(part)) {
    const stat = fs.lstatSync(part, { throwIfNoEntry: false })
    requireThat(!stat || stat.isDirectory(), '目录路径中含有链接或特殊文件', 500)
    if (stat) existing ??= part
    if (part === path.dirname(part)) break
  }
  return path.join(fs.realpathSync.native(existing), path.relative(existing, dir))
}
function blobPath(dir, relative) {
  requireThat(typeof relative === 'string' && relative.startsWith('blobs/') &&
    blobName.test(relative.slice(6)) && !relative.includes('\n') && !relative.includes('\r'), '原件路径无效')
  directory(dir)
  const file = path.join(dir, relative.slice(6))
  normalFile(file)
  return file
}

function acquireLock(root) {
  const file = path.join(root, '使用锁')
  normalFile(file)
  const { O_CREAT, O_RDWR, O_NONBLOCK = 0, O_NOFOLLOW = 0 } = fs.constants
  // libuv include/uv/win.h UV_FS_O_EXLOCK sets CreateFileW share mode to zero.
  // Rust opens this same file for read/write before File::try_lock().
  const flags = process.platform === 'win32' ? 0x10000000 : process.platform === 'darwin' ? 0x20 | O_NONBLOCK : 0
  let fd
  try {
    fd = fs.openSync(file, O_CREAT | O_RDWR | O_NOFOLLOW | flags, 0o600)
    if (!flags) {
      // flock(1) locks the inherited open file description. Our fd keeps that lock alive.
      const result = spawnSync('flock', ['-xn', '3'], { stdio: ['ignore', 'ignore', 'ignore', fd] })
      if (result.error) throw result.error
      requireThat(result.status === 0, '无法取得数据目录独占锁')
    }
    return fd
  } catch (error) {
    if (fd !== undefined) fs.closeSync(fd)
    throw new Error('无法独占使用锁，请关闭正在使用该目录的桌面程序或同步服务。' + error.message)
  }
}

function unlinkIfPresent(file) {
  try { fs.unlinkSync(file) }
  catch (error) { if (error.code !== 'ENOENT') throw error }
}

export function atomicWrite(target, temporary, write) {
  normalFile(target)
  const fd = fs.openSync(temporary, 'wx', 0o600)
  try {
    try { write(fd); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
    fs.renameSync(temporary, target)
  } catch (error) {
    unlinkIfPresent(temporary)
    throw error
  }
}
function checksum(bytes) {
  let hash = 0xcbf29ce484222325n
  for (const byte of bytes) hash = ((hash ^ BigInt(byte)) * 0x100000001b3n) & 0xffffffffffffffffn
  return hash.toString(16).padStart(16, '0')
}
function checkedBytes(dir, ref) {
  const bytes = fs.readFileSync(blobPath(dir, ref.path))
  requireThat(bytes.length === ref.size && checksum(bytes) === ref.checksum, '原件内容校验失败', 500)
  return bytes
}

function decodeBlob(input, raw) {
  requireThat(object(input) && !Object.hasOwn(input, '$localFile'), '原件格式错误')
  const { dataBase64, ...metadata } = input
  requireThat(typeof metadata.name === 'string' && typeof metadata.type === 'string' &&
    /^[\x20-\x7e]*$/.test(metadata.type) && Number.isSafeInteger(metadata.lastModified), '原件元数据无效')
  let bytes = raw
  if (!bytes) {
    requireThat(typeof dataBase64 === 'string', '缺少原件内容')
    bytes = Buffer.from(dataBase64, 'base64')
    requireThat(bytes.toString('base64') === dataBase64, '原件 Base64 编码错误')
  }
  return { metadata, bytes }
}
function storeBlob(dir, { metadata, bytes }, created) {
  const relative = 'blobs/' + randomUUID() + '.bin'
  const file = blobPath(dir, relative)
  const fd = fs.openSync(file, 'wx', 0o600)
  created.push(file)
  try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
  return { ...metadata, $localFile: { path: relative, size: bytes.length, checksum: checksum(bytes) } }
}
function withNewFiles(write) {
  const created = []
  try { return write(created) }
  catch (error) {
    for (const file of created) unlinkIfPresent(file)
    throw error
  }
}
function mapBlobs(record, transform) {
  const next = { ...record }
  if (record.blob != null) next.blob = transform(record.blob)
  if (Object.hasOwn(record, 'supplements')) {
    requireThat(Array.isArray(record.supplements), '补件清单格式错误')
    next.supplements = record.supplements.map(item => {
      requireThat(object(item) && object(item.blob), '补件缺少文件')
      return { ...item, blob: transform(item.blob) }
    })
  }
  return next
}
function validateMetadata(metadata) {
  requireThat(object(metadata) && ['name', 'type', 'hash', 'kind'].every(key =>
    metadata[key] == null || typeof metadata[key] === 'string'), '附件元数据损坏')
}
function collectFiles(attachments) {
  const files = new Map()
  for (const [key, record] of Object.entries(attachments)) {
    requireThat(object(record) && record.key === key, '附件索引与原件标识不一致')
    mapBlobs(record, blob => {
      const ref = blob.$localFile
      requireThat(object(ref) && Object.keys(ref).length === 3 && Number.isSafeInteger(ref.size) && ref.size >= 0 &&
        typeof ref.checksum === 'string' && /^[a-f\d]{16}$/.test(ref.checksum), '原件引用无效')
      const prior = files.get(ref.path)
      requireThat(!prior || (prior.size === ref.size && prior.checksum === ref.checksum), '原件引用冲突')
      files.set(ref.path, ref)
      return blob
    })
  }
  return files
}

function backup(root, blobDir, snapshot, entries) {
  const dir = directory(path.join(root, '自动备份'), true)
  const target = path.join(dir, '首次迁移-' + randomUUID() + '.sdbak')
  const files = [...entries.values()].sort((a, b) => a.path.localeCompare(b.path))
  const header = Buffer.from(JSON.stringify({ snapshot, files }))
  requireThat(header.length <= MAX_MANIFEST, '备份索引过大', 413)
  const length = Buffer.alloc(8)
  length.writeBigUInt64LE(BigInt(header.length))
  atomicWrite(target, target + '.partial', fd => {
    fs.writeFileSync(fd, Buffer.concat([Buffer.from('SDLOCAL1\n'), length, Buffer.from(checksum(header)), header]))
    for (const ref of files) fs.writeFileSync(fd, checkedBytes(blobDir, ref))
  })
  return target
}

function referencedKeys(values, candidates) {
  const keep = new Set()
  function visit(value, field, section) {
    if (typeof value === 'string') {
      if (candidates.has(value) && (!field || /(?:keys?|ids?|refs?|attachments?|originals?|files?|paths?|hash(?:es)?|number)$/i.test(field))) keep.add(value)
      if (field === 'supplementHashes' || (field === 'hash' && section === 'invoiceSupplements.v1')) keep.add('supplement:' + value)
      if (/^(?:paymentId|transferredPaymentId)$/.test(field) ||
          (field === 'id' && ['paymentRecords.v1', 'dailyJournal.v1'].includes(section))) keep.add('payment:' + value)
    } else if (Array.isArray(value)) {
      for (const item of value) visit(item, field, section)
    } else if (object(value)) {
      for (const [key, item] of Object.entries(value)) {
        if (section === 'invoiceLedger.v1' && !field && candidates.has(key)) keep.add(key)
        visit(item, key, section)
      }
    }
  }
  for (const section of referenceKeys) if (Object.hasOwn(values, section)) visit(parseJson(values[section]), '', section)
  return keep
}

function emptySnapshot() {
  return { format, version: 1, migrated: true, values: {}, attachments: {} }
}
function removeStage(dir) {
  directory(dir)
  for (const name of fs.readdirSync(dir)) fs.unlinkSync(blobPath(dir, 'blobs/' + name))
  fs.rmdirSync(dir)
}

export function openDataStore(dataDir) {
  const root = directory(plainPath(path.resolve(dataDir)), true)
  const lock = acquireLock(root)
  const manifest = path.join(root, '业务数据.json')
  const stages = new Map()
  let blobDir, current, etag
  const tag = values => '"' + createHash('sha256').update(JSON.stringify(values)).digest('hex') + '"'
  try {
    blobDir = directory(path.join(root, 'blobs'), true)
    const stat = normalFile(manifest)
    if (stat) {
      requireThat(stat.size <= MAX_MANIFEST, '清单过大')
      current = parseJson(fs.readFileSync(manifest, 'utf8'))
      requireThat(object(current) && current.format === format && current.version === 1 && current.migrated === true &&
        object(current.attachments) && Object.keys(current).length === 5, '不支持的业务清单格式')
      validateValues(current.values)
      for (const ref of collectFiles(current.attachments).values()) {
        requireThat(normalFile(blobPath(blobDir, ref.path))?.size === ref.size, '原件长度校验失败')
      }
      etag = tag(current.values)
    }
    for (const name of fs.readdirSync(root)) {
      if (name.startsWith('.sync-stage-') && uuidPattern.test(name.slice(12))) removeStage(path.join(root, name))
    }
  } catch (error) { fs.closeSync(lock); throw error }

  function publish(next) {
    const json = JSON.stringify(next)
    requireThat(Buffer.byteLength(json) <= MAX_MANIFEST, '清单过大', 413)
    const nextTag = current?.values === next.values ? etag : tag(next.values)
    atomicWrite(manifest, path.join(root, '.业务数据.' + randomUUID() + '.tmp'), fd => fs.writeFileSync(fd, json))
    current = next
    etag = nextTag
  }
  function record(key) {
    return current && Object.hasOwn(current.attachments, key) ? current.attachments[key] : undefined
  }
  function dropStage(id) {
    const stage = stages.get(id)
    if (stage) { removeStage(stage.dir); stages.delete(id) }
  }
  function stageFor(id) {
    const stage = stages.get(id)
    requireThat(stage, '迁移暂存已过期，请重新迁移', 404)
    stage.lastUsed = Date.now()
    return stage
  }
  const timer = setInterval(() => {
    for (const [id, stage] of stages) if (Date.now() - stage.lastUsed >= 3600000) {
      try { dropStage(id) } catch (error) { console.error('清理迁移暂存失败', error.message) }
    }
  }, 60000).unref()

  return {
    get values() { return current?.values },
    get etag() { return etag },
    saveValues(values, headers) {
      requireThat(current ? headers['if-match'] === etag && !headers['if-none-match'] :
        headers['if-none-match'] === '*' && !headers['if-match'], '账套已更新', 412)
      validateValues(values)
      publish({ ...(current ?? emptySnapshot()), values })
    },
    getOriginal(key) {
      const blob = record(key)?.blob
      return blob && { ...blob, bytes: checkedBytes(blobDir, blob.$localFile) }
    },
    getAttachment(key) {
      const stored = record(key)
      return stored && mapBlobs(stored, ({ $localFile, ...metadata }) => ({
        name: '原件', type: '', lastModified: 0, ...metadata, dataBase64: checkedBytes(blobDir, $localFile).toString('base64'),
      }))
    },
    listAttachments() {
      return Object.values(current?.attachments ?? {}).map(({ key, blob, supplements = [] }) => ({
        key, hasOriginal: Boolean(blob), supplements: supplements.map(item => {
          const metadata = { ...item }
          delete metadata.blob
          return metadata
        }),
      }))
    },
    putAttachment(key, { mode, blob, metadata = {} }, ifNone, raw) {
      requireThat(current, '尚未完成迁移', 409)
      requireThat(['replace', 'ifMissing', 'supplement'].includes(mode) && object(metadata), '附件操作无效')
      validateMetadata(metadata)
      const old = record(key) ?? { key }
      requireThat(!old.blob || (mode !== 'ifMissing' && !ifNone), '原件已存在', 412)
      requireThat(!['blob', 'key', 'supplements'].some(k => Object.hasOwn(metadata, k)), '附件元数据含保留字段')
      if (mode === 'supplement') {
        requireThat(typeof metadata.hash === 'string' && metadata.hash, '缺少补件哈希')
        if (old.supplements?.some(item => item.hash === metadata.hash)) return
      }
      const decoded = decodeBlob(blob, raw)
      withNewFiles(created => {
        const stored = storeBlob(blobDir, decoded, created)
        const next = mode === 'supplement' ? { ...old, supplements: [...(old.supplements ?? []), { ...metadata, blob: stored }] }
          : { ...old, ...metadata, name: stored.name, blob: stored }
        publish({ ...current, attachments: { ...current.attachments, [key]: next } })
      })
    },
    deleteAttachments(keys) {
      requireThat(current, '尚未完成迁移', 409)
      requireThat(Array.isArray(keys) && keys.every(k => typeof k === 'string' && k), '附件标识列表无效')
      const keep = referencedKeys(current.values, new Set(keys))
      const attachments = { ...current.attachments }
      for (const key of keys) if (!keep.has(key)) delete attachments[key]
      const live = collectFiles(attachments)
      publish({ ...current, attachments })
      for (const name of fs.readdirSync(directory(blobDir))) {
        const relative = 'blobs/' + name
        if (blobName.test(name) && !live.has(relative)) fs.unlinkSync(blobPath(blobDir, relative))
      }
    },
    initStage(id, schemaVersion) {
      requireThat(uuidPattern.test(id) && schemaVersion === 1, '迁移版本或标识无效')
      if (stages.has(id)) { stageFor(id); return }
      const dir = path.join(root, '.sync-stage-' + id)
      fs.mkdirSync(dir, { mode: 0o700 })
      stages.set(id, { dir, records: new Map(), lastUsed: Date.now() })
    },
    stageAttachment(id, key, input) {
      const stage = stageFor(id)
      requireThat(object(input) && input.key === key, '附件标识不一致')
      validateMetadata(input)
      if (Array.isArray(input.supplements)) input.supplements.forEach(validateMetadata)
      const decoded = mapBlobs(input, decodeBlob)
      withNewFiles(created => {
        const stored = mapBlobs(decoded, blob => storeBlob(stage.dir, blob, created))
        stage.records.set(key, stored)
      })
    },
    commitStage(id, { records, values }, headers) {
      requireThat(!current && headers['if-none-match'] === '*' && !headers['if-match'], '账套已更新', 412)
      const stage = stageFor(id)
      requireThat(records === stage.records.size, '迁移记录数不符')
      validateValues(values)
      const next = { ...emptySnapshot(), values, attachments: Object.fromEntries(stage.records) }
      const files = collectFiles(next.attachments)
      const saved = backup(root, stage.dir, next, files)
      // Backup has verified these immutable, fsynced files. Move them on the same volume.
      const moved = []
      try {
        for (const ref of files.values()) {
          const source = blobPath(stage.dir, ref.path)
          const target = blobPath(blobDir, ref.path)
          requireThat(!normalFile(target), '迁移原件标识已存在', 409)
          fs.renameSync(source, target)
          moved.push([source, target])
        }
        publish(next)
      } catch (error) {
        for (const [source, target] of moved) fs.renameSync(target, source)
        fs.unlinkSync(saved)
        throw error
      }
    },
    dropStage,
    close() {
      clearInterval(timer)
      try { for (const id of stages.keys()) dropStage(id) } finally { fs.closeSync(lock) }
    },
  }
}
