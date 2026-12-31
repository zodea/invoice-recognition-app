import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import cvImport from '@techstark/opencv-js'
import clipper from 'js-clipper'
import { InferenceSession, Tensor } from 'onnxruntime-node'
import sharp from 'sharp'
import bundledModels from '@gutenye/ocr-models/node'

// OpenCV 4.9 exposes a self-resolving Emscripten thenable, while 5.x may resolve
// to a new module instance. Resolve readiness without leaking the thenable into Promise.
let cv = cvImport
export function createCvReady(source, onResolved) {
  if (typeof source?.then !== 'function') {
    if (source?.Mat) onResolved(source)
    return Promise.resolve()
  }
  return new Promise((resolve, reject) => {
    source.then((mod) => {
      if (mod?.Mat) onResolved(mod)
      resolve()
    }, reject)
  })
}
export const cvReady = createCvReady(cvImport, (mod) => { cv = mod })
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1])
const clamp = (v, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v))
const projectRoot = fileURLToPath(new URL('../', import.meta.url))

const IMAGENET_MEAN = [0.485, 0.456, 0.406]
const IMAGENET_STD = [0.229, 0.224, 0.225]
const REC_BUCKETS = [128, 192, 256, 320, 480, 640, 800, 960, 1280, 1920]
const REC_BATCH_SIZE = 16
const LOW_CONFIDENCE_THRESHOLD = 0.85
export const DEFAULT_DET_THRESH = 0.30
export const DEFAULT_BOX_THRESH = 0.60
export const DEFAULT_UNCLIP_RATIO = 1.6
export const RELAXED_BOX_THRESH = 0.45
export const RELAXED_UNCLIP_RATIO = 1.8
const SPARSE_DET_BOX_THRESHOLD = 3

const REC_SERVER_FIRST = [
  'ch_PP-OCRv5_rec_server_fp16.onnx',
  'ch_PP-OCRv5_rec_server.onnx',
  'ch_PP-OCRv5_rec_mobile_fp16.onnx',
  'ch_PP-OCRv5_rec_mobile.onnx',
]
const REC_MOBILE_FIRST = [
  'ch_PP-OCRv5_rec_mobile_fp16.onnx',
  'ch_PP-OCRv5_rec_mobile.onnx',
  'ch_PP-OCRv5_rec_server_fp16.onnx',
  'ch_PP-OCRv5_rec_server.onnx',
]

export function getRecModelCandidates(mode = process.env.OCR_REC_MODEL) {
  const trimmed = String(mode ?? '').trim()
  const lower = trimmed.toLowerCase()
  if (!trimmed || lower === 'auto' || lower === 'server') return [...REC_SERVER_FIRST]
  if (lower === 'mobile') return [...REC_MOBILE_FIRST]
  const list = []
  if (!trimmed.includes('/') && !trimmed.includes('\\') && !trimmed.includes('..')) {
    list.push(trimmed)
  }
  for (const name of REC_SERVER_FIRST) {
    if (!list.includes(name)) list.push(name)
  }
  return list
}

export function resolveDetParams(options = {}) {
  const enhance = options?.enhance || 'none'
  const isEnhanced = enhance === 'red_stamp_suppress' || enhance === 'contrast_upscale'
  const rawBox = options?.boxThresh
  const hasExplicitBox = typeof rawBox === 'number' && Number.isFinite(rawBox) && rawBox > 0 && rawBox < 1
  const rawUnclip = options?.unclipRatio
  const hasExplicitUnclip = typeof rawUnclip === 'number' && Number.isFinite(rawUnclip) && rawUnclip >= 1 && rawUnclip <= 4
  const boxThresh = hasExplicitBox
    ? clamp(rawBox, 0.1, 0.95)
    : (isEnhanced ? RELAXED_BOX_THRESH : DEFAULT_BOX_THRESH)
  const unclipRatio = hasExplicitUnclip
    ? clamp(rawUnclip, 1.0, 3.0)
    : (isEnhanced ? RELAXED_UNCLIP_RATIO : DEFAULT_UNCLIP_RATIO)
  const allowAutoRelax = !hasExplicitBox && boxThresh > RELAXED_BOX_THRESH
  return { boxThresh, unclipRatio, allowAutoRelax }
}

export function resolveV5ModelDir({ candidates: customCandidates, recModel } = {}) {
  const candidates = (customCandidates ?? [
    process.env.OCR_MODELS_DIR,
    path.join(projectRoot, 'ocr-models-v5'),
    path.resolve(projectRoot, '..', '数据', 'ocr-models-v5'),
  ]).filter(Boolean)
  const recCandidates = getRecModelCandidates(recModel)
  const pick = (dir, names) => names.map(name => path.join(dir, name)).find(p => existsSync(p)) || null
  for (const dir of candidates) {
    const det = pick(dir, ['ch_PP-OCRv5_mobile_det_fp16.onnx', 'ch_PP-OCRv5_mobile_det.onnx'])
    const rec = pick(dir, recCandidates)
    const dict = path.join(dir, 'ppocrv5_dict.txt')
    if (det && rec && existsSync(dict)) {
      const cls = pick(dir, [
        'ch_PP-LCNet_x0_25_textline_ori_cls_mobile_fp16.onnx',
        'ch_PP-LCNet_x0_25_textline_ori_cls_mobile.onnx',
      ])
      const docOri = pick(dir, ['rapid_orientation_fp16.onnx', 'rapid_orientation.onnx'])
      return {
        version: 'v5',
        dir,
        detectionPath: det,
        recognitionPath: rec,
        dictionaryPath: dict,
        clsPath: cls,
        docOriPath: docOri,
      }
    }
  }
  return null
}

