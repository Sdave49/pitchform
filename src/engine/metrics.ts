import { CORE_LOWER_BODY_INDICES, POSE_LANDMARK } from './landmarks'
import type { CameraPlane, LandmarkSample, TrunkLeanDirection } from '../types/report'

export type LegSide = 'left' | 'right'

export interface NordicPoseMetrics {
  side: LegSide
  hipBreakDeg: number | null
  forwardLeanDeg: number | null
}

export interface FrameKinematics {
  timestampMs: number
  trackingVisibilityAvg: number
  leftKneeFlexionDeg: number | null
  rightKneeFlexionDeg: number | null
  leftWorldKneeFlexionDeg: number | null
  rightWorldKneeFlexionDeg: number | null
  leftFppaDeg: number | null
  rightFppaDeg: number | null
  signedTrunkLeanDeg: number | null
  lateralTrunkLeanDeg: number | null
  pelvicDropDeg: number | null
  pelvisWidthNorm: number | null
  leftLegSpanY: number | null
  rightLegSpanY: number | null
  scaleRefWidth: number | null
  leftNormLegSpan: number | null
  rightNormLegSpan: number | null
  leftAnkleY: number | null
  rightAnkleY: number | null
  hipTiltDeltaY: number | null
  stanceWidthRatio: number | null
  leftPlantOffsetRatio: number | null
  rightPlantOffsetRatio: number | null
  cameraYawDeg: number | null
  planeAlignmentErrorDeg: number | null
  facingSign: 1 | -1
  nordicHipBreakDeg: number | null
  nordicForwardLeanDeg: number | null
  nordicSide: LegSide | null
}

export interface ExtractKinematicsOptions {
  aspectRatio?: number
  minVisibility?: number
  facingSignOverride?: 1 | -1
  cameraPlane?: CameraPlane
  horizonTiltDeg?: number
  worldLandmarks?: readonly LandmarkSample[] | null
}

const DEFAULT_MIN_VISIBILITY = 0.35
const EPSILON = 1e-6

export function round1(value: number): number {
  if (!Number.isFinite(value)) return 0
  const r = Math.round(value * 10) / 10
  return Object.is(r, -0) ? 0 : r
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0
  if (value < 0) return 0
  if (value > 1) return 1
  return value
}

function safeAspect(aspectRatio?: number): number {
  return typeof aspectRatio === 'number' && Number.isFinite(aspectRatio) && aspectRatio > 0
    ? aspectRatio
    : 1
}

function safeHorizon(horizonTiltDeg?: number): number {
  return typeof horizonTiltDeg === 'number' && Number.isFinite(horizonTiltDeg) ? horizonTiltDeg : 0
}

function isUsablePoint(lm: LandmarkSample | undefined, minVisibility: number): lm is LandmarkSample {
  return (
    lm !== undefined &&
    Number.isFinite(lm.x) &&
    Number.isFinite(lm.y) &&
    clamp01(lm.visibility) >= minVisibility
  )
}

function isUsable3DPoint(lm: LandmarkSample | undefined, minVisibility: number): lm is LandmarkSample {
  return isUsablePoint(lm, minVisibility) && Number.isFinite(lm.z)
}

export function computeJointAngleDeg(
  a: LandmarkSample | undefined,
  b: LandmarkSample | undefined,
  c: LandmarkSample | undefined,
  aspectRatio = 1,
  minVisibility = DEFAULT_MIN_VISIBILITY,
): number | null {
  if (
    !isUsablePoint(a, minVisibility) ||
    !isUsablePoint(b, minVisibility) ||
    !isUsablePoint(c, minVisibility)
  ) {
    return null
  }

  const ar = safeAspect(aspectRatio)
  const ux = (a.x - b.x) * ar
  const uy = a.y - b.y
  const vx = (c.x - b.x) * ar
  const vy = c.y - b.y

  const magU = Math.hypot(ux, uy)
  const magV = Math.hypot(vx, vy)
  if (magU < EPSILON || magV < EPSILON) return null

  const cosTheta = Math.max(-1, Math.min(1, (ux * vx + uy * vy) / (magU * magV)))
  return (Math.acos(cosTheta) * 180) / Math.PI
}

