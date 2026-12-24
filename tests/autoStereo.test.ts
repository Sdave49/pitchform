import { describe, expect, it } from 'vitest'
import {
  autoCalibrateStereoFromPoses,
  estimateMotionSyncOffset,
  placeWorldSkeletonInCamera,
  solveRigidProcrustes3D,
} from '../src/engine/autoStereoCalibration'
import { POSE_LANDMARK } from '../src/engine/landmarks'
import {
  add3,
  lerp3,
  mat3Det,
  mat3Mul,
  mat3MulVec,
  mat3Transpose,
  rodriguesToMat3,
  sub3,
  svd3x3,
  vec3,
} from '../src/engine/math3d'
import type { Mat3, Vec3 } from '../src/engine/math3d'
import { runDualPhone3dPipeline } from '../src/engine/opensimExport'
import {
  createLookAtCamera,
  createPinholeIntrinsics,
  projectWorldPoint,
} from '../src/engine/stereoCalibration'
import type { CalibratedCamera } from '../src/engine/stereoCalibration'
import type { LandmarkSample, RecordedFrame } from '../src/types/report'

function buildStationarySquatPose(tSec: number): Array<Vec3 | null> {
  // Strictly in-place squat (planar-ish motion that breaks naive 8-point Essential Matrix)
  const phase = tSec >= 0.25 && tSec <= 0.95 ? Math.sin(((tSec - 0.25) / 0.7) * Math.PI) : 0
  const flexRad = ((10 + 52 * phase) * Math.PI) / 180
  const valgusRad = ((12 * phase * phase) * Math.PI) / 180

  const femur = 0.42
  const tibia = 0.42

  const rAnkle = vec3(-0.13, 0.08, 0)
  const rKnee = vec3(
    rAnkle.x + tibia * Math.sin(valgusRad * 0.55),
    rAnkle.y + tibia * Math.cos(flexRad * 0.55),
    rAnkle.z + tibia * Math.sin(flexRad * 0.55),
  )
  const rHip = vec3(
    rKnee.x - femur * Math.sin(valgusRad * 0.45),
    rKnee.y + femur * Math.cos(flexRad * 0.45),
    rKnee.z - femur * Math.sin(flexRad * 0.45),
  )
  const lHip = vec3(rHip.x + 0.22, rHip.y, rHip.z)
  const lKnee = vec3(lHip.x, lHip.y - 0.39, lHip.z + 0.1 * phase)
  const lAnkle = vec3(lKnee.x, Math.max(0.08, lKnee.y - 0.39), lKnee.z - 0.06 * phase)

  const midHip = lerp3(lHip, rHip, 0.5)
  const pts: Array<Vec3 | null> = new Array(33).fill(null)
  pts[POSE_LANDMARK.NOSE] = add3(midHip, vec3(0, 0.72, 0.08))
  pts[POSE_LANDMARK.LEFT_SHOULDER] = add3(midHip, vec3(0.18, 0.52, 0.02))
  pts[POSE_LANDMARK.RIGHT_SHOULDER] = add3(midHip, vec3(-0.18, 0.52, 0.02))
  pts[POSE_LANDMARK.LEFT_HIP] = lHip
  pts[POSE_LANDMARK.RIGHT_HIP] = rHip
  pts[POSE_LANDMARK.LEFT_KNEE] = lKnee
  pts[POSE_LANDMARK.RIGHT_KNEE] = rKnee
  pts[POSE_LANDMARK.LEFT_ANKLE] = lAnkle
  pts[POSE_LANDMARK.RIGHT_ANKLE] = rAnkle
  pts[POSE_LANDMARK.RIGHT_HEEL] = add3(rAnkle, vec3(0, -0.04, -0.05))
  pts[POSE_LANDMARK.RIGHT_FOOT_INDEX] = add3(rAnkle, vec3(0, -0.04, 0.19))
  pts[POSE_LANDMARK.LEFT_HEEL] = add3(lAnkle, vec3(0, -0.04, -0.05))
  pts[POSE_LANDMARK.LEFT_FOOT_INDEX] = add3(lAnkle, vec3(0, -0.04, 0.19))
  return pts
}

