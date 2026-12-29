import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { pipeline } from 'node:stream/promises'
import { Readable } from 'node:stream'
import { execFileSync } from 'node:child_process'

const root = fileURLToPath(new URL('../', import.meta.url))
const targetDir = path.resolve(process.env.OCR_MODELS_DIR || path.join(root, 'ocr-models-v5'))
const tempDir = path.join(root, '.tmp', 'ocr-model-downloads')

const DOWNLOADS = [
  {
    name: 'ch_PP-OCRv5_mobile_det.onnx',
    url: 'https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/master/onnx/PP-OCRv5/det/ch_PP-OCRv5_det_mobile.onnx',
    dest: path.join(targetDir, 'ch_PP-OCRv5_mobile_det.onnx'),
  },
  {
    name: 'ch_PP-OCRv5_rec_server.onnx (temp FP32)',
    url: 'https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/master/onnx/PP-OCRv5/rec/ch_PP-OCRv5_rec_server.onnx',
    dest: path.join(tempDir, 'ch_PP-OCRv5_rec_server.onnx'),
    skipIfTargetExists: path.join(targetDir, 'ch_PP-OCRv5_rec_server_fp16.onnx'),
  },
  {
    name: 'ch_PP-LCNet_x0_25_textline_ori_cls_mobile.onnx',
    url: 'https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/master/onnx/PP-OCRv5/cls/ch_PP-LCNet_x0_25_textline_ori_cls_mobile.onnx',
    dest: path.join(targetDir, 'ch_PP-LCNet_x0_25_textline_ori_cls_mobile.onnx'),
  },
  {
    name: 'rapid_orientation.onnx',
    url: 'https://www.modelscope.cn/models/RapidAI/RapidDoc/resolve/master/orientation/rapid_orientation.onnx',
    dest: path.join(targetDir, 'rapid_orientation.onnx'),
  },
  {
    name: 'ppocrv5_dict.txt',
    url: 'https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/master/paddle/PP-OCRv5/rec/ch_PP-OCRv5_rec_server/ppocrv5_dict.txt',
    dest: path.join(targetDir, 'ppocrv5_dict.txt'),
  },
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

  for (const item of DOWNLOADS) {
    if (!force && item.skipIfTargetExists && existsSync(item.skipIfTargetExists)) {
      console.log(`Skipping ${item.name} (FP16 target already exists)`)
      continue
    }
    if (!force && existsSync(item.dest)) {
      console.log(`Skipping ${item.name} (already exists)`)
      continue
    }
    await downloadFile(item.url, item.dest, item.name)
  }

  const fp32Rec = path.join(tempDir, 'ch_PP-OCRv5_rec_server.onnx')
  const fp16Rec = path.join(targetDir, 'ch_PP-OCRv5_rec_server_fp16.onnx')
  if (force || !existsSync(fp16Rec)) {
    console.log('Converting ch_PP-OCRv5_rec_server.onnx to FP16 (keep_io_types=True)...')
    const pyScript = path.join(root, 'scripts', 'convert-onnx-fp16.py')
    const pyBin = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3')
    execFileSync(pyBin, [pyScript, fp32Rec, fp16Rec], { stdio: 'inherit' })
  }

  // Normalize dictionary line endings to LF and strip trailing empty lines
  const dictPath = path.join(targetDir, 'ppocrv5_dict.txt')
  const dictLines = readFileSync(dictPath, 'utf8').replace(/\r\n/g, '\n').split('\n')
  while (dictLines.length && dictLines[dictLines.length - 1] === '') dictLines.pop()
  writeFileSync(dictPath, dictLines.join('\n') + '\n', 'utf8')

  const files = [
    'ch_PP-OCRv5_mobile_det.onnx',
    'ch_PP-OCRv5_rec_server_fp16.onnx',
    'ch_PP-LCNet_x0_25_textline_ori_cls_mobile.onnx',
    'rapid_orientation.onnx',
    'ppocrv5_dict.txt',
  ]
  let totalBytes = 0
  console.log('\n=== Prepared PP-OCRv5 Golden-Hybrid Model Pack ===')
  for (const f of files) {
    const size = statSync(path.join(targetDir, f)).size
    totalBytes += size
    console.log(`  ${f.padEnd(48)} ${(size / (1024 * 1024)).toFixed(2)} MB`)
  }
  const totalMb = totalBytes / (1024 * 1024)
  console.log(`  TOTAL: ${totalMb.toFixed(2)} MB (dict tokens: ${dictLines.length})`)
  if (totalMb > 60) {
    console.warn(`WARNING: Total model pack (${totalMb.toFixed(2)} MB) exceeds 60 MB budget!`)
  }
  if (!process.argv.includes('--keep-fp32')) {
    rmSync(fp32Rec, { force: true })
  }
}

main().catch(err => {
  console.error(err)
  process.exit(1)
})
