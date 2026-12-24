import { describe, expect, it } from 'vitest'
import { solveRigidBoneLengthIk3d } from '../src/engine/ik3d'
import { computeGroodSuntayKnee3D, computeSessionKinematics3D } from '../src/engine/kinematics3d'
import { POSE_LANDMARK } from '../src/engine/landmarks'
import { mat3MulVec, rodriguesToMat3, vec3 } from '../src/engine/math3d'
import type { Vec3 } from '../src/engine/math3d'
import {
  buildDual3dReferenceTrial,
  buildOpenSimMot,
  buildOpenSimTrc,
} from '../src/engine/opensimExport'
import type { TriangulatedFrame3D } from '../src/engine/triangulation'

function emptyJoints(): Array<Vec3 | null> {
  return new Array(33).fill(null)
}

function buildStandingRig(params: {
  rightFlexDeg?: number
  rightValgusDeg?: number
  leftValgusDeg?: number
  rightIntRotDeg?: number
  leftIntRotDeg?: number
  headingYawDeg?: number
}): Array<Vec3 | null> {
  const pts = emptyJoints()
  const femur = 0.42
  const tibia = 0.42

  const rFlex = ((params.rightFlexDeg ?? 0) * Math.PI) / 180
  const rValg = ((params.rightValgusDeg ?? 0) * Math.PI) / 180
  const lValg = ((params.leftValgusDeg ?? 0) * Math.PI) / 180
  const rRot = ((params.rightIntRotDeg ?? 0) * Math.PI) / 180
  const lRot = ((params.leftIntRotDeg ?? 0) * Math.PI) / 180

  const rHip = vec3(-0.11, 0.92, 0)
  const lHip = vec3(0.11, 0.92, 0)
  pts[POSE_LANDMARK.RIGHT_HIP] = rHip
  pts[POSE_LANDMARK.LEFT_HIP] = lHip
  pts[POSE_LANDMARK.RIGHT_SHOULDER] = vec3(-0.18, 1.44, 0)
  pts[POSE_LANDMARK.LEFT_SHOULDER] = vec3(0.18, 1.44, 0)
  pts[POSE_LANDMARK.NOSE] = vec3(0, 1.62, 0.08)

  // Right leg (valgus bends knee toward +X midline; flexion swings ankle toward -Z)
  const rKnee = vec3(rHip.x + femur * Math.sin(rValg / 2), rHip.y - femur * Math.cos(rValg / 2), 0)
  const rAnkle = vec3(
    rKnee.x - tibia * Math.sin(rValg / 2),
    rKnee.y - tibia * Math.cos(rFlex) * Math.cos(rValg / 2),
    rKnee.z - tibia * Math.sin(rFlex),
  )
  pts[POSE_LANDMARK.RIGHT_KNEE] = rKnee
  pts[POSE_LANDMARK.RIGHT_ANKLE] = rAnkle
  // Rigid right foot rotated internally toward +X midline
  pts[POSE_LANDMARK.RIGHT_HEEL] = vec3(
    rAnkle.x - 0.05 * Math.sin(rRot),
    rAnkle.y - 0.04,
    rAnkle.z - 0.05 * Math.cos(rRot),
  )
  pts[POSE_LANDMARK.RIGHT_FOOT_INDEX] = vec3(
    rAnkle.x + 0.2 * Math.sin(rRot),
    rAnkle.y - 0.04,
    rAnkle.z + 0.2 * Math.cos(rRot),
  )

  // Left leg (valgus bends knee toward -X midline)
  const lKnee = vec3(lHip.x - femur * Math.sin(lValg / 2), lHip.y - femur * Math.cos(lValg / 2), 0)
  const lAnkle = vec3(lKnee.x + tibia * Math.sin(lValg / 2), lKnee.y - tibia * Math.cos(lValg / 2), 0)
  pts[POSE_LANDMARK.LEFT_KNEE] = lKnee
  pts[POSE_LANDMARK.LEFT_ANKLE] = lAnkle
  // Rigid left foot rotated internally toward -X midline
  pts[POSE_LANDMARK.LEFT_HEEL] = vec3(
    lAnkle.x + 0.05 * Math.sin(lRot),
    lAnkle.y - 0.04,
    lAnkle.z - 0.05 * Math.cos(lRot),
  )
  pts[POSE_LANDMARK.LEFT_FOOT_INDEX] = vec3(
    lAnkle.x - 0.2 * Math.sin(lRot),
    lAnkle.y - 0.04,
    lAnkle.z + 0.2 * Math.cos(lRot),
  )

  if (params.headingYawDeg) {
    const rot = rodriguesToMat3(vec3(0, (params.headingYawDeg * Math.PI) / 180, 0))
    return pts.map((p) => (p ? mat3MulVec(rot, p) : null))
  }
  return pts
}

