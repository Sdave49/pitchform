import { CORE_LOWER_BODY_INDICES, POSE_LANDMARK } from './landmarks'
import type {
  CameraPlane,
  CaptureMode,
  DrillId,
  LandmarkSample,
  ModelQuality,
  RecordedFrame,
  TrackingQuality,
} from '../types/report'

export const MAX_RECORDED_FRAMES = 3600

const SUPPORTED_VIDEO_EXT_RE = /\.(mp4|mov|webm|mkv|m4v|avi)$/i

export interface TrackingAssessment {
  quality: TrackingQuality
  avgVisibility: number
  minVisibility: number
  message: string
}

export interface PrivacyMaskGeometry {
  cx: number
  cy: number
  radius: number
}

export interface RepPeakSnapshot {
  repIndex: number
  side: 'left' | 'right' | 'bilateral'
  peakMs: number
  label: string
  dataUrl: string
}

export interface ExtractionTelemetry {
  method: 'deterministic_seek' | 'live_stream' | 'reference_trial'
  targetFps: number
  effectiveFps: number
  requestedFrames: number
  extractedFrames: number
  missedDetections: number
  meanInferenceMs: number
  trimStartSec: number
  trimEndSec: number
  strideApplied: boolean
}

export interface RawCaptureSession {
  schemaVersion: '1.0-capture'
  createdAtIso: string
  drill: DrillId
  mode: CaptureMode
  cameraPlane?: CameraPlane
  recordedFps: number
  modelQuality: ModelQuality
  aspectRatio: number
  frameCount: number
  durationSec: number
  capped: boolean
  isDemo?: boolean
  demoLabel?: string
  snapshotDataUrl?: string
  repSnapshots?: RepPeakSnapshot[]
  telemetry?: ExtractionTelemetry
  frames: RecordedFrame[]
}

export interface AppendFrameResult {
  added: boolean
  capped: boolean
}

export interface ProtractorPoint {
  x: number
  y: number
}

export interface TrimBounds {
  startSec: number
  endSec: number
}

export interface ExtractionSchedule {
  timestampsSec: number[]
  effectiveFps: number
  strideApplied: boolean
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0
  if (value < 0) return 0
  if (value > 1) return 1
  return value
}

export function isSupportedVideoFile(fileName: string, mimeType: string): boolean {
  if (mimeType.toLowerCase().startsWith('video/')) return true
  return SUPPORTED_VIDEO_EXT_RE.test(fileName.trim())
}

export function evaluateTrackingQuality(landmarks: readonly LandmarkSample[]): TrackingAssessment {
  if (landmarks.length === 0) {
    return {
      quality: 'poor',
      avgVisibility: 0,
      minVisibility: 0,
      message: 'No player detected in frame',
    }
  }

  let visSum = 0
  let minVisibility = 1
  let outOfBounds = 0

  for (const idx of CORE_LOWER_BODY_INDICES) {
    const lm = landmarks[idx]
    if (!lm || !Number.isFinite(lm.x) || !Number.isFinite(lm.y)) {
      return {
        quality: 'poor',
        avgVisibility: 0,
        minVisibility: 0,
        message: 'Lower body missing from frame',
      }
    }

    const vis = clamp01(lm.visibility)
    visSum += vis
    if (vis < minVisibility) minVisibility = vis

    if (lm.x < 0.02 || lm.x > 0.98 || lm.y < 0.02 || lm.y > 0.98) {
      outOfBounds += 1
    }
  }

  const avgVisibility = visSum / CORE_LOWER_BODY_INDICES.length

  if (avgVisibility < 0.45) {
    return {
      quality: 'poor',
      avgVisibility,
      minVisibility,
      message: 'Low visibility - improve lighting',
    }
  }

  if (outOfBounds > 0) {
    return {
      quality: 'warn',
      avgVisibility,
      minVisibility,
      message: 'Step back - keep hips to ankles framed',
    }
  }

  if (minVisibility < 0.5) {
    return {
      quality: 'warn',
      avgVisibility,
      minVisibility,
      message: 'Partial leg occlusion - keep knees and ankles clear',
    }
  }

  if (avgVisibility < 0.72) {
    return {
      quality: 'warn',
      avgVisibility,
      minVisibility,
      message: 'Moderate confidence - brighten scene or wear fitted shorts',
    }
  }

  return {
    quality: 'good',
    avgVisibility,
    minVisibility,
    message: 'Tracking locked',
  }
}