export function computeKneeFlexionDeg(
  landmarks: readonly LandmarkSample[],
  side: LegSide,
  aspectRatio = 1,
  minVisibility = DEFAULT_MIN_VISIBILITY,
): number | null {
  const hip = landmarks[side === 'left' ? POSE_LANDMARK.LEFT_HIP : POSE_LANDMARK.RIGHT_HIP]
  const knee = landmarks[side === 'left' ? POSE_LANDMARK.LEFT_KNEE : POSE_LANDMARK.RIGHT_KNEE]
  const ankle = landmarks[side === 'left' ? POSE_LANDMARK.LEFT_ANKLE : POSE_LANDMARK.RIGHT_ANKLE]
  const interior = computeJointAngleDeg(hip, knee, ankle, aspectRatio, minVisibility)
  return interior !== null ? Math.max(0, 180 - interior) : null
}

/**
 * 3D metric knee flexion estimated from MediaPipe worldLandmarks (meters).
 */
export function computeWorld3DKneeFlexionDeg(
  worldLandmarks: readonly LandmarkSample[] | null | undefined,
  side: LegSide,
  minVisibility = DEFAULT_MIN_VISIBILITY,
): number | null {
  if (!worldLandmarks || worldLandmarks.length < 29) return null
  const hip = worldLandmarks[side === 'left' ? POSE_LANDMARK.LEFT_HIP : POSE_LANDMARK.RIGHT_HIP]
  const knee = worldLandmarks[side === 'left' ? POSE_LANDMARK.LEFT_KNEE : POSE_LANDMARK.RIGHT_KNEE]
  const ankle = worldLandmarks[side === 'left' ? POSE_LANDMARK.LEFT_ANKLE : POSE_LANDMARK.RIGHT_ANKLE]
  if (
    !isUsable3DPoint(hip, minVisibility) ||
    !isUsable3DPoint(knee, minVisibility) ||
    !isUsable3DPoint(ankle, minVisibility)
  ) {
    return null
  }

  const ux = hip.x - knee.x
  const uy = hip.y - knee.y
  const uz = hip.z - knee.z
  const vx = ankle.x - knee.x
  const vy = ankle.y - knee.y
  const vz = ankle.z - knee.z

  const magU = Math.hypot(ux, uy, uz)
  const magV = Math.hypot(vx, vy, vz)
  if (magU < 0.05 || magV < 0.05) return null

  const cosTheta = Math.max(-1, Math.min(1, (ux * vx + uy * vy + uz * vz) / (magU * magV)))
  return Math.max(0, 180 - (Math.acos(cosTheta) * 180) / Math.PI)
}

export function inferFacingSign(
  landmarks: readonly LandmarkSample[],
  minVisibility = DEFAULT_MIN_VISIBILITY,
): 1 | -1 {
  const lHip = landmarks[POSE_LANDMARK.LEFT_HIP]
  const rHip = landmarks[POSE_LANDMARK.RIGHT_HIP]
  if (isUsablePoint(lHip, minVisibility) && isUsablePoint(rHip, minVisibility)) {
    const dx = lHip.x - rHip.x
    if (Math.abs(dx) > 0.01) return dx >= 0 ? 1 : -1
  }

  const lShoulder = landmarks[POSE_LANDMARK.LEFT_SHOULDER]
  const rShoulder = landmarks[POSE_LANDMARK.RIGHT_SHOULDER]
  if (isUsablePoint(lShoulder, minVisibility) && isUsablePoint(rShoulder, minVisibility)) {
    const dx = lShoulder.x - rShoulder.x
    if (Math.abs(dx) > 0.01) return dx >= 0 ? 1 : -1
  }

  return 1
}

/**
 * Locks clip-level facing sign via majority vote across usable frames so brief mid-cut pivots
 * cannot invert valgus (+) into varus (-).
 */
