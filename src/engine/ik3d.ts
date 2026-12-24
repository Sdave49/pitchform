import { zeroPhaseButterworth1D } from './butterworth'
import { POSE_LANDMARK } from './landmarks'
import { add3, dist3, scale3, sub3, vec3 } from './math3d'
import type { Vec3 } from './math3d'
import type { TriangulatedFrame3D } from './triangulation'

export type WorldUpAxis = 'y' | 'z'

export interface RigidSegmentDef {
  id: string
  a: number
  b: number
}

export interface AnthropometricLengths {
  pelvisWidthM: number | null
  leftFemurM: number | null
  rightFemurM: number | null
  leftTibiaM: number | null
  rightTibiaM: number | null
  shoulderWidthM: number | null
  leftFootM: number | null
  rightFootM: number | null
}

export interface BoneStabilityStat {
  segmentId: string
  targetLengthMm: number
  rawLengthSdMm: number
  ikLengthSdMm: number
}

export interface Ik3dResult {
  frames: TriangulatedFrame3D[]
  segmentLengths: AnthropometricLengths
  stabilityAblation: BoneStabilityStat[]
  meanJointAdjustmentMm: number
  sampleRateHz: number
}

export interface Ik3dOptions {
  cutoffHz?: number
  fallbackFps?: number
  upAxis?: WorldUpAxis
  iterations?: number
}

const RIGID_SEGMENTS: readonly RigidSegmentDef[] = [
  { id: 'pelvis_width', a: POSE_LANDMARK.LEFT_HIP, b: POSE_LANDMARK.RIGHT_HIP },
  { id: 'left_femur', a: POSE_LANDMARK.LEFT_HIP, b: POSE_LANDMARK.LEFT_KNEE },
  { id: 'right_femur', a: POSE_LANDMARK.RIGHT_HIP, b: POSE_LANDMARK.RIGHT_KNEE },
  { id: 'left_tibia', a: POSE_LANDMARK.LEFT_KNEE, b: POSE_LANDMARK.LEFT_ANKLE },
  { id: 'right_tibia', a: POSE_LANDMARK.RIGHT_KNEE, b: POSE_LANDMARK.RIGHT_ANKLE },
  { id: 'shoulder_width', a: POSE_LANDMARK.LEFT_SHOULDER, b: POSE_LANDMARK.RIGHT_SHOULDER },
  { id: 'left_foot', a: POSE_LANDMARK.LEFT_HEEL, b: POSE_LANDMARK.LEFT_FOOT_INDEX },
  { id: 'right_foot', a: POSE_LANDMARK.RIGHT_HEEL, b: POSE_LANDMARK.RIGHT_FOOT_INDEX },
]

function round2(v: number): number {
  if (!Number.isFinite(v)) return 0
  const r = Math.round(v * 100) / 100
  return Object.is(r, -0) ? 0 : r
}

