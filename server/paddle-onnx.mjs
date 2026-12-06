import { readFile } from 'node:fs/promises'
import cv from '@techstark/opencv-js'
import clipper from 'js-clipper'
import { InferenceSession, Tensor } from 'onnxruntime-node'
import sharp from 'sharp'
import bundledModels from '@gutenye/ocr-models/node'

// OpenCV 4.9 exposes a self-resolving Emscripten thenable. Resolve readiness
// without passing the module itself into a native Promise.
const cvReady = new Promise(resolve => cv.then(() => resolve()))
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1])

function imageTensor({ data, info: { width, height } }) {
  const pixels = width * height
  const bgr = new Float32Array(3 * pixels)
  for (let i = 0, p = 0; i < pixels; i++, p += 4) {
    bgr[i] = data[p + 2] / 255
    bgr[pixels + i] = data[p + 1] / 255
    bgr[2 * pixels + i] = data[p] / 255
  }
  return new Tensor('float32', bgr, [1, 3, height, width])
}

async function infer(session, image, readOutput) {
  const input = imageTensor(image)
  try {
    const outputs = await session.run({ [session.inputNames[0]]: input })
    try {
      return readOutput(outputs[session.outputNames[0]])
    } finally {
      for (const tensor of Object.values(outputs)) tensor.dispose()
    }
  } finally {
    input.dispose()
  }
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

function expand(box) {
  let perimeter = 0, twiceArea = 0
  for (let i = 0; i < box.length; i++) {
    const a = box[(i + box.length - 1) % box.length], b = box[i]
    perimeter += distance(a, b)
    twiceArea += a[0] * b[1] - b[0] * a[1]
  }
  const offset = new clipper.ClipperOffset()
  offset.AddPath(box.map(([X, Y]) => ({ X, Y })), clipper.JoinType.jtRound, clipper.EndType.etClosedPolygon)
  const polygons = []
  offset.Execute(polygons, 1.5 * Math.abs(twiceArea) / (2 * perimeter))
  return polygons[0]
}

function contourBox(contours, index, mapWidth, mapHeight, width, height) {
  return withMats(own => {
    const rect = cv.minAreaRect(own(contours.get(index)))
    if (Math.min(rect.size.width, rect.size.height) < 3) return
    const polygon = expand(corners(rect))
    if (!polygon || polygon.length < 3) return
    const expanded = own(cv.matFromArray(polygon.length, 1, cv.CV_32SC2, polygon.flatMap(({ X, Y }) => [X, Y])))
    const outer = cv.minAreaRect(expanded)
    if (Math.min(outer.size.width, outer.size.height) < 5) return
    const box = corners(outer).map(([x, y]) => [x * width / mapWidth, y * height / mapHeight])
    // Size filtering uses the top-left corner and its two neighbours even
    // for steep boxes. Preserve minAreaRect ordering for the actual warp.
    const sums = box.map(([x, y]) => x + y)
    const topLeft = box[sums.indexOf(Math.min(...sums))]
    const opposite = box[sums.indexOf(Math.max(...sums))]
    const neighbours = box.filter(p => p !== topLeft && p !== opposite)
    for (const p of box) {
      p[0] = Math.max(0, Math.min(width, Math.round(p[0])))
      p[1] = Math.max(0, Math.min(height, Math.round(p[1])))
    }
    if (neighbours.length === 2 && neighbours.every(p => distance(topLeft, p) >= 4)) return box
  })
}

function detectionBoxes(output, width, height) {
  return withMats(own => {
    const [, , h, w] = output.dims
    const mask = own(new cv.Mat(h, w, cv.CV_8UC1))
    const dst = mask.data, probabilities = output.data
    for (let i = 0; i < dst.length; i++) dst[i] = probabilities[i] > 0.03 ? 255 : 0
    const contours = own(new cv.MatVector()), hierarchy = own(new cv.Mat())
    cv.findContours(mask, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE)
    const boxes = []
    for (let i = 0; i < contours.size(); i++) {
      const box = contourBox(contours, i, w, h, width, height)
      if (box) boxes.push(box)
    }
    return boxes
  })
}

function cropLine(source, box) {
  return withMats(own => {
    const w = Math.floor(Math.max(distance(box[0], box[1]), distance(box[2], box[3])))
    const h = Math.floor(Math.max(distance(box[0], box[3]), distance(box[1], box[2])))
    const from = own(cv.matFromArray(4, 1, cv.CV_32FC2, box.flat()))
    const to = own(cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, w, 0, w, h, 0, h]))
    const transform = own(cv.getPerspectiveTransform(from, to))
    let crop = own(new cv.Mat())
    cv.warpPerspective(source, crop, transform, new cv.Size(w, h), cv.INTER_CUBIC, cv.BORDER_REPLICATE)
    if (h / w >= 1.5) {
      const rotation = own(cv.getRotationMatrix2D(new cv.Point(w / 2, w / 2), 90, 1))
      const rotated = own(new cv.Mat())
      cv.warpAffine(crop, rotated, rotation, new cv.Size(h, w), cv.INTER_CUBIC, cv.BORDER_REPLICATE)
      crop = rotated
    }
    // Sharp can consume these pixels after the WASM scope has been released.
    return { data: Buffer.from(crop.data), raw: { width: crop.cols, height: crop.rows, channels: 4 } }
  })
}

