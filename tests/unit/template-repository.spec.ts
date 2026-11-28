import { expect, it, vi } from 'vitest'
import { openTemplates } from '../../src/storage/template-repository'
import type { CatalogAdapter } from '../../src/storage/template-repository'
import { preset } from '../../src/lib/reimbursement-export/template'

function memory(initial: string | null = null) {
  let stored = initial
  const adapter: CatalogAdapter = {
    read: async () => stored,
    write: vi.fn(async (before, after) => {
      if (stored !== before) throw Error('模板版本冲突')
      stored = after
    }),
  }
  return adapter
}

it('两套基准模板独立，修改、另存、切换、删除可逆并在重新打开后生效', async () => {
  const adapter = memory()
  const repo = await openTemplates(adapter)
  const batch = repo.initial.templates.find(t => t.id === 'batch')!
  const finance = repo.initial.templates.find(t => t.id === 'finance')!
  const copy = structuredClone(batch)
  copy.id = 'custom'; copy.name = '打印签收'; copy.page.invoice.size = 13
  await repo.save({ schemaVersion: 1, active: copy.id, templates: [batch, finance, copy] })
  const edit = await openTemplates(adapter)
  expect(edit.initial.active).toBe('custom')
  expect(edit.initial.templates[2]?.page.invoice.size).toBe(13)
  expect(edit.initial.templates[0]).toEqual(preset('batch'))
  await edit.save({ schemaVersion: 1, active: 'finance', templates: [preset('batch'), preset('finance')] })
  expect((await openTemplates(adapter)).initial.templates).toHaveLength(2)
})

it('拒绝损坏目录、缺预设、未知默认项、重复标识，拒绝陈旧会话覆盖', async () => {
  for (const text of ['{', '[]', '{"schemaVersion":2}']) await expect(openTemplates(memory(text))).rejects.toThrow()
  const adapter = memory(), first = await openTemplates(adapter), second = await openTemplates(adapter)
  const invalid = { ...first.initial, active: 'missing' }
  await expect(first.save(invalid)).rejects.toThrow('索引')
  await expect(first.save({ ...first.initial, templates: [preset('finance')] })).rejects.toThrow('索引')
  await expect(first.save({ ...first.initial, templates: [...first.initial.templates,preset('batch')] })).rejects.toThrow('索引')
  await first.save({ ...first.initial, active: 'finance' })
  await expect(second.save(second.initial)).rejects.toThrow('冲突')
})