function median(values: readonly number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = sorted.length >> 1
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

function stdDev(values: readonly number[]): number {
  if (values.length < 2) return 0
  const mean = values.reduce((s, v) => s + v, 0) / values.length
  const varSum = values.reduce((s, v) => s + (v - mean) * (v - mean), 0)
  return Math.sqrt(varSum / (values.length - 1))
}

function estimateRateHz(frames: readonly TriangulatedFrame3D[], fallbackFps: number): number {
  if (frames.length < 2) return fallbackFps > 0 ? fallbackFps : 60
  const dts: number[] = []
  for (let i = 1; i < frames.length; i += 1) {
    const dt = frames[i].timestampMs - frames[i - 1].timestampMs
    if (Number.isFinite(dt) && dt > 0.5 && dt < 250) dts.push(dt)
  }
  const med = median(dts)
  if (med === null || med <= 0) return fallbackFps > 0 ? fallbackFps : 60
  return Math.max(10, Math.min(480, 1000 / med))
}

/**
 * Converts a 3D world point to OpenSim right-handed Y-up convention if calibration was on a Z-up floor.
 */
export function convertPointToYUp(pt: Vec3, upAxis: WorldUpAxis): Vec3 {
  if (upAxis === 'y') return { x: pt.x, y: pt.y, z: pt.z }
  // Floor plane Z = 0 with +Z pointing up -> rotate -90 deg about X: (x, y, z) -> (x, z, -y)
  return vec3(pt.x, pt.z, -pt.y)
}

function collectSegmentLengths(
  frames: readonly TriangulatedFrame3D[],
  aIdx: number,
  bIdx: number,
): number[] {
  const out: number[] = []
  for (const frame of frames) {
    const a = frame.joints[aIdx]
    const b = frame.joints[bIdx]
    if (!a || !b) continue
    const d = dist3(a, b)
    if (Number.isFinite(d) && d > 0.04 && d < 1.2) {
      out.push(d)
    }
  }
  return out
}

/**
 * Applies zero-phase 4th-order Butterworth 3D smoothing followed by confidence-weighted
 * constant-bone-length rigid IK projection so femur, tibia, and pelvis lengths remain rigid.
 */
export function solveRigidBoneLengthIk3d(
  rawFrames: readonly TriangulatedFrame3D[],
  options: Ik3dOptions = {},
): Ik3dResult {
  const cutoffHz = options.cutoffHz ?? 10
  const fallbackFps = options.fallbackFps ?? 60
  const upAxis = options.upAxis ?? 'y'
  const iterations = Math.max(8, options.iterations ?? 24)

  const n = rawFrames.length
  if (n === 0) {
    return {
      frames: [],
      segmentLengths: {
        pelvisWidthM: null,
        leftFemurM: null,
        rightFemurM: null,
        leftTibiaM: null,
        rightTibiaM: null,
        shoulderWidthM: null,
        leftFootM: null,
        rightFootM: null,
      },
      stabilityAblation: [],
      meanJointAdjustmentMm: 0,
      sampleRateHz: fallbackFps,
    }
  }

  const jointCount = rawFrames[0].joints.length
  const sampleRateHz = estimateRateHz(rawFrames, fallbackFps)

  // Step 1: Convert to Y-up and preserve raw copy for ablation comparison
  const yUpRaw: TriangulatedFrame3D[] = rawFrames.map((f) => ({
    timestampMs: f.timestampMs,
    joints: f.joints.map((pt) => (pt ? convertPointToYUp(pt, upAxis) : null)),
    jointConfidences: [...f.jointConfidences],
    meanReprojErrorPx: f.meanReprojErrorPx,
    meanRayMissMm: f.meanRayMissMm,
    validJointCount: f.validJointCount,
  }))

  // Step 2: Zero-phase 4th-order Butterworth smoothing per 3D joint axis
  const smoothedJoints: Array<Array<Vec3 | null>> = yUpRaw.map((f) =>
    f.joints.map((pt) => (pt ? { ...pt } : null)),
  )

  if (n >= 6) {
    for (let j = 0; j < jointCount; j += 1) {
      const xs = new Array<number>(n)
      const ys = new Array<number>(n)
      const zs = new Array<number>(n)
      let validCount = 0

      for (let fi = 0; fi < n; fi += 1) {
        const pt = yUpRaw[fi].joints[j]
        if (pt) {
          xs[fi] = pt.x
          ys[fi] = pt.y
          zs[fi] = pt.z
          validCount += 1
        } else {
          xs[fi] = Number.NaN
          ys[fi] = Number.NaN
          zs[fi] = Number.NaN
        }
      }

      if (validCount < 3) continue
      const fx = zeroPhaseButterworth1D(xs, sampleRateHz, cutoffHz)
      const fy = zeroPhaseButterworth1D(ys, sampleRateHz, cutoffHz)
      const fz = zeroPhaseButterworth1D(zs, sampleRateHz, cutoffHz)

      for (let fi = 0; fi < n; fi += 1) {
        if (yUpRaw[fi].joints[j] !== null) {
          smoothedJoints[fi][j] = vec3(fx[fi], fy[fi], fz[fi])
        }
      }
    }
  }

  // Step 3: Estimate rigid anthropometric bone lengths (median across clip)
  const targetLengths = new Map<string, number>()
  const rawSdMap = new Map<string, number>()

  for (const seg of RIGID_SEGMENTS) {
    const rawSamples = collectSegmentLengths(yUpRaw, seg.a, seg.b)
    const med = median(rawSamples)
    if (med !== null) {
      targetLengths.set(seg.id, med)
      rawSdMap.set(seg.id, stdDev(rawSamples) * 1000)
    }
  }

  // Step 4: Constrained least-squares rigid-body IK per frame
  const ikFrames: TriangulatedFrame3D[] = []
  let totalDispMm = 0
  let dispCount = 0

  for (let fi = 0; fi < n; fi += 1) {
    const obs = smoothedJoints[fi]
    const confs = yUpRaw[fi].jointConfidences
    const pts: Array<Vec3 | null> = obs.map((pt) => (pt ? { ...pt } : null))

    const fidelityPasses = Math.floor(iterations * 0.6)

    for (let it = 0; it < iterations; it += 1) {
      for (const seg of RIGID_SEGMENTS) {
        const targetLen = targetLengths.get(seg.id)
        if (targetLen === undefined) continue
        const pa = pts[seg.a]
        const pb = pts[seg.b]
        if (!pa || !pb) continue

        const d = sub3(pb, pa)
        const curLen = Math.hypot(d.x, d.y, d.z)
        if (curLen < 1e-6) continue

        const err = curLen - targetLen
        const wA = 1 / Math.max(0.15, confs[seg.a] ?? 0.5)
        const wB = 1 / Math.max(0.15, confs[seg.b] ?? 0.5)
        const denom = wA + wB
        const dir = scale3(d, 1 / curLen)

        pts[seg.a] = add3(pa, scale3(dir, (err * wA) / denom))
        pts[seg.b] = sub3(pb, scale3(dir, (err * wB) / denom))
      }

      // Data-fidelity anchor pull during initial passes keeps skeleton centered on observations;
      // final passes enforce pure exact rigid bone-length constraints.
      if (it < fidelityPasses) {
        const alpha = 0.08 * (1 - it / fidelityPasses)
        for (let j = 0; j < jointCount; j += 1) {
          const cur = pts[j]
          const ref = obs[j]
          if (!cur || !ref) continue
          const c = Math.max(0.15, Math.min(1, confs[j] ?? 0.5))
          const w = alpha * c
          pts[j] = vec3(
            cur.x + (ref.x - cur.x) * w,
            cur.y + (ref.y - cur.y) * w,
            cur.z + (ref.z - cur.z) * w,
          )
        }
      }
    }

    for (let j = 0; j < jointCount; j += 1) {
      const a = pts[j]
      const b = obs[j]
      if (a && b) {
        totalDispMm += dist3(a, b) * 1000
        dispCount += 1
      }
    }

    ikFrames.push({
      timestampMs: yUpRaw[fi].timestampMs,
      joints: pts,
      jointConfidences: [...confs],
      meanReprojErrorPx: yUpRaw[fi].meanReprojErrorPx,
      meanRayMissMm: yUpRaw[fi].meanRayMissMm,
      validJointCount: yUpRaw[fi].validJointCount,
    })
  }

  // Step 5: Compute quantitative Bone-Length Stability Ablation (Raw vs. IK)
  const stabilityAblation: BoneStabilityStat[] = []
  for (const seg of RIGID_SEGMENTS) {
    const targetLen = targetLengths.get(seg.id)
    if (targetLen === undefined) continue
    const ikSamples = collectSegmentLengths(ikFrames, seg.a, seg.b)
    stabilityAblation.push({
      segmentId: seg.id,
      targetLengthMm: round2(targetLen * 1000),
      rawLengthSdMm: round2(rawSdMap.get(seg.id) ?? 0),
      ikLengthSdMm: round2(stdDev(ikSamples) * 1000),
    })
  }

  const getLen = (id: string): number | null => {
    const v = targetLengths.get(id)
    return v !== undefined ? Math.round(v * 10000) / 10000 : null
  }

  return {
    frames: ikFrames,
    segmentLengths: {
      pelvisWidthM: getLen('pelvis_width'),
      leftFemurM: getLen('left_femur'),
      rightFemurM: getLen('right_femur'),
      leftTibiaM: getLen('left_tibia'),
      rightTibiaM: getLen('right_tibia'),
      shoulderWidthM: getLen('shoulder_width'),
      leftFootM: getLen('left_foot'),
      rightFootM: getLen('right_foot'),
    },
    stabilityAblation,
    meanJointAdjustmentMm: dispCount > 0 ? round2(totalDispMm / dispCount) : 0,
    sampleRateHz: round2(sampleRateHz),
  }
}