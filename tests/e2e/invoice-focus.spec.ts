import { expect, test } from './browser'

test('发票筛选可用键盘打开和取消，保持当前工作台', async ({page}) => {
  await page.goto('/')
  const workspace = page.getByRole('tab', {name:'发票工作台'})
  await workspace.click()
  const filters = page.getByRole('button',{name:'筛选与入账',exact:true})
  await filters.focus()
  await filters.press('Enter')
  const intake = page.getByRole('combobox',{name:'入账检查',exact:true})
  await expect(intake).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(intake).toBeHidden()
  await expect(filters).toBeFocused()
  await expect(workspace).toHaveAttribute('aria-selected','true')
  const shortcutsHandled = () => page.evaluate(() => !window.dispatchEvent(new KeyboardEvent('keydown',{
    altKey:true,key:'Enter',cancelable:true,
  })))
  expect(await shortcutsHandled()).toBe(true)
  await page.getByRole('tab',{name:'每日记账'}).click()
  expect(await shortcutsHandled()).toBe(false)
  await workspace.click()
  expect(await shortcutsHandled()).toBe(true)
})