export function getPrivacyMaskGeometry(
  landmarks: readonly LandmarkSample[],
  width: number,
  height: number,
): PrivacyMaskGeometry | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return null
  }

  const nose = landmarks[POSE_LANDMARK.NOSE]
  if (
    !nose ||
    !Number.isFinite(nose.x) ||
    !Number.isFinite(nose.y) ||
    clamp01(nose.visibility) < 0.2
  ) {
    return null
  }

  const lEar = landmarks[POSE_LANDMARK.LEFT_EAR]
  const rEar = landmarks[POSE_LANDMARK.RIGHT_EAR]
  const minSide = Math.min(width, height)

  let rawRadius = minSide * 0.085
  if (
    lEar &&
    rEar &&
    Number.isFinite(lEar.x) &&
    Number.isFinite(lEar.y) &&
    Number.isFinite(rEar.x) &&
    Number.isFinite(rEar.y) &&
    clamp01(lEar.visibility) >= 0.15 &&
    clamp01(rEar.visibility) >= 0.15
  ) {
    rawRadius = Math.hypot((lEar.x - rEar.x) * width, (lEar.y - rEar.y) * height) * 0.92
  }

  return {
    cx: nose.x * width,
    cy: nose.y * height,
    radius: Math.max(18, minSide * 0.045, rawRadius),
  }
}

export function computeNextFrameTime(
  currentSec: number,
  durationSec: number,
  recordedFps: number,
  direction: -1 | 1,
): number {
  const safeCurrent = Number.isFinite(currentSec) && currentSec >= 0 ? currentSec : 0
  const safeFps = Number.isFinite(recordedFps) && recordedFps > 0 ? recordedFps : 30
  const stepSec = 1 / safeFps
  const rawNext = safeCurrent + direction * stepSec

  if (Number.isFinite(durationSec) && durationSec > 0) {
    return Math.max(0, Math.min(durationSec, rawNext))
  }
  return Math.max(0, rawNext)
}

export function formatMediaTime(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds >= 0 ? seconds : 0
  return `${safe.toFixed(3)}s`
}

export function formatCaptureExportFilename(drillId: DrillId, recordedFps: number): string {
  const safeFps = Number.isFinite(recordedFps) && recordedFps > 0 ? Math.round(recordedFps) : 30
  const datePart = new Date().toISOString().slice(0, 10)
  return `pitchform_${drillId}_${safeFps}fps_${datePart}.json`
}

/**
 * Computes isotropic 2D interior angle (0..180 deg) at the middle vertex for the paused-frame
 * interactive coach protractor tool.
 */
export function computeProtractorAngleDeg(
  a: ProtractorPoint,
  vertex: ProtractorPoint,
  c: ProtractorPoint,
  aspectRatio = 1,
): number | null {
  if (
    !Number.isFinite(a.x) ||
    !Number.isFinite(a.y) ||
    !Number.isFinite(vertex.x) ||
    !Number.isFinite(vertex.y) ||
    !Number.isFinite(c.x) ||
    !Number.isFinite(c.y)
  ) {
    return null
  }
  const ar = Number.isFinite(aspectRatio) && aspectRatio > 0 ? aspectRatio : 1
  const ux = (a.x - vertex.x) * ar
  const uy = a.y - vertex.y
  const vx = (c.x - vertex.x) * ar
  const vy = c.y - vertex.y
  const magU = Math.hypot(ux, uy)
  const magV = Math.hypot(vx, vy)
  if (magU < 1e-6 || magV < 1e-6) return null

  const cosTheta = Math.max(-1, Math.min(1, (ux * vx + uy * vy) / (magU * magV)))
  return (Math.acos(cosTheta) * 180) / Math.PI
}

