import type ExcelJS from 'exceljs'
import { typedValue, total } from './plan.ts'
import type { Book } from './plan.ts'
import type { ReimbursementTemplate } from './template.ts'
import { supplementary } from './template.ts'

const argb=(css:string)=>'FF'+css.slice(1).toUpperCase()
export async function workbookBytes(t: ReimbursementTemplate, book: Book) {
  const {default: Excel} = await import('exceljs')
  const wb=new Excel.Workbook()
  wb.calcProperties.fullCalcOnLoad=true
  for (const s of book.sheets) {
    const p=s.page, ws=wb.addWorksheet(s.name,{views: p.freezeRows || p.freezeCols ? [{state:'frozen',ySplit:p.freezeRows,xSplit:p.freezeCols}] : [],
      pageSetup:{paperSize:9,fitToPage:true,fitToWidth:1,fitToHeight:0,orientation:'landscape',printTitlesRow:'1:2'}})
    ws.columns=s.columns.map(c=>({width:c.wch}))
    const font={name:p.font,size:p.size,color:{argb:'FF000000'}}
    if(s.merge>1)ws.mergeCells(1,1,1,s.merge)
    const title=ws.getCell(1,1)
    title.value=s.title;title.font={...font,name:p.titleFont,size:p.titleSize,bold:p.titleBold}
    title.alignment={horizontal:'center',vertical:'middle'};ws.getRow(1).height=p.titleHeight
    const fill=(color:string):ExcelJS.Fill=>({type:'pattern',pattern:'solid',fgColor:{argb:argb(color)}})
    const line={style:t.borderStyle,color:{argb:argb(t.colors.border)}}
    const border={left:line,right:line,top:line,bottom:line}
    const header=ws.getRow(2);header.height=p.headerHeight
    s.columns.forEach((c,i)=>{
      const cell=header.getCell(i+1);cell.value=c.label;cell.font={...font,bold:true};cell.border=border
      cell.alignment={horizontal:'center',vertical:'middle',wrapText:p.wrap}
      cell.fill=fill(supplementary.has(c.field)?t.colors.extra:t.colors.header)
    })
    s.rows.forEach((r,i)=>{
      const row=ws.getRow(i+3);row.height=r.height
      s.columns.forEach((c,j)=>{
        const cell=row.getCell(j+1)
        cell.value=typedValue(r.values[c.field],c);cell.numFmt=c.format;cell.border=border;cell.font=font
        cell.alignment={vertical:'middle',horizontal:c.align,wrapText:p.wrap}
        if (r.flagged.includes(c.field)) cell.fill=fill(t.colors.problem)
        if (c.field==='attachment' && r.links[0]) {
          cell.value={text:String(r.values.attachment || ''),hyperlink:r.links[0]}
          cell.font={...font,underline:t.underline,color:{argb:argb(t.colors.link)}}
        }
      })
    })
    const footer=ws.getRow(s.rows.length+3);footer.height=p.totalHeight
    s.columns.forEach((c,i)=>{
      const cell=footer.getCell(i+1);cell.font={...font,bold:!supplementary.has(c.field)}
      if (s.sumFields.includes(c.field)) {
        const col=ws.getColumn(i+1).letter
        cell.value={formula:`SUM(${col}3:${col}${s.rows.length+2})`,result:total(s,c)}
        cell.numFmt=c.format
      } else if(i===0) cell.value=s.sumFields.length?'合计':'不计入费用'
    })
    if (s.signature) for (const text of ['制表人：                            日期：','签收人：                            日期：']) {
      const row=ws.addRow([text]);if (s.columns.length>1)ws.mergeCells(row.number,1,row.number,s.columns.length)
      row.height=p.totalHeight;row.getCell(1).font=font
    }
  }
  return Uint8Array.from(new Uint8Array(await wb.xlsx.writeBuffer()))
}
