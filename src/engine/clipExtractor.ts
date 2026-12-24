import {
  MAX_RECORDED_FRAMES,
  appendRecordedFrame,
  buildExtractionSchedule,
  buildTrimBounds,
} from './captureUtils'
import type { ExtractionTelemetry, RepPeakSnapshot } from './captureUtils'
import type { PitchFormPoseTracker } from './poseTracker'
import type { DetectedRepDetail } from './repDetector'
import { drawStageOverlay } from './stageRenderer'
import type { CameraPlane, LandmarkSample, RecordedFrame } from '../types/report'

export interface ExtractionProgress {
  currentIndex: number
  totalFrames: number
  progressPct: number
  detectedCount: number
  meanInferenceMs: number
  currentTimeSec: number
  latestLandmarks: LandmarkSample[] | null
}

export interface DeterministicExtractOptions {
  video: HTMLVideoElement
  tracker: PitchFormPoseTracker
  targetFps: number
  trimStartSec: number | null
  trimEndSec: number | null
  signal?: AbortSignal
  onProgress?: (progress: ExtractionProgress) => void
}

export interface DeterministicExtractResult {
  frames: RecordedFrame[]
  telemetry: ExtractionTelemetry
  aborted: boolean
  capped: boolean
}

function yieldToUi(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0)
  })
}

export function seekVideoDeterministic(
  video: HTMLVideoElement,
  targetSec: number,
  signal?: AbortSignal,
  timeoutMs = 2500,
): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve(false)
      return
    }

    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : targetSec
    const clamped = Math.max(0, Math.min(Math.max(0, duration - 0.001), targetSec))

    // Guard against browsers not emitting 'seeked' when already positioned at targetSec
    if (Math.abs(video.currentTime - clamped) < 0.0005 && video.readyState >= 2) {
      resolve(true)
      return
    }

    let settled = false
    const finish = (ok: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      video.removeEventListener('seeked', onSeeked)
      video.removeEventListener('error', onError)
      signal?.removeEventListener('abort', onAbort)
      resolve(ok)
    }

    const onSeeked = () => finish(true)
    const onError = () => finish(false)
    const onAbort = () => finish(false)
    const timer = setTimeout(() => finish(false), timeoutMs)

    video.addEventListener('seeked', onSeeked, { once: true })
    video.addEventListener('error', onError, { once: true })
    signal?.addEventListener('abort', onAbort, { once: true })

    try {
      video.currentTime = clamped
    } catch {
      finish(false)
    }
  })
}

/**
 * Deterministic 0-drop offline video extractor.
 * Steps the paused video element frame-by-frame across [trimStartSec, trimEndSec], awaiting
 * decoded 'seeked' frames before running MediaPipe inference so heavy models never drop frames.
 */
export async function extractClipDeterministic(
  options: DeterministicExtractOptions,
): Promise<DeterministicExtractResult> {
  const { video, tracker, targetFps, trimStartSec, trimEndSec, signal, onProgress } = options
  video.pause()

  const bounds = buildTrimBounds(trimStartSec, trimEndSec, video.duration)
  const schedule = buildExtractionSchedule(
    bounds.startSec,
    bounds.endSec,
    targetFps,
    MAX_RECORDED_FRAMES,
  )

  await tracker.resetForNewClip()

  const frames: RecordedFrame[] = []
  let missedDetections = 0
  let totalInferenceMs = 0
  let inferenceCount = 0
  let capped = false
  let aborted = false
  const originSec = schedule.timestampsSec[0] ?? bounds.startSec

  for (let i = 0; i < schedule.timestampsSec.length; i += 1) {
    if (signal?.aborted) {
      aborted = true
      break
    }

    const targetSec = schedule.timestampsSec[i]
    const sought = await seekVideoDeterministic(video, targetSec, signal)
    if (signal?.aborted) {
      aborted = true
      break
    }

    let latestLandmarks: LandmarkSample[] | null = null
    if (sought) {
      const relMs = Math.max(0, (targetSec - originSec) * 1000)
      const detected = tracker.detectPoseFrame(video, relMs)
      if (detected) {
        totalInferenceMs += detected.inferenceMs
        inferenceCount += 1
        latestLandmarks = detected.landmarks
        const res = appendRecordedFrame(
          frames,
          relMs,
          detected.landmarks,
          MAX_RECORDED_FRAMES,
          detected.worldLandmarks,
        )
        if (res.capped) capped = true
      } else {
        missedDetections += 1
      }
    } else {
      missedDetections += 1
    }

    onProgress?.({
      currentIndex: i + 1,
      totalFrames: schedule.timestampsSec.length,
      progressPct: Math.round(((i + 1) / Math.max(1, schedule.timestampsSec.length)) * 100),
      detectedCount: frames.length,
      meanInferenceMs: inferenceCount > 0 ? totalInferenceMs / inferenceCount : 0,
      currentTimeSec: targetSec,
      latestLandmarks,
    })

    // Yield periodically so progress UI and Cancel button stay responsive
    if (i % 2 === 1) {
      await yieldToUi()
    }
  }

  return {
    frames,
    aborted,
    capped,
    telemetry: {
      method: 'deterministic_seek',
      targetFps,
      effectiveFps: Math.round(schedule.effectiveFps * 10) / 10,
      requestedFrames: schedule.timestampsSec.length,
      extractedFrames: frames.length,
      missedDetections,
      meanInferenceMs: inferenceCount > 0 ? Math.round((totalInferenceMs / inferenceCount) * 10) / 10 : 0,
      trimStartSec: Math.round(bounds.startSec * 1000) / 1000,
      trimEndSec: Math.round(bounds.endSec * 1000) / 1000,
      strideApplied: schedule.strideApplied,
    },
  }
}

