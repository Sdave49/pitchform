import { buildDrillMetrics, buildPrescription } from './drills'
import { extractFrameKinematics, round1 } from './metrics'
import type { FrameKinematics } from './metrics'
import { detectReps } from './repDetector'
import type { DetectedRepDetail } from './repDetector'
import { LandmarkSmoother } from './smoothing'
import type {
  CameraPlane,
  CaptureMode,
  DrillId,
  ModelQuality,
  RecordedFrame,
  SessionReportV1,
} from '../types/report'

export interface AnalyzeSessionInput {
  frames: readonly RecordedFrame[]
  drill: DrillId
  mode: CaptureMode
  cameraPlane: CameraPlane
  recordedFps: number
  modelQuality: ModelQuality
  aspectRatio?: number
  skipSmoothing?: boolean
  createdAtIso?: string
}

export interface AnalysisSeriesPoint {
  timeSec: number
  leftFppaDeg: number | null
  rightFppaDeg: number | null
  leftKneeFlexionDeg: number | null
  rightKneeFlexionDeg: number | null
  lateralTrunkLeanDeg: number | null
  nordicForwardLeanDeg: number | null
}

export interface SessionAnalysisResult {
  report: SessionReportV1
  repDetails: DetectedRepDetail[]
  series: AnalysisSeriesPoint[]
}

export function analyzeSession(input: AnalyzeSessionInput): SessionAnalysisResult {
  const smoother = new LandmarkSmoother()
  const kinematics: FrameKinematics[] = []

  for (const frame of input.frames) {
    const pts = input.skipSmoothing
      ? frame.landmarks
      : smoother.smooth(frame.landmarks, frame.timestampMs)
    kinematics.push(
      extractFrameKinematics(pts, frame.timestampMs, {
        aspectRatio: input.aspectRatio,
      }),
    )
  }

  const trackingConfidenceAvg =
    kinematics.length > 0
      ? round1(
          (kinematics.reduce((acc, f) => acc + f.trackingVisibilityAvg, 0) / kinematics.length) *
            100,
        ) / 100
      : 0

  const repDetails = detectReps(kinematics, input.drill, input.cameraPlane)
  const metrics = buildDrillMetrics(repDetails, input.drill, input.cameraPlane)
  const prescription = buildPrescription(metrics, input.drill, repDetails.length)

  const report: SessionReportV1 = {
    schemaVersion: '1.0',
    createdAtIso: input.createdAtIso ?? new Date().toISOString(),
    app: 'pitchform',
    mode: input.mode,
    drill: input.drill,
    cameraPlane: input.cameraPlane,
    recordedFps: input.recordedFps,
    modelQuality: input.modelQuality,
    repsAnalyzed: repDetails.length,
    trackingConfidenceAvg,
    metrics,
    reps: repDetails.map((d) => d.summary),
    prescription,
    externalSensorSync: null,
  }

  const series: AnalysisSeriesPoint[] = kinematics.map((f) => ({
    timeSec: Math.round(f.timestampMs) / 1000,
    leftFppaDeg: f.leftFppaDeg !== null ? round1(f.leftFppaDeg) : null,
    rightFppaDeg: f.rightFppaDeg !== null ? round1(f.rightFppaDeg) : null,
    leftKneeFlexionDeg: f.leftKneeFlexionDeg !== null ? round1(f.leftKneeFlexionDeg) : null,
    rightKneeFlexionDeg: f.rightKneeFlexionDeg !== null ? round1(f.rightKneeFlexionDeg) : null,
    lateralTrunkLeanDeg: f.lateralTrunkLeanDeg !== null ? round1(f.lateralTrunkLeanDeg) : null,
    nordicForwardLeanDeg: f.nordicForwardLeanDeg !== null ? round1(f.nordicForwardLeanDeg) : null,
  }))

  return { report, repDetails, series }
}