/**
 * Sanitizes clip In/Out trim handles into valid [startSec, endSec] bounds.
 */
export function buildTrimBounds(
  inSec: number | null,
  outSec: number | null,
  durationSec: number,
): TrimBounds {
  const safeDur = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0
  if (safeDur <= 0) return { startSec: 0, endSec: 0 }

  let start = inSec !== null && Number.isFinite(inSec) ? Math.max(0, Math.min(safeDur, inSec)) : 0
  let end =
    outSec !== null && Number.isFinite(outSec) ? Math.max(0, Math.min(safeDur, outSec)) : safeDur

  if (end <= start + 0.05) {
    start = 0
    end = safeDur
  }
  return { startSec: start, endSec: end }
}

/**
 * Generates deterministic frame timestamps for 0-drop offline video extraction.
 * If the clip span exceeds maxFrames at targetFps, uniformly adjusts stride so the entire
 * trimmed interval is still covered cleanly.
 */
export function buildExtractionSchedule(
  startSec: number,
  endSec: number,
  targetFps: number,
  maxFrames: number = MAX_RECORDED_FRAMES,
): ExtractionSchedule {
  const safeFps = Number.isFinite(targetFps) && targetFps > 0 ? Math.min(480, targetFps) : 60
  const safeCap = Math.max(2, Math.floor(maxFrames))
  const safeStart = Number.isFinite(startSec) && startSec >= 0 ? startSec : 0
  const safeEnd = Number.isFinite(endSec) && endSec > safeStart ? endSec : safeStart

  const span = safeEnd - safeStart
  if (span <= 0) {
    return { timestampsSec: [], effectiveFps: safeFps, strideApplied: false }
  }

  const rawCount = Math.floor(span * safeFps) + 1
  if (rawCount <= safeCap) {
    const timestampsSec: number[] = []
    for (let i = 0; i < rawCount; i += 1) {
      const t = Math.min(safeEnd, safeStart + i / safeFps)
      if (timestampsSec.length === 0 || t > timestampsSec[timestampsSec.length - 1] + 1e-6) {
        timestampsSec.push(t)
      }
    }
    return { timestampsSec, effectiveFps: safeFps, strideApplied: false }
  }

  const step = span / (safeCap - 1)
  const timestampsSec = Array.from({ length: safeCap }, (_, i) =>
    Math.min(safeEnd, safeStart + i * step),
  )
  return {
    timestampsSec,
    effectiveFps: 1 / step,
    strideApplied: true,
  }
}

export function appendRecordedFrame(
  buffer: RecordedFrame[],
  timestampMs: number,
  landmarks: readonly LandmarkSample[],
  maxFrames: number = MAX_RECORDED_FRAMES,
  worldLandmarks?: readonly LandmarkSample[] | null,
): AppendFrameResult {
  if (buffer.length >= maxFrames) {
    return { added: false, capped: true }
  }
  if (!Number.isFinite(timestampMs) || landmarks.length === 0) {
    return { added: false, capped: false }
  }

  const last = buffer.length > 0 ? buffer[buffer.length - 1] : null
  if (last && timestampMs <= last.timestampMs) {
    return { added: false, capped: false }
  }

  const entry: RecordedFrame = {
    timestampMs,
    landmarks: landmarks.map((lm) => ({
      x: lm.x,
      y: lm.y,
      z: lm.z,
      visibility: lm.visibility,
    })),
  }

  if (worldLandmarks && worldLandmarks.length > 0) {
    entry.worldLandmarks = worldLandmarks.map((lm) => ({
      x: lm.x,
      y: lm.y,
      z: lm.z,
      visibility: lm.visibility,
    }))
  }

  buffer.push(entry)

  return {
    added: true,
    capped: buffer.length >= maxFrames,
  }
}