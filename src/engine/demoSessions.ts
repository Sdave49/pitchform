import type { RawCaptureSession } from './captureUtils'
import { POSE_LANDMARK } from './landmarks'
import type { CameraPlane, DrillId, LandmarkSample, RecordedFrame } from '../types/report'

export type DemoPresetId = 'demo_sl_squat' | 'demo_sidestep_cut' | 'demo_nordic'

export interface DemoPresetMeta {
  id: DemoPresetId
  label: string
  subtitle: string
  drill: DrillId
  cameraPlane: CameraPlane
}

export const DEMO_PRESETS: readonly DemoPresetMeta[] = [
  {
    id: 'demo_sl_squat',
    label: 'SL Squat (Valgus + Asymmetry)',
    subtitle: '2 reps (R clean, L inward collapse) · 30 fps',
    drill: 'single_leg_squat',
    cameraPlane: 'frontal',
  },
  {
    id: 'demo_sidestep_cut',
    label: '90° Sidestep Cut (Slow-Mo)',
    subtitle: '120 fps plant-and-cut · wide plant + valgus watch',
    drill: 'sidestep_cut',
    cameraPlane: 'frontal',
  },
  {
    id: 'demo_nordic',
    label: 'Nordic Lower (Side View)',
    subtitle: '60 fps eccentric descent · tempo & hip-break check',
    drill: 'nordic_lower',
    cameraPlane: 'sagittal',
  },
]

const DEMO_AR = 16 / 9

function blankPose(visibility = 0.94): LandmarkSample[] {
  return Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, z: 0, visibility }))
}

function setPt(pose: LandmarkSample[], idx: number, x: number, y: number, visibility = 0.94): void {
  pose[idx] = { x, y, z: 0, visibility }
}

function buildFrontalPose(params: {
  hipY: number
  leftAnkleY: number
  rightAnkleY: number
  leftKneeValgusDeg: number
  rightKneeValgusDeg: number
  trunkLeanDeg: number
  stanceWidthScale?: number
}): LandmarkSample[] {
  const pose = blankPose(0.94)
  const ar = DEMO_AR
  const hipHalfX = 0.055 / ar
  const shoulderHalfX = 0.085 / ar
  const ankleHalfX = (0.085 * (params.stanceWidthScale ?? 1.0)) / ar
  const torsoH = 0.28
  const tiltX = (torsoH * Math.tan((params.trunkLeanDeg * Math.PI) / 180)) / ar

  const lHipX = 0.5 + hipHalfX
  const rHipX = 0.5 - hipHalfX
  const lAnkleX = 0.5 + ankleHalfX
  const rAnkleX = 0.5 - ankleHalfX

  setPt(pose, POSE_LANDMARK.LEFT_SHOULDER, 0.5 + shoulderHalfX + tiltX, params.hipY - torsoH)
  setPt(pose, POSE_LANDMARK.RIGHT_SHOULDER, 0.5 - shoulderHalfX + tiltX, params.hipY - torsoH)
  setPt(pose, POSE_LANDMARK.LEFT_HIP, lHipX, params.hipY)
  setPt(pose, POSE_LANDMARK.RIGHT_HIP, rHipX, params.hipY)

  const lMidY = (params.hipY + params.leftAnkleY) / 2
  const rMidY = (params.hipY + params.rightAnkleY) / 2
  const lHalfSpanY = (params.leftAnkleY - params.hipY) / 2
  const rHalfSpanY = (params.rightAnkleY - params.hipY) / 2

  // Positive valgus shifts left knee (-x) and right knee (+x) toward midline
  const lValgusDx = (lHalfSpanY * Math.tan(((params.leftKneeValgusDeg / 2) * Math.PI) / 180)) / ar
  const rValgusDx = (rHalfSpanY * Math.tan(((params.rightKneeValgusDeg / 2) * Math.PI) / 180)) / ar

  setPt(pose, POSE_LANDMARK.LEFT_KNEE, (lHipX + lAnkleX) / 2 - lValgusDx, lMidY)
  setPt(pose, POSE_LANDMARK.RIGHT_KNEE, (rHipX + rAnkleX) / 2 + rValgusDx, rMidY)
  setPt(pose, POSE_LANDMARK.LEFT_ANKLE, lAnkleX, params.leftAnkleY)
  setPt(pose, POSE_LANDMARK.RIGHT_ANKLE, rAnkleX, params.rightAnkleY)
  return pose
}

function buildNordicDemoPose(forwardLeanDeg: number, hipBreakDeg: number): LandmarkSample[] {
  const pose = blankPose(0.94)
  const ar = DEMO_AR
  const kneeX = 0.36
  const kneeY = 0.84
  const thighLen = 0.25
  const torsoLen = 0.29

  const leanRad = (forwardLeanDeg * Math.PI) / 180
  const hipX = kneeX + (thighLen * Math.sin(leanRad)) / ar
  const hipY = kneeY - thighLen * Math.cos(leanRad)

  const torsoRad = ((forwardLeanDeg + hipBreakDeg) * Math.PI) / 180
  const shoulderX = hipX + (torsoLen * Math.sin(torsoRad)) / ar
  const shoulderY = hipY - torsoLen * Math.cos(torsoRad)

  setPt(pose, POSE_LANDMARK.RIGHT_KNEE, kneeX, kneeY)
  setPt(pose, POSE_LANDMARK.RIGHT_HIP, hipX, hipY)
  setPt(pose, POSE_LANDMARK.RIGHT_SHOULDER, shoulderX, shoulderY)
  setPt(pose, POSE_LANDMARK.RIGHT_ANKLE, kneeX - 0.16 / ar, kneeY)
  setPt(pose, POSE_LANDMARK.LEFT_KNEE, kneeX, kneeY, 0.22)
  setPt(pose, POSE_LANDMARK.LEFT_HIP, hipX, hipY, 0.22)
  setPt(pose, POSE_LANDMARK.LEFT_SHOULDER, shoulderX, shoulderY, 0.22)
  return pose
}