describe('ISB Grood-Suntay 3D Knee Angles & Yaw-Rotation Invariance', () => {
  it('measures exact 3D flexion (0, 45, 90 deg), bilateral valgus/varus, and tibial rotation', () => {
    const straight = buildStandingRig({ rightFlexDeg: 0 })
    const flex45 = buildStandingRig({ rightFlexDeg: 45 })
    const flex90 = buildStandingRig({ rightFlexDeg: 90 })

    const mkPelvis = (pts: ReadonlyArray<Vec3 | null>) => {
      const s = computeSessionKinematics3D([
        {
          timestampMs: 0,
          joints: [...pts],
          jointConfidences: new Array(33).fill(0.95),
          meanReprojErrorPx: 0,
          meanRayMissMm: 0,
          validJointCount: 13,
        },
      ])
      return s.frames[0]
    }

    expect(mkPelvis(straight).rightKnee?.flexionDeg).toBeCloseTo(0, 1)
    expect(mkPelvis(flex45).rightKnee?.flexionDeg).toBeCloseTo(45, 1)
    expect(mkPelvis(flex90).rightKnee?.flexionDeg).toBeCloseTo(90, 1)

    const valgusRig = buildStandingRig({ rightValgusDeg: 20, leftValgusDeg: 16 })
    const valgusRes = mkPelvis(valgusRig)
    expect(valgusRes.rightKnee?.valgusDeg).toBeCloseTo(20, 1)
    expect(valgusRes.leftKnee?.valgusDeg).toBeCloseTo(16, 1)

    const varusRig = buildStandingRig({ rightValgusDeg: -14 })
    expect(mkPelvis(varusRig).rightKnee?.valgusDeg).toBeCloseTo(-14, 1)

    const intRotRig = buildStandingRig({ rightIntRotDeg: 18, leftIntRotDeg: 15 })
    const intRotRes = mkPelvis(intRotRig)
    expect(intRotRes.rightKnee?.axialRotationDeg).toBeCloseTo(18, 1)
    expect(intRotRes.leftKnee?.axialRotationDeg).toBeCloseTo(15, 1)

    expect(computeGroodSuntayKnee3D(flex45, 'right', null)?.flexionDeg).toBeCloseTo(45, 1)
  })

  it('stays invariant when athlete turns 45 deg obliquely relative to camera axes', () => {
    const base = buildStandingRig({ rightFlexDeg: 52, rightValgusDeg: 14, headingYawDeg: 0 })
    const turned = buildStandingRig({ rightFlexDeg: 52, rightValgusDeg: 14, headingYawDeg: 45 })

    const run = (pts: ReadonlyArray<Vec3 | null>) =>
      computeSessionKinematics3D([
        {
          timestampMs: 0,
          joints: [...pts],
          jointConfidences: new Array(33).fill(0.95),
          meanReprojErrorPx: 0,
          meanRayMissMm: 0,
          validJointCount: 13,
        },
      ]).frames[0].rightKnee!

    const k0 = run(base)
    const k45 = run(turned)
    expect(k45.flexionDeg).toBeCloseTo(k0.flexionDeg, 2)
    expect(k45.valgusDeg).toBeCloseTo(k0.valgusDeg, 2)
  })
})