export function inferClipFacingSign(
  frames: ReadonlyArray<{ landmarks: readonly LandmarkSample[] }>,
  minVisibility = DEFAULT_MIN_VISIBILITY,
): 1 | -1 {
  let votes = 0
  for (const frame of frames) {
    const lHip = frame.landmarks[POSE_LANDMARK.LEFT_HIP]
    const rHip = frame.landmarks[POSE_LANDMARK.RIGHT_HIP]
    if (isUsablePoint(lHip, minVisibility) && isUsablePoint(rHip, minVisibility)) {
      const dx = lHip.x - rHip.x
      if (Math.abs(dx) > 0.015) votes += dx >= 0 ? 1 : -1
    }
  }
  return votes >= 0 ? 1 : -1
}

export function computeSignedFppaDeg(
  landmarks: readonly LandmarkSample[],
  side: LegSide,
  aspectRatio = 1,
  minVisibility = DEFAULT_MIN_VISIBILITY,
  facingSignOverride?: 1 | -1,
): number | null {
  const hip = landmarks[side === 'left' ? POSE_LANDMARK.LEFT_HIP : POSE_LANDMARK.RIGHT_HIP]
  const knee = landmarks[side === 'left' ? POSE_LANDMARK.LEFT_KNEE : POSE_LANDMARK.RIGHT_KNEE]
  const ankle = landmarks[side === 'left' ? POSE_LANDMARK.LEFT_ANKLE : POSE_LANDMARK.RIGHT_ANKLE]

  if (
    !isUsablePoint(hip, minVisibility) ||
    !isUsablePoint(knee, minVisibility) ||
    !isUsablePoint(ankle, minVisibility)
  ) {
    return null
  }

  const ar = safeAspect(aspectRatio)
  const ax = (knee.x - hip.x) * ar
  const ay = knee.y - hip.y
  const bx = (ankle.x - knee.x) * ar
  const by = ankle.y - knee.y
  if (Math.hypot(ax, ay) < EPSILON || Math.hypot(bx, by) < EPSILON) return null

  const cross = ax * by - ay * bx
  const dot = ax * bx + ay * by
  if (Math.abs(cross) < EPSILON && Math.abs(dot) < EPSILON) return null

  const facingSign = facingSignOverride ?? inferFacingSign(landmarks, minVisibility)
  const valgusSign = side === 'right' ? facingSign : -facingSign
  return valgusSign * ((Math.atan2(cross, dot) * 180) / Math.PI)
}

export function computeSignedLateralTrunkLeanDeg(
  landmarks: readonly LandmarkSample[],
  aspectRatio = 1,
  minVisibility = DEFAULT_MIN_VISIBILITY,
  horizonTiltDeg = 0,
): number | null {
  const lHip = landmarks[POSE_LANDMARK.LEFT_HIP]
  const rHip = landmarks[POSE_LANDMARK.RIGHT_HIP]
  const lShoulder = landmarks[POSE_LANDMARK.LEFT_SHOULDER]
  const rShoulder = landmarks[POSE_LANDMARK.RIGHT_SHOULDER]

  if (
    !isUsablePoint(lHip, minVisibility) ||
    !isUsablePoint(rHip, minVisibility) ||
    !isUsablePoint(lShoulder, minVisibility) ||
    !isUsablePoint(rShoulder, minVisibility)
  ) {
    return null
  }

  const ar = safeAspect(aspectRatio)
  const tx = ((lShoulder.x + rShoulder.x) / 2 - (lHip.x + rHip.x) / 2) * ar
  const ty = (lShoulder.y + rShoulder.y) / 2 - (lHip.y + rHip.y) / 2
  if (Math.hypot(tx, ty) < EPSILON) return null

  return (Math.atan2(tx, -ty) * 180) / Math.PI - safeHorizon(horizonTiltDeg)
}

export function computeLateralTrunkLeanDeg(
  landmarks: readonly LandmarkSample[],
  aspectRatio = 1,
  minVisibility = DEFAULT_MIN_VISIBILITY,
  horizonTiltDeg = 0,
): number | null {
  const signed = computeSignedLateralTrunkLeanDeg(landmarks, aspectRatio, minVisibility, horizonTiltDeg)
  return signed !== null ? Math.abs(signed) : null
}

