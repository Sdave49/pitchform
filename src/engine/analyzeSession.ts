import { computeFilterAblation, filterLandmarkSequenceZeroPhase } from './butterworth'
import { buildDrillMetrics, buildLessChecklist, buildPrescription } from './drills'
import { extractFrameKinematics, inferClipFacingSign, round1 } from './metrics'
import type { FrameKinematics } from './metrics'
import { detectReps } from './repDetector'
import type { DetectedRepDetail } from './repDetector'
import { LandmarkSmoother } from './smoothing'
import type {
  CameraCalibrationSummary,
  CameraPlane,
  CaptureMode,
  DrillId,
  FilterAblationMetric,
  FilterMethod,
  LandmarkSample,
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
  horizonTiltDeg?: number
  filterMethod?: FilterMethod
  butterworthCutoffHz?: number
  skipSmoothing?: boolean
  createdAtIso?: string
}

export interface AnalysisSeriesPoint {
  timeSec: number
  leftFppaDeg: number | null
  rightFppaDeg: number | null
  rawRightFppaDeg: number | null
  rawLeftFppaDeg: number | null
  oneEuroRightFppaDeg: number | null
  leftKneeFlexionDeg: number | null
  rightKneeFlexionDeg: number | null
  lateralTrunkLeanDeg: number | null
  pelvicDropDeg: number | null
  nordicForwardLeanDeg: number | null
  cameraYawDeg: number | null
}

export interface SessionAnalysisResult {
  report: SessionReportV1
  repDetails: DetectedRepDetail[]
  series: AnalysisSeriesPoint[]
}

function pickPrimarySignal(f: FrameKinematics, drill: DrillId, plane: CameraPlane): number | null {
  if (drill === 'nordic_lower') return f.nordicForwardLeanDeg
  if (plane === 'sagittal') {
    if (f.rightKneeFlexionDeg !== null && f.leftKneeFlexionDeg !== null) {
      return Math.max(f.rightKneeFlexionDeg, f.leftKneeFlexionDeg)
    }
    return f.rightKneeFlexionDeg ?? f.leftKneeFlexionDeg
  }
  if (f.rightFppaDeg !== null && f.leftFppaDeg !== null) {
    return Math.abs(f.rightFppaDeg) >= Math.abs(f.leftFppaDeg) ? f.rightFppaDeg : f.leftFppaDeg
  }
  return f.rightFppaDeg ?? f.leftFppaDeg
}

function summarizeCameraCalibration(
  kinematics: readonly FrameKinematics[],
  cameraPlane: CameraPlane,
): CameraCalibrationSummary {
  const errs = kinematics
    .map((f) => f.planeAlignmentErrorDeg)
    .filter((v): v is number => v !== null && Number.isFinite(v))

  if (errs.length === 0) {
    return {
      medianYawDeg: null,
      maxYawDeg: null,
      offAxisFramePct: 0,
      perspectiveReliable: true,
      note: 'No 3D worldLandmarks attached; verify perpendicular camera framing manually.',
    }
  }

  const sorted = [...errs].sort((a, b) => a - b)
  const medianErr = sorted[Math.floor(sorted.length / 2)]
  const maxErr = sorted[sorted.length - 1]
  const offAxisPct = (errs.filter((e) => e > 15).length / errs.length) * 100
  const reliable = medianErr <= 15 && offAxisPct < 35

  return {
    medianYawDeg: round1(medianErr),
    maxYawDeg: round1(maxErr),
    offAxisFramePct: round1(offAxisPct),
    perspectiveReliable: reliable,
    note: reliable
      ? `3D world-landmark plane check passed (${round1(medianErr).toFixed(1)} deg median ${cameraPlane} offset).`
      : `Camera perspective drift detected (${round1(medianErr).toFixed(1)} deg median ${cameraPlane} offset, ${round1(offAxisPct).toFixed(0)}% frames >15 deg). Reposition perpendicular to movement.`,
  }
}

