import { describe, expect, it } from 'vitest'
import { analyzeSession } from '../src/engine/analyzeSession'
import { buildDemoCapture } from '../src/engine/demoSessions'
import { POSE_LANDMARK } from '../src/engine/landmarks'
import {
  classifyTrunkLeanDirection,
  computeCameraYawDeg,
  computePelvicDropDeg,
  computePlaneAlignmentErrorDeg,
  computePlantFootOffsetRatio,
  computeWorld3DKneeFlexionDeg,
  inferClipFacingSign,
} from '../src/engine/metrics'
import type { LandmarkSample, RecordedFrame } from '../src/types/report'

function blankPose(vis = 0.95): LandmarkSample[] {
  return Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, z: 0, visibility: vis }))
}

function makeWorldYaw(yawDeg: number): LandmarkSample[] {
  const w = blankPose(0.95)
  const rad = (yawDeg * Math.PI) / 180
  w[POSE_LANDMARK.LEFT_HIP] = { x: 0.15 * Math.cos(rad), y: 0, z: 0.15 * Math.sin(rad), visibility: 0.95 }
  w[POSE_LANDMARK.RIGHT_HIP] = { x: -0.15 * Math.cos(rad), y: 0, z: -0.15 * Math.sin(rad), visibility: 0.95 }
  w[POSE_LANDMARK.LEFT_SHOULDER] = { x: 0.2 * Math.cos(rad), y: -0.5, z: 0.2 * Math.sin(rad), visibility: 0.95 }
  w[POSE_LANDMARK.RIGHT_SHOULDER] = { x: -0.2 * Math.cos(rad), y: -0.5, z: -0.2 * Math.sin(rad), visibility: 0.95 }
  return w
}

function makeZoomedFrontalPose(scale: number, hipDropFrac: number, rightValgusShift: number): LandmarkSample[] {
  const p = blankPose(0.95)
  const shoulderHalf = 0.08 * scale
  const hipHalf = 0.055 * scale
  const torsoH = 0.22 * scale
  const legStanding = 0.36 * scale
  const legActual = legStanding * (1 - hipDropFrac)
  const hipY = 0.42 + (legStanding - legActual) * 0.5
  const ankleY = hipY + legActual

  p[POSE_LANDMARK.LEFT_SHOULDER] = { x: 0.5 + shoulderHalf, y: hipY - torsoH, z: 0, visibility: 0.95 }
  p[POSE_LANDMARK.RIGHT_SHOULDER] = { x: 0.5 - shoulderHalf, y: hipY - torsoH, z: 0, visibility: 0.95 }
  p[POSE_LANDMARK.LEFT_HIP] = { x: 0.5 + hipHalf, y: hipY, z: 0, visibility: 0.95 }
  p[POSE_LANDMARK.RIGHT_HIP] = { x: 0.5 - hipHalf, y: hipY, z: 0, visibility: 0.95 }
  p[POSE_LANDMARK.LEFT_KNEE] = { x: 0.5 + hipHalf, y: (hipY + ankleY) / 2, z: 0, visibility: 0.95 }
  p[POSE_LANDMARK.RIGHT_KNEE] = {
    x: 0.5 - hipHalf + rightValgusShift * scale,
    y: (hipY + ankleY) / 2,
    z: 0,
    visibility: 0.95,
  }
  p[POSE_LANDMARK.LEFT_ANKLE] = { x: 0.5 + hipHalf, y: ankleY - 0.05 * scale, z: 0, visibility: 0.95 }
  p[POSE_LANDMARK.RIGHT_ANKLE] = { x: 0.5 - hipHalf, y: ankleY, z: 0, visibility: 0.95 }
  return p
}

