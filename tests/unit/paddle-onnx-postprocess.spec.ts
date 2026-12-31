import * as fs from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

type Point = [number, number]
type Quad = [Point, Point, Point, Point]

interface PaddleOnnxModule {
  boxScoreFast: (probabilities: Float32Array, mapW: number, mapH: number, pts: Point[]) => number
  createCvReady: (source: unknown, onResolved: (mod: unknown) => void) => Promise<void>
  cvReady: Promise<void>
  detectionBoxes: (
    output: { dims: [number, number, number, number]; data: Float32Array },
    srcWidth: number,
    srcHeight: number,
    scaleX: number,
    scaleY: number,
    options?: { thresh?: number; boxThresh?: number; unclipRatio?: number },
  ) => Quad[]
  getRecModelCandidates: (mode?: string) => string[]
  resolveDetParams: (options?: { enhance?: string; boxThresh?: number; unclipRatio?: number }) => {
    boxThresh: number
    unclipRatio: number
    allowAutoRelax: boolean
  }
  resolveV5ModelDir: (options?: { candidates?: string[]; recModel?: string }) => {
    version: string
    dir: string
    detectionPath: string
    recognitionPath: string
    dictionaryPath: string
  } | null
}

// Load OpenCV.js and paddle-onnx through Node's module graph so Vite does not assimilate OpenCV 4.9's thenable.
const requireNative = createRequire(import.meta.url)
const paddleOnnx = requireNative('../../server/paddle-onnx.mjs') as PaddleOnnxModule
const cv = requireNative('@techstark/opencv-js') as typeof import('@techstark/opencv-js')

const tempDirs: string[] = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function buildTiltedLineProbMap(
  w: number,
  h: number,
  xStart: number,
  xEnd: number,
  yCenter: number,
  halfThickness: number,
  angleDeg: number,
  value: number,
) {
  const data = new Float32Array(w * h)
  const rad = (angleDeg * Math.PI) / 180
  const cosA = Math.cos(rad)
  const sinA = Math.sin(rad)
  const cx = 0.5 * (xStart + xEnd)
  const halfLen = 0.5 * (xEnd - xStart)
  let minX = w
  let maxX = 0
  let minY = h
  let maxY = 0
  let found = false
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = x - cx
      const dy = y - yCenter
      const u = dx * cosA + dy * sinA
      const v = -dx * sinA + dy * cosA
      if (Math.abs(u) <= halfLen && Math.abs(v) <= halfThickness) {
        data[y * w + x] = value
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
        found = true
      }
    }
  }
  let aabbMean = 0
  if (found) {
    let sum = 0
    let area = 0
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        sum += data[y * w + x] ?? 0
        area++
      }
    }
    aabbMean = area > 0 ? sum / area : 0
  }
  const localCorners: Point[] = [
    [-halfLen, -halfThickness],
    [halfLen, -halfThickness],
    [halfLen, halfThickness],
    [-halfLen, halfThickness],
  ]
  const pts: Point[] = localCorners.map(([u, v]) => [cx + u * cosA - v * sinA, yCenter + u * sinA + v * cosA])
  return { data, pts, aabbMean }
}

