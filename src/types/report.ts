export type CaptureMode = 'live' | 'video'

export type DrillId =
  | 'single_leg_squat'
  | 'drop_landing_lunge'
  | 'nordic_lower'
  | 'sidestep_cut'

export type CameraPlane = 'frontal' | 'sagittal'

export type ModelQuality = 'full' | 'heavy'

export type MetricTier = 'solid' | 'watch' | 'needs_work'

export type TrackingQuality = 'good' | 'warn' | 'poor'

export interface DrillConfig {
  id: DrillId
  label: string
  shortLabel: string
  recommendedPlane: CameraPlane
  recommendedFps: string
  framingHint: string
}

export interface LandmarkSample {
  x: number
  y: number
  z: number
  visibility: number
}

export interface RecordedFrame {
  timestampMs: number
  landmarks: LandmarkSample[]
}

export interface MetricFinding {
  id: string
  label: string
  value: number
  unit: 'deg' | 'pct' | 'deg_per_s' | 's' | 'score'
  tier: MetricTier
  note: string
}

export interface RepSummary {
  repIndex: number
  side: 'left' | 'right' | 'bilateral'
  startMs: number
  peakMs: number
  endMs: number
  fppaExcursionDeg: number | null
  peakKneeFlexionDeg: number | null
  lateralTrunkLeanDeg: number | null
  tempoDegPerSec: number | null
}

export interface SessionReportV1 {
  schemaVersion: '1.0'
  createdAtIso: string
  app: 'pitchform'
  mode: CaptureMode
  drill: DrillId
  cameraPlane: CameraPlane
  recordedFps: number
  modelQuality: ModelQuality
  repsAnalyzed: number
  trackingConfidenceAvg: number
  metrics: MetricFinding[]
  reps: RepSummary[]
  prescription: {
    immediateCue: string
    drills: string[]
  }
  externalSensorSync: null
}