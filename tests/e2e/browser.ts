import { expect, test as base } from '@playwright/test'

export { expect }
// Each context collects errors from startup and lazy workspaces, including new pages.
export const test = base.extend<{ runtimeErrors:void }>({
  runtimeErrors:[async({context},use)=>{
    const errors:string[]=[]
    const observe=(page: import('@playwright/test').Page)=>{
      page.on('pageerror',error=>errors.push(error.message))
      page.on('console',message=>{if(message.type()==='error') errors.push(message.text())})
    }
    context.pages().forEach(observe)
    context.on('page',observe)
    await use()
    expect(errors).toEqual([])
  },{auto:true}],
})
