import {test,expect} from './browser'

test('首帧骨架、手动激活导航与已访问视图状态',async({page})=>{
  let release!:()=>void
  const gate=new Promise<void>(resolve=>{release=resolve})
  await page.route(/\/assets\/[^/]+\.js$/,async route=>{await gate;await route.continue()})
  await page.goto('/',{waitUntil:'commit'})
  try { await expect(page.getByRole('status',{name:''}).filter({hasText:'正在打开本地数据'})).toBeVisible() }
  finally {release()}
  const price=page.getByRole('tab',{name:'单价对比'})
  await price.click()
  await expect(page.getByRole('table',{name:'材料单价对比'})).toBeVisible()
  const region=page.getByRole('region',{name:'材料单价对比'})
  await region.evaluate(el=>el.setAttribute('data-kept-for-test','visible'))
  await page.getByRole('tab',{name:'每日记账'}).click()
  await price.focus()
  await expect(price).toHaveAttribute('aria-selected','false')
  await price.press('Enter')
  await expect(region).toHaveAttribute('data-kept-for-test','visible')
})
