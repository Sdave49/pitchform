import { describe, expect, it } from 'vitest'
import { analyzeSession } from '../src/engine/analyzeSession'
import { POSE_LANDMARK } from '../src/engine/landmarks'
import {
  computeKneeFlexionDeg,
  computeLateralTrunkLeanDeg,
  computeLimbSymmetryIndex,
  computeNordicPoseMetrics,
  computeSignedFppaDeg,
} from '../src/engine/metrics'
import type { LandmarkSample, RecordedFrame } from '../src/types/report'

function blankPose(visibility = 0.95): LandmarkSample[] {
  return Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, z: 0, visibility }))
}

function setPt(
  pose: LandmarkSample[],
  idx: number,
  x: number,
  y: number,
  visibility = 0.95,
): void {
  pose[idx] = { x, y, z: 0, visibility }
}

function makeFrontalPose(params: {
  hipY: number
  leftAnkleY?: number
  rightAnkleY?: number
  leftKneeShiftX?: number
  rightKneeShiftX?: number
  trunkTiltX?: number
}): LandmarkSample[] {
  const pose = blankPose(0.95)
  const hipY = params.hipY
  const lAnkleY = params.leftAnkleY ?? 0.9
  const rAnkleY = params.rightAnkleY ?? 0.9
  const tilt = params.trunkTiltX ?? 0

  setPt(pose, POSE_LANDMARK.LEFT_SHOULDER, 0.58 + tilt, hipY - 0.28)
  setPt(pose, POSE_LANDMARK.RIGHT_SHOULDER, 0.42 + tilt, hipY - 0.28)
  setPt(pose, POSE_LANDMARK.LEFT_HIP, 0.56, hipY)
  setPt(pose, POSE_LANDMARK.RIGHT_HIP, 0.44, hipY)

  setPt(pose, POSE_LANDMARK.LEFT_KNEE, 0.56 + (params.leftKneeShiftX ?? 0), (hipY + lAnkleY) / 2)
  setPt(pose, POSE_LANDMARK.RIGHT_KNEE, 0.44 + (params.rightKneeShiftX ?? 0), (hipY + rAnkleY) / 2)
  setPt(pose, POSE_LANDMARK.LEFT_ANKLE, 0.56, lAnkleY)
  setPt(pose, POSE_LANDMARK.RIGHT_ANKLE, 0.44, rAnkleY)
  return pose
}

function makeSagittalLegPose(flexionDeg: number): LandmarkSample[] {
  const pose = blankPose(0.95)
  const rad = (flexionDeg * Math.PI) / 180
  const kneeX = 0.5
  const kneeY = 0.6
  const seg = 0.25

  setPt(pose, POSE_LANDMARK.RIGHT_SHOULDER, kneeX, kneeY - seg * 1.9)
  setPt(pose, POSE_LANDMARK.LEFT_SHOULDER, kneeX, kneeY - seg * 1.9)
  setPt(pose, POSE_LANDMARK.RIGHT_HIP, kneeX, kneeY - seg)
  setPt(pose, POSE_LANDMARK.LEFT_HIP, kneeX, kneeY - seg)
  setPt(pose, POSE_LANDMARK.RIGHT_KNEE, kneeX, kneeY)
  setPt(pose, POSE_LANDMARK.LEFT_KNEE, kneeX, kneeY)
  setPt(pose, POSE_LANDMARK.RIGHT_ANKLE, kneeX - seg * Math.sin(rad), kneeY + seg * Math.cos(rad))
  setPt(pose, POSE_LANDMARK.LEFT_ANKLE, kneeX - seg * Math.sin(rad), kneeY + seg * Math.cos(rad))
  return pose
}

