import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const targetRoot = path.resolve(process.argv[2] || path.join(root, 'src-tauri', 'resources'))

const modelSrc = path.join(root, 'ocr-models-v5')
const modelDst = path.join(targetRoot, 'ocr-models-v5')
const ortBase = path.join(root, 'node_modules', 'onnxruntime-node', 'bin', 'napi-v6')
const ortDst = path.join(targetRoot, 'ort')
const targetArch = process.env.ORT_TARGET_ARCH || process.arch

const SLIM_MODEL_FILES = [
  'ch_PP-OCRv5_mobile_det_fp16.onnx',
  'ch_PP-OCRv5_rec_mobile_fp16.onnx',
  'ch_PP-LCNet_x0_25_textline_ori_cls_mobile_fp16.onnx',
  'rapid_orientation_fp16.onnx',
  'ppocrv5_dict.txt',
]

if (!existsSync(modelSrc)) {
  throw new Error('缺少 ocr-models-v5 目录，请先运行 node scripts/prepare-ocr-models.mjs')
}
mkdirSync(modelDst, { recursive: true })
for (const existing of readdirSync(modelDst)) {
  if (!SLIM_MODEL_FILES.includes(existing)) {
    rmSync(path.join(modelDst, existing), { recursive: true, force: false, maxRetries: 5, retryDelay: 200 })
  }
}
for (const name of SLIM_MODEL_FILES) {
  const src = path.join(modelSrc, name)
  if (!existsSync(src)) {
    throw new Error(`缺少精简 OCR 模型文件 ${name}，请先运行 pnpm ocr:prepare`)
  }
  copyFileSync(src, path.join(modelDst, name))
}

mkdirSync(ortDst, { recursive: true })
const allowedOrtFiles = process.platform === 'win32'
  ? ['onnxruntime.dll']
  : process.platform === 'darwin'
    ? ['libonnxruntime.dylib']
    : ['libonnxruntime.so.1']
for (const existing of readdirSync(ortDst)) {
  if (!allowedOrtFiles.includes(existing)) {
    rmSync(path.join(ortDst, existing), { recursive: true, force: false, maxRetries: 5, retryDelay: 200 })
  }
}

if (process.env.ORT_SKIP_STAGE === '1') {
  console.log('ORT_SKIP_STAGE=1: 跳过 node_modules 内置 ORT 复制（由打包流水线注入官方 Frameworks 动态库）')
} else if (process.platform === 'win32') {
  const ortSrc = path.join(ortBase, 'win32', targetArch === 'arm64' ? 'arm64' : 'x64')
  const dllSrc = path.join(ortSrc, 'onnxruntime.dll')
  if (!existsSync(dllSrc)) {
    throw new Error(`未找到 Windows (${targetArch}) onnxruntime.dll：${dllSrc}`)
  }
  // 仅打包 onnxruntime.dll，复用 Windows 10/11 系统内置的 System32\DirectML.dll，避免重复携带 35MB 冗余 DLL
  copyFileSync(dllSrc, path.join(ortDst, 'onnxruntime.dll'))
} else if (process.platform === 'darwin') {
  const ortSrc = path.join(ortBase, 'darwin', targetArch === 'x64' ? 'x64' : 'arm64')
  if (!existsSync(ortSrc)) {
    throw new Error(`未找到 macOS (${targetArch}) ONNX Runtime 目录：${ortSrc}`)
  }
  const dylibs = readdirSync(ortSrc).filter(name => name.startsWith('libonnxruntime') && name.endsWith('.dylib'))
  if (!dylibs.length) {
    throw new Error(`未在 ${ortSrc} 中找到 libonnxruntime*.dylib`)
  }
  // 仅复制单份动态库（避免符号链接解引用产生 3 份重复副本），不执行 strip -x 以免破坏 arm64 Mach-O __LINKEDIT 段
  const primary = dylibs.find(name => /^libonnxruntime\.\d+\.\d+\.\d+\.dylib$/.test(name)) || dylibs[0]
  const dstDylib = path.join(ortDst, 'libonnxruntime.dylib')
  copyFileSync(path.join(ortSrc, primary), dstDylib)
  spawnSync('xattr', ['-cr', dstDylib], { stdio: 'ignore' })
  spawnSync('codesign', ['--force', '--sign', '-', '--timestamp=none', dstDylib], { stdio: 'ignore' })
} else if (process.platform === 'linux') {
  const ortSrc = path.join(ortBase, 'linux', targetArch === 'arm64' ? 'arm64' : 'x64')
  if (existsSync(ortSrc)) {
    const soFile = readdirSync(ortSrc).find(name => name.startsWith('libonnxruntime.so'))
    if (soFile) {
      copyFileSync(path.join(ortSrc, soFile), path.join(ortDst, 'libonnxruntime.so.1'))
    }
  }
}

console.log(`Staged slim Tauri OCR resources into ${targetRoot}`)