function recWidthBucket(w) {
  for (const b of REC_BUCKETS) if (w <= b) return b
  return Math.ceil(w / 64) * 64
}

// Synchronous ownership scope. Register each native handle as soon as it is
// returned, including handles returned by MatVector.get and transformation APIs.
function withMats(operation) {
  const owned = []
  function own(mat) {
    owned.push(mat)
    return mat
  }
  try { return operation(own) }
  finally { for (let i = owned.length - 1; i >= 0; i--) owned[i].delete() }
}

function detImageTensor({ data, info: { width, height } }) {
  const pixels = width * height
  const bgr = new Float32Array(3 * pixels)
  for (let i = 0, p = 0; i < pixels; i++, p += 4) {
    bgr[i] = (data[p + 2] / 255 - IMAGENET_MEAN[0]) / IMAGENET_STD[0]
    bgr[pixels + i] = (data[p + 1] / 255 - IMAGENET_MEAN[1]) / IMAGENET_STD[1]
    bgr[2 * pixels + i] = (data[p] / 255 - IMAGENET_MEAN[2]) / IMAGENET_STD[2]
  }
  return new Tensor('float32', bgr, [1, 3, height, width])
}

function docOriTensor({ data, info: { width, height } }) {
  return detImageTensor({ data, info: { width, height } })
}

function clsBatchTensor(strips, targetH, targetW) {
  const n = strips.length
  const plane = targetH * targetW
  const out = new Float32Array(n * 3 * plane)
  for (let b = 0; b < n; b++) {
    const { data, info: { width, height } } = strips[b]
    const base = b * 3 * plane
    const rw = Math.min(width, targetW)
    const rh = Math.min(height, targetH)
    for (let y = 0; y < rh; y++) {
      for (let x = 0; x < rw; x++) {
        const p = (y * width + x) * 4
        const idx = y * targetW + x
        out[base + idx] = (data[p + 2] / 255 - 0.5) / 0.5
        out[base + plane + idx] = (data[p + 1] / 255 - 0.5) / 0.5
        out[base + 2 * plane + idx] = (data[p] / 255 - 0.5) / 0.5
      }
    }
  }
  return new Tensor('float32', out, [n, 3, targetH, targetW])
}

function recBatchTensor(strips, bucketW) {
  const n = strips.length
  const h = 48
  const plane = h * bucketW
  const out = new Float32Array(n * 3 * plane)
  for (let b = 0; b < n; b++) {
    const { data, info: { width, height } } = strips[b]
    const base = b * 3 * plane
    const rw = Math.min(width, bucketW)
    const rh = Math.min(height, h)
    for (let y = 0; y < rh; y++) {
      for (let x = 0; x < rw; x++) {
        const p = (y * width + x) * 4
        const idx = y * bucketW + x
        out[base + idx] = (data[p + 2] / 255 - 0.5) / 0.5
        out[base + plane + idx] = (data[p + 1] / 255 - 0.5) / 0.5
        out[base + 2 * plane + idx] = (data[p] / 255 - 0.5) / 0.5
      }
    }
  }
  return new Tensor('float32', out, [n, 3, h, bucketW])
}

async function runTensor(session, tensor, readOutput) {
  try {
    const outputs = await session.run({ [session.inputNames[0]]: tensor })
    try {
      return readOutput(outputs[session.outputNames[0]])
    } finally {
      for (const t of Object.values(outputs)) t.dispose()
    }
  } finally {
    tensor.dispose()
  }
}

function corners(rect) {
  const theta = rect.angle * Math.PI / 180
  const c = Math.cos(theta), s = Math.sin(theta)
  const dx = rect.size.width / 2, dy = rect.size.height / 2
  const pts = [[-dx, -dy], [dx, -dy], [dx, dy], [-dx, dy]].map(([x, y]) =>
    [rect.center.x + x * c - y * s, rect.center.y + x * s + y * c]).sort((a, b) => a[0] - b[0])
  const [left, right] = [pts.slice(0, 2), pts.slice(2)]
  if (left[1][1] <= left[0][1]) left.reverse()
  if (right[1][1] <= right[0][1]) right.reverse()
  return [left[0], right[0], right[1], left[1]]
}

function expand(box, unclipRatio = 1.6) {
  let perimeter = 0, twiceArea = 0
  for (let i = 0; i < box.length; i++) {
    const a = box[(i + box.length - 1) % box.length], b = box[i]
    perimeter += distance(a, b)
    twiceArea += a[0] * b[1] - b[0] * a[1]
  }
  if (perimeter <= 0) return null
  const offset = new clipper.ClipperOffset()
  offset.AddPath(box.map(([X, Y]) => ({ X, Y })), clipper.JoinType.jtRound, clipper.EndType.etClosedPolygon)
  const polygons = []
  offset.Execute(polygons, unclipRatio * Math.abs(twiceArea) / (2 * perimeter))
  return polygons[0]
}

