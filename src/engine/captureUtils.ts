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
  frames: RecordedFrame[]
}

export interface AppendFrameResult {
  added: boolean
  capped: boolean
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
      message: 'Low visibility — improve lighting',
    }
  }

  if (outOfBounds > 0) {
    return {
      quality: 'warn',
      avgVisibility,
      minVisibility,
      message: 'Step back — keep hips to ankles framed',
    }
  }

  if (minVisibility < 0.5) {
    return {
      quality: 'warn',
      avgVisibility,
      minVisibility,
      message: 'Partial leg occlusion — keep knees and ankles clear',
    }
  }

  if (avgVisibility < 0.72) {
    return {
      quality: 'warn',
      avgVisibility,
      minVisibility,
      message: 'Moderate confidence — brighten scene or wear fitted shorts',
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

export function appendRecordedFrame(
  buffer: RecordedFrame[],
  timestampMs: number,
  landmarks: readonly LandmarkSample[],
  maxFrames: number = MAX_RECORDED_FRAMES,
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

  buffer.push({
    timestampMs,
    landmarks: landmarks.map((lm) => ({
      x: lm.x,
      y: lm.y,
      z: lm.z,
      visibility: lm.visibility,
    })),
  })

  return {
    added: true,
    capped: buffer.length >= maxFrames,
  }
}