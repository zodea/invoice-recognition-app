// 浏览器没有目录选择器时，将 XLSX 和原件作为 UTF-8 文件名的标准 ZIP 下载。
// 附件大多已压缩。存储模式允许直接引用原 Blob，并分块计算 CRC。
const encoder = new TextEncoder()
const crcTable = Uint32Array.from({length:256}, (_,index)=>{
  let crc=index
  for(let bit=0;bit<8;bit++) crc=(crc>>>1)^((crc&1)?0xedb88320:0)
  return crc>>>0
})

async function checksum(blob:Blob) {
  const reader=blob.stream().getReader()
  let crc=0xffffffff
  try {
    for(;;) {
      const {value,done}=await reader.read()
      if(done) break
      for(const byte of value) crc=(crc>>>8)^(crcTable[(crc^byte)&255] ?? 0)
    }
  } finally { reader.releaseLock() }
  return (crc^0xffffffff)>>>0
}
function header(size:number) {
  const bytes=new Uint8Array(size), view=new DataView(bytes.buffer)
  return {bytes, u16:(offset:number,n:number)=>view.setUint16(offset,n,true), u32:(offset:number,n:number)=>view.setUint32(offset,n,true)}
}
export function downloadArchive() {
  const files=new Map<string,Blob>()
  return {
    async write(parts:string[],filename:string,data:Blob) {
      const path=[...parts,filename].join('/')
      if(files.has(path)) throw Error('报销压缩包内文件名重复：'+path)
      files.set(path,data)
      return path
    },
    async finish() {
      if(files.size>65535) throw Error('附件超过 ZIP 文件数限制，请分批导出或选择目录')
      const entries:BlobPart[]=[], directory:Uint8Array<ArrayBuffer>[]=[]
      let offset=0, centralSize=0
      for(const [path,file] of files) {
        const name=encoder.encode(path)
        if(file.size+offset+name.length+30>0xffffffff || name.length>65535) throw Error('报销包过大，请分批导出或使用桌面版')
        const crc=await checksum(file)
        const local=header(30)
        local.u32(0,0x04034b50);local.u16(4,20);local.u16(6,0x800);local.u16(12,33)
        local.u32(14,crc);local.u32(18,file.size);local.u32(22,file.size);local.u16(26,name.length)
        entries.push(local.bytes,name,file)
        const central=header(46)
        central.u32(0,0x02014b50);central.u16(4,20);central.u16(6,20);central.u16(8,0x800);central.u16(14,33)
        central.u32(16,crc);central.u32(20,file.size);central.u32(24,file.size);central.u16(28,name.length);central.u32(42,offset)
        directory.push(central.bytes,name);centralSize+=46+name.length;offset+=30+name.length+file.size
      }
      if(offset+centralSize>0xffffffff) throw Error('报销包超过 ZIP32 大小限制，请分批导出')
      const end=header(22)
      end.u32(0,0x06054b50);end.u16(8,files.size);end.u16(10,files.size);end.u32(12,centralSize);end.u32(16,offset)
      return new Blob([...entries,...directory,end.bytes],{type:'application/zip'})
    }
  }
}
