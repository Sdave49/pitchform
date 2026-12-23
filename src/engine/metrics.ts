import { CORE_LOWER_BODY_INDICES, POSE_LANDMARK } from './landmarks'
import type { CameraPlane, LandmarkSample } from '../types/report'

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
  leftFppaDeg: number | null
  rightFppaDeg: number | null
  lateralTrunkLeanDeg: number | null
  leftLegSpanY: number | null
  rightLegSpanY: number | null
  leftAnkleY: number | null
  rightAnkleY: number | null
  stanceWidthRatio: number | null
  nordicHipBreakDeg: number | null
  nordicForwardLeanDeg: number | null
  nordicSide: LegSide | null
}

export interface ExtractKinematicsOptions {
  aspectRatio?: number
  minVisibility?: number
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

function isUsablePoint(lm: LandmarkSample | undefined, minVisibility: number): lm is LandmarkSample {
  return (
    lm !== undefined &&
    Number.isFinite(lm.x) &&
    Number.isFinite(lm.y) &&
    clamp01(lm.visibility) >= minVisibility
  )
}

/**
 * Interior angle at vertex B formed by segments BA and BC in isotropic 2D coordinates (0..180 deg).
 */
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

/**
 * 2D knee flexion angle (0 deg = straight leg, 90 deg = right-angle bend).
 * Clinically meaningful in sagittal (side) view; foreshortened in straight-on frontal view.
 */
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
  if (interior === null) return null
  return Math.max(0, 180 - interior)
}

function inferFacingSign(landmarks: readonly LandmarkSample[], minVisibility: number): 1 | -1 {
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
 * Signed Frontal-Plane Projection Angle (FPPA) in degrees:
 *   + positive = medial knee collapse (valgus, knee moving toward body midline)
 *   - negative = lateral knee bow (varus)
 *     0 deg    = neutral hip-knee-ankle alignment
 */
export function computeSignedFppaDeg(
  landmarks: readonly LandmarkSample[],
  side: LegSide,
  aspectRatio = 1,
  minVisibility = DEFAULT_MIN_VISIBILITY,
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
  // Downward thigh (hip -> knee) and downward shank (knee -> ankle)
  const ax = (knee.x - hip.x) * ar
  const ay = knee.y - hip.y
  const bx = (ankle.x - knee.x) * ar
  const by = ankle.y - knee.y

  if (Math.hypot(ax, ay) < EPSILON || Math.hypot(bx, by) < EPSILON) return null

  const cross = ax * by - ay * bx
  const dot = ax * bx + ay * by
  if (Math.abs(cross) < EPSILON && Math.abs(dot) < EPSILON) return null

  const facingSign = inferFacingSign(landmarks, minVisibility)
  const valgusSign = side === 'right' ? facingSign : -facingSign
  return valgusSign * ((Math.atan2(cross, dot) * 180) / Math.PI)
}

/**
 * Lateral trunk lean away from vertical (0 deg = upright torso, always >= 0).
 */
export function computeLateralTrunkLeanDeg(
  landmarks: readonly LandmarkSample[],
  aspectRatio = 1,
  minVisibility = DEFAULT_MIN_VISIBILITY,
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
  const midHipX = (lHip.x + rHip.x) / 2
  const midHipY = (lHip.y + rHip.y) / 2
  const midShoulderX = (lShoulder.x + rShoulder.x) / 2
  const midShoulderY = (lShoulder.y + rShoulder.y) / 2

  const tx = (midShoulderX - midHipX) * ar
  const ty = midShoulderY - midHipY // negative when shoulder is above hip
  if (Math.hypot(tx, ty) < EPSILON) return null

  return (Math.atan2(Math.abs(tx), -ty) * 180) / Math.PI
}

/**
 * Side-view Nordic Hamstring Lower metrics on the clearer side:
 * - hipBreakDeg: deviation from straight shoulder-hip-knee line (0 deg = rigid plank)
 * - forwardLeanDeg: knee-to-hip forward tilt from vertical (0 deg = upright kneeling)
 */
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
    const ky = h.y - k.y // negative when hip is above knee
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

export function computeStanceWidthRatio(
  landmarks: readonly LandmarkSample[],
  aspectRatio = 1,
  minVisibility = DEFAULT_MIN_VISIBILITY,
): number | null {
  const lShoulder = landmarks[POSE_LANDMARK.LEFT_SHOULDER]
  const rShoulder = landmarks[POSE_LANDMARK.RIGHT_SHOULDER]
  const lAnkle = landmarks[POSE_LANDMARK.LEFT_ANKLE]
  const rAnkle = landmarks[POSE_LANDMARK.RIGHT_ANKLE]
  if (
    !isUsablePoint(lShoulder, minVisibility) ||
    !isUsablePoint(rShoulder, minVisibility) ||
    !isUsablePoint(lAnkle, minVisibility) ||
    !isUsablePoint(rAnkle, minVisibility)
  ) {
    return null
  }
  const ar = safeAspect(aspectRatio)
  const shoulderW = Math.abs((lShoulder.x - rShoulder.x) * ar)
  const ankleW = Math.abs((lAnkle.x - rAnkle.x) * ar)
  if (shoulderW < 0.02) return null
  return ankleW / shoulderW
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

/**
 * Bilateral Limb Symmetry Index (LSI) in percent: min(|L|, |R|) / max(|L|, |R|) * 100.
 * Returns null if either side is missing.
 */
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
  const nordic = computeNordicPoseMetrics(landmarks, ar, minVis)
  const lAnkle = landmarks[POSE_LANDMARK.LEFT_ANKLE]
  const rAnkle = landmarks[POSE_LANDMARK.RIGHT_ANKLE]

  return {
    timestampMs,
    trackingVisibilityAvg: computeFrameVisibilityAvg(landmarks),
    leftKneeFlexionDeg: computeKneeFlexionDeg(landmarks, 'left', ar, minVis),
    rightKneeFlexionDeg: computeKneeFlexionDeg(landmarks, 'right', ar, minVis),
    leftFppaDeg: computeSignedFppaDeg(landmarks, 'left', ar, minVis),
    rightFppaDeg: computeSignedFppaDeg(landmarks, 'right', ar, minVis),
    lateralTrunkLeanDeg: computeLateralTrunkLeanDeg(landmarks, ar, minVis),
    leftLegSpanY: computeLegSpanY(landmarks, 'left', minVis),
    rightLegSpanY: computeLegSpanY(landmarks, 'right', minVis),
    leftAnkleY: isUsablePoint(lAnkle, minVis) ? lAnkle.y : null,
    rightAnkleY: isUsablePoint(rAnkle, minVis) ? rAnkle.y : null,
    stanceWidthRatio: computeStanceWidthRatio(landmarks, ar, minVis),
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