describe('3D worldLandmarks Camera Yaw & Perspective Gate', () => {
  it('computes accurate 3D yaw across frontal, oblique, and sagittal alignments', () => {
    expect(computeCameraYawDeg(makeWorldYaw(0))).toBeCloseTo(0, 3)
    expect(computeCameraYawDeg(makeWorldYaw(28))).toBeCloseTo(28, 3)
    expect(computeCameraYawDeg(makeWorldYaw(90))).toBeCloseTo(90, 3)
    expect(computePlaneAlignmentErrorDeg(28, 'frontal')).toBeCloseTo(28, 3)
    expect(computePlaneAlignmentErrorDeg(85, 'sagittal')).toBeCloseTo(5, 3)
  })

  it('flags off-axis perspective drift when world yaw exceeds 15 deg', () => {
    const frames: RecordedFrame[] = Array.from({ length: 30 }, (_, i) => ({
      timestampMs: (i * 1000) / 60,
      landmarks: makeZoomedFrontalPose(1.0, 0, 0),
      worldLandmarks: makeWorldYaw(26),
    }))
    const res = analyzeSession({
      frames,
      drill: 'single_leg_squat',
      mode: 'video',
      cameraPlane: 'frontal',
      recordedFps: 60,
      modelQuality: 'heavy',
    })
    expect(res.report.cameraCalibration?.perspectiveReliable).toBe(false)
    expect(res.report.cameraCalibration?.medianYawDeg).toBeCloseTo(26, 0)
  })

  it('computes 3D metric knee flexion from worldLandmarks', () => {
    const w = blankPose(0.95)
    w[POSE_LANDMARK.RIGHT_HIP] = { x: 0, y: 0, z: 0, visibility: 0.95 }
    w[POSE_LANDMARK.RIGHT_KNEE] = { x: 0, y: 0.4, z: 0, visibility: 0.95 }
    w[POSE_LANDMARK.RIGHT_ANKLE] = { x: 0, y: 0.4, z: 0.4, visibility: 0.95 }
    expect(computeWorld3DKneeFlexionDeg(w, 'right')).toBeCloseTo(90, 3)
  })
})

describe('Scale-Invariant Perspective Zoom & Facing Lock', () => {
  it('prevents false depth drift when athlete approaches camera by 1.6x during a cut', () => {
    const frames: RecordedFrame[] = []
    for (let i = 0; i <= 90; i += 1) {
      const t = (i * 1000) / 120
      const scale = 0.8 + (i / 90) * 0.48 // 1.6x apparent height increase
      const phase = i >= 35 && i <= 75 ? Math.sin(((i - 35) / 40) * Math.PI) : 0
      frames.push({
        timestampMs: t,
        landmarks: makeZoomedFrontalPose(scale, phase * 0.25, phase * 0.03),
      })
    }
    const res = analyzeSession({
      frames,
      drill: 'sidestep_cut',
      mode: 'video',
      cameraPlane: 'frontal',
      recordedFps: 120,
      modelQuality: 'heavy',
      skipSmoothing: true,
    })
    expect(res.report.repsAnalyzed).toBe(1)
    expect(res.repDetails[0].hipDropPct).toBeCloseTo(25, 0)
  })

  it('locks clip facing sign by majority vote even if a single frame flips', () => {
    const normal = makeZoomedFrontalPose(1, 0, 0)
    const flipped = makeZoomedFrontalPose(1, 0, 0)
    flipped[POSE_LANDMARK.LEFT_HIP].x = 0.44
    flipped[POSE_LANDMARK.RIGHT_HIP].x = 0.56
    expect(inferClipFacingSign([{ landmarks: normal }, { landmarks: normal }, { landmarks: flipped }])).toBe(1)
  })
})