describe('paddle-onnx postprocess and compatibility', () => {
  it('scores tilted lines with polygon mask without leaking OpenCV Mats and filters pure noise', async () => {
    await paddleOnnx.cvReady
    const w = 220
    const h = 60
    const { data, pts, aabbMean } = buildTiltedLineProbMap(w, h, 20, 196, 30, 3, 4, 0.85)
    expect(aabbMean).toBeLessThan(0.6)

    const getOrig: (index: number) => InstanceType<typeof cv.Mat> = cv.MatVector.prototype.get
    const fetchedContours: Array<ReturnType<typeof getOrig>> = []
    const getSpy = vi.spyOn(cv.MatVector.prototype, 'get').mockImplementation(function (this: InstanceType<typeof cv.MatVector>, index: number) {
      const mat = getOrig.call(this, index)
      fetchedContours.push(mat)
      return mat
    })
    const matDeleteOrig = cv.Mat.prototype.delete
    const matDeleteSpy = vi.spyOn(cv.Mat.prototype, 'delete').mockImplementation(function (this: InstanceType<typeof cv.Mat>) {
      return matDeleteOrig.call(this)
    })
    const matZerosOrig = cv.Mat.zeros
    const zerosSpy = vi.spyOn(cv.Mat, 'zeros').mockImplementation((...args: Parameters<typeof cv.Mat.zeros>) => {
      return matZerosOrig(...args)
    })

    try {
      const polyScore = paddleOnnx.boxScoreFast(data, w, h, pts)
      expect(polyScore).toBeGreaterThanOrEqual(0.7)
      expect(polyScore).toBeGreaterThan(aabbMean * 2)
      expect(zerosSpy).toHaveBeenCalledTimes(1)

      // Mix in a low-score noise patch (0.42) above binarization thresh 0.30 but below boxThresh 0.60.
      const mixed = new Float32Array(data)
      for (let y = 4; y < 16; y++) {
        for (let x = 180; x < 204; x++) {
          mixed[y * w + x] = 0.42
        }
      }
      const detected = paddleOnnx.detectionBoxes({ dims: [1, 1, h, w], data: mixed }, w * 2, h * 2, 2, 2)
      expect(detected).toHaveLength(1)
      expect(fetchedContours.length).toBeGreaterThan(0)
      expect(fetchedContours.every(mat => mat.isDeleted())).toBe(true)

      const noise = new Float32Array(w * h)
      for (let y = 18; y < 30; y++) {
        for (let x = 40; x < 64; x++) {
          noise[y * w + x] = 0.42
        }
      }
      const noiseScore = paddleOnnx.boxScoreFast(noise, w, h, [[40, 18], [63, 18], [63, 29], [40, 29]])
      expect(noiseScore).toBeLessThan(0.5)
      expect(paddleOnnx.detectionBoxes({ dims: [1, 1, h, w], data: noise }, w * 2, h * 2, 2, 2)).toEqual([])
      expect(matDeleteSpy.mock.calls.length).toBeGreaterThan(0)
    } finally {
      getSpy.mockRestore()
      matDeleteSpy.mockRestore()
      zerosSpy.mockRestore()
    }
  })

  it('relaxes detection thresholds for enhanced crops and explicit overrides, recovering faint lines', async () => {
    await paddleOnnx.cvReady
    expect(paddleOnnx.resolveDetParams()).toEqual({
      boxThresh: 0.6,
      unclipRatio: 1.6,
      allowAutoRelax: true,
    })
    expect(paddleOnnx.resolveDetParams({ enhance: 'red_stamp_suppress' })).toEqual({
      boxThresh: 0.45,
      unclipRatio: 1.8,
      allowAutoRelax: false,
    })
    expect(paddleOnnx.resolveDetParams({ enhance: 'contrast_upscale' })).toEqual({
      boxThresh: 0.45,
      unclipRatio: 1.8,
      allowAutoRelax: false,
    })
    expect(paddleOnnx.resolveDetParams({ enhance: 'red_stamp_suppress', boxThresh: 0.55, unclipRatio: 2.0 })).toEqual({
      boxThresh: 0.55,
      unclipRatio: 2.0,
      allowAutoRelax: false,
    })

    const w = 100
    const h = 40
    const faint = new Float32Array(w * h)
    for (let y = 14; y < 24; y++) {
      for (let x = 15; x < 85; x++) {
        faint[y * w + x] = 0.52
      }
    }
    expect(paddleOnnx.detectionBoxes({ dims: [1, 1, h, w], data: faint }, 200, 80, 2, 2)).toEqual([])
    const relaxed = paddleOnnx.detectionBoxes(
      { dims: [1, 1, h, w], data: faint },
      200,
      80,
      2,
      2,
      { boxThresh: 0.45, unclipRatio: 1.8 },
    )
    expect(relaxed).toHaveLength(1)
  })

  it('prefers server rec model by default and supports mobile override and automatic fallback', () => {
    const dir = fs.mkdtempSync(path.join(tmpdir(), 'shd-v5-models-'))
    tempDirs.push(dir)
    const det = path.join(dir, 'ch_PP-OCRv5_mobile_det_fp16.onnx')
    const serverRec = path.join(dir, 'ch_PP-OCRv5_rec_server_fp16.onnx')
    const mobileRec = path.join(dir, 'ch_PP-OCRv5_rec_mobile_fp16.onnx')
    const dict = path.join(dir, 'ppocrv5_dict.txt')
    fs.writeFileSync(det, 'det')
    fs.writeFileSync(serverRec, 'server')
    fs.writeFileSync(mobileRec, 'mobile')
    fs.writeFileSync(dict, 'a\nb\n')

    expect(paddleOnnx.getRecModelCandidates('auto')[0]).toBe('ch_PP-OCRv5_rec_server_fp16.onnx')
    expect(paddleOnnx.getRecModelCandidates('mobile')[0]).toBe('ch_PP-OCRv5_rec_mobile_fp16.onnx')
    expect(paddleOnnx.getRecModelCandidates('../unsafe.onnx')[0]).toBe('ch_PP-OCRv5_rec_server_fp16.onnx')

    expect(paddleOnnx.resolveV5ModelDir({ candidates: [dir] })?.recognitionPath).toBe(serverRec)
    expect(paddleOnnx.resolveV5ModelDir({ candidates: [dir], recModel: 'mobile' })?.recognitionPath).toBe(mobileRec)

    fs.rmSync(serverRec)
    expect(paddleOnnx.resolveV5ModelDir({ candidates: [dir] })?.recognitionPath).toBe(mobileRec)
  })

  it('handles OpenCV 4.x self-resolving thenable, 5.x module promise, and sync module in createCvReady', async () => {
    // 4.x self-resolving thenable
    const v4 = {
      Mat: class {},
      then(resolve: (mod: unknown) => void) {
        resolve(v4)
      },
    }
    let resolvedV4: unknown
    await paddleOnnx.createCvReady(v4, mod => { resolvedV4 = mod })
    expect(resolvedV4).toBe(v4)

    // 5.x standard Promise resolving to a new module instance with Mat
    const v5Module = { Mat: class {} }
    let resolvedV5: unknown
    await paddleOnnx.createCvReady(Promise.resolve(v5Module), mod => { resolvedV5 = mod })
    expect(resolvedV5).toBe(v5Module)

    // Already-initialized synchronous module
    const syncMod = { Mat: class {} }
    let resolvedSync: unknown
    await paddleOnnx.createCvReady(syncMod, mod => { resolvedSync = mod })
    expect(resolvedSync).toBe(syncMod)
  })
})