export function boxScoreFast(probabilities, mapW, mapH, pts) {
  if (!Array.isArray(pts) || pts.length < 3 || mapW <= 0 || mapH <= 0) return 0
  let minX = mapW, maxX = 0, minY = mapH, maxY = 0
  for (const [x, y] of pts) {
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  }
  const x0 = Math.max(0, Math.floor(minX))
  const x1 = Math.min(mapW - 1, Math.ceil(maxX))
  const y0 = Math.max(0, Math.floor(minY))
  const y1 = Math.min(mapH - 1, Math.ceil(maxY))
  if (x1 < x0 || y1 < y0) return 0
  const rw = x1 - x0 + 1
  const rh = y1 - y0 + 1
  return withMats(own => {
    const mask = own(cv.Mat.zeros(rh, rw, cv.CV_8UC1))
    const polyData = pts.flatMap(([x, y]) => [Math.round(x - x0), Math.round(y - y0)])
    const poly = own(cv.matFromArray(pts.length, 1, cv.CV_32SC2, polyData))
    const polys = own(new cv.MatVector())
    polys.push_back(poly)
    cv.fillPoly(mask, polys, new cv.Scalar(1))
    const maskData = mask.data
    let sum = 0, count = 0
    for (let ly = 0; ly < rh; ly++) {
      const mRow = ly * rw
      const pRow = (y0 + ly) * mapW + x0
      for (let lx = 0; lx < rw; lx++) {
        if (maskData[mRow + lx]) {
          sum += probabilities[pRow + lx]
          count++
        }
      }
    }
    return count ? sum / count : 0
  })
}

function contourBox(
  contours,
  index,
  probabilities,
  mapWidth,
  mapHeight,
  srcWidth,
  srcHeight,
  scaleX,
  scaleY,
  boxThresh = DEFAULT_BOX_THRESH,
  unclipRatio = DEFAULT_UNCLIP_RATIO,
) {
  return withMats(own => {
    const contour = own(contours.get(index))
    const rect = cv.minAreaRect(contour)
    if (Math.min(rect.size.width, rect.size.height) < 3) return
    const pts = corners(rect)
    if (boxScoreFast(probabilities, mapWidth, mapHeight, pts) < boxThresh) return
    const polygon = expand(pts, unclipRatio)
    if (!polygon || polygon.length < 3) return
    const expanded = own(cv.matFromArray(polygon.length, 1, cv.CV_32SC2, polygon.flatMap(({ X, Y }) => [X, Y])))
    const outer = cv.minAreaRect(expanded)
    if (Math.min(outer.size.width, outer.size.height) < 5) return
    const box = corners(outer).map(([x, y]) => [
      Math.max(0, Math.min(srcWidth, Math.round(x * scaleX))),
      Math.max(0, Math.min(srcHeight, Math.round(y * scaleY))),
    ])
    const sw = Math.max(distance(box[0], box[1]), distance(box[2], box[3]))
    const sh = Math.max(distance(box[0], box[3]), distance(box[1], box[2]))
    if (sw >= 4 && sh >= 4) return box
  })
}

export function detectionBoxes(
  output,
  srcWidth,
  srcHeight,
  scaleX,
  scaleY,
  { thresh = DEFAULT_DET_THRESH, boxThresh = DEFAULT_BOX_THRESH, unclipRatio = DEFAULT_UNCLIP_RATIO } = {},
) {
  return withMats(own => {
    const [, , h, w] = output.dims
    const mask = own(new cv.Mat(h, w, cv.CV_8UC1))
    const dst = mask.data, probabilities = output.data
    for (let i = 0; i < dst.length; i++) dst[i] = probabilities[i] > thresh ? 255 : 0
    const contours = own(new cv.MatVector()), hierarchy = own(new cv.Mat())
    cv.findContours(mask, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE)
    const boxes = []
    for (let i = 0; i < contours.size(); i++) {
      const box = contourBox(contours, i, probabilities, w, h, srcWidth, srcHeight, scaleX, scaleY, boxThresh, unclipRatio)
      if (box) boxes.push(box)
    }
    return boxes
  })
}

function quadAabb(q) {
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity
  for (const [x, y] of q) {
    if (x < x1) x1 = x
    if (y < y1) y1 = y
    if (x > x2) x2 = x
    if (y > y2) y2 = y
  }
  return [x1, y1, x2, y2]
}

function nmsBoxes(boxes, iouThresh = 0.45) {
  if (boxes.length <= 1) return boxes
  const items = boxes.map(box => {
    const aabb = quadAabb(box)
    return { box, aabb, area: Math.max(0, aabb[2] - aabb[0]) * Math.max(0, aabb[3] - aabb[1]) }
  }).sort((a, b) => b.area - a.area)
  const kept = []
  for (const item of items) {
    const dup = kept.some(k => {
      const iw = Math.max(0, Math.min(k.aabb[2], item.aabb[2]) - Math.max(k.aabb[0], item.aabb[0]))
      const ih = Math.max(0, Math.min(k.aabb[3], item.aabb[3]) - Math.max(k.aabb[1], item.aabb[1]))
      const inter = iw * ih
      if (inter <= 0) return false
      const union = Math.max(1e-5, k.area + item.area - inter)
      const contain = inter / Math.max(1e-5, Math.min(k.area, item.area))
      return Math.max(inter / union, contain > 0.85 ? contain : 0) >= iouThresh
    })
    if (!dup) kept.push(item)
  }
  return kept.map(k => k.box)
}