function makeNordicPose(forwardLeanDeg: number, hipBreakDeg: number): LandmarkSample[] {
  const pose = blankPose(0.95)
  const kneeX = 0.4
  const kneeY = 0.85
  const thighLen = 0.25
  const torsoLen = 0.28

  const leanRad = (forwardLeanDeg * Math.PI) / 180
  const hipX = kneeX + thighLen * Math.sin(leanRad)
  const hipY = kneeY - thighLen * Math.cos(leanRad)

  // Hip break tilts torso further forward relative to thigh
  const torsoRad = ((forwardLeanDeg + hipBreakDeg) * Math.PI) / 180
  const shoulderX = hipX + torsoLen * Math.sin(torsoRad)
  const shoulderY = hipY - torsoLen * Math.cos(torsoRad)

  setPt(pose, POSE_LANDMARK.RIGHT_KNEE, kneeX, kneeY)
  setPt(pose, POSE_LANDMARK.RIGHT_HIP, hipX, hipY)
  setPt(pose, POSE_LANDMARK.RIGHT_SHOULDER, shoulderX, shoulderY)
  setPt(pose, POSE_LANDMARK.RIGHT_ANKLE, kneeX - 0.18, kneeY)
  setPt(pose, POSE_LANDMARK.LEFT_KNEE, kneeX, kneeY, 0.2)
  setPt(pose, POSE_LANDMARK.LEFT_HIP, hipX, hipY, 0.2)
  setPt(pose, POSE_LANDMARK.LEFT_SHOULDER, shoulderX, shoulderY, 0.2)
  return pose
}

describe('core biomechanics math', () => {
  it('computes exact knee flexion and corrects 16:9 aspect-ratio distortion', () => {
    const straight = makeSagittalLegPose(0)
    expect(computeKneeFlexionDeg(straight, 'right', 1)).toBeCloseTo(0, 4)

    const bent90 = makeSagittalLegPose(90)
    expect(computeKneeFlexionDeg(bent90, 'right', 1)).toBeCloseTo(90, 4)

    // True 45 deg flexion inside a 1600x900 pixel frame
    const wide = blankPose(0.95)
    setPt(wide, POSE_LANDMARK.RIGHT_HIP, 800 / 1600, 150 / 900)
    setPt(wide, POSE_LANDMARK.RIGHT_KNEE, 800 / 1600, 450 / 900)
    setPt(
      wide,
      POSE_LANDMARK.RIGHT_ANKLE,
      (800 - 300 * Math.SQRT1_2) / 1600,
      (450 + 300 * Math.SQRT1_2) / 900,
    )
    expect(computeKneeFlexionDeg(wide, 'right', 16 / 9)).toBeCloseTo(45, 3)
  })

  it('computes signed FPPA (+ valgus, - varus) for both legs and facing orientations', () => {
    const pose = blankPose(0.95)
    // Facing camera: LEFT_HIP (0.6) > RIGHT_HIP (0.4)
    setPt(pose, POSE_LANDMARK.RIGHT_HIP, 0.4, 0.3)
    setPt(pose, POSE_LANDMARK.RIGHT_KNEE, 0.45, 0.6) // shifted inward (+x) => valgus
    setPt(pose, POSE_LANDMARK.RIGHT_ANKLE, 0.4, 0.9)
    setPt(pose, POSE_LANDMARK.LEFT_HIP, 0.6, 0.3)
    setPt(pose, POSE_LANDMARK.LEFT_KNEE, 0.55, 0.6) // shifted inward (-x) => valgus
    setPt(pose, POSE_LANDMARK.LEFT_ANKLE, 0.6, 0.9)

    const expected = (Math.atan2(0.03, 0.0875) * 180) / Math.PI
    expect(computeSignedFppaDeg(pose, 'right', 1)).toBeCloseTo(expected, 3)
    expect(computeSignedFppaDeg(pose, 'left', 1)).toBeCloseTo(expected, 3)

    // Left knee shifted outward (+x) => varus (negative)
    setPt(pose, POSE_LANDMARK.LEFT_KNEE, 0.65, 0.6)
    expect(computeSignedFppaDeg(pose, 'left', 1)).toBeCloseTo(-expected, 3)

    // Facing away: LEFT_HIP (0.4) < RIGHT_HIP (0.6); left knee shifted inward (+x) => valgus
    const away = blankPose(0.95)
    setPt(away, POSE_LANDMARK.LEFT_HIP, 0.4, 0.3)
    setPt(away, POSE_LANDMARK.LEFT_KNEE, 0.45, 0.6)
    setPt(away, POSE_LANDMARK.LEFT_ANKLE, 0.4, 0.9)
    setPt(away, POSE_LANDMARK.RIGHT_HIP, 0.6, 0.3)
    expect(computeSignedFppaDeg(away, 'left', 1)).toBeCloseTo(expected, 3)
  })

  it('computes lateral trunk lean accurately for upright and tilted poses', () => {
    const upright = makeFrontalPose({ hipY: 0.4, trunkTiltX: 0 })
    expect(computeLateralTrunkLeanDeg(upright, 1)).toBeCloseTo(0, 4)

    const lean20 = makeFrontalPose({
      hipY: 0.4,
      trunkTiltX: 0.28 * Math.tan((20 * Math.PI) / 180),
    })
    expect(computeLateralTrunkLeanDeg(lean20, 1)).toBeCloseTo(20, 3)
  })

  it('computes Nordic forward lean and hip-break angles accurately', () => {
    const rigid = makeNordicPose(45, 0)
    const m1 = computeNordicPoseMetrics(rigid, 1)
    expect(m1?.side).toBe('right')
    expect(m1?.forwardLeanDeg).toBeCloseTo(45, 3)
    expect(m1?.hipBreakDeg).toBeCloseTo(0, 3)

    const hinged = makeNordicPose(35, 22)
    const m2 = computeNordicPoseMetrics(hinged, 1)
    expect(m2?.forwardLeanDeg).toBeCloseTo(35, 3)
    expect(m2?.hipBreakDeg).toBeCloseTo(22, 3)
  })

  it('computes Limb Symmetry Index safely across normal, zero, and missing inputs', () => {
    expect(computeLimbSymmetryIndex(60, 60)).toBeCloseTo(100, 4)
    expect(computeLimbSymmetryIndex(48, 60)).toBeCloseTo(80, 4)
    expect(computeLimbSymmetryIndex(0, 0)).toBe(100)
    expect(computeLimbSymmetryIndex(50, null)).toBeNull()
  })
})

