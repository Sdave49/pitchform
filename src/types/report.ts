export type CaptureMode = 'live' | 'video'

export type DrillId =
  | 'single_leg_squat'
  | 'drop_landing_lunge'
  | 'drop_vertical_jump'
  | 'nordic_lower'
  | 'sidestep_cut'
  | 'sprint_deceleration'

export type CameraPlane = 'frontal' | 'sagittal'

export type ModelQuality = 'full' | 'heavy'

export type MetricTier = 'solid' | 'watch' | 'needs_work'

export type TrackingQuality = 'good' | 'warn' | 'poor'

export type FilterMethod = 'raw' | 'one_euro' | 'butterworth_zero_phase'

export type TrunkLeanDirection = 'ipsilateral' | 'contralateral' | 'neutral'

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
  worldLandmarks?: LandmarkSample[]
}

export interface MetricFinding {
  id: string
  label: string
  value: number
  unit: 'deg' | 'pct' | 'deg_per_s' | 's' | 'ms' | 'score'
  tier: MetricTier
  note: string
}

export interface LessCheckItem {
  id: string
  label: string
  passed: boolean
  valueText: string
}

export interface FilterAblationMetric {
  method: FilterMethod
  label: string
  rmsJitterDeg: number
  peakValueDeg: number
  peakLagMs: number
}

export interface CameraCalibrationSummary {
  medianYawDeg: number | null
  maxYawDeg: number | null
  offAxisFramePct: number
  perspectiveReliable: boolean
  note: string
}

export interface RepSummary {
  repIndex: number
  side: 'left' | 'right' | 'bilateral'
  startMs: number
  peakMs: number
  endMs: number
  icMs?: number | null
  groundContactMs?: number | null
  fppaExcursionDeg: number | null
  fppa40MsExcursionDeg?: number | null
  peakValgusVelocityDegPerSec?: number | null
  pelvicDropDeg?: number | null
  peakKneeFlexionDeg: number | null
  lateralTrunkLeanDeg: number | null
  trunkLeanDirection?: TrunkLeanDirection | null
  plantFootOffsetRatio?: number | null
  tempoDegPerSec: number | null
  cameraYawDeg?: number | null
  pelvisWidthCollapsed?: boolean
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
  filterMethod?: FilterMethod
  repsAnalyzed: number
  trackingConfidenceAvg: number
  cameraCalibration?: CameraCalibrationSummary
  filterAblation?: FilterAblationMetric[]
  lessChecklist?: LessCheckItem[]
  metrics: MetricFinding[]
  reps: RepSummary[]
  prescription: {
    immediateCue: string
    drills: string[]
  }
  externalSensorSync: null
}