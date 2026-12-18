import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const targetRoot = path.resolve(process.argv[2] || path.join(root, 'src-tauri', 'resources'))

const modelSrc = path.join(root, 'ocr-models-v5')
const modelDst = path.join(targetRoot, 'ocr-models-v5')
const ortSrc = path.join(root, 'node_modules', 'onnxruntime-node', 'bin', 'napi-v6', 'win32', 'x64')
const ortDst = path.join(targetRoot, 'ort')

if (!existsSync(modelSrc)) {
  throw new Error('缺少 ocr-models-v5 目录，请先运行 node scripts/prepare-ocr-models.mjs')
}
mkdirSync(modelDst, { recursive: true })
for (const name of readdirSync(modelSrc)) {
  if (name.endsWith('.onnx') || name.endsWith('.txt')) {
    copyFileSync(path.join(modelSrc, name), path.join(modelDst, name))
  }
}

if (process.platform === 'win32' && existsSync(ortSrc)) {
  mkdirSync(ortDst, { recursive: true })
  for (const dll of ['onnxruntime.dll', 'DirectML.dll', 'dxcompiler.dll']) {
    const src = path.join(ortSrc, dll)
    if (existsSync(src)) copyFileSync(src, path.join(ortDst, dll))
  }
}
console.log(`Staged Tauri OCR resources into ${targetRoot}`)
