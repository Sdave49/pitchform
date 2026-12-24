import { zeroPhaseButterworth1D } from './butterworth'
import { POSE_LANDMARK } from './landmarks'
import { cross3, dot3, lerp3, norm3, normalize3, sub3, vec3 } from './math3d'
import type { Vec3 } from './math3d'
import type { TriangulatedFrame3D } from './triangulation'

export interface Knee3dAngles {
  /** Knee flexion in degrees (0 = straight, + = flexion, - = hyperextension). */
  flexionDeg: number
  /** 3D knee abduction / valgus in degrees (+ = valgus collapse, - = varus). */
  valgusDeg: number
  /** Estimated tibial axial rotation (+ = internal rotation, null if foot landmarks unavailable). */
  axialRotationDeg: number | null
}

export interface FrameKinematics3D {
  timestampMs: number
  timeSec: number
  rightKnee: Knee3dAngles | null
  leftKnee: Knee3dAngles | null
  pelvisObliquityDeg: number | null
  trunkLateralLeanDeg: number | null
  trunkForwardFlexionDeg: number | null
  comWorldM: Vec3 | null
  vGrfBw: number | null
  vGrfNewtons: number | null
  meanReprojErrorPx: number
  meanRayMissMm: number
}

export interface Kinematics3dSummary {
  frames: FrameKinematics3D[]
  peakRightFlexionDeg: number | null
  peakLeftFlexionDeg: number | null
  peakRightValgusDeg: number | null
  peakLeftValgusDeg: number | null
  peakVgrfBw: number | null
  peakVgrfNewtons: number | null
  bodyMassKg: number
}

export interface Kinematics3dOptions {
  bodyMassKg?: number
  sampleRateHz?: number
  comFilterCutoffHz?: number
}

const GRAVITY = 9.80665

function clamp(v: number, lo: number, hi: number): number {
  if (v < lo) return lo
  if (v > hi) return hi
  return v
}

function round2(v: number): number {
  if (!Number.isFinite(v)) return 0
  const r = Math.round(v * 100) / 100
  return Object.is(r, -0) ? 0 : r
}

interface OrthonormalFrame {
  x: Vec3 // Anterior
  y: Vec3 // Superior
  z: Vec3 // Right
}

function buildPelvisFrame(joints: ReadonlyArray<Vec3 | null>): OrthonormalFrame | null {
  const lHip = joints[POSE_LANDMARK.LEFT_HIP]
  const rHip = joints[POSE_LANDMARK.RIGHT_HIP]
  if (!lHip || !rHip) return null

  const pelvisRight = normalize3(sub3(rHip, lHip))
  if (norm3(pelvisRight) < 0.5) return null

  const lSh = joints[POSE_LANDMARK.LEFT_SHOULDER]
  const rSh = joints[POSE_LANDMARK.RIGHT_SHOULDER]
  const pelvisMid = lerp3(lHip, rHip, 0.5)
  const upRef = lSh && rSh ? normalize3(sub3(lerp3(lSh, rSh, 0.5), pelvisMid)) : vec3(0, 1, 0)

  const xAnt = normalize3(cross3(upRef, pelvisRight))
  if (norm3(xAnt) < 0.5) return null
  const ySup = normalize3(cross3(pelvisRight, xAnt))

  return { x: xAnt, y: ySup, z: pelvisRight }
}

/**
 * Computes true 3D ISB / Grood-Suntay (1983) knee angles in a right-handed Y-up coordinate frame.
 * Independent of camera perspective and athlete heading angle.
 */
