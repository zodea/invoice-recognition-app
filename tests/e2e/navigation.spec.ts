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

  await page.getByRole('tab',{name:'历史进项台账'}).click()
  const panel=page.getByRole('tabpanel',{name:'历史进项台账'})
  await panel.getByRole('heading',{name:'历史进项台账',exact:true}).click()
  const outlineWidth=await panel.evaluate(el=>getComputedStyle(el).outlineWidth)
  expect(['0px','0']).toContain(outlineWidth)
  await expect(page.getByRole('button',{name:'清空历史台账'})).toBeHidden()
  await page.getByRole('button',{name:'导出与管理'}).click()
  await expect(page.getByRole('button',{name:'清空历史台账'})).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button',{name:'清空历史台账'})).toBeHidden()
})
