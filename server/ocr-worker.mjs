import { parentPort } from 'node:worker_threads'

let ocr
const clamp = n => Math.max(0, Math.min(1, n))

function normalize(raw) {
  if (Array.isArray(raw.lines) && Array.isArray(raw.regions)) {
    return {
      lines: raw.lines,
      regions: raw.regions,
      frames: raw.frames ?? [],
      tables: raw.tables ?? [],
      rotation: raw.rotation ?? 0,
      provider: raw.provider ?? 'cpu',
      engine: raw.engine ?? 'local-onnx-ppocrv5',
    }
  }
  const { texts, resizedImageWidth: w, resizedImageHeight: h } = raw
  const lines = [], regions = []
  for (const { text: rawText, box, mean } of texts) {
    const text = String(rawText || '').trim()
    if (!text) continue
    lines.push(text)
    if (!(w > 0 && h > 0) || !Array.isArray(box) || box.length !== 4 ||
        !box.every(p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite))) continue
    const xs = box.map(p => p[0] / w), ys = box.map(p => p[1] / h)
    const x = clamp(Math.min(...xs)), y = clamp(Math.min(...ys))
    const width = clamp(Math.max(...xs)) - x, height = clamp(Math.max(...ys)) - y
    const score = clamp(mean ?? 1)
    if (width > 0 && height > 0) regions.push({ text, x, y, width, height, score, lowConfidence: score < 0.85 })
  }
  return { lines, regions, frames: [], tables: [], rotation: 0, provider: 'cpu', engine: raw.engine ?? 'local-onnx' }
}

parentPort.on('message', async ({ id, bytes, type, options }) => {
  if (type === 'dispose') {
    try { await ocr?.dispose() } finally { parentPort.close() }
    return
  }
  try {
    if (!ocr) {
      try {
        const { createPaddleOnnxOcr } = await import('./paddle-onnx.mjs')
        ocr = await createPaddleOnnxOcr()
      } catch (error) {
        throw Object.assign(error, { status: 503 })
      }
    }
    const result = normalize(await ocr.detect(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), options))
    parentPort.postMessage({ id, ok: true, result })
  } catch (error) {
    const decodeError = /corrupt|unsupported image format|unexpected end|premature end|bad (?:png|jpeg)|invalid (?:image|png|jpeg|webp)|pngload|jpegload|webpload/i.test(error.message)
    parentPort.postMessage({ id, ok: false, error: error.message, status: error.status ?? (decodeError ? 400 : 500) })
  }
})