/**
 * Classifies lateral trunk lean relative to the planted limb:
 * - ipsilateral: leaning OVER the planted knee (elevates lateral ground-force valgus moment)
 * - contralateral: leaning AWAY from the planted knee
 */
export function classifyTrunkLeanDirection(
  signedLeanDeg: number | null,
  plantedSide: 'left' | 'right' | 'bilateral',
  facingSign: 1 | -1,
): TrunkLeanDirection | null {
  if (signedLeanDeg === null || !Number.isFinite(signedLeanDeg)) return null
  if (plantedSide === 'bilateral' || Math.abs(signedLeanDeg) < 3) return 'neutral'
  const plantedDirX = plantedSide === 'left' ? facingSign : -facingSign
  return signedLeanDeg * plantedDirX > 0 ? 'ipsilateral' : 'contralateral'
}

/**
 * Frontal-plane pelvic obliquity / Trendelenburg hip drop (degrees from calibrated horizontal).
 */
export function computePelvicDropDeg(
  landmarks: readonly LandmarkSample[],
  aspectRatio = 1,
  minVisibility = DEFAULT_MIN_VISIBILITY,
  horizonTiltDeg = 0,
): number | null {
  const lHip = landmarks[POSE_LANDMARK.LEFT_HIP]
  const rHip = landmarks[POSE_LANDMARK.RIGHT_HIP]
  if (!isUsablePoint(lHip, minVisibility) || !isUsablePoint(rHip, minVisibility)) return null

  const ar = safeAspect(aspectRatio)
  const leftMost = lHip.x <= rHip.x ? lHip : rHip
  const rightMost = lHip.x <= rHip.x ? rHip : lHip
  const dx = (rightMost.x - leftMost.x) * ar
  const dy = rightMost.y - leftMost.y
  if (dx < 0.02) return null

  const rollDeg = (Math.atan2(dy, dx) * 180) / Math.PI - safeHorizon(horizonTiltDeg)
  return Math.abs(rollDeg)
}

/**
 * 3D body yaw relative to camera optical axis from worldLandmarks (meters):
 *   0 deg = pure frontal, 90 deg = pure sagittal profile.
 */
export function computeCameraYawDeg(
  worldLandmarks: readonly LandmarkSample[] | null | undefined,
  minVisibility = DEFAULT_MIN_VISIBILITY,
): number | null {
  if (!worldLandmarks || worldLandmarks.length < 25) return null
  const angles: number[] = []
  const pairs: ReadonlyArray<readonly [number, number]> = [
    [POSE_LANDMARK.LEFT_HIP, POSE_LANDMARK.RIGHT_HIP],
    [POSE_LANDMARK.LEFT_SHOULDER, POSE_LANDMARK.RIGHT_SHOULDER],
  ]

  for (const [lIdx, rIdx] of pairs) {
    const l = worldLandmarks[lIdx]
    const r = worldLandmarks[rIdx]
    if (!isUsable3DPoint(l, minVisibility) || !isUsable3DPoint(r, minVisibility)) continue
    const dx = Math.abs(l.x - r.x)
    const dz = Math.abs(l.z - r.z)
    if (Math.hypot(dx, dz) < 0.05) continue
    angles.push((Math.atan2(dz, dx) * 180) / Math.PI)
  }

  return angles.length > 0 ? angles.reduce((a, b) => a + b, 0) / angles.length : null
}

export function computePlaneAlignmentErrorDeg(
  yawDeg: number | null,
  cameraPlane: CameraPlane,
): number | null {
  if (yawDeg === null || !Number.isFinite(yawDeg)) return null
  return cameraPlane === 'frontal' ? Math.abs(yawDeg) : Math.abs(90 - yawDeg)
}

