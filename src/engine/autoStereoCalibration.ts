import { fftRadix2 } from './audioSync'
import { POSE_LANDMARK } from './landmarks'
import {
  add3,
  cross3,
  dist3,
  dot3,
  lerp3,
  mat3Det,
  mat3Identity,
  mat3Mul,
  mat3MulVec,
  mat3Transpose,
  norm3,
  normalize3,
  projectToSO3,
  rodriguesToMat3,
  scale3,
  skew3,
  smallestRightSingularVector,
  solveLinearSystem,
  sub3,
  svd3x3,
  vec3,
} from './math3d'
import type { Mat3, Vec3 } from './math3d'
import { buildProjectionMatrix, projectWorldPoint } from './stereoCalibration'
import type { CalibratedCamera, CameraIntrinsics, StereoRigCalibration } from './stereoCalibration'
import { triangulateDualCapture, triangulatePoint2View } from './triangulation'
import type { LandmarkSample, RecordedFrame } from '../types/report'

export interface MotionSyncResult {
  /** Offset in seconds such that t_camB = t_camA + offsetSec. */
  offsetSec: number
  peakCorrelation: number
  confidence: 'locked' | 'weak' | 'failed'
  note: string
}

export interface AutoStereoOptions {
  /** Initial time offset in seconds such that t_camB = t_camA + offsetSec. */
  offsetSec: number
  /** Athlete standing height in meters (sets metric scale via rigid anthropometric ratios). */
  athleteHeightM?: number
  /** Refine continuous sub-frame time offset via reprojection error minimization (default true). */
  refineTimeOffset?: boolean
  /** Jointly refine both phone focal lengths during Bundle Adjustment to absorb EIS crop (default true). */
  refineFocalLength?: boolean
  minVisibility?: number
}

export interface AutoStereoCalibrationResult {
  rig: StereoRigCalibration
  initMethod: 'procrustes_3d' | 'essential_ransac'
  refinedOffsetSec: number
  offsetAdjustmentMs: number
  meanAngularErrorMrad: number
  worstCamAngularErrorMrad: number
  estimatedFovADeg: number
  estimatedFovBDeg: number
  inlierRatio: number
  totalCorrespondences: number
  phoneHeightDiffM: number
  scaleMetersPerUnit: number
  note: string
}

interface ObsPair {
  uA: number
  vA: number
  uB: number
  vB: number
  weight: number
}

const CALIBRATION_JOINT_INDICES: readonly number[] = [
  POSE_LANDMARK.NOSE,
  POSE_LANDMARK.LEFT_SHOULDER,
  POSE_LANDMARK.RIGHT_SHOULDER,
  POSE_LANDMARK.LEFT_HIP,
  POSE_LANDMARK.RIGHT_HIP,
  POSE_LANDMARK.LEFT_KNEE,
  POSE_LANDMARK.RIGHT_KNEE,
  POSE_LANDMARK.LEFT_ANKLE,
  POSE_LANDMARK.RIGHT_ANKLE,
  POSE_LANDMARK.LEFT_HEEL,
  POSE_LANDMARK.RIGHT_HEEL,
  POSE_LANDMARK.LEFT_FOOT_INDEX,
  POSE_LANDMARK.RIGHT_FOOT_INDEX,
]

function median(values: readonly number[]): number | null {
  if (values.length === 0) return null
  const s = [...values].sort((a, b) => a - b)
  const mid = s.length >> 1
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null
  const s = [...values].sort((a, b) => a - b)
  const idx = Math.min(s.length - 1, Math.max(0, Math.floor((s.length - 1) * p)))
  return s[idx]
}

function nextPow2(n: number): number {
  let p = 1
  while (p < n) p <<= 1
  return p
}

function scaleIntrinsicsFocal(base: CameraIntrinsics, focalScale: number): CameraIntrinsics {
  const s = Math.max(0.68, Math.min(1.48, focalScale))
  const fx = base.fx * s
  const fy = base.fy * s
  const cx = base.cx
  const cy = base.cy
  const K: Mat3 = [
    [fx, 0, cx],
    [0, fy, cy],
    [0, 0, 1],
  ]
  const KInv: Mat3 = [
    [1 / fx, 0, -cx / fx],
    [0, 1 / fy, -cy / fy],
    [0, 0, 1],
  ]
  return { width: base.width, height: base.height, fx, fy, cx, cy, K, KInv }
}

function intrinsicsToHorizontalFovDeg(intr: CameraIntrinsics): number {
  return Math.round(((2 * Math.atan(intr.width / (2 * intr.fx)) * 180) / Math.PI) * 10) / 10
}

function buildCalibratedCam(
  id: 'camA' | 'camB',
  intrinsics: CameraIntrinsics,
  R: Mat3,
  t: Vec3,
  rmsePx: number,
): CalibratedCamera {
  return {
    id,
    intrinsics,
    R,
    t,
    P: buildProjectionMatrix(intrinsics.K, R, t),
    centerWorld: scale3(mat3MulVec(mat3Transpose(R), t), -1),
    reprojectionRmsePx: Math.round(rmsePx * 100) / 100,
  }
}

function interpolateFrameAt(
  frames: readonly RecordedFrame[],
  targetMs: number,
  maxGapMs = 120,
): { landmarks: LandmarkSample[]; worldLandmarks: LandmarkSample[] | null } | null {
  const n = frames.length
  if (n === 0) return null
  if (targetMs < frames[0].timestampMs - 5 || targetMs > frames[n - 1].timestampMs + 5) return null
  if (targetMs <= frames[0].timestampMs) {
    return { landmarks: frames[0].landmarks, worldLandmarks: frames[0].worldLandmarks ?? null }
  }
  if (targetMs >= frames[n - 1].timestampMs) {
    return {
      landmarks: frames[n - 1].landmarks,
      worldLandmarks: frames[n - 1].worldLandmarks ?? null,
    }
  }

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
  if (dt <= 1e-6) {
    return { landmarks: f0.landmarks, worldLandmarks: f0.worldLandmarks ?? null }
  }

  const alpha = (targetMs - f0.timestampMs) / dt
  const interpArr = (aArr: readonly LandmarkSample[], bArr: readonly LandmarkSample[]) => {
    const len = Math.min(aArr.length, bArr.length)
    const out: LandmarkSample[] = new Array(len)
    for (let i = 0; i < len; i += 1) {
      const a = aArr[i]
      const b = bArr[i]
      out[i] = {
        x: a.x + (b.x - a.x) * alpha,
        y: a.y + (b.y - a.y) * alpha,
        z: a.z + (b.z - a.z) * alpha,
        visibility: Math.min(a.visibility, b.visibility),
      }
    }
    return out
  }

  const worldLandmarks =
    f0.worldLandmarks && f1.worldLandmarks && f0.worldLandmarks.length > 0 && f1.worldLandmarks.length > 0
      ? interpArr(f0.worldLandmarks, f1.worldLandmarks)
      : null

  return {
    landmarks: interpArr(f0.landmarks, f1.landmarks),
    worldLandmarks,
  }
}

