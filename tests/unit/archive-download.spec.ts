import { expect, it } from 'vitest'
import { downloadArchive } from '../../src/lib/reimbursement-export/download-archive'

it('浏览器下载的报销包用 UTF-8 文件名、标准 CRC 和正确的中央目录引用原件', async () => {
  const archive=downloadArchive(), path='瑞航/原件/发票.pdf'
  await archive.write(['瑞航','原件'],'发票.pdf',new Blob(['123456789']))
  await expect(archive.write(['瑞航','原件'],'发票.pdf',new Blob())).rejects.toThrow('重复')
  await archive.write([],'签收.xlsx',new Blob())
  const bytes=await (await archive.finish()).arrayBuffer(), view=new DataView(bytes)
  const u16=(n:number)=>view.getUint16(n,true), u32=(n:number)=>view.getUint32(n,true)
  const read=(n:number,length:number)=>new TextDecoder().decode(new Uint8Array(bytes,n,length))
  expect(u32(0)).toBe(0x04034b50)
  expect(u16(6)).toBe(0x0800)
  expect(u32(14)).toBe(0xcbf43926)
  expect(read(30,u16(26))).toBe(path)
  expect(read(30+u16(26),u32(22))).toBe('123456789')
  const end=bytes.byteLength-22, central=u32(end+16), second=central+46+u16(central+28)
  expect(u32(end)).toBe(0x06054b50)
  expect(u16(end+10)).toBe(2)
  expect(u32(central+42)).toBe(0)
  const local=u32(second+42)
  expect(u32(local)).toBe(0x04034b50)
  expect(read(local+30,u16(local+26))).toBe('签收.xlsx')
  expect(u32(end+12)).toBe(end-central)
})
it('拒绝超过 ZIP32 文件名长度的归档',async()=>{
  const archive=downloadArchive()
  await archive.write([],'报'.repeat(22000),new Blob())
  await expect(archive.finish()).rejects.toThrow('过大')
})