function computeTiles(w, h, tileSize = 1600, overlap = 160) {
  const aspect = Math.max(w, h) / Math.max(1, Math.min(w, h))
  if (Math.max(w, h) <= 2048 && aspect <= 2.2) return [[0, 0, w, h]]
  const step = Math.max(256, tileSize - overlap)
  const axis = len => {
    const segs = []
    for (let pos = 0; ;) {
      const size = Math.min(tileSize, len - pos)
      segs.push([pos, size])
      if (pos + size >= len) break
      const next = Math.min(pos + step, Math.max(0, len - tileSize))
      if (next === pos) break
      pos = next
    }
    return segs
  }
  const xs = axis(w), ys = axis(h)
  const tiles = []
  for (const [ty, th] of ys) for (const [tx, tw] of xs) tiles.push([tx, ty, tw, th])
  return tiles
}

function cropLine(source, box) {
  return withMats(own => {
    const w = Math.max(2, Math.floor(Math.max(distance(box[0], box[1]), distance(box[2], box[3]))))
    const h = Math.max(2, Math.floor(Math.max(distance(box[0], box[3]), distance(box[1], box[2]))))
    const from = own(cv.matFromArray(4, 1, cv.CV_32FC2, box.flat()))
    const to = own(cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, w, 0, w, h, 0, h]))
    const transform = own(cv.getPerspectiveTransform(from, to))
    let crop = own(new cv.Mat())
    cv.warpPerspective(source, crop, transform, new cv.Size(w, h), cv.INTER_CUBIC, cv.BORDER_REPLICATE)
    if (h / w >= 1.5) {
      const rotated = own(new cv.Mat())
      cv.rotate(crop, rotated, cv.ROTATE_90_COUNTERCLOCKWISE)
      crop = rotated
    }
    return { data: Buffer.from(crop.data), raw: { width: crop.cols, height: crop.rows, channels: 4 } }
  })
}

function decodeCtcBatch({ data, dims }, dictionary) {
  const [batch, steps, classes] = dims
  const out = []
  const stride = steps * classes
  for (let b = 0; b < batch; b++) {
    const base = b * stride
    let previous = 0, total = 0, count = 0, text = ''
    for (let t = 0; t < steps; t++) {
      const start = base + t * classes
      let best = 0
      for (let k = 1; k < classes; k++) if (data[start + k] > data[start + best]) best = k
      if (best !== 0 && best !== previous) {
        const idx = best - 1
        if (idx < dictionary.length) text += dictionary[idx]
        else if (idx === dictionary.length) text += ' '
        total += clamp(data[start + best])
        count++
      }
      previous = best
    }
    out.push({ text, mean: count ? total / count : 0 })
  }
  return out
}

function applyEnhanceRgba(rgba, enhance) {
  if (!enhance || enhance === 'none') return rgba
  const { data, info } = rgba
  const out = Buffer.from(data)
  if (enhance === 'red_stamp_suppress') {
    for (let p = 0; p < out.length; p += 4) {
      const r = out[p], g = out[p + 1], b = out[p + 2]
      if (r >= 120 && r - Math.max(g, b) >= 35) {
        const l = Math.min(255, Math.round(r * 0.85 + 255 * 0.15))
        out[p] = l
        out[p + 1] = l
        out[p + 2] = l
      }
    }
  } else if (enhance === 'contrast_upscale') {
    const hist = new Uint32Array(256)
    const pixels = info.width * info.height
    for (let p = 0; p < out.length; p += 4) {
      const lum = (77 * out[p] + 150 * out[p + 1] + 29 * out[p + 2]) >> 8
      hist[lum]++
    }
    let acc = 0, lo = 0, hi = 255
    for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc >= pixels * 0.02) { lo = i; break } }
    acc = 0
    for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc >= pixels * 0.98) { hi = i; break } }
    const span = Math.max(16, hi - lo)
    for (let p = 0; p < out.length; p += 4) {
      for (let c = 0; c < 3; c++) out[p + c] = Math.max(0, Math.min(255, Math.round((out[p + c] - lo) * 255 / span)))
    }
  }
  return { data: out, info }
}

function mapBoxFromRotated(x, y, width, height, deg) {
  const a = ((deg % 360) + 360) % 360
  if (a === 90) return { x: clamp(y), y: clamp(1 - x - width), width: clamp(height), height: clamp(width) }
  if (a === 180) return { x: clamp(1 - x - width), y: clamp(1 - y - height), width: clamp(width), height: clamp(height) }
  if (a === 270) return { x: clamp(1 - y - height), y: clamp(x), width: clamp(height), height: clamp(width) }
  return { x: clamp(x), y: clamp(y), width: clamp(width), height: clamp(height) }
}