// ============================================================================
// TIER 2: VERTICAL MOTION CROSS-CORRELATION SYNC (NO-AUDIO FALLBACK)
// ============================================================================

function extractVerticalMotionSignal(frames: readonly RecordedFrame[], sampleRateHz = 100): Float64Array {
  if (frames.length < 4) return new Float64Array(0)
  const t0 = frames[0].timestampMs
  const tEnd = frames[frames.length - 1].timestampMs
  const durSec = (tEnd - t0) / 1000
  if (durSec < 0.25) return new Float64Array(0)

  const numBins = Math.floor(durSec * sampleRateHz) + 1
  const rawY = new Float64Array(numBins)

  const bodyY = (lms: readonly LandmarkSample[]): number | null => {
    const lH = lms[POSE_LANDMARK.LEFT_HIP]
    const rH = lms[POSE_LANDMARK.RIGHT_HIP]
    const lS = lms[POSE_LANDMARK.LEFT_SHOULDER]
    const rS = lms[POSE_LANDMARK.RIGHT_SHOULDER]
    if (lH && rH && lH.visibility >= 0.3 && rH.visibility >= 0.3) return (lH.y + rH.y) / 2
    if (lS && rS && lS.visibility >= 0.3 && rS.visibility >= 0.3) return (lS.y + rS.y) / 2
    return null
  }

  let fi = 0
  let lastValid = 0.5
  for (let b = 0; b < numBins; b += 1) {
    const targetMs = t0 + (b * 1000) / sampleRateHz
    while (fi + 1 < frames.length && frames[fi + 1].timestampMs <= targetMs) {
      fi += 1
    }
    const y0 = bodyY(frames[fi].landmarks)
    const y1 = fi + 1 < frames.length ? bodyY(frames[fi + 1].landmarks) : y0
    if (y0 !== null && y1 !== null && fi + 1 < frames.length) {
      const dt = frames[fi + 1].timestampMs - frames[fi].timestampMs
      const alpha = dt > 1e-4 ? Math.max(0, Math.min(1, (targetMs - frames[fi].timestampMs) / dt)) : 0
      lastValid = y0 + (y1 - y0) * alpha
    } else if (y0 !== null) {
      lastValid = y0
    }
    rawY[b] = lastValid
  }

  const vel = new Float64Array(Math.max(0, numBins - 1))
  for (let i = 0; i < vel.length; i += 1) {
    vel[i] = rawY[i + 1] - rawY[i]
  }
  return vel
}

export function estimateMotionSyncOffset(
  framesA: readonly RecordedFrame[],
  framesB: readonly RecordedFrame[],
  maxOffsetSec = 6,
): MotionSyncResult {
  const rateHz = 100
  const sigA = extractVerticalMotionSignal(framesA, rateHz)
  const sigB = extractVerticalMotionSignal(framesB, rateHz)

  if (sigA.length < 20 || sigB.length < 20) {
    return {
      offsetSec: 0,
      peakCorrelation: 0,
      confidence: 'failed',
      note: 'Clips too short for vertical motion sync.',
    }
  }

  const meanA = sigA.reduce((s, v) => s + v, 0) / sigA.length
  const meanB = sigB.reduce((s, v) => s + v, 0) / sigB.length
  let eA = 0
  let eB = 0
  const a0 = new Float64Array(sigA.length)
  const b0 = new Float64Array(sigB.length)
  for (let i = 0; i < sigA.length; i += 1) {
    a0[i] = sigA[i] - meanA
    eA += a0[i] * a0[i]
  }
  for (let i = 0; i < sigB.length; i += 1) {
    b0[i] = sigB[i] - meanB
    eB += b0[i] * b0[i]
  }

  const denom = Math.sqrt(eA * eB)
  if (denom < 1e-10) {
    return {
      offsetSec: 0,
      peakCorrelation: 0,
      confidence: 'failed',
      note: 'Insufficient vertical movement detected to auto-sync clips.',
    }
  }

  const nFft = nextPow2(a0.length + b0.length)
  const reA = new Float64Array(nFft)
  const imA = new Float64Array(nFft)
  const reB = new Float64Array(nFft)
  const imB = new Float64Array(nFft)
  reA.set(a0)
  reB.set(b0)

  fftRadix2(reA, imA, false)
  fftRadix2(reB, imB, false)

  const reC = new Float64Array(nFft)
  const imC = new Float64Array(nFft)
  for (let k = 0; k < nFft; k += 1) {
    reC[k] = reA[k] * reB[k] + imA[k] * imB[k]
    imC[k] = reA[k] * imB[k] - imA[k] * reB[k]
  }
  fftRadix2(reC, imC, true)

  const maxLag = Math.min(Math.floor(maxOffsetSec * rateHz), Math.max(a0.length, b0.length) - 1)
  const corrAt = (lag: number) => reC[lag >= 0 ? lag : nFft + lag] / denom

  let bestLag = 0
  let bestVal = Number.NEGATIVE_INFINITY
  for (let lag = -maxLag; lag <= maxLag; lag += 1) {
    const v = corrAt(lag)
    if (v > bestVal) {
      bestVal = v
      bestLag = lag
    }
  }

  let refinedLag = bestLag
  if (bestLag > -maxLag && bestLag < maxLag) {
    const yL = corrAt(bestLag - 1)
    const y0 = bestVal
    const yR = corrAt(bestLag + 1)
    const curve = yL - 2 * y0 + yR
    if (Math.abs(curve) > 1e-12) {
      const delta = (0.5 * (yL - yR)) / curve
      if (Math.abs(delta) <= 1) refinedLag = bestLag + delta
    }
  }

  const startDeltaSec = (framesB[0].timestampMs - framesA[0].timestampMs) / 1000
  const offsetSec = Math.round((refinedLag / rateHz + startDeltaSec) * 1000) / 1000
  const peakCorrelation = Math.round(bestVal * 1000) / 1000

  let confidence: MotionSyncResult['confidence'] = 'failed'
  let note = 'Weak vertical motion match; verify alignment manually.'
  if (peakCorrelation >= 0.55) {
    confidence = 'locked'
    note = `Motion-trajectory sync locked (offset ${offsetSec >= 0 ? '+' : ''}${offsetSec.toFixed(3)}s, r=${peakCorrelation.toFixed(2)}).`
  } else if (peakCorrelation >= 0.32) {
    confidence = 'weak'
    note = `Moderate motion sync (offset ${offsetSec >= 0 ? '+' : ''}${offsetSec.toFixed(3)}s, r=${peakCorrelation.toFixed(2)}).`
  }

  return { offsetSec, peakCorrelation, confidence, note }
}

