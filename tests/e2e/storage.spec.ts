import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

async function seedProfile(page: Page) {
  await page.route('**/legacy-storage-fixture', route => route.fulfill({ contentType: 'text/html', body: '<title>测试用旧账套</title>' }))
  await page.goto('/legacy-storage-fixture')
  await page.evaluate(async () => {
    localStorage.setItem('appSettings.v1', JSON.stringify({ vlApiUrl: 'https://example.invalid/initial', hoverZoom: true }))
    await new Promise<void>((resolve, reject) => {
      const open = indexedDB.open('invoice-ledger-files', 1)
      open.onupgradeneeded = () => open.result.createObjectStore('attachments', { keyPath: 'key' })
      open.onerror = () => reject(open.error)
      open.onsuccess = () => {
        const db = open.result, tx = db.transaction('attachments', 'readwrite')
        const file = new File(['original'], '合成原件.pdf', { type: 'application/pdf', lastModified: 100 })
        tx.objectStore('attachments').put({ key: 'test-ticket', blob: file, supplements: [{ hash: 'abc', blob: new File(['details'], '附件.txt') }] })
        tx.oncomplete = () => { db.close(); resolve() }
        tx.onabort = () => { db.close(); reject(tx.error) }
      }
    })
  })
}

async function settings(page: Page) {
  await page.goto('/')
  await page.getByRole('tab', { name: '设置', exact: true }).click()
  const section = page.getByRole('region', { name: '系统设置' })
  await section.getByRole('tab', { name: '云识别配置', exact: true }).click()
  return section
}

test('旧 Web 账套与附件一同备份，后续保存隔离旧存储并阻止并发覆盖', async ({ page, context }) => {
  await seedProfile(page)
  const dialog = await settings(page)
  await expect(dialog.getByLabel(/API 地址/)).toHaveValue('https://example.invalid/initial')
  const other = await context.newPage()
  const stale = await settings(other)
  await dialog.getByLabel(/API 地址/).fill('https://example.invalid/first')
  await dialog.getByRole('button', { name: '保存', exact: true }).click()
  await expect(page.getByText('设置已保存到本地。', { exact: true })).toBeVisible()
  await stale.getByLabel(/API 地址/).fill('https://example.invalid/stale')
  await stale.getByRole('button', { name: '保存', exact: true }).click()
  await expect(other.getByText(/另一窗口已保存/).first()).toBeVisible()
  const backup = await page.evaluate(async () => {
    const saved = await new Promise<{ values: Record<string,string>, attachments: { key:string, blob:File, supplements:{ blob:File }[] }[] }>((resolve, reject) => {
      const open = indexedDB.open('songhuodan-local-data', 1)
      open.onerror = () => reject(open.error)
      open.onsuccess = () => {
        const db = open.result
        const tx = db.transaction('state')
        const req = tx.objectStore('state').get('initialBackup')
        tx.oncomplete = () => { db.close(); resolve(req.result) }
        tx.onabort = () => { db.close(); reject(tx.error) }
      }
    })
    const original = saved.attachments[0]
    return { original: await original?.blob.text(), supplement: await original?.supplements[0]?.blob.text(),
      settings: saved.values['appSettings.v1'], legacy: localStorage.getItem('appSettings.v1') }
  })
  expect(backup).toMatchObject({ original: 'original', supplement: 'details' })
  expect(backup.settings).toBe(backup.legacy)
  expect(backup.settings).toContain('example.invalid/initial')
  const reopened = await settings(page)
  await expect(reopened.getByLabel(/API 地址/)).toHaveValue('https://example.invalid/first')
  await other.close()
})