function detectFramesAndTablesRgba(rgba) {
  const { data, info: { width: origW, height: origH } } = rgba
  if (origW < 64 || origH < 64) return { frames: [], grids: [] }
  return withMats(own => {
    const src = own(new cv.Mat(origH, origW, cv.CV_8UC4))
    src.data.set(data)
    const scale = Math.max(origW, origH) > 960 ? 960 / Math.max(origW, origH) : 1
    const w = Math.max(32, Math.round(origW * scale))
    const h = Math.max(32, Math.round(origH * scale))
    let work = src
    if (scale < 1) {
      work = own(new cv.Mat())
      cv.resize(src, work, new cv.Size(w, h), 0, 0, cv.INTER_AREA)
    }
    const gray = own(new cv.Mat())
    cv.cvtColor(work, gray, cv.COLOR_RGBA2GRAY)
    let sum = 0
    for (let i = 0; i < gray.data.length; i++) sum += gray.data[i]
    const meanLum = sum / Math.max(1, gray.data.length)
    const darkThresh = Math.max(80, Math.min(215, Math.round(meanLum - 28)))
    const dark = new Uint8Array(w * h)
    for (let i = 0; i < dark.length; i++) dark[i] = gray.data[i] < darkThresh ? 1 : 0

    const minH = Math.max(48, Math.round(w * 0.08))
    const minV = Math.max(32, Math.round(h * 0.05))
    const maxGap = 3
    const rawH = [], rawV = []
    for (let y = 0; y < h; y++) {
      const row = y * w
      for (let x = 0; x < w; ) {
        if (!dark[row + x]) { x++; continue }
        const start = x; let end = x, gap = 0
        while (x < w) {
          if (dark[row + x]) { end = x; gap = 0 }
          else if (++gap > maxGap) break
          x++
        }
        if (end + 1 - start >= minH) rawH.push({ y: y / h, x1: start / w, x2: (end + 1) / w })
      }
    }
    for (let x = 0; x < w; x++) {
      for (let y = 0; y < h; ) {
        if (!dark[y * w + x]) { y++; continue }
        const start = y; let end = y, gap = 0
        while (y < h) {
          if (dark[y * w + x]) { end = y; gap = 0 }
          else if (++gap > maxGap) break
          y++
        }
        if (end + 1 - start >= minV) rawV.push({ x: x / w, y1: start / h, y2: (end + 1) / h })
      }
    }
    const mergeLines = (arr, k1, a1, a2, tol) => {
      arr.sort((p, q) => p[k1] - q[k1] || p[a1] - q[a1])
      const out = []
      for (const l of arr) {
        const last = out.at(-1)
        if (last && Math.abs(l[k1] - last[k1]) <= tol && l[a1] <= last[a2] + 0.015) {
          last[a1] = Math.min(last[a1], l[a1])
          last[a2] = Math.max(last[a2], l[a2])
          last[k1] = 0.5 * (last[k1] + l[k1])
        } else out.push({ ...l })
      }
      return out
    }
    const hLines = mergeLines(rawH, 'y', 'x1', 'x2', 4 / h)
    const vLines = mergeLines(rawV, 'x', 'y1', 'y2', 4 / w)
    const cluster = (vals, tol = 0.012) => {
      vals.sort((a, b) => a - b)
      const res = []
      let anchor = 0, s = 0, c = 0
      for (const v of vals) {
        if (!c) { anchor = v; s = v; c = 1 }
        else if (Math.abs(v - anchor) <= tol) { s += v; c++ }
        else { res.push(s / c); anchor = v; s = v; c = 1 }
      }
      if (c) res.push(s / c)
      return res
    }
    const visitedH = new Uint8Array(hLines.length), visitedV = new Uint8Array(vLines.length)
    const tol = 0.012
    const frames = [], grids = []
    for (let i = 0; i < hLines.length; i++) {
      if (visitedH[i]) continue
      const compH = [], compV = [], stack = [i]
      visitedH[i] = 1
      while (stack.length) {
        const hi = stack.pop()
        compH.push(hi)
        const hl = hLines[hi]
        for (let vi = 0; vi < vLines.length; vi++) {
          if (visitedV[vi]) continue
          const vl = vLines[vi]
          if (vl.x >= hl.x1 - tol && vl.x <= hl.x2 + tol && hl.y >= vl.y1 - tol && hl.y <= vl.y2 + tol) {
            visitedV[vi] = 1
            compV.push(vi)
            for (let hj = 0; hj < hLines.length; hj++) {
              if (visitedH[hj]) continue
              const hl2 = hLines[hj]
              if (vl.x >= hl2.x1 - tol && vl.x <= hl2.x2 + tol && hl2.y >= vl.y1 - tol && hl2.y <= vl.y2 + tol) {
                visitedH[hj] = 1
                stack.push(hj)
              }
            }
          }
        }
      }
      if (compH.length < 2 || compV.length < 2) continue
      const ys = cluster(compH.map(idx => hLines[idx].y))
      const xs = cluster(compV.map(idx => vLines[idx].x))
      if (ys.length < 2 || xs.length < 2) continue
      const x1 = xs[0], x2 = xs.at(-1), y1 = ys[0], y2 = ys.at(-1)
      const fw = x2 - x1, fh = y2 - y1
      if (fw < 0.08 || fh < 0.04) continue
      const isTable = (ys.length >= 3 && xs.length >= 2) || (ys.length >= 2 && xs.length >= 3)
      frames.push({ x: x1, y: y1, width: fw, height: fh, kind: isTable ? 'table' : (fw * fh >= 0.15 ? 'document' : 'box') })
      if (isTable) grids.push({ x1, y1, x2, y2, rowYs: ys, colXs: xs })
    }
    return { frames, grids }
  })
}