// ============================================================================
// STAGE 1: PER-CAMERA LINEAR 3D PLACEMENT + TRIMMED 3D PROCRUSTES (HUMANCALIB)
// ============================================================================

export function placeWorldSkeletonInCamera(
  landmarks2d: readonly LandmarkSample[],
  worldLandmarks: readonly LandmarkSample[],
  intrinsics: CameraIntrinsics,
  minVis = 0.45,
): Map<number, Vec3> | null {
  let a00 = 0
  let a02 = 0
  let a11 = 0
  let a12 = 0
  let a22 = 0
  let b0 = 0
  let b1 = 0
  let b2 = 0
  let count = 0

  for (const idx of CALIBRATION_JOINT_INDICES) {
    const p2 = landmarks2d[idx]
    const w3 = worldLandmarks[idx]
    if (!p2 || !w3 || p2.visibility < minVis || w3.visibility < minVis) continue
    const x = (p2.x * intrinsics.width - intrinsics.cx) / intrinsics.fx
    const y = (p2.y * intrinsics.height - intrinsics.cy) / intrinsics.fy
    const wt = Math.max(0.2, Math.min(1, p2.visibility))

    const rx = x * w3.z - w3.x
    const ry = y * w3.z - w3.y

    a00 += wt
    a02 += -wt * x
    a11 += wt
    a12 += -wt * y
    a22 += wt * (x * x + y * y)

    b0 += wt * rx
    b1 += wt * ry
    b2 += wt * (-x * rx - y * ry)
    count += 1
  }

  if (count < 6) return null

  const T = solveLinearSystem(
    [
      [a00, 0, a02],
      [0, a11, a12],
      [a02, a12, a22],
    ],
    [b0, b1, b2],
  )
  if (!T || !Number.isFinite(T[2]) || T[2] < 0.35 || T[2] > 25) return null

  const placed = new Map<number, Vec3>()
  for (const idx of CALIBRATION_JOINT_INDICES) {
    const p2 = landmarks2d[idx]
    const w3 = worldLandmarks[idx]
    if (!p2 || !w3 || p2.visibility < minVis || w3.visibility < minVis) continue
    const pt = vec3(w3.x + T[0], w3.y + T[1], w3.z + T[2])
    if (pt.z > 0.2) placed.set(idx, pt)
  }

  return placed.size >= 6 ? placed : null
}

export function solveRigidProcrustes3D(
  ptsA: readonly Vec3[],
  ptsB: readonly Vec3[],
): { R: Mat3; t: Vec3; rmseM: number } | null {
  const n = Math.min(ptsA.length, ptsB.length)
  if (n < 4) return null

  let muA = vec3(0, 0, 0)
  let muB = vec3(0, 0, 0)
  for (let i = 0; i < n; i += 1) {
    muA = add3(muA, ptsA[i])
    muB = add3(muB, ptsB[i])
  }
  muA = scale3(muA, 1 / n)
  muB = scale3(muB, 1 / n)

  const H: Mat3 = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ]
  for (let i = 0; i < n; i += 1) {
    const a = sub3(ptsA[i], muA)
    const b = sub3(ptsB[i], muB)
    H[0][0] += a.x * b.x
    H[0][1] += a.x * b.y
    H[0][2] += a.x * b.z
    H[1][0] += a.y * b.x
    H[1][1] += a.y * b.y
    H[1][2] += a.y * b.z
    H[2][0] += a.z * b.x
    H[2][1] += a.z * b.y
    H[2][2] += a.z * b.z
  }

  const { U, V } = svd3x3(H)
  let Vadj: Mat3 = [
    [V[0][0], V[0][1], V[0][2]],
    [V[1][0], V[1][1], V[1][2]],
    [V[2][0], V[2][1], V[2][2]],
  ]
  let R = mat3Mul(Vadj, mat3Transpose(U))
  if (mat3Det(R) < 0) {
    Vadj[0][2] = -Vadj[0][2]
    Vadj[1][2] = -Vadj[1][2]
    Vadj[2][2] = -Vadj[2][2]
    R = mat3Mul(Vadj, mat3Transpose(U))
  }
  R = projectToSO3(R)
  const t = sub3(muB, mat3MulVec(R, muA))

  let errSq = 0
  for (let i = 0; i < n; i += 1) {
    const d = sub3(add3(mat3MulVec(R, ptsA[i]), t), ptsB[i])
    errSq += dot3(d, d)
  }

  return { R, t, rmseM: Math.sqrt(errSq / n) }
}

function initializePoseViaProcrustes3D(
  framesA: readonly RecordedFrame[],
  framesB: readonly RecordedFrame[],
  intrA: CameraIntrinsics,
  intrB: CameraIntrinsics,
  offsetSec: number,
  minVis: number,
): { R: Mat3; tUnit: Vec3 } | null {
  const offsetMs = offsetSec * 1000
  const stride = Math.max(1, Math.floor(framesA.length / 40))

  const ptsA: Vec3[] = []
  const ptsB: Vec3[] = []

  for (let fi = 0; fi < framesA.length; fi += stride) {
    const fA = framesA[fi]
    if (!fA.worldLandmarks || fA.worldLandmarks.length === 0) continue
    const fB = interpolateFrameAt(framesB, fA.timestampMs + offsetMs)
    if (!fB || !fB.worldLandmarks) continue

    const placedA = placeWorldSkeletonInCamera(fA.landmarks, fA.worldLandmarks, intrA, minVis)
    const placedB = placeWorldSkeletonInCamera(fB.landmarks, fB.worldLandmarks, intrB, minVis)
    if (!placedA || !placedB) continue

    for (const [idx, pA] of placedA.entries()) {
      const pB = placedB.get(idx)
      if (!pB) continue
      ptsA.push(pA)
      ptsB.push(pB)
    }
  }

  if (ptsA.length < 18) return null

  const pass1 = solveRigidProcrustes3D(ptsA, ptsB)
  if (!pass1) return null

  const scored = ptsA.map((pA, i) => ({
    pA,
    pB: ptsB[i],
    err: dist3(add3(mat3MulVec(pass1.R, pA), pass1.t), ptsB[i]),
  }))
  scored.sort((a, b) => a.err - b.err)
  const keepCount = Math.max(12, Math.floor(scored.length * 0.7))
  const pass2 =
    solveRigidProcrustes3D(
      scored.slice(0, keepCount).map((s) => s.pA),
      scored.slice(0, keepCount).map((s) => s.pB),
    ) ?? pass1

  const tLen = norm3(pass2.t)
  if (tLen < 1e-4) return null
  return { R: pass2.R, tUnit: scale3(pass2.t, 1 / tLen) }
}

