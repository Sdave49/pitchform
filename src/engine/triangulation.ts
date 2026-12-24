import {
  cross3,
  dot3,
  mat3MulVec,
  mat3Transpose,
  norm3,
  normalize3,
  smallestRightSingularVector,
  sub3,
  vec3,
} from './math3d'
import type { Vec3 } from './math3d'
import { projectWorldPoint } from './stereoCalibration'
import type { CalibratedCamera } from './stereoCalibration'
import type { LandmarkSample, RecordedFrame } from '../types/report'

export interface TriangulatedPoint3D {
  point: Vec3
  reprojErrorAPx: number
  reprojErrorBPx: number
  meanReprojErrorPx: number
  /** Shortest 3D Euclidean gap between the two back-projected camera rays (millimeters). */
  rayMissMm: number
  confidence: number
}

export interface TriangulatedFrame3D {
  timestampMs: number
  /** 33 metric 3D landmarks in meters (null if occluded or failed cheirality/reprojection gate). */
  joints: Array<Vec3 | null>
  jointConfidences: number[]
  meanReprojErrorPx: number
  meanRayMissMm: number
  validJointCount: number
}

export interface DualTriangulationResult {
  frames: TriangulatedFrame3D[]
  meanReprojErrorPx: number
  p95ReprojErrorPx: number
  meanRayMissMm: number
  validFrameRatio: number
}

export interface DualTriangulationOptions {
  /** Time offset in seconds such that t_camB = t_camA + offsetSec. */
  offsetSec: number
  minVisibility?: number
  /** Reject triangulated joints whose mean reprojection error exceeds this threshold (px). */
  maxReprojErrorPx?: number
}

function computeRayMissMm(
  camA: CalibratedCamera,
  uA: number,
  vA: number,
  camB: CalibratedCamera,
  uB: number,
  vB: number,
): number {
  const dirACam = normalize3(mat3MulVec(camA.intrinsics.KInv, vec3(uA, vA, 1)))
  const dirBCam = normalize3(mat3MulVec(camB.intrinsics.KInv, vec3(uB, vB, 1)))
  const dA = mat3MulVec(mat3Transpose(camA.R), dirACam)
  const dB = mat3MulVec(mat3Transpose(camB.R), dirBCam)
  const diff = sub3(camB.centerWorld, camA.centerWorld)
  const n = cross3(dA, dB)
  const nLen = norm3(n)
  const distMeters = nLen > 1e-9 ? Math.abs(dot3(diff, n)) / nLen : norm3(cross3(diff, dA))
  return distMeters * 1000
}

/**
 * Confidence-weighted 2-view Linear DLT Triangulation via SVD with cheirality check,
 * per-camera pixel reprojection errors, and analytical 3D ray-miss distance (mm).
 */
export function triangulatePoint2View(
  camA: CalibratedCamera,
  uA: number,
  vA: number,
  visA: number,
  camB: CalibratedCamera,
  uB: number,
  vB: number,
  visB: number,
): TriangulatedPoint3D | null {
  if (
    !Number.isFinite(uA) ||
    !Number.isFinite(vA) ||
    !Number.isFinite(uB) ||
    !Number.isFinite(vB)
  ) {
    return null
  }

  const wA = Math.max(0.1, Math.min(1, Number.isFinite(visA) ? visA : 0.5))
  const wB = Math.max(0.1, Math.min(1, Number.isFinite(visB) ? visB : 0.5))

  const pA = camA.P
  const pB = camB.P

  const A: number[][] = [
    [
      wA * (uA * pA[2][0] - pA[0][0]),
      wA * (uA * pA[2][1] - pA[0][1]),
      wA * (uA * pA[2][2] - pA[0][2]),
      wA * (uA * pA[2][3] - pA[0][3]),
    ],
    [
      wA * (vA * pA[2][0] - pA[1][0]),
      wA * (vA * pA[2][1] - pA[1][1]),
      wA * (vA * pA[2][2] - pA[1][2]),
      wA * (vA * pA[2][3] - pA[1][3]),
    ],
    [
      wB * (uB * pB[2][0] - pB[0][0]),
      wB * (uB * pB[2][1] - pB[0][1]),
      wB * (uB * pB[2][2] - pB[0][2]),
      wB * (uB * pB[2][3] - pB[0][3]),
    ],
    [
      wB * (vB * pB[2][0] - pB[1][0]),
      wB * (vB * pB[2][1] - pB[1][1]),
      wB * (vB * pB[2][2] - pB[1][2]),
      wB * (vB * pB[2][3] - pB[1][3]),
    ],
  ]

  const xH = smallestRightSingularVector(A)
  if (xH.length !== 4 || Math.abs(xH[3]) < 1e-10) return null

  const pt = vec3(xH[0] / xH[3], xH[1] / xH[3], xH[2] / xH[3])
  if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y) || !Number.isFinite(pt.z)) {
    return null
  }

  // Cheirality check: reconstructed point must lie strictly in front of both cameras
  const projA = projectWorldPoint(camA.intrinsics, camA.R, camA.t, pt)
  const projB = projectWorldPoint(camB.intrinsics, camB.R, camB.t, pt)
  if (!projA || !projB) return null

  const reprojErrorAPx = Math.hypot(projA.u - uA, projA.v - vA)
  const reprojErrorBPx = Math.hypot(projB.u - uB, projB.v - vB)
  const meanReprojErrorPx = (reprojErrorAPx + reprojErrorBPx) / 2
  const rayMissMm = computeRayMissMm(camA, uA, vA, camB, uB, vB)

  return {
    point: pt,
    reprojErrorAPx,
    reprojErrorBPx,
    meanReprojErrorPx,
    rayMissMm,
    confidence: Math.sqrt(wA * wB),
  }
}