describe('Rigid Bone-Length 3D IK Stability', () => {
  it('crushes noisy femur/tibia length jitter from >10 mm SD down to < 0.5 mm SD', () => {
    const base = buildStandingRig({ rightFlexDeg: 25 })
    const frames: TriangulatedFrame3D[] = Array.from({ length: 50 }, (_, i) => {
      const jitter = (i % 2 === 0 ? 1 : -1) * 0.018
      const joints = base.map((p, idx) => {
        if (!p) return null
        if (idx === POSE_LANDMARK.RIGHT_KNEE) return vec3(p.x, p.y + jitter, p.z + jitter * 0.5)
        return { ...p }
      })
      return {
        timestampMs: (i * 1000) / 60,
        joints,
        jointConfidences: new Array(33).fill(0.9),
        meanReprojErrorPx: 1.5,
        meanRayMissMm: 3,
        validJointCount: 13,
      }
    })

    const ik = solveRigidBoneLengthIk3d(frames, { cutoffHz: 10, iterations: 28 })
    const femurStat = ik.stabilityAblation.find((s) => s.segmentId === 'right_femur')
    expect(femurStat).toBeDefined()
    expect(femurStat!.rawLengthSdMm).toBeGreaterThan(10)
    expect(femurStat!.ikLengthSdMm).toBeLessThan(0.5)
    expect(ik.segmentLengths.rightFemurM).toBeCloseTo(0.42, 2)
  })
})

describe('de Leva 3D CoM vGRF & OpenSim .trc/.mot Export Pipeline', () => {
  it('estimates ~1.0 BW in quiet stance and > 2.0 BW peak during vertical landing deceleration', () => {
    const base = buildStandingRig({})
    const frames: TriangulatedFrame3D[] = Array.from({ length: 80 }, (_, i) => {
      const t = i / 100
      const u = (t - 0.4) / 0.11
      const dy = -0.22 * Math.exp(-u * u)
      const joints = base.map((p) => (p ? vec3(p.x, p.y + dy, p.z) : null))
      return {
        timestampMs: t * 1000,
        joints,
        jointConfidences: new Array(33).fill(0.95),
        meanReprojErrorPx: 0.5,
        meanRayMissMm: 1,
        validJointCount: 13,
      }
    })

    const kin = computeSessionKinematics3D(frames, { bodyMassKg: 75, sampleRateHz: 100 })
    expect(kin.frames[4].vGrfBw).toBeCloseTo(1.0, 1)
    expect(kin.peakVgrfBw as number).toBeGreaterThan(2.5)
    expect(kin.peakVgrfNewtons as number).toBeGreaterThan(1800)
  })

  it('runs the full dual-phone 3D reference trial and exports valid OpenSim .trc and .mot files', () => {
    const session = buildDual3dReferenceTrial()
    expect(session.ik.frames.length).toBe(133)
    expect(session.triangulation.meanReprojErrorPx).toBeLessThan(1.0)
    expect(session.kinematics.peakRightFlexionDeg as number).toBeGreaterThan(45)
    expect(session.kinematics.peakRightValgusDeg as number).toBeGreaterThan(8)

    const trc = buildOpenSimTrc(session, 'cut_3d.trc')
    const trcLines = trc.trim().split('\n')
    expect(trcLines[0]).toContain('PathFileType\t4\t(X/Y/Z)\tcut_3d.trc')
    expect(trcLines[2]).toContain('\t133\t13\tmm\t')
    expect(trc).not.toContain('NaN')

    const mot = buildOpenSimMot(session)
    expect(mot).toContain('version=1')
    expect(mot).toContain('nRows=133')
    expect(mot).toContain('inDegrees=yes')
    expect(mot).toContain('endheader')
    expect(mot).not.toContain('NaN')
  })
})