// ============================================================================
// FALLBACK INITIALIZER: 8-POINT RANSAC ESSENTIAL MATRIX (FOR 2D-ONLY CLIPS)
// ============================================================================

function computeEssential8PointFallback(
  pairs: readonly ObsPair[],
  intrA: CameraIntrinsics,
  intrB: CameraIntrinsics,
): { R: Mat3; tUnit: Vec3 } | null {
  if (pairs.length < 16) return null

  const normPairs = pairs.map((p) => ({
    xA: (p.uA - intrA.cx) / intrA.fx,
    yA: (p.vA - intrA.cy) / intrA.fy,
    xB: (p.uB - intrB.cx) / intrB.fx,
    yB: (p.vB - intrB.cy) / intrB.fy,
    obs: p,
  }))

  const solve8 = (sub: typeof normPairs): Mat3 | null => {
    const M = sub.map((p) => [
      p.xB * p.xA,
      p.xB * p.yA,
      p.xB,
      p.yB * p.xA,
      p.yB * p.yA,
      p.yB,
      p.xA,
      p.yA,
      1,
    ])
    const e = smallestRightSingularVector(M)
    if (e.length !== 9) return null
    const raw: Mat3 = [
      [e[0], e[1], e[2]],
      [e[3], e[4], e[5]],
      [e[6], e[7], e[8]],
    ]
    const { U, V } = svd3x3(raw)
    const d: Mat3 = [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 0],
    ]
    return mat3Mul(U, mat3Mul(d, mat3Transpose(V)))
  }

  let seed = 424242
  const randInt = (m: number) => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return seed % m
  }

  const avgF = (intrA.fx + intrB.fx) / 2
  const threshRad = 18 / avgF
  let bestE: Mat3 | null = null
  let bestInliers: typeof normPairs = []

  for (let it = 0; it < 160; it += 1) {
    const idxs = new Set<number>()
    while (idxs.size < 8) idxs.add(randInt(normPairs.length))
    const sample = Array.from(idxs, (i) => normPairs[i])
    const E = solve8(sample)
    if (!E) continue

    const inliers: typeof normPairs = []
    for (const p of normPairs) {
      const eaX = E[0][0] * p.xA + E[0][1] * p.yA + E[0][2]
      const eaY = E[1][0] * p.xA + E[1][1] * p.yA + E[1][2]
      const eaZ = E[2][0] * p.xA + E[2][1] * p.yA + E[2][2]
      const etbX = E[0][0] * p.xB + E[1][0] * p.yB + E[2][0]
      const etbY = E[0][1] * p.xB + E[1][1] * p.yB + E[2][1]
      const err =
        Math.abs(p.xB * eaX + p.yB * eaY + eaZ) /
        Math.sqrt(Math.max(1e-18, eaX * eaX + eaY * eaY + etbX * etbX + etbY * etbY))
      if (err < threshRad) inliers.push(p)
    }
    if (inliers.length > bestInliers.length) {
      bestInliers = inliers
      bestE = E
    }
  }

  if (!bestE || bestInliers.length < 12) return null
  const E = solve8(bestInliers) ?? bestE
  const { U, V } = svd3x3(E)
  const W: Mat3 = [
    [0, -1, 0],
    [1, 0, 0],
    [0, 0, 1],
  ]
  const R1 = projectToSO3(mat3Mul(U, mat3Mul(W, mat3Transpose(V))))
  const R2 = projectToSO3(mat3Mul(U, mat3Mul(mat3Transpose(W), mat3Transpose(V))))
  const tPos = normalize3(vec3(U[0][2], U[1][2], U[2][2]))
  const cands = [
    { R: R1, tUnit: tPos },
    { R: R1, tUnit: scale3(tPos, -1) },
    { R: R2, tUnit: tPos },
    { R: R2, tUnit: scale3(tPos, -1) },
  ]

  const camA = buildCalibratedCam('camA', intrA, mat3Identity(), vec3(0, 0, 0), 0)
  const testSet = bestInliers.slice(0, 60)
  let best = cands[0]
  let bestCount = -1
  let bestReproj = Number.POSITIVE_INFINITY

  for (const c of cands) {
    const camB = buildCalibratedCam('camB', intrB, c.R, c.tUnit, 0)
    let ok = 0
    let errSum = 0
    for (const p of testSet) {
      const tri = triangulatePoint2View(camA, p.obs.uA, p.obs.vA, p.obs.weight, camB, p.obs.uB, p.obs.vB, p.obs.weight)
      if (!tri) continue
      ok += 1
      errSum += tri.meanReprojErrorPx
    }
    const meanErr = ok > 0 ? errSum / ok : Number.POSITIVE_INFINITY
    if (ok > bestCount || (ok === bestCount && meanErr < bestReproj)) {
      bestCount = ok
      bestReproj = meanErr
      best = c
    }
  }

  return bestCount >= 8 ? best : null
}

// ============================================================================
// STAGE 2: 7-DOF VARIABLE-PROJECTION BUNDLE ADJUSTMENT + SUB-FRAME SYNC REFINER
// ============================================================================

