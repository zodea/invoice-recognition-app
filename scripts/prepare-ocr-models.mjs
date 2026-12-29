import { createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { pipeline } from 'node:stream/promises'
import { Readable } from 'node:stream'
import { execFileSync } from 'node:child_process'

const root = fileURLToPath(new URL('../', import.meta.url))
const targetDir = path.resolve(process.env.OCR_MODELS_DIR || path.join(root, 'ocr-models-v5'))
const tempDir = path.join(root, '.tmp', 'ocr-model-downloads')

const FP16_MODELS = [
  {
    label: 'ch_PP-OCRv5_det_mobile.onnx (temp FP32)',
    url: 'https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/master/onnx/PP-OCRv5/det/ch_PP-OCRv5_det_mobile.onnx',
    localLegacyFp32: path.join(targetDir, 'ch_PP-OCRv5_mobile_det.onnx'),
    fp32: path.join(tempDir, 'ch_PP-OCRv5_det_mobile.onnx'),
    fp16: path.join(targetDir, 'ch_PP-OCRv5_mobile_det_fp16.onnx'),
  },
  {
    label: 'ch_PP-OCRv5_rec_mobile.onnx (temp FP32)',
    url: 'https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/master/onnx/PP-OCRv5/rec/ch_PP-OCRv5_rec_mobile.onnx',
    localLegacyFp32: path.join(targetDir, 'ch_PP-OCRv5_rec_mobile.onnx'),
    fp32: path.join(tempDir, 'ch_PP-OCRv5_rec_mobile.onnx'),
    fp16: path.join(targetDir, 'ch_PP-OCRv5_rec_mobile_fp16.onnx'),
  },
  {
    label: 'ch_PP-LCNet_x0_25_textline_ori_cls_mobile.onnx (temp FP32)',
    url: 'https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/master/onnx/PP-OCRv5/cls/ch_PP-LCNet_x0_25_textline_ori_cls_mobile.onnx',
    localLegacyFp32: path.join(targetDir, 'ch_PP-LCNet_x0_25_textline_ori_cls_mobile.onnx'),
    fp32: path.join(tempDir, 'ch_PP-LCNet_x0_25_textline_ori_cls_mobile.onnx'),
    fp16: path.join(targetDir, 'ch_PP-LCNet_x0_25_textline_ori_cls_mobile_fp16.onnx'),
  },
  {
    label: 'rapid_orientation.onnx (temp FP32)',
    url: 'https://www.modelscope.cn/models/RapidAI/RapidDoc/resolve/master/orientation/rapid_orientation.onnx',
    localLegacyFp32: path.join(targetDir, 'rapid_orientation.onnx'),
    fp32: path.join(tempDir, 'rapid_orientation.onnx'),
    fp16: path.join(targetDir, 'rapid_orientation_fp16.onnx'),
  },
]

const DICT_DOWNLOAD = {
  label: 'ppocrv5_dict.txt',
  url: 'https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/master/paddle/PP-OCRv5/rec/ch_PP-OCRv5_rec_server/ppocrv5_dict.txt',
  dest: path.join(targetDir, 'ppocrv5_dict.txt'),
}

// Legacy unquantized / oversized server models removed when slimming the model directory
const LEGACY_FILES = [
  'ch_PP-OCRv5_mobile_det.onnx',
  'ch_PP-OCRv5_rec_server_fp16.onnx',
  'ch_PP-OCRv5_rec_server.onnx',
  'ch_PP-OCRv5_rec_mobile.onnx',
  'ch_PP-LCNet_x0_25_textline_ori_cls_mobile.onnx',
  'rapid_orientation.onnx',
]

async function downloadFile(url, dest, label) {
  mkdirSync(path.dirname(dest), { recursive: true })
  console.log(`Downloading ${label}...`)
  const response = await fetch(url, { redirect: 'follow' })
  if (!response.ok || !response.body) {
    throw new Error(`Failed to download ${url}: HTTP ${response.status}`)
  }
  const tmp = dest + '.part'
  await pipeline(Readable.fromWeb(response.body), createWriteStream(tmp))
  renameSync(tmp, dest)
  const sizeMb = (statSync(dest).size / (1024 * 1024)).toFixed(2)
  console.log(`  -> saved ${path.basename(dest)} (${sizeMb} MB)`)
}

async function main() {
  mkdirSync(targetDir, { recursive: true })
  mkdirSync(tempDir, { recursive: true })
  const force = process.argv.includes('--force')
  const pyScript = path.join(root, 'scripts', 'convert-onnx-fp16.py')
  const pyBin = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3')

  for (const item of FP16_MODELS) {
    if (!force && existsSync(item.fp16)) {
      console.log(`Skipping ${path.basename(item.fp16)} (already exists)`)
      continue
    }
    let srcFp32 = item.fp32
    if (!force && existsSync(item.localLegacyFp32)) {
      srcFp32 = item.localLegacyFp32
    } else if (force || !existsSync(item.fp32)) {
      await downloadFile(item.url, item.fp32, item.label)
    }
    console.log(`Converting ${path.basename(srcFp32)} -> ${path.basename(item.fp16)} (FP16)...`)
    execFileSync(pyBin, [pyScript, srcFp32, item.fp16], { stdio: 'inherit' })
    if (!process.argv.includes('--keep-fp32') && existsSync(item.fp32)) {
      rmSync(item.fp32, { force: true })
    }
  }

  if (force || !existsSync(DICT_DOWNLOAD.dest)) {
    await downloadFile(DICT_DOWNLOAD.url, DICT_DOWNLOAD.dest, DICT_DOWNLOAD.label)
  }

  for (const oldName of LEGACY_FILES) {
    const oldPath = path.join(targetDir, oldName)
    if (existsSync(oldPath)) {
      rmSync(oldPath, { force: true })
      console.log(`Removed legacy oversized model: ${oldName}`)
    }
  }

  // Normalize dictionary line endings to LF and strip trailing empty lines
  const dictPath = DICT_DOWNLOAD.dest
  const dictLines = readFileSync(dictPath, 'utf8').replace(/\r\n/g, '\n').split('\n')
  while (dictLines.length && dictLines[dictLines.length - 1] === '') dictLines.pop()
  writeFileSync(dictPath, dictLines.join('\n') + '\n', 'utf8')

  const expectedFiles = [
    ...FP16_MODELS.map(m => path.basename(m.fp16)),
    'ppocrv5_dict.txt',
  ]
  for (const extra of readdirSync(targetDir)) {
    if (!expectedFiles.includes(extra)) {
      rmSync(path.join(targetDir, extra), { recursive: true, force: true })
    }
  }

  let totalBytes = 0
  console.log('\n=== Prepared PP-OCRv5 Slim FP16 Mobile Model Pack ===')
  for (const f of expectedFiles) {
    const size = statSync(path.join(targetDir, f)).size
    totalBytes += size
    console.log(`  ${f.padEnd(52)} ${(size / (1024 * 1024)).toFixed(2)} MB`)
  }
  const totalMb = totalBytes / (1024 * 1024)
  console.log(`  TOTAL: ${totalMb.toFixed(2)} MB (dict tokens: ${dictLines.length})`)
  if (totalMb > 18) {
    throw new Error(`Model pack (${totalMb.toFixed(2)} MB) exceeds 18 MB slim budget!`)
  }
}

main().catch(err => {
  console.error(err)
  process.exit(1)
})