function projectToMediaPipeFrame(
  cam: CalibratedCamera,
  tsMs: number,
  worldPts: ReadonlyArray<Vec3 | null>,
  worldDepthNoiseM = 0,
  seedInit = 1,
): RecordedFrame {
  let s = seedInit >>> 0
  const rand = () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return (s / 4294967296 - 0.5) * 2
  }

  // Camera-space hip midpoint for root-relative MediaPipe worldLandmarks
  const lH = worldPts[POSE_LANDMARK.LEFT_HIP]
  const rH = worldPts[POSE_LANDMARK.RIGHT_HIP]
  const hipMidWorld = lH && rH ? lerp3(lH, rH, 0.5) : vec3(0, 0.9, 0)
  const hipMidCam = add3(mat3MulVec(cam.R, hipMidWorld), cam.t)

  const lms: LandmarkSample[] = []
  const wLms: LandmarkSample[] = []

  for (let i = 0; i < worldPts.length; i += 1) {
    const pt = worldPts[i]
    if (!pt) {
      lms.push({ x: 0.5, y: 0.5, z: 0, visibility: 0 })
      wLms.push({ x: 0, y: 0, z: 0, visibility: 0 })
      continue
    }
    const p = projectWorldPoint(cam.intrinsics, cam.R, cam.t, pt)
    if (!p) {
      lms.push({ x: 0.5, y: 0.5, z: 0, visibility: 0 })
      wLms.push({ x: 0, y: 0, z: 0, visibility: 0 })
      continue
    }
    lms.push({
      x: p.u / cam.intrinsics.width,
      y: p.v / cam.intrinsics.height,
      z: 0,
      visibility: 0.94,
    })

    // Root-relative 3D point in camera coordinates + realistic monocular depth noise
    const ptCam = add3(mat3MulVec(cam.R, pt), cam.t)
    const rel = sub3(ptCam, hipMidCam)
    wLms.push({
      x: rel.x + rand() * worldDepthNoiseM * 0.4,
      y: rel.y + rand() * worldDepthNoiseM * 0.4,
      z: rel.z + rand() * worldDepthNoiseM,
      visibility: 0.94,
    })
  }

  return { timestampMs: tsMs, landmarks: lms, worldLandmarks: wLms }
}

describe('svd3x3 and rigid 3D Procrustes primitives', () => {
  it('reconstructs arbitrary 3x3 matrix via svd3x3 and solves exact Kabsch rotation/translation', () => {
    const A: Mat3 = [
      [3, -1, 2],
      [1, 5, -4],
      [-2, 0, 6],
    ]
    const { U, S, V } = svd3x3(A)
    const diagS: Mat3 = [
      [S[0], 0, 0],
      [0, S[1], 0],
      [0, 0, S[2]],
    ]
    const recon = mat3Mul(U, mat3Mul(diagS, mat3Transpose(V)))
    for (let r = 0; r < 3; r += 1) {
      for (let c = 0; c < 3; c += 1) {
        expect(recon[r][c]).toBeCloseTo(A[r][c], 6)
      }
    }
    expect(Math.abs(mat3Det(U))).toBeCloseTo(1, 6)

    const trueR = rodriguesToMat3(vec3(0.25, -0.8, 0.15))
    const trueT = vec3(1.2, -0.4, 0.7)
    const src = [vec3(0, 0, 0), vec3(1, 0, 0), vec3(0, 1, 0), vec3(0, 0, 1), vec3(0.5, 0.6, -0.4)]
    const dst = src.map((p) => add3(mat3MulVec(trueR, p), trueT))
    const fit = solveRigidProcrustes3D(src, dst)
    expect(fit).not.toBeNull()
    expect(fit!.rmseM).toBeLessThan(1e-6)
    expect(fit!.t.x).toBeCloseTo(trueT.x, 5)
    expect(fit!.t.y).toBeCloseTo(trueT.y, 5)
    expect(fit!.t.z).toBeCloseTo(trueT.z, 5)
  })

  it('places root-relative worldLandmarks accurately into camera coordinates', () => {
    const intr = createPinholeIntrinsics(1280, 720, 66)
    const cam = createLookAtCamera('camA', intr, vec3(-1.5, 1.1, 2.8), vec3(0, 0.9, 0))
    const pose = buildStationarySquatPose(0.5)
    const frame = projectToMediaPipeFrame(cam, 500, pose, 0)
    const placed = placeWorldSkeletonInCamera(frame.landmarks, frame.worldLandmarks!, intr, 0.5)
    expect(placed).not.toBeNull()
    const placedKnee = placed!.get(POSE_LANDMARK.RIGHT_KNEE)!
    const trueKneeCam = add3(mat3MulVec(cam.R, pose[POSE_LANDMARK.RIGHT_KNEE]!), cam.t)
    expect(placedKnee.x).toBeCloseTo(trueKneeCam.x, 3)
    expect(placedKnee.y).toBeCloseTo(trueKneeCam.y, 3)
    expect(placedKnee.z).toBeCloseTo(trueKneeCam.z, 3)
  })
})