function collectSyncedObsPairs(
  framesA: readonly RecordedFrame[],
  framesB: readonly RecordedFrame[],
  intrA: CameraIntrinsics,
  intrB: CameraIntrinsics,
  offsetSec: number,
  minVis: number,
  maxSamples = 180,
): ObsPair[] {
  const offsetMs = offsetSec * 1000
  const stride = Math.max(1, Math.floor(framesA.length / 32))
  const pairs: ObsPair[] = []

  for (let fi = 0; fi < framesA.length; fi += stride) {
    const fA = framesA[fi]
    const fB = interpolateFrameAt(framesB, fA.timestampMs + offsetMs)
    if (!fB) continue
    for (const jIdx of CALIBRATION_JOINT_INDICES) {
      const a = fA.landmarks[jIdx]
      const b = fB.landmarks[jIdx]
      if (!a || !b || a.visibility < minVis || b.visibility < minVis) continue
      pairs.push({
        uA: a.x * intrA.width,
        vA: a.y * intrA.height,
        uB: b.x * intrB.width,
        vB: b.y * intrB.height,
        weight: Math.sqrt(a.visibility * b.visibility),
      })
    }
  }

  if (pairs.length <= maxSamples) return pairs
  const step = pairs.length / maxSamples
  return Array.from({ length: maxSamples }, (_, i) => pairs[Math.floor(i * step)])
}

function tangentBasis(unitT: Vec3): [Vec3, Vec3] {
  const ref = Math.abs(unitT.x) < 0.8 ? vec3(1, 0, 0) : vec3(0, 1, 0)
  const b1 = normalize3(cross3(unitT, ref))
  const b2 = normalize3(cross3(unitT, b1))
  return [b1, b2]
}

function huberScale(residualAbs: number, delta: number): number {
  return residualAbs <= delta ? 1 : Math.sqrt(delta / residualAbs)
}

function runBundleAdjustmentLM(params: {
  initR: Mat3
  initTUnit: Vec3
  initLogSA?: number
  initLogSB?: number
  baseIntrA: CameraIntrinsics
  baseIntrB: CameraIntrinsics
  pairs: readonly ObsPair[]
  refineFocalLength: boolean
  maxIters?: number
}): {
  R: Mat3
  tUnit: Vec3
  logSA: number
  logSB: number
  intrA: CameraIntrinsics
  intrB: CameraIntrinsics
  meanAngularErrorMrad: number
  worstCamAngularErrorMrad: number
  inlierRatio: number
} {
  let R = projectToSO3(params.initR)
  let tUnit = normalize3(params.initTUnit)
  let logSA = params.initLogSA ?? 0
  let logSB = params.initLogSB ?? 0

  const dof = params.refineFocalLength ? 7 : 5
  const maxIters = params.maxIters ?? 24
  const huberDeltaRad = 0.02
  const focalPriorWeight = 0.004
  const pairs = params.pairs
  const normFxA = params.baseIntrA.fx
  const normFyA = params.baseIntrA.fy
  const normFxB = params.baseIntrB.fx
  const normFyB = params.baseIntrB.fy

  const evalResiduals = (cR: Mat3, cT: Vec3, sA: number, sB: number): number[] => {
    const iA = scaleIntrinsicsFocal(params.baseIntrA, Math.exp(sA))
    const iB = scaleIntrinsicsFocal(params.baseIntrB, Math.exp(sB))
    const camA = buildCalibratedCam('camA', iA, mat3Identity(), vec3(0, 0, 0), 0)
    const camB = buildCalibratedCam('camB', iB, cR, cT, 0)

    const out = new Array<number>(pairs.length * 4 + (params.refineFocalLength ? 2 : 0))
    for (let i = 0; i < pairs.length; i += 1) {
      const p = pairs[i]
      const tri = triangulatePoint2View(camA, p.uA, p.vA, p.weight, camB, p.uB, p.vB, p.weight)
      if (!tri) {
        out[i * 4] = 0.12
        out[i * 4 + 1] = 0.12
        out[i * 4 + 2] = 0.12
        out[i * 4 + 3] = 0.12
        continue
      }
      const pA = projectWorldPoint(iA, camA.R, camA.t, tri.point)
      const pB = projectWorldPoint(iB, camB.R, camB.t, tri.point)
      if (!pA || !pB) {
        out[i * 4] = 0.12
        out[i * 4 + 1] = 0.12
        out[i * 4 + 2] = 0.12
        out[i * 4 + 3] = 0.12
        continue
      }

      // Constant base-focal scaling eliminates denominator-shrinking bias on focal length
      const rxA = (pA.u - p.uA) / normFxA
      const ryA = (pA.v - p.vA) / normFyA
      const rxB = (pB.u - p.uB) / normFxB
      const ryB = (pB.v - p.vB) / normFyB

      const errA = Math.hypot(rxA, ryA)
      const errB = Math.hypot(rxB, ryB)
      const hA = huberScale(errA, huberDeltaRad) * p.weight
      const hB = huberScale(errB, huberDeltaRad) * p.weight

      out[i * 4] = rxA * hA
      out[i * 4 + 1] = ryA * hA
      out[i * 4 + 2] = rxB * hB
      out[i * 4 + 3] = ryB * hB
    }

    if (params.refineFocalLength) {
      out[pairs.length * 4] = focalPriorWeight * sA
      out[pairs.length * 4 + 1] = focalPriorWeight * sB
    }
    return out
  }

  let r = evalResiduals(R, tUnit, logSA, logSB)
  let cost = r.reduce((s, v) => s + v * v, 0)
  let lambda = 1e-3
  const eps = 1e-5

  for (let iter = 0; iter < maxIters; iter += 1) {
    if (cost < 1e-12) break
    const [b1, b2] = tangentBasis(tUnit)
    const m = r.length
    const J: number[][] = Array.from({ length: m }, () => new Array<number>(dof).fill(0))

    for (let k = 0; k < dof; k += 1) {
      let cR = R
      let cT = tUnit
      let cSA = logSA
      let cSB = logSB
      if (k < 3) {
        cR = mat3Mul(rodriguesToMat3(vec3(k === 0 ? eps : 0, k === 1 ? eps : 0, k === 2 ? eps : 0)), R)
      } else if (k === 3) {
        cT = normalize3(add3(tUnit, scale3(b1, eps)))
      } else if (k === 4) {
        cT = normalize3(add3(tUnit, scale3(b2, eps)))
      } else if (k === 5) {
        cSA = logSA + eps
      } else {
        cSB = logSB + eps
      }
      const rp = evalResiduals(cR, cT, cSA, cSB)
      for (let i = 0; i < m; i += 1) J[i][k] = (rp[i] - r[i]) / eps
    }

    const H: number[][] = Array.from({ length: dof }, () => new Array<number>(dof).fill(0))
    const g = new Array<number>(dof).fill(0)
    for (let i = 0; i < m; i += 1) {
      for (let a = 0; a < dof; a += 1) {
        g[a] -= J[i][a] * r[i]
        for (let b = a; b < dof; b += 1) H[a][b] += J[i][a] * J[i][b]
      }
    }
    for (let a = 0; a < dof; a += 1) {
      for (let b = 0; b < a; b += 1) H[a][b] = H[b][a]
      H[a][a] += lambda * Math.max(1e-6, H[a][a])
    }

    const delta = solveLinearSystem(H, g)
    if (!delta) {
      lambda *= 10
      continue
    }

    const nextR = projectToSO3(mat3Mul(rodriguesToMat3(vec3(delta[0], delta[1], delta[2])), R))
    const nextT = normalize3(add3(tUnit, add3(scale3(b1, delta[3]), scale3(b2, delta[4]))))
    const nextSA = params.refineFocalLength ? Math.max(-0.35, Math.min(0.35, logSA + delta[5])) : 0
    const nextSB = params.refineFocalLength ? Math.max(-0.35, Math.min(0.35, logSB + delta[6])) : 0

    const nextRVec = evalResiduals(nextR, nextT, nextSA, nextSB)
    const nextCost = nextRVec.reduce((s, v) => s + v * v, 0)

    if (nextCost < cost) {
      const improvement = cost - nextCost
      R = nextR
      tUnit = nextT
      logSA = nextSA
      logSB = nextSB
      r = nextRVec
      cost = nextCost
      lambda = Math.max(1e-7, lambda * 0.35)
      if (improvement < 1e-11) break
    } else {
      lambda *= 5
    }
  }

  const intrA = scaleIntrinsicsFocal(params.baseIntrA, Math.exp(logSA))
  const intrB = scaleIntrinsicsFocal(params.baseIntrB, Math.exp(logSB))
  const camA = buildCalibratedCam('camA', intrA, mat3Identity(), vec3(0, 0, 0), 0)
  const camB = buildCalibratedCam('camB', intrB, R, tUnit, 0)

  const errAmrad: number[] = []
  const errBmrad: number[] = []
  let inlierCount = 0

  for (const p of pairs) {
    const tri = triangulatePoint2View(camA, p.uA, p.vA, p.weight, camB, p.uB, p.vB, p.weight)
    if (!tri) continue
    const eA = (tri.reprojErrorAPx / intrA.fx) * 1000
    const eB = (tri.reprojErrorBPx / intrB.fx) * 1000
    errAmrad.push(eA)
    errBmrad.push(eB)
    if ((eA + eB) / 2 <= 20) inlierCount += 1
  }

  const medA = median(errAmrad) ?? 99
  const medB = median(errBmrad) ?? 99
  const meanAngularErrorMrad = Math.round(((medA + medB) / 2) * 100) / 100
  const worstCamAngularErrorMrad = Math.round(Math.max(medA, medB) * 100) / 100
  const inlierRatio = pairs.length > 0 ? Math.round((inlierCount / pairs.length) * 1000) / 1000 : 0

  return {
    R,
    tUnit,
    logSA,
    logSB,
    intrA,
    intrB,
    meanAngularErrorMrad,
    worstCamAngularErrorMrad,
    inlierRatio,
  }
}