function decodeCtc({ data, dims }, dictionary) {
  const [, steps, classes] = dims
  let previous = 0, total = 0, count = 0, text = ''
  for (let t = 0; t < steps; t++) {
    const start = t * classes
    let best = 0
    for (let k = 1; k < classes; k++) if (data[start + k] > data[start + best]) best = k
    if (best !== 0 && best !== previous) {
      text += dictionary[best - 1]
      total += data[start + best]
      count++
    }
    previous = best
  }
  return { text, mean: count ? total / count : 0 }
}

function readingOrder(lines) {
  if (!lines.length) return []
  // DB contours are enumerated bottom first. The order used to seed rows
  // matters when adjacent lines have different heights.
  lines.reverse()
  const tolerance = lines.reduce((sum, { box }) => sum + box[2][1] - box[0][1], 0) / (2 * lines.length)
  const midY = line => (line.box[0][1] + line.box[2][1]) / 2
  const rows = []
  for (const line of lines) {
    const row = rows.find(items => Math.abs(midY(items[0]) - midY(line)) < tolerance)
    if (row) row.push(line)
    else rows.push([line])
  }
  for (const row of rows) row.sort((a, b) => a.box[0][0] - b.box[0][0])
  rows.sort((a, b) => a[0].box[0][1] - b[0].box[0][1])
  return rows.map(row => {
    const first = row[0].box, last = row.at(-1).box
    return { text: row.map(item => item.text).join(' '), box: [first[0], last[1], last[2], first[3]],
      mean: row.reduce((sum, item) => sum + item.mean, 0) / row.length }
  })
}

export async function createPaddleOnnxOcr({ models = bundledModels } = {}) {
  process.env.ORT_DISABLE_TELEMETRY = '1'
  await cvReady
  const dictionary = (await readFile(models.dictionaryPath, 'utf8')).split('\n').concat(' ')
  const options = { intraOpNumThreads: 1, interOpNumThreads: 1 }
  const detector = await InferenceSession.create(models.detectionPath, options)
  let recognizer
  try { recognizer = await InferenceSession.create(models.recognitionPath, options) }
  catch (error) { await detector.release(); throw error }

  async function recognize(bytes) {
    const image = sharp(bytes).ensureAlpha(1)
    const size = await image.metadata()
    const width = 32 * Math.ceil(size.width / 32), height = 32 * Math.ceil(size.height / 32)
    const rgba = await image.resize(width, height, { fit: 'contain' }).raw().toBuffer({ resolveWithObject: true })
    const boxes = await infer(detector, rgba, output => detectionBoxes(output, width, height))
    const lines = []
    if (boxes.length) {
      const source = new cv.Mat(height, width, cv.CV_8UC4)
      try {
        source.data.set(rgba.data)
        for (const box of boxes) {
          const { data, raw } = cropLine(source, box)
          const strip = await sharp(data, { raw }).resize({ height: 48, fit: 'contain' }).raw().toBuffer({ resolveWithObject: true })
          const line = await infer(recognizer, strip, output => decodeCtc(output, dictionary))
          if (line.mean >= 0.5) lines.push({ ...line, box })
        }
      } finally { source.delete() }
    }
    return { texts: readingOrder(lines), resizedImageWidth: width, resizedImageHeight: height }
  }

  const active = new Set()
  let disposal
  return {
    async detect(bytes) {
      if (disposal) throw Error('本机 OCR 引擎已关闭')
      const job = recognize(bytes)
      active.add(job)
      try { return await job } finally { active.delete(job) }
    },
    dispose() {
      disposal ??= Promise.allSettled(active).then(() => Promise.all([detector.release(), recognizer.release()]))
      return disposal
    },
  }
}
