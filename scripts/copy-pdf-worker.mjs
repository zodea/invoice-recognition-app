import { copyFileSync, cpSync, mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const pdfjs = dirname(require.resolve('pdfjs-dist/package.json'))
const dest = fileURLToPath(new URL('../public/', import.meta.url))
mkdirSync(dest, { recursive: true })
copyFileSync(join(pdfjs, 'build/pdf.worker.min.mjs'), join(dest, 'pdf.worker.min.mjs'))
for (const dir of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
  cpSync(join(pdfjs, dir), join(dest, dir), { recursive: true })
}
console.log('[pdf.js] 本地 worker、中文映射、标准字体、WASM 与 ICC 文件就绪。')