function refineOffsetByEpipolarError(
  framesA: readonly RecordedFrame[],
  framesB: readonly RecordedFrame[],
  intrA: CameraIntrinsics,
  intrB: CameraIntrinsics,
  R: Mat3,
  tUnit: Vec3,
  coarseOffsetSec: number,
  minVis: number,
): number {
  const E = mat3Mul(skew3(tUnit), R)

  const scoreOffset = (candOffsetSec: number): number => {
    const pairs = collectSyncedObsPairs(framesA, framesB, intrA, intrB, candOffsetSec, minVis, 120)
    if (pairs.length < 16) return 1e6
    const errs: number[] = []
    for (const p of pairs) {
      const xA = (p.uA - intrA.cx) / intrA.fx
      const yA = (p.vA - intrA.cy) / intrA.fy
      const xB = (p.uB - intrB.cx) / intrB.fx
      const yB = (p.vB - intrB.cy) / intrB.fy

      const eaX = E[0][0] * xA + E[0][1] * yA + E[0][2]
      const eaY = E[1][0] * xA + E[1][1] * yA + E[1][2]
      const eaZ = E[2][0] * xA + E[2][1] * yA + E[2][2]
      const etbX = E[0][0] * xB + E[1][0] * yB + E[2][0]
      const etbY = E[0][1] * xB + E[1][1] * yB + E[2][1]
      const denom = Math.sqrt(Math.max(1e-18, eaX * eaX + eaY * eaY + etbX * etbX + etbY * etbY))
      errs.push(Math.abs(xB * eaX + yB * eaY + eaZ) / denom)
    }
    return median(errs) ?? 1e6
  }

  let bestOff = coarseOffsetSec
  let bestErr = scoreOffset(coarseOffsetSec)
  for (let dMs = -80; dMs <= 80; dMs += 10) {
    if (dMs === 0) continue
    const cand = coarseOffsetSec + dMs / 1000
    const err = scoreOffset(cand)
    if (err < bestErr) {
      bestErr = err
      bestOff = cand
    }
  }

  const fineCenter = bestOff
  for (let dMs = -10; dMs <= 10; dMs += 2) {
    if (dMs === 0) continue
    const cand = fineCenter + dMs / 1000
    const err = scoreOffset(cand)
    if (err < bestErr) {
      bestErr = err
      bestOff = cand
    }
  }

  return Math.round(bestOff * 10000) / 10000
}

// ============================================================================
// MAIN ENTRYPOINT: ZERO-SETUP AUTO STEREO CALIBRATION
// ============================================================================