/**
 * Seeks an uploaded video to each detected rep's exact peak-load frame and renders a clean,
 * privacy-masked JPEG thumbnail with biomechanics overlays.
 */
export async function captureRepPeakSnapshots(params: {
  video: HTMLVideoElement
  frames: readonly RecordedFrame[]
  repDetails: readonly DetectedRepDetail[]
  trimStartSec: number
  cameraPlane: CameraPlane
  faceMask: boolean
  showPlumbLine: boolean
  showAngleArcs: boolean
  maxSnapshots?: number
}): Promise<RepPeakSnapshot[]> {
  const {
    video,
    frames,
    repDetails,
    trimStartSec,
    cameraPlane,
    faceMask,
    showPlumbLine,
    showAngleArcs,
    maxSnapshots = 6,
  } = params

  if (video.videoWidth <= 0 || video.videoHeight <= 0 || repDetails.length === 0) {
    return []
  }

  const savedTime = video.currentTime
  const out: RepPeakSnapshot[] = []
  const scale = Math.min(1, 640 / video.videoWidth)
  const outW = Math.max(1, Math.round(video.videoWidth * scale))
  const outH = Math.max(1, Math.round(video.videoHeight * scale))
  const aspectRatio = video.videoWidth / video.videoHeight

  const overlay = document.createElement('canvas')
  overlay.width = outW
  overlay.height = outH

  const composite = document.createElement('canvas')
  composite.width = outW
  composite.height = outH
  const compCtx = composite.getContext('2d')
  if (!compCtx) return []

  const subset = repDetails.slice(0, maxSnapshots)
  for (const rep of subset) {
    const frame = frames[rep.peakFrameIndex]
    if (!frame) continue
    const targetSec = trimStartSec + frame.timestampMs / 1000
    const sought = await seekVideoDeterministic(video, targetSec, undefined, 1500)
    if (!sought) continue

    drawStageOverlay(overlay, frame.landmarks, {
      faceMask,
      showGuide: false,
      showPlumbLine,
      showAngleArcs,
      showReplayBackdrop: false,
      cameraPlane,
      aspectRatio,
    })

    try {
      compCtx.clearRect(0, 0, outW, outH)
      compCtx.drawImage(video, 0, 0, outW, outH)
      compCtx.drawImage(overlay, 0, 0, outW, outH)
      const dataUrl = composite.toDataURL('image/jpeg', 0.82)
      out.push({
        repIndex: rep.summary.repIndex,
        side: rep.summary.side,
        peakMs: rep.summary.peakMs,
        label: `Rep #${rep.summary.repIndex} (${rep.summary.side}) @ ${(rep.summary.peakMs / 1000).toFixed(2)}s`,
        dataUrl,
      })
    } catch {
      // Ignore individual frame encode issues
    }
  }

  await seekVideoDeterministic(video, savedTime, undefined, 1000)
  return out
}