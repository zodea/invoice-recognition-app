import type { TextContent } from 'pdfjs-dist/types/src/display/api'

export function groupPdfTextLines(items: TextContent['items'], yTolerance = 3) {
  const sorted = items.flatMap(item => 'str' in item ? [{ str: item.str, x: item.transform[4] ?? 0, y: item.transform[5] ?? 0 }] : [])
    .sort((a,b) => b.y-a.y || a.x-b.x)
  const lines: { y:number, parts: typeof sorted }[] = []
  for (const item of sorted) {
    const line = lines.find(candidate => Math.abs(candidate.y-item.y)<=yTolerance)
    if(line) line.parts.push(item)
    else lines.push({y:item.y,parts:[item]})
  }
  return lines.map(line=>({y:line.y,text:line.parts.sort((a,b)=>a.x-b.x).map(part=>part.str).join(' ').replace(/\s+/g,' ').trim()}))
}