export function analyzeSession(input: AnalyzeSessionInput): SessionAnalysisResult {
  const resolvedFilter: FilterMethod = input.skipSmoothing
    ? 'raw'
    : (input.filterMethod ?? (input.mode === 'video' ? 'butterworth_zero_phase' : 'one_euro'))

  const facingSignOverride = inferClipFacingSign(input.frames)
  const cutoffHz = input.butterworthCutoffHz ?? 10

  const oneEuroSmoother = new LandmarkSmoother()
  const oneEuroLandmarks = input.frames.map((frame) =>
    oneEuroSmoother.smooth(frame.landmarks, frame.timestampMs),
  )
  const butterworthLandmarks = filterLandmarkSequenceZeroPhase(
    input.frames,
    cutoffHz,
    input.recordedFps,
  )

  const extractAll = (landmarkList: ReadonlyArray<readonly LandmarkSample[]>): FrameKinematics[] =>
    input.frames.map((frame, i) =>
      extractFrameKinematics(landmarkList[i], frame.timestampMs, {
        aspectRatio: input.aspectRatio,
        facingSignOverride,
        cameraPlane: input.cameraPlane,
        horizonTiltDeg: input.horizonTiltDeg,
        worldLandmarks: frame.worldLandmarks ?? null,
      }),
    )

  const rawKinematics = extractAll(input.frames.map((f) => f.landmarks))
  const oneEuroKinematics = extractAll(oneEuroLandmarks)
  const butterworthKinematics = extractAll(butterworthLandmarks)

  const kinematics =
    resolvedFilter === 'raw'
      ? rawKinematics
      : resolvedFilter === 'one_euro'
        ? oneEuroKinematics
        : butterworthKinematics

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
  const cameraCalibration = summarizeCameraCalibration(kinematics, input.cameraPlane)

  const timestampsMs = input.frames.map((f) => f.timestampMs)
  const filterAblation: FilterAblationMetric[] =
    input.frames.length >= 6
      ? computeFilterAblation(
          rawKinematics.map((f) => pickPrimarySignal(f, input.drill, input.cameraPlane)),
          oneEuroKinematics.map((f) => pickPrimarySignal(f, input.drill, input.cameraPlane)),
          butterworthKinematics.map((f) => pickPrimarySignal(f, input.drill, input.cameraPlane)),
          timestampsMs,
        )
      : []

  const lessChecklist =
    input.drill === 'drop_vertical_jump'
      ? buildLessChecklist(repDetails, input.cameraPlane)
      : undefined

  const report: SessionReportV1 = {
    schemaVersion: '1.0',
    createdAtIso: input.createdAtIso ?? new Date().toISOString(),
    app: 'pitchform',
    mode: input.mode,
    drill: input.drill,
    cameraPlane: input.cameraPlane,
    recordedFps: input.recordedFps,
    modelQuality: input.modelQuality,
    filterMethod: resolvedFilter,
    repsAnalyzed: repDetails.length,
    trackingConfidenceAvg,
    cameraCalibration,
    filterAblation,
    lessChecklist,
    metrics,
    reps: repDetails.map((d) => d.summary),
    prescription,
    externalSensorSync: null,
  }

  const series: AnalysisSeriesPoint[] = kinematics.map((f, i) => ({
    timeSec: Math.round(f.timestampMs) / 1000,
    leftFppaDeg: f.leftFppaDeg !== null ? round1(f.leftFppaDeg) : null,
    rightFppaDeg: f.rightFppaDeg !== null ? round1(f.rightFppaDeg) : null,
    rawRightFppaDeg:
      rawKinematics[i]?.rightFppaDeg !== null ? round1(rawKinematics[i].rightFppaDeg as number) : null,
    rawLeftFppaDeg:
      rawKinematics[i]?.leftFppaDeg !== null ? round1(rawKinematics[i].leftFppaDeg as number) : null,
    oneEuroRightFppaDeg:
      oneEuroKinematics[i]?.rightFppaDeg !== null
        ? round1(oneEuroKinematics[i].rightFppaDeg as number)
        : null,
    leftKneeFlexionDeg: f.leftKneeFlexionDeg !== null ? round1(f.leftKneeFlexionDeg) : null,
    rightKneeFlexionDeg: f.rightKneeFlexionDeg !== null ? round1(f.rightKneeFlexionDeg) : null,
    lateralTrunkLeanDeg: f.lateralTrunkLeanDeg !== null ? round1(f.lateralTrunkLeanDeg) : null,
    pelvicDropDeg: f.pelvicDropDeg !== null ? round1(f.pelvicDropDeg) : null,
    nordicForwardLeanDeg: f.nordicForwardLeanDeg !== null ? round1(f.nordicForwardLeanDeg) : null,
    cameraYawDeg: f.cameraYawDeg !== null ? round1(f.cameraYawDeg) : null,
  }))

  return { report, repDetails, series }
}