export function computeGroodSuntayKnee3D(
  joints: ReadonlyArray<Vec3 | null>,
  side: 'left' | 'right',
  pelvisFrame: OrthonormalFrame | null,
): Knee3dAngles | null {
  const hip = joints[side === 'left' ? POSE_LANDMARK.LEFT_HIP : POSE_LANDMARK.RIGHT_HIP]
  const knee = joints[side === 'left' ? POSE_LANDMARK.LEFT_KNEE : POSE_LANDMARK.RIGHT_KNEE]
  const ankle = joints[side === 'left' ? POSE_LANDMARK.LEFT_ANKLE : POSE_LANDMARK.RIGHT_ANKLE]
  if (!hip || !knee || !ankle) return null

  const yFemur = normalize3(sub3(hip, knee))
  const yTibia = normalize3(sub3(knee, ankle))
  if (norm3(yFemur) < 0.5 || norm3(yTibia) < 0.5) return null

  // Femoral flexion-extension axis e1 (pointing Right), anchored to pelvis mediolateral axis
  const rightRef = pelvisFrame ? pelvisFrame.z : vec3(-1, 0, 0)
  let xFemur = normalize3(cross3(yFemur, rightRef))
  if (norm3(xFemur) < 0.25) {
    // Fallback if femur aligns with pelvis right vector
    const antRef = pelvisFrame ? pelvisFrame.x : vec3(0, 0, 1)
    xFemur = normalize3(sub3(antRef, { x: yFemur.x * dot3(antRef, yFemur), y: yFemur.y * dot3(antRef, yFemur), z: yFemur.z * dot3(antRef, yFemur) }))
  }
  const zFemur = normalize3(cross3(xFemur, yFemur))

  // Grood & Suntay JCS axes: e1 = femoral M/L (Right), e3 = tibial longitudinal (Superior)
  const e1 = zFemur
  const e3 = yTibia
  const e2 = normalize3(cross3(e3, e1))
  if (norm3(e2) < 0.1) return null

  // 1. Flexion (+ flexion, 0 straight)
  const flexionDeg = (Math.atan2(-dot3(e2, yFemur), dot3(e2, xFemur)) * 180) / Math.PI

  // 2. 3D Valgus / Abduction (+ valgus collapse, - varus)
  const valgusSign = side === 'left' ? 1 : -1
  const valgusDeg = valgusSign * ((Math.asin(clamp(dot3(e1, e3), -1, 1)) * 180) / Math.PI)

  // 3. Estimated Tibial Axial Rotation (requires valid heel & toe landmarks >= 6 cm apart)
  let axialRotationDeg: number | null = null
  const heel = joints[side === 'left' ? POSE_LANDMARK.LEFT_HEEL : POSE_LANDMARK.RIGHT_HEEL]
  const toe = joints[side === 'left' ? POSE_LANDMARK.LEFT_FOOT_INDEX : POSE_LANDMARK.RIGHT_FOOT_INDEX]
  if (heel && toe) {
    const footVec = sub3(toe, heel)
    if (norm3(footVec) >= 0.06) {
      const zTibia = normalize3(cross3(footVec, yTibia))
      if (norm3(zTibia) > 0.25) {
        const xTibia = normalize3(cross3(yTibia, zTibia))
        const rotSign = side === 'right' ? 1 : -1
        axialRotationDeg =
          rotSign * ((Math.atan2(dot3(e2, zTibia), dot3(e2, xTibia)) * 180) / Math.PI)
      }
    }
  }

  return {
    flexionDeg: round2(flexionDeg),
    valgusDeg: round2(valgusDeg),
    axialRotationDeg: axialRotationDeg !== null ? round2(axialRotationDeg) : null,
  }
}

/**
 * Computes whole-body 3D Center of Mass using de Leva (1996) anthropometric segment mass fractions.
 */
