import { readTemplateCatalog, updateTemplateCatalog } from '../lib/local-data.ts'
import { parseTemplate, preset } from '../lib/reimbursement-export/template.ts'
import type { ReimbursementTemplate } from '../types/reimbursement.ts'
import { isRecord } from './adapter.ts'

export interface Catalog {
  schemaVersion: 1
  active: string
  templates: ReimbursementTemplate[]
}
export interface CatalogAdapter {
  read(): Promise<string | null>
  write(before: string | null, after: string): Promise<void>
}

export function catalogAdapter(): CatalogAdapter {
  return { read: async () => readTemplateCatalog(), write: updateTemplateCatalog }
}

function parseCatalog(text: string | null): Catalog {
  if (text === null) return { schemaVersion: 1, active: 'batch', templates: [preset('batch'), preset('finance')] }
  const value: unknown = JSON.parse(text)
  if (!isRecord(value) || value.schemaVersion !== 1 || !Array.isArray(value.templates) || typeof value.active !== 'string')
    throw Error('模板目录已损坏')
  const templates = value.templates.map(parseTemplate)
  const ids = new Set(templates.map(t => t.id))
  if (ids.size !== templates.length || !ids.has('batch') || !ids.has('finance') || !ids.has(value.active)) throw Error('模板目录索引无效')
  return { schemaVersion: 1, active: value.active, templates }
}

export async function openTemplates(adapter = catalogAdapter()) {
  let version = await adapter.read()
  const initial = parseCatalog(version)
  return {
    initial,
    async save(next: Catalog) {
      const encoded = JSON.stringify(next)
      parseCatalog(encoded)
      await adapter.write(version, encoded)
      version = encoded
    },
  }
}