export function autoCalibrateStereoFromPoses(
  framesA: readonly RecordedFrame[],
  framesB: readonly RecordedFrame[],
  baseIntrinsicsA: CameraIntrinsics,
  baseIntrinsicsB: CameraIntrinsics,
  options: AutoStereoOptions,
): AutoStereoCalibrationResult | null {
  const minVis = options.minVisibility ?? 0.5
  const athleteHeightM =
    options.athleteHeightM && Number.isFinite(options.athleteHeightM) && options.athleteHeightM > 1.0
      ? options.athleteHeightM
      : 1.75
  const refineTimeOffset = options.refineTimeOffset !== false
  const refineFocalLength = options.refineFocalLength !== false

  const initialPairs = collectSyncedObsPairs(
    framesA,
    framesB,
    baseIntrinsicsA,
    baseIntrinsicsB,
    options.offsetSec,
    minVis,
    200,
  )
  if (initialPairs.length < 16) return null

  let initMethod: 'procrustes_3d' | 'essential_ransac' = 'procrustes_3d'
  let initPose = initializePoseViaProcrustes3D(
    framesA,
    framesB,
    baseIntrinsicsA,
    baseIntrinsicsB,
    options.offsetSec,
    minVis,
  )
  if (!initPose) {
    initMethod = 'essential_ransac'
    initPose = computeEssential8PointFallback(initialPairs, baseIntrinsicsA, baseIntrinsicsB)
  }
  if (!initPose) return null

  const baPass1 = runBundleAdjustmentLM({
    initR: initPose.R,
    initTUnit: initPose.tUnit,
    baseIntrA: baseIntrinsicsA,
    baseIntrB: baseIntrinsicsB,
    pairs: initialPairs,
    refineFocalLength,
    maxIters: 24,
  })

  let refinedOffsetSec = options.offsetSec
  let baFinal = baPass1
  let finalPairs = initialPairs

  if (refineTimeOffset) {
    const refined = refineOffsetByEpipolarError(
      framesA,
      framesB,
      baPass1.intrA,
      baPass1.intrB,
      baPass1.R,
      baPass1.tUnit,
      options.offsetSec,
      minVis,
    )
    if (Math.abs(refined - options.offsetSec) >= 0.001) {
      const updatedPairs = collectSyncedObsPairs(
        framesA,
        framesB,
        baseIntrinsicsA,
        baseIntrinsicsB,
        refined,
        minVis,
        200,
      )
      if (updatedPairs.length >= 16) {
        const baPass2 = runBundleAdjustmentLM({
          initR: baPass1.R,
          initTUnit: baPass1.tUnit,
          initLogSA: baPass1.logSA,
          initLogSB: baPass1.logSB,
          baseIntrA: baseIntrinsicsA,
          baseIntrB: baseIntrinsicsB,
          pairs: updatedPairs,
          refineFocalLength,
          maxIters: 24,
        })
        if (baPass2.meanAngularErrorMrad <= baPass1.meanAngularErrorMrad + 0.5) {
          refinedOffsetSec = refined
          baFinal = baPass2
          finalPairs = updatedPairs
        }
      }
    }
  }

  const unscaledA = buildCalibratedCam('camA', baFinal.intrA, mat3Identity(), vec3(0, 0, 0), 0)
  const unscaledB = buildCalibratedCam('camB', baFinal.intrB, baFinal.R, baFinal.tUnit, 0)

  const unscaledTri = triangulateDualCapture(framesA, framesB, unscaledA, unscaledB, {
    offsetSec: refinedOffsetSec,
    minVisibility: 0.4,
    maxReprojErrorPx: 35,
  })
  if (unscaledTri.frames.length === 0) return null

  const upSamples: Array<{ vec: Vec3; span: number }> = []
  const hipLines: Vec3[] = []
  const femurLens: number[] = []
  const tibiaLens: number[] = []
  const torsoLens: number[] = []
  const allJointsRaw: Vec3[] = []

  for (const f of unscaledTri.frames) {
    const lS = f.joints[POSE_LANDMARK.LEFT_SHOULDER]
    const rS = f.joints[POSE_LANDMARK.RIGHT_SHOULDER]
    const lH = f.joints[POSE_LANDMARK.LEFT_HIP]
    const rH = f.joints[POSE_LANDMARK.RIGHT_HIP]
    const lK = f.joints[POSE_LANDMARK.LEFT_KNEE]
    const rK = f.joints[POSE_LANDMARK.RIGHT_KNEE]
    const lA = f.joints[POSE_LANDMARK.LEFT_ANKLE]
    const rA = f.joints[POSE_LANDMARK.RIGHT_ANKLE]

    for (const pt of f.joints) {
      if (pt) allJointsRaw.push(pt)
    }

    if (lH && rH) hipLines.push(sub3(lH, rH))
    if (lH && lK) femurLens.push(dist3(lH, lK))
    if (rH && rK) femurLens.push(dist3(rH, rK))
    if (lK && lA) tibiaLens.push(dist3(lK, lA))
    if (rK && rA) tibiaLens.push(dist3(rK, rA))

    if (lS && rS && lH && rH) {
      const shMid = lerp3(lS, rS, 0.5)
      const hipMid = lerp3(lH, rH, 0.5)
      torsoLens.push(dist3(shMid, hipMid))
      if (lA && rA) {
        const ankMid = lerp3(lA, rA, 0.5)
        const v = sub3(shMid, ankMid)
        const sp = norm3(v)
        if (sp > 1e-4) upSamples.push({ vec: scale3(v, 1 / sp), span: sp })
      } else {
        const v = sub3(shMid, hipMid)
        const sp = norm3(v)
        if (sp > 1e-4) upSamples.push({ vec: scale3(v, 1 / sp), span: sp })
      }
    }
  }

  let upSum = vec3(0, -1, 0)
  if (upSamples.length > 0) {
    const sortedUp = [...upSamples].sort((a, b) => b.span - a.span)
    const topK = Math.max(1, Math.ceil(sortedUp.length * 0.45))
    upSum = vec3(0, 0, 0)
    for (let i = 0; i < topK; i += 1) upSum = add3(upSum, sortedUp[i].vec)
  }
  const yWorld = normalize3(upSum)
  if (norm3(yWorld) < 0.5) return null

  let hipSum = vec3(0, 0, 0)
  for (const h of hipLines) hipSum = add3(hipSum, h)
  let xRef = norm3(hipSum) > 1e-4 ? normalize3(hipSum) : normalize3(sub3(unscaledB.centerWorld, unscaledA.centerWorld))
  xRef = sub3(xRef, scale3(yWorld, dot3(xRef, yWorld)))
  if (norm3(xRef) < 0.2) {
    const fb = Math.abs(yWorld.x) < 0.8 ? vec3(1, 0, 0) : vec3(0, 0, 1)
    xRef = sub3(fb, scale3(yWorld, dot3(fb, yWorld)))
  }
  let xWorld = normalize3(xRef)
  let zWorld = normalize3(cross3(xWorld, yWorld))

  const personCenterRaw =
    allJointsRaw.length > 0
      ? scale3(
          allJointsRaw.reduce((acc, p) => add3(acc, p), vec3(0, 0, 0)),
          1 / allJointsRaw.length,
        )
      : vec3(0, 0, 2)
  const camAvgRaw = lerp3(unscaledA.centerWorld, unscaledB.centerWorld, 0.5)
  if (dot3(sub3(camAvgRaw, personCenterRaw), zWorld) < 0) {
    xWorld = scale3(xWorld, -1)
    zWorld = scale3(zWorld, -1)
  }

  const Rw: Mat3 = [
    [xWorld.x, xWorld.y, xWorld.z],
    [yWorld.x, yWorld.y, yWorld.z],
    [zWorld.x, zWorld.y, zWorld.z],
  ]

  const scaleEstimates: number[] = []
  const medFemur = median(femurLens)
  const medTibia = median(tibiaLens)
  const medTorso = median(torsoLens)
  if (medFemur && medFemur > 1e-5) scaleEstimates.push((0.245 * athleteHeightM) / medFemur)
  if (medTibia && medTibia > 1e-5) scaleEstimates.push((0.246 * athleteHeightM) / medTibia)
  if (medTorso && medTorso > 1e-5) scaleEstimates.push((0.3 * athleteHeightM) / medTorso)

  const scaleM = median(scaleEstimates)
  if (!scaleM || !Number.isFinite(scaleM) || scaleM <= 0) return null

  const footYs: number[] = []
  const personXs: number[] = []
  const personZs: number[] = []
  const footIndices = [
    POSE_LANDMARK.LEFT_HEEL,
    POSE_LANDMARK.RIGHT_HEEL,
    POSE_LANDMARK.LEFT_FOOT_INDEX,
    POSE_LANDMARK.RIGHT_FOOT_INDEX,
    POSE_LANDMARK.LEFT_ANKLE,
    POSE_LANDMARK.RIGHT_ANKLE,
  ]

  for (const f of unscaledTri.frames) {
    for (const idx of footIndices) {
      const pt = f.joints[idx]
      if (!pt) continue
      const pAligned = scale3(mat3MulVec(Rw, pt), scaleM)
      const soleOffset =
        idx === POSE_LANDMARK.LEFT_ANKLE || idx === POSE_LANDMARK.RIGHT_ANKLE ? 0.06 : 0.01
      footYs.push(pAligned.y - soleOffset)
    }
    const lH = f.joints[POSE_LANDMARK.LEFT_HIP]
    const rH = f.joints[POSE_LANDMARK.RIGHT_HIP]
    if (lH && rH) {
      const mid = scale3(mat3MulVec(Rw, lerp3(lH, rH, 0.5)), scaleM)
      personXs.push(mid.x)
      personZs.push(mid.z)
    }
  }

  const floorY = percentile(footYs, 0.05) ?? 0
  const centerX = median(personXs) ?? 0
  const centerZ = median(personZs) ?? 0
  const dw = vec3(-centerX, -floorY, -centerZ)

  const RwT = mat3Transpose(Rw)
  const finalRA = projectToSO3(mat3Mul(unscaledA.R, RwT))
  const finalTA = sub3(scale3(unscaledA.t, scaleM), mat3MulVec(finalRA, dw))
  const finalRB = projectToSO3(mat3Mul(unscaledB.R, RwT))
  const finalTB = sub3(scale3(unscaledB.t, scaleM), mat3MulVec(finalRB, dw))

  const camA = buildCalibratedCam('camA', baFinal.intrA, finalRA, finalTA, unscaledTri.meanReprojErrorPx)
  const camB = buildCalibratedCam('camB', baFinal.intrB, finalRB, finalTB, unscaledTri.meanReprojErrorPx)

  const baselineMeters = dist3(camA.centerWorld, camB.centerWorld)
  const lookA = normalize3(sub3(vec3(0, 0.9, 0), camA.centerWorld))
  const lookB = normalize3(sub3(vec3(0, 0.9, 0), camB.centerWorld))
  const convergenceAngleDeg =
    (Math.acos(Math.max(-1, Math.min(1, dot3(lookA, lookB)))) * 180) / Math.PI
  const phoneHeightDiffM = Math.abs(camA.centerWorld.y - camB.centerWorld.y)

  const estimatedFovADeg = intrinsicsToHorizontalFovDeg(baFinal.intrA)
  const estimatedFovBDeg = intrinsicsToHorizontalFovDeg(baFinal.intrB)
  const offsetAdjustmentMs = Math.round((refinedOffsetSec - options.offsetSec) * 10000) / 10

  let quality: StereoRigCalibration['quality'] = 'good'
  if (
    baFinal.worstCamAngularErrorMrad > 25 ||
    convergenceAngleDeg < 18 ||
    convergenceAngleDeg > 155
  ) {
    quality = 'poor'
  } else if (
    baFinal.worstCamAngularErrorMrad > 15 ||
    convergenceAngleDeg < 35 ||
    convergenceAngleDeg > 125
  ) {
    quality = 'warn'
  }

  const methodTag = initMethod === 'procrustes_3d' ? 'Procrustes3D + 7-DOF BA' : '8-Pt RANSAC + 7-DOF BA'
  const note = `${methodTag}: ${baFinal.worstCamAngularErrorMrad.toFixed(1)} mrad worst-cam error (${quality === 'good' ? '<=15 mrad PASS' : 'CHECK ALIGNMENT'}), ${convergenceAngleDeg.toFixed(1)} deg angle, ${phoneHeightDiffM.toFixed(2)} m height diff, FOV ${estimatedFovADeg.toFixed(1)}/${estimatedFovBDeg.toFixed(1)} deg.`

  const rig: StereoRigCalibration = {
    camA,
    camB,
    baselineMeters: Math.round(baselineMeters * 1000) / 1000,
    convergenceAngleDeg: Math.round(convergenceAngleDeg * 10) / 10,
    meanReprojectionRmsePx: Math.round(unscaledTri.meanReprojErrorPx * 100) / 100,
    quality,
    note,
  }

  return {
    rig,
    initMethod,
    refinedOffsetSec,
    offsetAdjustmentMs,
    meanAngularErrorMrad: baFinal.meanAngularErrorMrad,
    worstCamAngularErrorMrad: baFinal.worstCamAngularErrorMrad,
    estimatedFovADeg,
    estimatedFovBDeg,
    inlierRatio: baFinal.inlierRatio,
    totalCorrespondences: finalPairs.length,
    phoneHeightDiffM: Math.round(phoneHeightDiffM * 100) / 100,
    scaleMetersPerUnit: Math.round(scaleM * 1000) / 1000,
    note,
  }
}