function buildStructuredLayout(rawLines, imgW, imgH, framesRot, grids, rotationCw) {
  const findInterval = (sorted, v) => {
    for (let i = 0; i < sorted.length - 1; i++) {
      if (v >= sorted[i] - 0.005 && v <= sorted[i + 1] + 0.005) return i
    }
    return null
  }
  const items = []
  for (const l of rawLines) {
    const text = String(l.text || '').trim()
    if (!text) continue
    const xs = l.box.map(p => p[0] / imgW), ys = l.box.map(p => p[1] / imgH)
    const x = clamp(Math.min(...xs)), y = clamp(Math.min(...ys))
    const w = clamp(Math.max(...xs)) - x, h = clamp(Math.max(...ys)) - y
    if (!(w > 0 && h > 0)) continue
    const cx = x + w / 2, cy = y + h / 2
    let tableId = null, row = null, col = null
    for (let ti = 0; ti < grids.length; ti++) {
      const g = grids[ti]
      if (cx >= g.x1 - 0.005 && cx <= g.x2 + 0.005 && cy >= g.y1 - 0.005 && cy <= g.y2 + 0.005) {
        const r = findInterval(g.rowYs, cy), c = findInterval(g.colXs, cx)
        if (r !== null && c !== null) { tableId = ti; row = r; col = c; break }
      }
    }
    items.push({ text, score: clamp(l.mean ?? 1), x, y, w, h, box: l.box, tableId, row, col, blockId: 0 })
  }

  const tables = grids.map((g, ti) => {
    const nRows = g.rowYs.length - 1, nCols = g.colXs.length - 1
    const buckets = Array.from({ length: nRows }, () => Array.from({ length: nCols }, () => []))
    for (const it of items) if (it.tableId === ti && it.row < nRows && it.col < nCols) buckets[it.row][it.col].push(it)
    const rows = [], cells = []
    for (let r = 0; r < nRows; r++) {
      const rowTexts = []
      for (let c = 0; c < nCols; c++) {
        const bucket = buckets[r][c].sort((a, b) => Math.abs((a.y + a.h / 2) - (b.y + b.h / 2)) > Math.min(a.h, b.h) * 0.5 ? a.y - b.y : a.x - b.x)
        const text = bucket.map(b => b.text).join(' ')
        const score = bucket.length ? Math.min(...bucket.map(b => b.score)) : 1
        if (text) {
          cells.push({
            row: r, col: c,
            ...mapBoxFromRotated(g.colXs[c], g.rowYs[r], g.colXs[c + 1] - g.colXs[c], g.rowYs[r + 1] - g.rowYs[r], rotationCw),
            text, score,
          })
        }
        rowTexts.push(text)
      }
      rows.push(rowTexts)
    }
    return { ...mapBoxFromRotated(g.x1, g.y1, g.x2 - g.x1, g.y2 - g.y1, rotationCw), rows, cells }
  })

  const sortedH = items.map(i => i.h).sort((a, b) => a - b)
  const medianH = Math.max(0.008, sortedH[Math.floor(sortedH.length / 2)] ?? 0.02)
  const yTol = medianH * 0.55
  const colGapThresh = Math.max(0.045, medianH * 2.5)

  items.sort((a, b) => a.y - b.y || a.x - b.x)
  const visualRows = []
  for (let i = 0; i < items.length; i++) {
    const midY = items[i].y + items[i].h / 2
    const row = visualRows.find(r => items[r[0]].tableId === items[i].tableId && Math.abs((items[r[0]].y + items[r[0]].h / 2) - midY) < yTol)
    if (row) row.push(i)
    else visualRows.push([i])
  }

  const lines = [], texts = []
  let nextBlock = 1
  for (const row of visualRows) {
    row.sort((a, b) => items[a].x - items[b].x)
    if (items[row[0]].tableId !== null) {
      const segments = []
      let curCol = items[row[0]].col, curText = ''
      for (const idx of row) {
        items[idx].blockId = items[idx].tableId + 1
        if (items[idx].col !== curCol) {
          if (curText) segments.push(curText)
          curCol = items[idx].col
          curText = ''
        }
        curText = curText ? `${curText} ${items[idx].text}` : items[idx].text
      }
      if (curText) segments.push(curText)
      const text = segments.join('  ')
      if (text) {
        lines.push(text)
        const first = items[row[0]].box, last = items[row.at(-1)].box
        texts.push({ text, box: [first[0], last[1], last[2], first[3]], mean: row.reduce((s, i) => s + items[i].score, 0) / row.length })
      }
    } else {
      const chunks = []
      for (const idx of row) {
        const lastChunk = chunks.at(-1)
        if (lastChunk) {
          const prev = items[lastChunk.at(-1)]
          if (items[idx].x - (prev.x + prev.w) > colGapThresh) chunks.push([idx])
          else lastChunk.push(idx)
        } else chunks.push([idx])
      }
      for (const chunk of chunks) {
        const bid = nextBlock++
        for (const idx of chunk) items[idx].blockId = bid
        const text = chunk.map(i => items[i].text).join(' ')
        if (text) {
          lines.push(text)
          const first = items[chunk[0]].box, last = items[chunk.at(-1)].box
          texts.push({ text, box: [first[0], last[1], last[2], first[3]], mean: chunk.reduce((s, i) => s + items[i].score, 0) / chunk.length })
        }
      }
    }
  }

  const regions = items.map(it => ({
    text: it.text,
    ...mapBoxFromRotated(it.x, it.y, it.w, it.h, rotationCw),
    score: it.score,
    blockId: it.blockId,
    ...(it.tableId !== null ? { tableId: it.tableId, row: it.row, col: it.col } : {}),
    lowConfidence: it.score < LOW_CONFIDENCE_THRESHOLD,
  }))

  const frames = framesRot.map(f => ({
    ...mapBoxFromRotated(f.x, f.y, f.width, f.height, rotationCw),
    kind: f.kind,
  }))

  return { lines, texts, regions, frames, tables }
}