export function computeNordicPoseMetrics(
  landmarks: readonly LandmarkSample[],
  aspectRatio = 1,
  minVisibility = DEFAULT_MIN_VISIBILITY,
): NordicPoseMetrics | null {
  const scoreSide = (side: LegSide): number => {
    const s = landmarks[side === 'left' ? POSE_LANDMARK.LEFT_SHOULDER : POSE_LANDMARK.RIGHT_SHOULDER]
    const h = landmarks[side === 'left' ? POSE_LANDMARK.LEFT_HIP : POSE_LANDMARK.RIGHT_HIP]
    const k = landmarks[side === 'left' ? POSE_LANDMARK.LEFT_KNEE : POSE_LANDMARK.RIGHT_KNEE]
    if (!isUsablePoint(s, minVisibility) || !isUsablePoint(h, minVisibility) || !isUsablePoint(k, minVisibility)) {
      return -1
    }
    return (clamp01(s.visibility) + clamp01(h.visibility) + clamp01(k.visibility)) / 3
  }

  const leftScore = scoreSide('left')
  const rightScore = scoreSide('right')
  if (leftScore < 0 && rightScore < 0) return null

  const side: LegSide = rightScore >= leftScore ? 'right' : 'left'
  const s = landmarks[side === 'left' ? POSE_LANDMARK.LEFT_SHOULDER : POSE_LANDMARK.RIGHT_SHOULDER]
  const h = landmarks[side === 'left' ? POSE_LANDMARK.LEFT_HIP : POSE_LANDMARK.RIGHT_HIP]
  const k = landmarks[side === 'left' ? POSE_LANDMARK.LEFT_KNEE : POSE_LANDMARK.RIGHT_KNEE]

  const ar = safeAspect(aspectRatio)
  const hipInterior = computeJointAngleDeg(s, h, k, ar, minVisibility)
  const hipBreakDeg = hipInterior !== null ? Math.max(0, 180 - hipInterior) : null

  let forwardLeanDeg: number | null = null
  if (isUsablePoint(h, minVisibility) && isUsablePoint(k, minVisibility)) {
    const kx = (h.x - k.x) * ar
    const ky = h.y - k.y
    if (Math.hypot(kx, ky) >= EPSILON) {
      forwardLeanDeg = (Math.atan2(Math.abs(kx), -ky) * 180) / Math.PI
    }
  }

  return { side, hipBreakDeg, forwardLeanDeg }
}

export function computeLegSpanY(
  landmarks: readonly LandmarkSample[],
  side: LegSide,
  minVisibility = DEFAULT_MIN_VISIBILITY,
): number | null {
  const hip = landmarks[side === 'left' ? POSE_LANDMARK.LEFT_HIP : POSE_LANDMARK.RIGHT_HIP]
  const ankle = landmarks[side === 'left' ? POSE_LANDMARK.LEFT_ANKLE : POSE_LANDMARK.RIGHT_ANKLE]
  if (!isUsablePoint(hip, minVisibility) || !isUsablePoint(ankle, minVisibility)) return null
  const span = ankle.y - hip.y
  return span > 0.02 ? span : null
}

/**
 * Per-frame local body width reference (shoulder span, fallback hip span * 1.45)
 * making frontal depth invariant to perspective zoom when running toward the camera.
 */
export function computeScaleRefWidth(
  landmarks: readonly LandmarkSample[],
  aspectRatio = 1,
  minVisibility = DEFAULT_MIN_VISIBILITY,
): number | null {
  const ar = safeAspect(aspectRatio)
  const lS = landmarks[POSE_LANDMARK.LEFT_SHOULDER]
  const rS = landmarks[POSE_LANDMARK.RIGHT_SHOULDER]
  if (isUsablePoint(lS, minVisibility) && isUsablePoint(rS, minVisibility)) {
    const span = Math.hypot((lS.x - rS.x) * ar, lS.y - rS.y)
    if (span > 0.025) return span
  }
  const lH = landmarks[POSE_LANDMARK.LEFT_HIP]
  const rH = landmarks[POSE_LANDMARK.RIGHT_HIP]
  if (isUsablePoint(lH, minVisibility) && isUsablePoint(rH, minVisibility)) {
    const span = Math.hypot((lH.x - rH.x) * ar, lH.y - rH.y)
    if (span > 0.02) return span * 1.45
  }
  return null
}