describe('Zero-Setup HumanCalib Procrustes + 7-DOF Focal BA + 3-Tier Sync', () => {
  it('calibrates a stationary squat with +0.9m height diff, +/-8 deg tilts, EIS focal crop (58 vs 66 deg), +/-3cm depth noise, and muted +0.64s delay', () => {
    // True camera intrinsics: Phone A is 66 deg, Phone B is EIS-cropped to 58 deg!
    const trueIntrA = createPinholeIntrinsics(1280, 720, 66)
    const trueIntrB = createPinholeIntrinsics(1280, 720, 58)
    // User only supplies default nominal 66 deg for BOTH phones
    const nominalIntrA = createPinholeIntrinsics(1280, 720, 66)
    const nominalIntrB = createPinholeIntrinsics(1280, 720, 66)

    // Phone A: low tripod (0.85 m high), rolled +6 deg
    const rawCamA = createLookAtCamera('camA', trueIntrA, vec3(-1.8, 0.85, 2.6), vec3(0, 0.9, 0))
    const rollA = rodriguesToMat3(vec3(0, 0, (6 * Math.PI) / 180))
    const camA: CalibratedCamera = {
      ...rawCamA,
      R: mat3Mul(rollA, rawCamA.R),
      t: mat3MulVec(rollA, rawCamA.t),
    }

    // Phone B: high tripod (1.75 m high -> 0.90 m higher!), angled ~72 deg away, rolled -8 deg
    const rawCamB = createLookAtCamera('camB', trueIntrB, vec3(2.1, 1.75, 2.3), vec3(0, 0.85, 0))
    const rollB = rodriguesToMat3(vec3(0, 0, (-8 * Math.PI) / 180))
    const camB: CalibratedCamera = {
      ...rawCamB,
      R: mat3Mul(rollB, rawCamB.R),
      t: mat3MulVec(rollB, rawCamB.t),
    }

    const trueOffsetSec = 0.64

    // Phone A: 60 fps (world t = 0..1.2s) with +/- 3 cm monocular depth noise in worldLandmarks
    const framesA: RecordedFrame[] = Array.from({ length: 73 }, (_, i) =>
      projectToMediaPipeFrame(camA, (i * 1000) / 60, buildStationarySquatPose(i / 60), 0.03, 100 + i),
    )

    // Phone B: 60 fps shifted by +0.64s (world t = -0.64..1.36s)
    const framesB: RecordedFrame[] = Array.from({ length: 121 }, (_, i) => {
      const tB = i / 60
      const tWorld = Math.max(0, Math.min(1.2, tB - trueOffsetSec))
      return projectToMediaPipeFrame(camB, tB * 1000, buildStationarySquatPose(tWorld), 0.03, 500 + i)
    })

    // Tier 2: Motion Sync on muted clips
    const motionSync = estimateMotionSyncOffset(framesA, framesB)
    expect(motionSync.confidence).toBe('locked')
    expect(Math.abs(motionSync.offsetSec - trueOffsetSec)).toBeLessThan(0.025)

    // Procrustes + 7-DOF Focal-Length BA + Tier 3 Sub-Frame Epipolar Offset Refinement
    // Intentionally perturb coarse offset by +28 ms to test Tier 3 sub-frame recovery
    const autoCal = autoCalibrateStereoFromPoses(framesA, framesB, nominalIntrA, nominalIntrB, {
      offsetSec: motionSync.offsetSec + 0.028,
      athleteHeightM: 1.72,
      refineTimeOffset: true,
      refineFocalLength: true,
    })

    expect(autoCal).not.toBeNull()
    expect(autoCal!.initMethod).toBe('procrustes_3d')
    expect(autoCal!.rig.quality).toBe('good')
    expect(autoCal!.worstCamAngularErrorMrad).toBeLessThan(15)
    // Tier 3 sub-frame refiner recovers true 0.64s offset within < 10 ms
    expect(Math.abs(autoCal!.refinedOffsetSec - trueOffsetSec)).toBeLessThan(0.01)
    // BA detects Phone B's EIS crop (~58 deg vs nominal 66 deg)
    expect(autoCal!.estimatedFovBDeg).toBeLessThan(63)
    expect(autoCal!.estimatedFovBDeg).toBeGreaterThan(53)
    // Height difference (~0.90 m) recovered cleanly despite tilts
    expect(Math.abs(autoCal!.phoneHeightDiffM - 0.9)).toBeLessThan(0.22)

    // Feed auto-calibrated rig straight into full 3D Grood-Suntay pipeline
    const session = runDualPhone3dPipeline({
      drill: 'single_leg_squat',
      framesA,
      framesB,
      rig: autoCal!.rig,
      offsetSec: autoCal!.refinedOffsetSec,
      bodyMassKg: 70,
      upAxis: 'y',
    })

    expect(session.triangulation.meanReprojErrorPx).toBeLessThan(3)
    expect(session.kinematics.peakRightFlexionDeg as number).toBeGreaterThan(52)
    expect(session.kinematics.peakRightFlexionDeg as number).toBeLessThan(70)
    expect(session.kinematics.peakRightValgusDeg as number).toBeGreaterThan(8)
    expect(session.kinematics.peakRightValgusDeg as number).toBeLessThan(16)
  })
})