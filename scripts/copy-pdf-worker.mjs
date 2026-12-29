import { copyFileSync, cpSync, mkdirSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const pdfjs = dirname(require.resolve('pdfjs-dist/package.json'))
const dest = fileURLToPath(new URL('../public/', import.meta.url))
mkdirSync(dest, { recursive: true })
copyFileSync(join(pdfjs, 'build/pdf.worker.min.mjs'), join(dest, 'pdf.worker.min.mjs'))
for (const dir of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
  const target = join(dest, dir)
  rmSync(target, { recursive: true, force: true })
  cpSync(join(pdfjs, dir), target, { recursive: true })
}
// 剔除未启用的 PDF 脚本引擎与现代 WebView 不需要的非 WASM 纯 JS 回退包
for (const redundant of ['quickjs-eval.wasm', 'openjpeg_nowasm_fallback.js', 'jbig2_nowasm_fallback.js']) {
  rmSync(join(dest, 'wasm', redundant), { force: true })
}
console.log('[pdf.js] 本地 worker、中文映射、标准字体、精简 WASM 与 ICC 文件就绪。')