export function computeStanceWidthRatio(
  landmarks: readonly LandmarkSample[],
  aspectRatio = 1,
  minVisibility = DEFAULT_MIN_VISIBILITY,
): number | null {
  const scaleRef = computeScaleRefWidth(landmarks, aspectRatio, minVisibility)
  const lAnkle = landmarks[POSE_LANDMARK.LEFT_ANKLE]
  const rAnkle = landmarks[POSE_LANDMARK.RIGHT_ANKLE]
  if (scaleRef === null || !isUsablePoint(lAnkle, minVisibility) || !isUsablePoint(rAnkle, minVisibility)) {
    return null
  }
  const ar = safeAspect(aspectRatio)
  return Math.abs((lAnkle.x - rAnkle.x) * ar) / scaleRef
}

/**
 * Lateral reach from pelvis center to planted ankle normalized by shoulder width.
 */
export function computePlantFootOffsetRatio(
  landmarks: readonly LandmarkSample[],
  side: LegSide,
  aspectRatio = 1,
  minVisibility = DEFAULT_MIN_VISIBILITY,
): number | null {
  const scaleRef = computeScaleRefWidth(landmarks, aspectRatio, minVisibility)
  const lHip = landmarks[POSE_LANDMARK.LEFT_HIP]
  const rHip = landmarks[POSE_LANDMARK.RIGHT_HIP]
  const ankle = landmarks[side === 'left' ? POSE_LANDMARK.LEFT_ANKLE : POSE_LANDMARK.RIGHT_ANKLE]
  if (
    scaleRef === null ||
    !isUsablePoint(lHip, minVisibility) ||
    !isUsablePoint(rHip, minVisibility) ||
    !isUsablePoint(ankle, minVisibility)
  ) {
    return null
  }
  const ar = safeAspect(aspectRatio)
  return Math.abs((ankle.x - (lHip.x + rHip.x) / 2) * ar) / scaleRef
}

export function computeFrameVisibilityAvg(landmarks: readonly LandmarkSample[]): number {
  if (landmarks.length === 0) return 0
  let sum = 0
  for (const idx of CORE_LOWER_BODY_INDICES) {
    const lm = landmarks[idx]
    sum += lm ? clamp01(lm.visibility) : 0
  }
  return sum / CORE_LOWER_BODY_INDICES.length
}

export function computeLimbSymmetryIndex(
  leftValue: number | null,
  rightValue: number | null,
): number | null {
  if (
    leftValue === null ||
    rightValue === null ||
    !Number.isFinite(leftValue) ||
    !Number.isFinite(rightValue)
  ) {
    return null
  }
  const a = Math.abs(leftValue)
  const b = Math.abs(rightValue)
  const hi = Math.max(a, b)
  if (hi < EPSILON) return 100
  return (Math.min(a, b) / hi) * 100
}