describe('Clinical Mechanics: Ipsilateral Lean, Pelvic Drop, Plant Offset & IC/40ms', () => {
  it('distinguishes ipsilateral vs contralateral trunk lean and computes Trendelenburg pelvic drop', () => {
    // Facing camera (facingSign = +1): right leg is on image-left (-x), left leg is on image-right (+x)
    expect(classifyTrunkLeanDirection(-10, 'right', 1)).toBe('ipsilateral')
    expect(classifyTrunkLeanDirection(10, 'right', 1)).toBe('contralateral')
    expect(classifyTrunkLeanDirection(10, 'left', 1)).toBe('ipsilateral')
    expect(classifyTrunkLeanDirection(1.5, 'left', 1)).toBe('neutral')

    const pose = makeZoomedFrontalPose(1, 0, 0)
    pose[POSE_LANDMARK.LEFT_HIP].y = 0.42 + 0.11 * Math.tan((12 * Math.PI) / 180)
    expect(computePelvicDropDeg(pose, 1, 0.35, 0)).toBeCloseTo(12, 2)
    expect(computePelvicDropDeg(pose, 1, 0.35, 4)).toBeCloseTo(8, 2)

    pose[POSE_LANDMARK.RIGHT_ANKLE].x = 0.5 - 0.16 // offset 0.16 / shoulderSpan 0.16 = 1.0x
    expect(computePlantFootOffsetRatio(pose, 'right', 1)).toBeCloseTo(1.0, 3)
  })

  it('computes IC onset, 0-40 ms valgus burst, collapse velocity, GCT, LESS checklist, and filter ablation', () => {
    const dvj = buildDemoCapture('demo_dvj')
    const res = analyzeSession({
      frames: dvj.frames,
      drill: dvj.drill,
      mode: 'video',
      cameraPlane: 'frontal',
      recordedFps: dvj.recordedFps,
      modelQuality: 'heavy',
      aspectRatio: dvj.aspectRatio,
    })

    expect(res.report.filterMethod).toBe('butterworth_zero_phase')
    expect(res.report.filterAblation).toHaveLength(3)
    expect(res.report.repsAnalyzed).toBe(1)
    expect(res.report.reps[0].icMs).not.toBeNull()
    expect((res.report.reps[0].icMs as number)).toBeLessThanOrEqual(res.report.reps[0].startMs)
    expect((res.report.reps[0].groundContactMs as number)).toBeGreaterThan(250)
    expect((res.report.reps[0].fppa40MsExcursionDeg as number)).toBeGreaterThanOrEqual(0)
    expect((res.report.reps[0].peakValgusVelocityDegPerSec as number)).toBeGreaterThan(10)
    expect(res.report.lessChecklist?.length).toBe(4)
    expect(res.report.metrics.some((m) => m.id === 'fppa_40ms_burst')).toBe(true)
    expect(res.report.metrics.some((m) => m.id === 'valgus_velocity')).toBe(true)
    expect(res.report.metrics.some((m) => m.id === 'ground_contact_time')).toBe(true)
  })

  it('scores sagittal sprint_deceleration braking absorption depth', () => {
    const frames: RecordedFrame[] = Array.from({ length: 48 }, (_, i) => {
      const t = (i * 1000) / 120
      const phase = i >= 8 && i <= 38 ? Math.sin(((i - 8) / 30) * Math.PI) : 0
      const flexDeg = 12 + 30 * phase // peaks at 42 deg -> stiff braking
      const rad = (flexDeg * Math.PI) / 180
      const p = blankPose(0.95)
      p[POSE_LANDMARK.RIGHT_HIP] = { x: 0.5, y: 0.35, z: 0, visibility: 0.95 }
      p[POSE_LANDMARK.RIGHT_KNEE] = { x: 0.5, y: 0.6, z: 0, visibility: 0.95 }
      p[POSE_LANDMARK.RIGHT_ANKLE] = {
        x: 0.5 - 0.25 * Math.sin(rad),
        y: 0.6 + 0.25 * Math.cos(rad),
        z: 0,
        visibility: 0.95,
      }
      return { timestampMs: t, landmarks: p }
    })

    const res = analyzeSession({
      frames,
      drill: 'sprint_deceleration',
      mode: 'video',
      cameraPlane: 'sagittal',
      recordedFps: 120,
      modelQuality: 'heavy',
      skipSmoothing: true,
    })
    expect(res.report.repsAnalyzed).toBe(1)
    expect(res.report.metrics.find((m) => m.id === 'peak_knee_flexion')?.tier).toBe('needs_work')
  })
})