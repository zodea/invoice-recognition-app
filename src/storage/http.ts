import { decodeValues } from './adapter.ts'
import { decodeAttachment, decodeAttachmentMetadata, encodeAttachment, encodeFile } from './binary.ts'
import type { Attachment, FileMetadata } from '../lib/legacy-ledger-attachments.ts'
import type { OriginalMode, StorageAdapter, StoredValues } from './adapter.ts'

/** 同源部署。每个打开的账套使用一个实例，通过 createDiskStorage 串行提交。 */
export class HttpStorageAdapter implements StorageAdapter {
  private version: string | null | undefined
  private readonly base: string
  private readonly request: typeof fetch
  constructor(base = '/api/v1', request = fetch) {
    this.base = base
    this.request = request
  }

  private checked(response: Response) {
    if (!response.ok) throw new Error('本地服务请求失败 HTTP ' + response.status)
    return response
  }
  private etag(response: Response) {
    const value = response.headers.get('ETag')
    if (!value || !/^"[^"]+"$/.test(value)) throw new Error('本地服务缺少强版本标记 ETag')
    return value
  }
  async loadValues() {
    this.version = undefined
    const response = await this.request(this.base + '/values', { cache: 'no-store' })
    if (response.status === 404) { this.version = null; return null }
    this.checked(response)
    const values = decodeValues(await response.json())
    this.version = this.etag(response)
    return values
  }
  async saveValues(values: StoredValues) {
    if (this.version === undefined) throw new Error('请先载入账套')
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (this.version === null) headers['If-None-Match'] = '*'
    else headers['If-Match'] = this.version
    const response = await this.request(this.base + '/values', {
      method: 'PUT', headers, body: JSON.stringify(values),
    })
    if (response.status === 412) throw new Error('账套已更新，请重新载入并核对未保存修改')
    this.version = this.etag(this.checked(response))
  }
  /** Server stages all records, verifies the binary content and creates a full backup before publishing values. */
  async migrate(values: StoredValues, records: readonly Attachment[]) {
    const stage = this.base + '/migrations/' + crypto.randomUUID()
    const json = { 'Content-Type': 'application/json' }
    this.checked(await this.request(stage, { method: 'PUT', headers: json, body: JSON.stringify({ schemaVersion: 1 }) }))
    try {
      for (const record of records) {
        const encoded = await encodeAttachment(record)
        this.checked(await this.request(stage + '/attachment?' + new URLSearchParams({ key: record.key }), {
          method: 'PUT', headers: json, body: JSON.stringify(encoded),
        }))
      }
      const result = await this.request(stage + '/commit', { method: 'POST',
        headers: { ...json, 'If-None-Match': '*' }, body: JSON.stringify({ values, records: records.length }) })
      // A concurrent migration can win. Always open the authoritative committed snapshot.
      if (result.status !== 412) this.checked(result)
      const committed = await this.loadValues()
      if (committed === null) throw Error('迁移后找不到服务端清单')
      return committed
    } finally {
      // Staging is disposable. Removing it must never delete the committed ledger.
      await this.request(stage, { method: 'DELETE' }).catch(() => {})
    }
  }
  async getAttachment(key: string) {
    const response = await this.request(this.base + '/attachment?' + new URLSearchParams({ key }), { cache: 'no-store' })
    if (response.status === 404) return undefined
    return decodeAttachment(await this.checked(response).json())
  }
  async listAttachments() {
    const response = await this.request(this.base + '/attachments', { cache: 'no-store' })
    return decodeAttachmentMetadata(await this.checked(response).json())
  }
  async putAttachment(key: string, file: File, mode: OriginalMode | 'supplement', metadata: FileMetadata = {}) {
    const blob = await encodeFile(file)
    const headers: Record<string,string> = { 'Content-Type': 'application/json' }
    if (mode === 'ifMissing') headers['If-None-Match'] = '*'
    const response = await this.request(this.base + '/attachment?' + new URLSearchParams({ key }), {
      method: 'PUT', headers, body: JSON.stringify({ mode, blob, metadata }),
    })
    if (mode === 'ifMissing' && response.status === 412) return false
    this.checked(response)
    return true
  }
  async deleteAttachments(keys: readonly string[]) {
    this.checked(await this.request(this.base + '/attachments/delete', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ keys }) }))
  }
  private original(key: string) {
    return this.base + '/original?' + new URLSearchParams({ key })
  }
  async readOriginal(key: string) {
    const response = await this.request(this.original(key), { cache: 'no-store' })
    if (response.status === 404) return null
    this.checked(response)
    const name = response.headers.get('X-File-Name')
    const time = response.headers.get('X-Last-Modified')
    if (!name || !time || !Number.isSafeInteger(Number(time))) throw new Error('原件元数据缺失')
    const blob = await response.blob()
    return new File([blob], decodeURIComponent(name), { type: blob.type, lastModified: Number(time) })
  }
  async writeOriginal(key: string, file: File, mode: OriginalMode) {
    const headers: Record<string, string> = { 'Content-Type': file.type || 'application/octet-stream',
      'X-File-Name': encodeURIComponent(file.name), 'X-Last-Modified': String(file.lastModified) }
    if (mode === 'ifMissing') headers['If-None-Match'] = '*'
    const response = await this.request(this.original(key), { method: 'PUT', headers, body: file })
    if (mode === 'ifMissing' && response.status === 412) return false
    this.checked(response)
    return true
  }
}