describe('end-to-end analyzeSession & rep detection', () => {
  it('detects left and right frontal Single-Leg Squat reps and flags valgus excursion', () => {
    const frames: RecordedFrame[] = []
    // Rep 1 (right leg stance, clean alignment): t = 0..1400ms
    for (let i = 0; i <= 42; i += 1) {
      const t = i * (1000 / 30)
      const phase = i >= 6 && i <= 36 ? Math.sin(((i - 6) / 30) * Math.PI) : 0
      frames.push({
        timestampMs: t,
        landmarks: makeFrontalPose({
          hipY: 0.4 + phase * 0.16,
          rightAnkleY: 0.9,
          leftAnkleY: 0.78,
          rightKneeShiftX: 0,
        }),
      })
    }
    // Rep 2 (left leg stance, heavy inward valgus): t = 1600..3000ms
    for (let i = 0; i <= 42; i += 1) {
      const t = 1600 + i * (1000 / 30)
      const phase = i >= 6 && i <= 36 ? Math.sin(((i - 6) / 30) * Math.PI) : 0
      frames.push({
        timestampMs: t,
        landmarks: makeFrontalPose({
          hipY: 0.4 + phase * 0.16,
          leftAnkleY: 0.9,
          rightAnkleY: 0.78,
          leftKneeShiftX: -0.045 * phase,
        }),
      })
    }

    const res = analyzeSession({
      frames,
      drill: 'single_leg_squat',
      mode: 'video',
      cameraPlane: 'frontal',
      recordedFps: 30,
      modelQuality: 'heavy',
      aspectRatio: 1,
      skipSmoothing: true,
    })

    expect(res.report.repsAnalyzed).toBe(2)
    expect(res.report.reps[0].side).toBe('right')
    expect(res.report.reps[1].side).toBe('left')
    expect(res.report.reps[0].fppaExcursionDeg).toBeCloseTo(0, 1)
    expect(res.report.reps[1].fppaExcursionDeg).toBeGreaterThan(12)
    expect(res.report.reps[0].peakKneeFlexionDeg).toBeNull()

    const valgusFinding = res.report.metrics.find((m) => m.id === 'fppa_excursion')
    expect(valgusFinding?.tier).toBe('needs_work')
    expect(res.report.metrics.some((m) => m.id === 'limb_symmetry_index')).toBe(true)
    expect(res.report.prescription.immediateCue.toLowerCase()).toContain('kneecap')
  })

  it('detects sagittal Drop Landing stiffness and flags shallow flexion', () => {
    const frames: RecordedFrame[] = []
    for (let i = 0; i <= 36; i += 1) {
      const t = i * (1000 / 60)
      const phase = i >= 4 && i <= 32 ? Math.sin(((i - 4) / 28) * Math.PI) : 0
      frames.push({
        timestampMs: t,
        landmarks: makeSagittalLegPose(10 + 32 * phase), // peaks at 42 deg (stiff)
      })
    }

    const res = analyzeSession({
      frames,
      drill: 'drop_landing_lunge',
      mode: 'video',
      cameraPlane: 'sagittal',
      recordedFps: 60,
      modelQuality: 'heavy',
      skipSmoothing: true,
    })

    expect(res.report.repsAnalyzed).toBe(1)
    expect(res.report.reps[0].peakKneeFlexionDeg).toBeCloseTo(42, 1)
    expect(res.report.reps[0].fppaExcursionDeg).toBeNull()
    const flexFinding = res.report.metrics.find((m) => m.id === 'peak_knee_flexion')
    expect(flexFinding?.tier).toBe('needs_work')
  })

  it('detects an open-ended Nordic Lower and measures eccentric tempo accurately', () => {
    const frames: RecordedFrame[] = []
    for (let i = 0; i < 60; i += 1) {
      const t = i * (1000 / 30)
      let lean = 5
      if (i >= 10 && i <= 55) {
        lean = 5 + ((i - 10) / 45) * 60 // 60 deg over 1.5 s => 40 deg/s
      } else if (i > 55) {
        lean = 65
      }
      frames.push({
        timestampMs: t,
        landmarks: makeNordicPose(lean, 10),
      })
    }

    const res = analyzeSession({
      frames,
      drill: 'nordic_lower',
      mode: 'video',
      cameraPlane: 'sagittal',
      recordedFps: 30,
      modelQuality: 'full',
      skipSmoothing: true,
    })

    expect(res.report.repsAnalyzed).toBe(1)
    expect(res.report.reps[0].tempoDegPerSec).toBeGreaterThan(36)
    expect(res.report.reps[0].tempoDegPerSec).toBeLessThan(44)
    const tempoFinding = res.report.metrics.find((m) => m.id === 'nordic_tempo')
    expect(tempoFinding?.tier).toBe('watch')
  })

  it('handles empty or noisy clips gracefully with 0 reps and actionable feedback', () => {
    const emptyRes = analyzeSession({
      frames: [],
      drill: 'sidestep_cut',
      mode: 'live',
      cameraPlane: 'frontal',
      recordedFps: 30,
      modelQuality: 'full',
    })
    expect(emptyRes.report.repsAnalyzed).toBe(0)
    expect(emptyRes.report.metrics).toEqual([])
    expect(emptyRes.report.prescription.immediateCue).toContain('No complete rep')
  })
})