export function computeDeLevaCom3D(joints: ReadonlyArray<Vec3 | null>): Vec3 | null {
  const lHip = joints[POSE_LANDMARK.LEFT_HIP]
  const rHip = joints[POSE_LANDMARK.RIGHT_HIP]
  const lSh = joints[POSE_LANDMARK.LEFT_SHOULDER]
  const rSh = joints[POSE_LANDMARK.RIGHT_SHOULDER]
  const lKnee = joints[POSE_LANDMARK.LEFT_KNEE]
  const rKnee = joints[POSE_LANDMARK.RIGHT_KNEE]
  const lAnk = joints[POSE_LANDMARK.LEFT_ANKLE]
  const rAnk = joints[POSE_LANDMARK.RIGHT_ANKLE]
  const lToe = joints[POSE_LANDMARK.LEFT_FOOT_INDEX]
  const rToe = joints[POSE_LANDMARK.RIGHT_FOOT_INDEX]
  const nose = joints[POSE_LANDMARK.NOSE]

  let wx = 0
  let wy = 0
  let wz = 0
  let wSum = 0

  const addSeg = (pt: Vec3 | null, weight: number) => {
    if (!pt) return
    wx += pt.x * weight
    wy += pt.y * weight
    wz += pt.z * weight
    wSum += weight
  }

  if (lHip && rHip && lSh && rSh) {
    const midHip = lerp3(lHip, rHip, 0.5)
    const midSh = lerp3(lSh, rSh, 0.5)
    // Trunk (~43.46% body mass; CoM ~45% from hip to shoulder)
    addSeg(lerp3(midHip, midSh, 0.45), 0.4346)
    // Head + arms fallback distributed cleanly if nose present
    if (nose) addSeg(nose, 0.0694)
    // Approximate upper limbs near shoulder-hip midpoint if elbows/wrists absent
    addSeg(lerp3(lSh, lHip, 0.45), 0.0494)
    addSeg(lerp3(rSh, rHip, 0.45), 0.0494)
  }

  // Thighs: 14.16% each, CoM 40.95% from hip to knee
  if (lHip && lKnee) addSeg(lerp3(lHip, lKnee, 0.41), 0.1416)
  if (rHip && rKnee) addSeg(lerp3(rHip, rKnee, 0.41), 0.1416)

  // Shanks: 4.33% each, CoM 44.6% from knee to ankle
  if (lKnee && lAnk) addSeg(lerp3(lKnee, lAnk, 0.446), 0.0433)
  if (rKnee && rAnk) addSeg(lerp3(rKnee, rAnk, 0.446), 0.0433)

  // Feet: 1.37% each
  if (lAnk && lToe) addSeg(lerp3(lAnk, lToe, 0.44), 0.0137)
  else if (lAnk) addSeg(lAnk, 0.0137)
  if (rAnk && rToe) addSeg(lerp3(rAnk, rToe, 0.44), 0.0137)
  else if (rAnk) addSeg(rAnk, 0.0137)

  if (wSum < 0.3) return null
  return vec3(wx / wSum, wy / wSum, wz / wSum)
}

function maxOrNull(vals: ReadonlyArray<number | null | undefined>): number | null {
  let best: number | null = null
  for (const v of vals) {
    if (typeof v === 'number' && Number.isFinite(v)) {
      if (best === null || v > best) best = v
    }
  }
  return best !== null ? round2(best) : null
}

/**
 * Extracts full 3D ISB knee kinematics, 3D pelvic obliquity, 3D trunk lean/flexion, and
 * de Leva whole-body CoM vertical GRF estimates across an IK-constrained 3D sequence.
 */
