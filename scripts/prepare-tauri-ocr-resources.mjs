import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const targetRoot = path.resolve(process.argv[2] || path.join(root, 'src-tauri', 'resources'))

const modelSrc = path.join(root, 'ocr-models-v5')
const modelDst = path.join(targetRoot, 'ocr-models-v5')
const ortBase = path.join(root, 'node_modules', 'onnxruntime-node', 'bin', 'napi-v6')
const ortDst = path.join(targetRoot, 'ort')
const targetArch = process.env.ORT_TARGET_ARCH || process.arch

if (!existsSync(modelSrc)) {
  throw new Error('缺少 ocr-models-v5 目录，请先运行 node scripts/prepare-ocr-models.mjs')
}
mkdirSync(modelDst, { recursive: true })
for (const name of readdirSync(modelSrc)) {
  if (name.endsWith('.onnx') || name.endsWith('.txt')) {
    copyFileSync(path.join(modelSrc, name), path.join(modelDst, name))
  }
}

rmSync(ortDst, { recursive: true, force: true })
mkdirSync(ortDst, { recursive: true })

if (process.platform === 'win32') {
  const ortSrc = path.join(ortBase, 'win32', targetArch === 'arm64' ? 'arm64' : 'x64')
  if (existsSync(ortSrc)) {
    for (const dll of ['onnxruntime.dll', 'DirectML.dll', 'dxcompiler.dll']) {
      const src = path.join(ortSrc, dll)
      if (existsSync(src)) copyFileSync(src, path.join(ortDst, dll))
    }
  }
} else if (process.platform === 'darwin') {
  const ortSrc = path.join(ortBase, 'darwin', targetArch === 'x64' ? 'x64' : 'arm64')
  if (!existsSync(ortSrc)) {
    throw new Error(`未找到 macOS (${targetArch}) ONNX Runtime 目录：${ortSrc}`)
  }
  const dylibs = readdirSync(ortSrc).filter(name => name.startsWith('libonnxruntime') && name.endsWith('.dylib'))
  if (!dylibs.length) {
    throw new Error(`未在 ${ortSrc} 中找到 libonnxruntime*.dylib`)
  }
  for (const file of dylibs) {
    copyFileSync(path.join(ortSrc, file), path.join(ortDst, file))
  }
  if (!existsSync(path.join(ortDst, 'libonnxruntime.dylib'))) {
    const primary = dylibs.find(name => /^libonnxruntime\.\d+\.\d+\.\d+\.dylib$/.test(name)) || dylibs[0]
    copyFileSync(path.join(ortSrc, primary), path.join(ortDst, 'libonnxruntime.dylib'))
  }
} else if (process.platform === 'linux') {
  const ortSrc = path.join(ortBase, 'linux', targetArch === 'arm64' ? 'arm64' : 'x64')
  if (existsSync(ortSrc)) {
    for (const file of readdirSync(ortSrc)) {
      if (file.startsWith('libonnxruntime.so')) {
        copyFileSync(path.join(ortSrc, file), path.join(ortDst, file))
      }
    }
  }
}

console.log(`Staged Tauri OCR resources into ${targetRoot}`)