export function buildDemoCapture(presetId: DemoPresetId): RawCaptureSession {
  const frames: RecordedFrame[] = []

  if (presetId === 'demo_sl_squat') {
    const fps = 30
    // Rep 1 (Right leg stance — solid control, ~27.9% drop)
    for (let i = 0; i <= 48; i += 1) {
      const t = (i * 1000) / fps
      const phase = i >= 8 && i <= 40 ? Math.sin(((i - 8) / 32) * Math.PI) : 0
      frames.push({
        timestampMs: t,
        landmarks: buildFrontalPose({
          hipY: 0.36 + phase * 0.145,
          rightAnkleY: 0.88,
          leftAnkleY: 0.77,
          rightKneeValgusDeg: 3.2 * phase * phase,
          leftKneeValgusDeg: 0,
          trunkLeanDeg: 4.5 * phase,
        }),
      })
    }
    // Rep 2 (Left leg stance — shallower 20.8% drop + late-load valgus collapse ~12.6 deg excursion)
    for (let i = 0; i <= 48; i += 1) {
      const t = 1800 + (i * 1000) / fps
      const phase = i >= 8 && i <= 40 ? Math.sin(((i - 8) / 32) * Math.PI) : 0
      frames.push({
        timestampMs: t,
        landmarks: buildFrontalPose({
          hipY: 0.36 + phase * 0.108,
          leftAnkleY: 0.88,
          rightAnkleY: 0.77,
          leftKneeValgusDeg: 16.5 * phase * phase,
          rightKneeValgusDeg: 0,
          trunkLeanDeg: 10.5 * phase,
        }),
      })
    }

    return {
      schemaVersion: '1.0-capture',
      createdAtIso: new Date().toISOString(),
      drill: 'single_leg_squat',
      mode: 'video',
      cameraPlane: 'frontal',
      recordedFps: fps,
      modelQuality: 'heavy',
      aspectRatio: DEMO_AR,
      frameCount: frames.length,
      durationSec: frames[frames.length - 1].timestampMs / 1000,
      capped: false,
      isDemo: true,
      demoLabel: 'Demo: Single-Leg Squat (Valgus + Asymmetry)',
      frames,
    }
  }

  if (presetId === 'demo_sidestep_cut') {
    const fps = 120
    for (let i = 0; i <= 132; i += 1) {
      const t = (i * 1000) / fps
      const phase = i >= 36 && i <= 86 ? Math.sin(((i - 36) / 50) * Math.PI) : 0
      frames.push({
        timestampMs: t,
        landmarks: buildFrontalPose({
          hipY: 0.36 + phase * 0.12,
          rightAnkleY: 0.88,
          leftAnkleY: 0.82,
          rightKneeValgusDeg: 12.2 * phase * phase,
          leftKneeValgusDeg: 1.5 * phase,
          trunkLeanDeg: 11.4 * phase,
          stanceWidthScale: 1.0 + 0.65 * phase,
        }),
      })
    }

    return {
      schemaVersion: '1.0-capture',
      createdAtIso: new Date().toISOString(),
      drill: 'sidestep_cut',
      mode: 'video',
      cameraPlane: 'frontal',
      recordedFps: fps,
      modelQuality: 'heavy',
      aspectRatio: DEMO_AR,
      frameCount: frames.length,
      durationSec: frames[frames.length - 1].timestampMs / 1000,
      capped: false,
      isDemo: true,
      demoLabel: 'Demo: 90° Sidestep Cut (120 fps Slow-Mo)',
      frames,
    }
  }

  // demo_nordic (60 fps sagittal)
  const fps = 60
  for (let i = 0; i <= 120; i += 1) {
    const t = (i * 1000) / fps
    let lean = 5
    let hipBreak = 3
    if (i >= 18 && i <= 102) {
      const u = (i - 18) / 84 // 1.4 s descent
      lean = 5 + u * 54 // ~38.6 deg/s -> watch tier
      hipBreak = 3 + u * u * 14 // reaches ~17 deg near bottom -> watch tier
    } else if (i > 102) {
      lean = 59
      hipBreak = 17
    }
    frames.push({
      timestampMs: t,
      landmarks: buildNordicDemoPose(lean, hipBreak),
    })
  }

  return {
    schemaVersion: '1.0-capture',
    createdAtIso: new Date().toISOString(),
    drill: 'nordic_lower',
    mode: 'video',
    cameraPlane: 'sagittal',
    recordedFps: fps,
    modelQuality: 'heavy',
    aspectRatio: DEMO_AR,
    frameCount: frames.length,
    durationSec: frames[frames.length - 1].timestampMs / 1000,
    capped: false,
    isDemo: true,
    demoLabel: 'Demo: Nordic Hamstring Lower (60 fps Side View)',
    frames,
  }
}