export function extractFrameKinematics(
  landmarks: readonly LandmarkSample[],
  timestampMs: number,
  options: ExtractKinematicsOptions = {},
): FrameKinematics {
  const ar = safeAspect(options.aspectRatio)
  const minVis = options.minVisibility ?? DEFAULT_MIN_VISIBILITY
  const plane = options.cameraPlane ?? 'frontal'
  const horizon = safeHorizon(options.horizonTiltDeg)
  const facingSign = options.facingSignOverride ?? inferFacingSign(landmarks, minVis)
  const nordic = computeNordicPoseMetrics(landmarks, ar, minVis)
  const lAnkle = landmarks[POSE_LANDMARK.LEFT_ANKLE]
  const rAnkle = landmarks[POSE_LANDMARK.RIGHT_ANKLE]
  const lHip = landmarks[POSE_LANDMARK.LEFT_HIP]
  const rHip = landmarks[POSE_LANDMARK.RIGHT_HIP]

  const scaleRefWidth = computeScaleRefWidth(landmarks, ar, minVis)
  const leftLegSpanY = computeLegSpanY(landmarks, 'left', minVis)
  const rightLegSpanY = computeLegSpanY(landmarks, 'right', minVis)
  const signedTrunkLeanDeg = computeSignedLateralTrunkLeanDeg(landmarks, ar, minVis, horizon)
  const cameraYawDeg = computeCameraYawDeg(options.worldLandmarks, minVis)
  const pelvisWidthNorm =
    isUsablePoint(lHip, minVis) && isUsablePoint(rHip, minVis) ? Math.abs(lHip.x - rHip.x) : null

  return {
    timestampMs,
    trackingVisibilityAvg: computeFrameVisibilityAvg(landmarks),
    leftKneeFlexionDeg: computeKneeFlexionDeg(landmarks, 'left', ar, minVis),
    rightKneeFlexionDeg: computeKneeFlexionDeg(landmarks, 'right', ar, minVis),
    leftWorldKneeFlexionDeg: computeWorld3DKneeFlexionDeg(options.worldLandmarks, 'left', minVis),
    rightWorldKneeFlexionDeg: computeWorld3DKneeFlexionDeg(options.worldLandmarks, 'right', minVis),
    leftFppaDeg: computeSignedFppaDeg(landmarks, 'left', ar, minVis, facingSign),
    rightFppaDeg: computeSignedFppaDeg(landmarks, 'right', ar, minVis, facingSign),
    signedTrunkLeanDeg,
    lateralTrunkLeanDeg: signedTrunkLeanDeg !== null ? Math.abs(signedTrunkLeanDeg) : null,
    pelvicDropDeg: computePelvicDropDeg(landmarks, ar, minVis, horizon),
    pelvisWidthNorm,
    leftLegSpanY,
    rightLegSpanY,
    scaleRefWidth,
    leftNormLegSpan:
      leftLegSpanY !== null && scaleRefWidth !== null ? leftLegSpanY / scaleRefWidth : leftLegSpanY,
    rightNormLegSpan:
      rightLegSpanY !== null && scaleRefWidth !== null ? rightLegSpanY / scaleRefWidth : rightLegSpanY,
    leftAnkleY: isUsablePoint(lAnkle, minVis) ? lAnkle.y : null,
    rightAnkleY: isUsablePoint(rAnkle, minVis) ? rAnkle.y : null,
    hipTiltDeltaY:
      isUsablePoint(lHip, minVis) && isUsablePoint(rHip, minVis) ? lHip.y - rHip.y : null,
    stanceWidthRatio: computeStanceWidthRatio(landmarks, ar, minVis),
    leftPlantOffsetRatio: computePlantFootOffsetRatio(landmarks, 'left', ar, minVis),
    rightPlantOffsetRatio: computePlantFootOffsetRatio(landmarks, 'right', ar, minVis),
    cameraYawDeg,
    planeAlignmentErrorDeg: computePlaneAlignmentErrorDeg(cameraYawDeg, plane),
    facingSign,
    nordicHipBreakDeg: nordic?.hipBreakDeg ?? null,
    nordicForwardLeanDeg: nordic?.forwardLeanDeg ?? null,
    nordicSide: nordic?.side ?? null,
  }
}

export function resolveVisibleKneeFlexion(
  frame: FrameKinematics,
  preferredSide: 'left' | 'right' | 'bilateral',
  cameraPlane: CameraPlane,
): number | null {
  if (cameraPlane !== 'sagittal') return null
  if (preferredSide === 'left') return frame.leftKneeFlexionDeg ?? frame.rightKneeFlexionDeg
  if (preferredSide === 'right') return frame.rightKneeFlexionDeg ?? frame.leftKneeFlexionDeg
  if (frame.leftKneeFlexionDeg !== null && frame.rightKneeFlexionDeg !== null) {
    return Math.max(frame.leftKneeFlexionDeg, frame.rightKneeFlexionDeg)
  }
  return frame.leftKneeFlexionDeg ?? frame.rightKneeFlexionDeg
}