async function createSessionWithProvider(modelPath, preferDml) {
  if (preferDml) {
    try {
      const session = await InferenceSession.create(modelPath, {
        executionProviders: ['dml'],
        enableMemPattern: false,
      })
      return { session, provider: 'directml' }
    } catch {
      // Fallback to CPU seamlessly
    }
  }
  const session = await InferenceSession.create(modelPath, {
    executionProviders: ['cpu'],
    intraOpNumThreads: 2,
    interOpNumThreads: 1,
  })
  return { session, provider: 'cpu' }
}

export async function createPaddleOnnxOcr({ models } = {}) {
  process.env.ORT_DISABLE_TELEMETRY = '1'
  await cvReady
  const v5 = models ? null : resolveV5ModelDir()
  const activeModels = models ?? (v5 ?? bundledModels)
  const isV5 = Boolean(v5)
  const dictText = (await readFile(activeModels.dictionaryPath, 'utf8')).replace(/\r\n/g, '\n')
  const dictionary = dictText.split('\n')
  while (dictionary.length && dictionary.at(-1) === '') dictionary.pop()
  if (!isV5) dictionary.push(' ')

  const preferDml = process.platform === 'win32'
    && !['1', 'true'].includes(String(process.env.LOCAL_OCR_FORCE_CPU || '').toLowerCase())

  const { session: detector, provider } = await createSessionWithProvider(activeModels.detectionPath, preferDml)
  let recognizer, clsSession = null, docOriSession = null
  try {
    const recRes = await createSessionWithProvider(activeModels.recognitionPath, provider === 'directml')
    recognizer = recRes.session
    if (activeModels.clsPath) {
      clsSession = (await createSessionWithProvider(activeModels.clsPath, provider === 'directml')).session
    }
    if (activeModels.docOriPath) {
      docOriSession = (await createSessionWithProvider(activeModels.docOriPath, provider === 'directml')).session
    }
  } catch (error) {
    await detector.release()
    await recognizer?.release()
    await clsSession?.release()
    await docOriSession?.release()
    throw error
  }

  async function detectRotation(rgba) {
    if (!docOriSession) return 0
    const { data, info } = await sharp(rgba.data, { raw: rgba.info })
      .resize(224, 224, { fit: 'fill' })
      .raw()
      .toBuffer({ resolveWithObject: true })
    return runTensor(docOriSession, docOriTensor({ data, info }), output => {
      let bestIdx = 0, bestVal = output.data[0]
      for (let i = 1; i < 4; i++) {
        if (output.data[i] > bestVal) { bestVal = output.data[i]; bestIdx = i }
      }
      if (bestIdx !== 0 && bestVal >= 0.75) return [0, 270, 180, 90][bestIdx]
      return 0
    })
  }

  async function recognize(bytes, options = {}) {
    const enhance = options.enhance || 'none'
    const autoRotate = options.autoRotate !== false
    const detectFrames = options.detectFrames !== false
    const limitSide = Math.max(640, Math.min(3200, Number(options.maxEdge) || 2400))

    let rgba = await sharp(bytes).ensureAlpha(1).raw().toBuffer({ resolveWithObject: true })
    rgba = applyEnhanceRgba(rgba, enhance)
    if (enhance === 'red_stamp_suppress' && Math.max(rgba.info.width, rgba.info.height) < 420) {
      rgba = await sharp(rgba.data, { raw: rgba.info })
        .resize(Math.min(1200, rgba.info.width * 2), Math.min(1200, rgba.info.height * 2), { kernel: 'cubic' })
        .raw()
        .toBuffer({ resolveWithObject: true })
    }

    const rotation = autoRotate ? await detectRotation(rgba) : 0
    if (rotation !== 0) {
      rgba = await sharp(rgba.data, { raw: rgba.info })
        .rotate(rotation)
        .raw()
        .toBuffer({ resolveWithObject: true })
    }

    const srcW = rgba.info.width, srcH = rgba.info.height
    const { boxThresh, unclipRatio, allowAutoRelax } = resolveDetParams(options)
    const tiles = computeTiles(srcW, srcH, 1600, 160)
    const detectTiles = async (detBoxThresh, detUnclipRatio, singleTileAutoRelax) => {
      const collected = []
      for (const [tx, ty, tw, th] of tiles) {
        const tileBuf = (tx === 0 && ty === 0 && tw === srcW && th === srcH)
          ? rgba
          : await sharp(rgba.data, { raw: rgba.info }).extract({ left: tx, top: ty, width: tw, height: th }).raw().toBuffer({ resolveWithObject: true })
        const ratio = Math.max(tw, th) > limitSide ? limitSide / Math.max(tw, th) : 1
        const rw = Math.max(1, Math.round(tw * ratio))
        const rh = Math.max(1, Math.round(th * ratio))
        const padW = Math.max(32, Math.ceil(rw / 32) * 32)
        const padH = Math.max(32, Math.ceil(rh / 32) * 32)
        const detImg = await sharp(tileBuf.data, { raw: tileBuf.info })
          .resize(rw, rh, { fit: 'fill' })
          .extend({ top: 0, left: 0, bottom: padH - rh, right: padW - rw, background: { r: 255, g: 255, b: 255, alpha: 1 } })
          .raw()
          .toBuffer({ resolveWithObject: true })
        const scaleX = tw / rw, scaleY = th / rh
        const tileBoxes = await runTensor(detector, detImageTensor(detImg), output => {
          let detected = detectionBoxes(output, tw, th, scaleX, scaleY, {
            thresh: DEFAULT_DET_THRESH,
            boxThresh: detBoxThresh,
            unclipRatio: detUnclipRatio,
          })
          if (singleTileAutoRelax && detected.length < SPARSE_DET_BOX_THRESHOLD) {
            const relaxed = detectionBoxes(output, tw, th, scaleX, scaleY, {
              thresh: DEFAULT_DET_THRESH,
              boxThresh: RELAXED_BOX_THRESH,
              unclipRatio: Math.max(detUnclipRatio, RELAXED_UNCLIP_RATIO),
            })
            if (relaxed.length > detected.length) detected = relaxed
          }
          return detected
        })
        for (const b of tileBoxes) {
          collected.push(b.map(([x, y]) => [x + tx, y + ty]))
        }
      }
      return nmsBoxes(collected, 0.45)
    }
    let boxes = await detectTiles(boxThresh, unclipRatio, allowAutoRelax && tiles.length === 1)
    if (allowAutoRelax && tiles.length > 1 && boxes.length < SPARSE_DET_BOX_THRESHOLD) {
      const relaxedBoxes = await detectTiles(
        RELAXED_BOX_THRESH,
        Math.max(unclipRatio, RELAXED_UNCLIP_RATIO),
        false,
      )
      if (relaxedBoxes.length > boxes.length) boxes = relaxedBoxes
    }

    const rawLines = []
    if (boxes.length) {
      const crops = []
      const source = new cv.Mat(srcH, srcW, cv.CV_8UC4)
      try {
        source.data.set(rgba.data)
        for (let i = 0; i < boxes.length; i++) {
          crops.push({ idx: i, ...cropLine(source, boxes[i]) })
        }
      } finally { source.delete() }

      // Optional textline orientation cls in batches (PP-OCRv5 cls is 80x160)
      if (clsSession) {
        const clsH = isV5 ? 80 : 48
        const clsW = isV5 ? 160 : 192
        for (let i = 0; i < crops.length; i += REC_BATCH_SIZE) {
          const chunk = crops.slice(i, i + REC_BATCH_SIZE)
          const resized = await Promise.all(chunk.map(c => {
            const tw = Math.max(1, Math.min(clsW, Math.ceil(c.raw.width * clsH / Math.max(1, c.raw.height))))
            return sharp(c.data, { raw: c.raw }).resize(tw, clsH, { fit: 'fill' }).raw().toBuffer({ resolveWithObject: true })
          }))
          const flips = await runTensor(clsSession, clsBatchTensor(resized, clsH, clsW), output => {
            const res = []
            for (let j = 0; j < chunk.length; j++) res.push(output.data[j * 2 + 1] > output.data[j * 2] && output.data[j * 2 + 1] >= 0.90)
            return res
          })
          for (let j = 0; j < chunk.length; j++) {
            if (flips[j]) {
              const rot = await sharp(chunk[j].data, { raw: chunk[j].raw }).rotate(180).raw().toBuffer({ resolveWithObject: true })
              chunk[j].data = rot.data
              chunk[j].raw = { width: rot.info.width, height: rot.info.height, channels: 4 }
            }
          }
        }
      }

      // Sort by aspect width and run batched rec
      crops.sort((a, b) => (a.raw.width / Math.max(1, a.raw.height)) - (b.raw.width / Math.max(1, b.raw.height)))
      for (let i = 0; i < crops.length; i += REC_BATCH_SIZE) {
        const chunk = crops.slice(i, i + REC_BATCH_SIZE)
        const maxW = Math.max(...chunk.map(c => Math.max(1, Math.min(2048, Math.ceil(c.raw.width * 48 / Math.max(1, c.raw.height))))))
        const bucketW = recWidthBucket(maxW)
        const strips = await Promise.all(chunk.map(c => {
          const tw = Math.max(1, Math.min(bucketW, Math.ceil(c.raw.width * 48 / Math.max(1, c.raw.height))))
          return sharp(c.data, { raw: c.raw }).resize(tw, 48, { fit: 'fill' }).raw().toBuffer({ resolveWithObject: true })
        }))
        const decoded = await runTensor(recognizer, recBatchTensor(strips, bucketW), output => decodeCtcBatch(output, dictionary))
        for (let j = 0; j < chunk.length; j++) {
          if (decoded[j].text.trim() && decoded[j].mean >= 0.50) {
            rawLines.push({ ...decoded[j], box: boxes[chunk[j].idx] })
          }
        }
      }
    }

    const { frames: framesRot, grids } = detectFrames ? detectFramesAndTablesRgba(rgba) : { frames: [], grids: [] }
    const layout = buildStructuredLayout(rawLines, srcW, srcH, framesRot, grids, rotation)

    return {
      lines: layout.lines,
      texts: layout.texts,
      regions: layout.regions,
      frames: layout.frames,
      tables: layout.tables,
      rotation,
      provider,
      engine: isV5 ? 'local-onnx-ppocrv5' : 'local-onnx',
      resizedImageWidth: srcW,
      resizedImageHeight: srcH,
    }
  }

  const active = new Set()
  let disposal
  return {
    async detect(bytes, options) {
      if (disposal) throw Error('本机 OCR 引擎已关闭')
      const job = recognize(bytes, options)
      active.add(job)
      try { return await job } finally { active.delete(job) }
    },
    dispose() {
      disposal ??= Promise.allSettled(active).then(() => Promise.all([
        detector.release(),
        recognizer.release(),
        clsSession?.release(),
        docOriSession?.release(),
      ]))
      return disposal
    },
  }
}