function interpolateLandmarksAtMs(
  frames: readonly RecordedFrame[],
  targetMs: number,
  maxGapMs = 120,
): LandmarkSample[] | null {
  const n = frames.length
  if (n === 0) return null
  if (targetMs < frames[0].timestampMs - 5 || targetMs > frames[n - 1].timestampMs + 5) {
    return null
  }
  if (targetMs <= frames[0].timestampMs) return frames[0].landmarks
  if (targetMs >= frames[n - 1].timestampMs) return frames[n - 1].landmarks

  let lo = 0
  let hi = n - 1
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1
    if (frames[mid].timestampMs <= targetMs) lo = mid
    else hi = mid
  }

  const f0 = frames[lo]
  const f1 = frames[hi]
  const dt = f1.timestampMs - f0.timestampMs
  if (dt > maxGapMs) return null
  if (dt <= 1e-6) return f0.landmarks

  const alpha = (targetMs - f0.timestampMs) / dt
  const count = Math.min(f0.landmarks.length, f1.landmarks.length)
  const out: LandmarkSample[] = new Array(count)
  for (let i = 0; i < count; i += 1) {
    const a = f0.landmarks[i]
    const b = f1.landmarks[i]
    out[i] = {
      x: a.x + (b.x - a.x) * alpha,
      y: a.y + (b.y - a.y) * alpha,
      z: a.z + (b.z - a.z) * alpha,
      visibility: Math.min(a.visibility, b.visibility),
    }
  }
  return out
}

/**
 * Triangulates two asynchronously captured phone sequences (e.g. 120 fps iPhone + 60 fps Android)
 * aligned by `offsetSec` (t_camB = t_camA + offsetSec) into metric 3D trajectories.
 */
export function triangulateDualCapture(
  framesA: readonly RecordedFrame[],
  framesB: readonly RecordedFrame[],
  camA: CalibratedCamera,
  camB: CalibratedCamera,
  options: DualTriangulationOptions,
): DualTriangulationResult {
  const minVis = options.minVisibility ?? 0.35
  const maxReproj = options.maxReprojErrorPx ?? 25
  const offsetMs = options.offsetSec * 1000

  const outFrames: TriangulatedFrame3D[] = []
  const allReproj: number[] = []
  let rayMissSum = 0
  let rayMissCount = 0
  let framesWithData = 0

  for (const frameA of framesA) {
    const targetBMs = frameA.timestampMs + offsetMs
    const lmsB = interpolateLandmarksAtMs(framesB, targetBMs)
    if (!lmsB) continue

    const lmsA = frameA.landmarks
    const count = Math.min(lmsA.length, lmsB.length)
    const joints: Array<Vec3 | null> = new Array(count).fill(null)
    const confs: number[] = new Array(count).fill(0)

    let frameReprojSum = 0
    let frameRaySum = 0
    let validCount = 0

    for (let i = 0; i < count; i += 1) {
      const a = lmsA[i]
      const b = lmsB[i]
      if (!a || !b || a.visibility < minVis || b.visibility < minVis) continue

      const uA = a.x * camA.intrinsics.width
      const vA = a.y * camA.intrinsics.height
      const uB = b.x * camB.intrinsics.width
      const vB = b.y * camB.intrinsics.height

      const tri = triangulatePoint2View(camA, uA, vA, a.visibility, camB, uB, vB, b.visibility)
      if (!tri || tri.meanReprojErrorPx > maxReproj) continue

      joints[i] = tri.point
      confs[i] = tri.confidence
      frameReprojSum += tri.meanReprojErrorPx
      frameRaySum += tri.rayMissMm
      allReproj.push(tri.meanReprojErrorPx)
      rayMissSum += tri.rayMissMm
      rayMissCount += 1
      validCount += 1
    }

    if (validCount > 0) framesWithData += 1
    outFrames.push({
      timestampMs: frameA.timestampMs,
      joints,
      jointConfidences: confs,
      meanReprojErrorPx: validCount > 0 ? Math.round((frameReprojSum / validCount) * 100) / 100 : 0,
      meanRayMissMm: validCount > 0 ? Math.round((frameRaySum / validCount) * 10) / 10 : 0,
      validJointCount: validCount,
    })
  }

  allReproj.sort((a, b) => a - b)
  const meanReprojErrorPx =
    allReproj.length > 0
      ? Math.round((allReproj.reduce((s, v) => s + v, 0) / allReproj.length) * 100) / 100
      : 0
  const p95ReprojErrorPx =
    allReproj.length > 0
      ? Math.round(allReproj[Math.min(allReproj.length - 1, Math.floor(allReproj.length * 0.95))] * 100) / 100
      : 0

  return {
    frames: outFrames,
    meanReprojErrorPx,
    p95ReprojErrorPx,
    meanRayMissMm: rayMissCount > 0 ? Math.round((rayMissSum / rayMissCount) * 10) / 10 : 0,
    validFrameRatio:
      outFrames.length > 0 ? Math.round((framesWithData / outFrames.length) * 1000) / 1000 : 0,
  }
}