export function computeSessionKinematics3D(
  frames: readonly TriangulatedFrame3D[],
  options: Kinematics3dOptions = {},
): Kinematics3dSummary {
  const bodyMassKg = options.bodyMassKg && options.bodyMassKg > 20 ? options.bodyMassKg : 70
  const sampleRateHz = options.sampleRateHz && options.sampleRateHz > 5 ? options.sampleRateHz : 60
  const comFilterCutoffHz = options.comFilterCutoffHz ?? 8

  const coms: Array<Vec3 | null> = frames.map((f) => computeDeLevaCom3D(f.joints))
  const comYs = coms.map((c) => (c ? c.y : Number.NaN))
  const filteredComY =
    frames.length >= 6 ? zeroPhaseButterworth1D(comYs, sampleRateHz, comFilterCutoffHz) : comYs

  // 2nd central finite-difference vertical acceleration -> vGRF in Body Weights
  const vGrfBws: Array<number | null> = new Array(frames.length).fill(null)
  for (let i = 1; i < frames.length - 1; i += 1) {
    if (!coms[i - 1] || !coms[i] || !coms[i + 1]) continue
    const dt1 = (frames[i].timestampMs - frames[i - 1].timestampMs) / 1000
    const dt2 = (frames[i + 1].timestampMs - frames[i].timestampMs) / 1000
    if (dt1 <= 1e-4 || dt2 <= 1e-4) continue

    const v1 = (filteredComY[i] - filteredComY[i - 1]) / dt1
    const v2 = (filteredComY[i + 1] - filteredComY[i]) / dt2
    const ay = (v2 - v1) / ((dt1 + dt2) / 2)
    const bw = Math.max(0, 1 + ay / GRAVITY)
    vGrfBws[i] = round2(bw)
  }
  if (frames.length >= 3) {
    vGrfBws[0] = vGrfBws[1]
    vGrfBws[frames.length - 1] = vGrfBws[frames.length - 2]
  } else if (frames.length > 0 && coms[0]) {
    vGrfBws[0] = 1
  }

  const outFrames: FrameKinematics3D[] = frames.map((frame, idx) => {
    const pelvisFrame = buildPelvisFrame(frame.joints)
    const rightKnee = computeGroodSuntayKnee3D(frame.joints, 'right', pelvisFrame)
    const leftKnee = computeGroodSuntayKnee3D(frame.joints, 'left', pelvisFrame)

    let pelvisObliquityDeg: number | null = null
    const lHip = frame.joints[POSE_LANDMARK.LEFT_HIP]
    const rHip = frame.joints[POSE_LANDMARK.RIGHT_HIP]
    if (lHip && rHip) {
      const hipVec = sub3(rHip, lHip)
      const horiz = Math.hypot(hipVec.x, hipVec.z)
      if (horiz > 0.05) {
        pelvisObliquityDeg = round2((Math.atan2(Math.abs(hipVec.y), horiz) * 180) / Math.PI)
      }
    }

    let trunkLateralLeanDeg: number | null = null
    let trunkForwardFlexionDeg: number | null = null
    const lSh = frame.joints[POSE_LANDMARK.LEFT_SHOULDER]
    const rSh = frame.joints[POSE_LANDMARK.RIGHT_SHOULDER]
    if (pelvisFrame && lHip && rHip && lSh && rSh) {
      const trunkVec = normalize3(sub3(lerp3(lSh, rSh, 0.5), lerp3(lHip, rHip, 0.5)))
      const worldUp = vec3(0, 1, 0)
      const horizRight = normalize3(vec3(pelvisFrame.z.x, 0, pelvisFrame.z.z))
      const horizFwd = normalize3(vec3(pelvisFrame.x.x, 0, pelvisFrame.x.z))
      const upComp = dot3(trunkVec, worldUp)
      if (norm3(horizRight) > 0.5 && upComp > 0.1) {
        trunkLateralLeanDeg = round2(
          (Math.atan2(Math.abs(dot3(trunkVec, horizRight)), upComp) * 180) / Math.PI,
        )
      }
      if (norm3(horizFwd) > 0.5 && upComp > 0.1) {
        trunkForwardFlexionDeg = round2(
          (Math.atan2(dot3(trunkVec, horizFwd), upComp) * 180) / Math.PI,
        )
      }
    }

    const bw = vGrfBws[idx]
    return {
      timestampMs: frame.timestampMs,
      timeSec: Math.round(frame.timestampMs) / 1000,
      rightKnee,
      leftKnee,
      pelvisObliquityDeg,
      trunkLateralLeanDeg,
      trunkForwardFlexionDeg,
      comWorldM: coms[idx],
      vGrfBw: bw,
      vGrfNewtons: bw !== null ? round2(bw * bodyMassKg * GRAVITY) : null,
      meanReprojErrorPx: frame.meanReprojErrorPx,
      meanRayMissMm: frame.meanRayMissMm,
    }
  })

  return {
    frames: outFrames,
    peakRightFlexionDeg: maxOrNull(outFrames.map((f) => f.rightKnee?.flexionDeg)),
    peakLeftFlexionDeg: maxOrNull(outFrames.map((f) => f.leftKnee?.flexionDeg)),
    peakRightValgusDeg: maxOrNull(outFrames.map((f) => f.rightKnee?.valgusDeg)),
    peakLeftValgusDeg: maxOrNull(outFrames.map((f) => f.leftKnee?.valgusDeg)),
    peakVgrfBw: maxOrNull(outFrames.map((f) => f.vGrfBw)),
    peakVgrfNewtons: maxOrNull(outFrames.map((f) => f.vGrfNewtons)),
    bodyMassKg,
  }
}