import { useCallback, useEffect, useRef, useState } from 'react'
import type { ChangeEvent, CSSProperties, DragEvent, MouseEvent } from 'react'
import {
  Activity,
  Camera,
  CameraOff,
  Circle,
  Compass,
  Crosshair,
  Download,
  EyeOff,
  Frame,
  Pause,
  Play,
  RefreshCw,
  Scissors,
  SkipBack,
  SkipForward,
  Square,
  Timer,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import { TelemetryRail } from './TelemetryRail'
import { analyzeSession } from '../engine/analyzeSession'
import {
  MAX_RECORDED_FRAMES,
  appendRecordedFrame,
  buildTrimBounds,
  computeNextFrameTime,
  computeProtractorAngleDeg,
  evaluateTrackingQuality,
  formatCaptureExportFilename,
  formatMediaTime,
  isSupportedVideoFile,
} from '../engine/captureUtils'
import type {
  ProtractorPoint,
  RawCaptureSession,
  TrackingAssessment,
} from '../engine/captureUtils'
import {
  captureRepPeakSnapshots,
  extractClipDeterministic,
  seekVideoDeterministic,
} from '../engine/clipExtractor'
import { extractFrameKinematics } from '../engine/metrics'
import type { FrameKinematics } from '../engine/metrics'
import { PitchFormPoseTracker } from '../engine/poseTracker'
import { LandmarkSmoother } from '../engine/smoothing'
import { drawStageOverlay } from '../engine/stageRenderer'
import type {
  CameraPlane,
  CaptureMode,
  DrillConfig,
  LandmarkSample,
  ModelQuality,
  RecordedFrame,
} from '../types/report'

interface RvfcMetadata {
  mediaTime?: number
  presentedFrames?: number
}

type RvfcCallback = (now: number, metadata: RvfcMetadata) => void

interface RvfcApi {
  request: (cb: RvfcCallback) => number
  cancel: (handle: number) => void
}

function getRvfcApi(video: HTMLVideoElement): RvfcApi | null {
  const candidate = video as unknown as {
    requestVideoFrameCallback?: unknown
    cancelVideoFrameCallback?: unknown
  }
  if (
    typeof candidate.requestVideoFrameCallback === 'function' &&
    typeof candidate.cancelVideoFrameCallback === 'function'
  ) {
    return {
      request: (cb) =>
        (candidate.requestVideoFrameCallback as (callback: RvfcCallback) => number).call(video, cb),
      cancel: (handle) =>
        (candidate.cancelVideoFrameCallback as (id: number) => void).call(video, handle),
    }
  }
  return null
}

function playCountdownTone(freqHz: number, durationMs = 90): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!AudioCtx) return
    const ctx = new AudioCtx()
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.type = 'sine'
    osc.frequency.value = freqHz
    gain.gain.value = 0.08
    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.start()
    osc.stop(ctx.currentTime + durationMs / 1000)
    setTimeout(() => {
      void ctx.close()
    }, durationMs + 60)
  } catch {
    // Ignore audio context restrictions
  }
}

function captureLiveSnapshot(
  video: HTMLVideoElement,
  overlayCanvas: HTMLCanvasElement,
  mirror: boolean,
): string | undefined {
  if (video.videoWidth <= 0 || video.videoHeight <= 0) return undefined
  try {
    const scale = Math.min(1, 640 / video.videoWidth)
    const outW = Math.max(1, Math.round(video.videoWidth * scale))
    const outH = Math.max(1, Math.round(video.videoHeight * scale))
    const offscreen = document.createElement('canvas')
    offscreen.width = outW
    offscreen.height = outH
    const ctx = offscreen.getContext('2d')
    if (!ctx) return undefined
    ctx.save()
    if (mirror) {
      ctx.translate(outW, 0)
      ctx.scale(-1, 1)
    }
    ctx.drawImage(video, 0, 0, outW, outH)
    ctx.drawImage(overlayCanvas, 0, 0, outW, outH)
    ctx.restore()
    return offscreen.toDataURL('image/jpeg', 0.82)
  } catch {
    return undefined
  }
}

function findNearestFrameIndex(frames: readonly RecordedFrame[], targetMs: number): number {
  if (frames.length <= 1) return 0
  let lo = 0
  let hi = frames.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (frames[mid].timestampMs < targetMs) lo = mid + 1
    else hi = mid
  }
  if (lo > 0) {
    const dPrev = Math.abs(frames[lo - 1].timestampMs - targetMs)
    const dCurr = Math.abs(frames[lo].timestampMs - targetMs)
    if (dPrev < dCurr) return lo - 1
  }
  return lo
}

export interface ExternalSeekRequest {
  timeSec: number
  nonce: number
}

interface CaptureStageProps {
  drill: DrillConfig
  cameraPlane: CameraPlane
  horizonTiltDeg?: number
  referenceCapture?: RawCaptureSession | null
  externalSeek?: ExternalSeekRequest | null
  onModeChange?: (mode: CaptureMode) => void
  onCaptureReady?: (capture: RawCaptureSession | null) => void
  onPlaybackTimeChange?: (timeSec: number | null) => void
}

const PLAYBACK_RATES = [0.25, 0.5, 1] as const
const RECORDED_FPS_OPTIONS = [30, 60, 120, 240] as const
const COUNTDOWN_OPTIONS = [0, 3, 5] as const

const IDLE_ASSESSMENT: TrackingAssessment = {
  quality: 'warn',
  avgVisibility: 0,
  minVisibility: 0,
  message: 'Start camera, upload slow-mo clip, or load a reference trial',
}

export function CaptureStage({
  drill,
  cameraPlane,
  horizonTiltDeg = 0,
  referenceCapture = null,
  externalSeek = null,
  onModeChange,
  onCaptureReady,
  onPlaybackTimeChange,
}: CaptureStageProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const trackerRef = useRef<PitchFormPoseTracker | null>(null)
  const smootherRef = useRef<LandmarkSmoother>(new LandmarkSmoother())
  const streamRef = useRef<MediaStream | null>(null)
  const objectUrlRef = useRef<string | null>(null)
  const cameraReqIdRef = useRef<number>(0)
  const loopHandleRef = useRef<{ type: 'rvfc' | 'raf'; id: number } | null>(null)
  const replayRafRef = useRef<number | null>(null)
  const extractAbortRef = useRef<AbortController | null>(null)
  const countdownTimerRef = useRef<number | null>(null)

  const lastRawRef = useRef<LandmarkSample[] | null>(null)
  const lastSmoothedRef = useRef<LandmarkSample[] | null>(null)
  const lastWorldRef = useRef<LandmarkSample[] | null>(null)
  const lastUiTickRef = useRef<number>(0)
  const videoDimsRef = useRef<{ w: number; h: number }>({ w: 1280, h: 720 })
  const activeTrimStartSecRef = useRef<number>(0)

  const recordedFramesRef = useRef<RecordedFrame[]>([])
  const recordingStartMsRef = useRef<number | null>(null)
  const isRecordingRef = useRef<boolean>(false)
  const liveSnapRef = useRef<string | undefined>(undefined)

  const [stageMode, setStageMode] = useState<'live' | 'video' | 'replay'>('live')
  const [modelQuality, setModelQuality] = useState<ModelQuality>('full')
  const [modelReloadNonce, setModelReloadNonce] = useState<number>(0)
  const [modelStatus, setModelStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [delegateUsed, setDelegateUsed] = useState<'GPU' | 'CPU'>('GPU')
  const [gpuFailover, setGpuFailover] = useState<boolean>(false)
  const [inferenceMs, setInferenceMs] = useState<number>(0)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  const [cameraActive, setCameraActive] = useState<boolean>(false)
  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('user')
  const [countdownSec, setCountdownSec] = useState<number>(3)
  const [countdownRemaining, setCountdownRemaining] = useState<number | null>(null)

  const [videoLoaded, setVideoLoaded] = useState<boolean>(false)
  const [videoName, setVideoName] = useState<string | null>(null)
  const [isPlaying, setIsPlaying] = useState<boolean>(false)
  const [isDragging, setIsDragging] = useState<boolean>(false)
  const [playbackRate, setPlaybackRate] = useState<number>(0.5)
  const [recordedFps, setRecordedFps] = useState<number>(120)
  const [currentTime, setCurrentTime] = useState<number>(0)
  const [duration, setDuration] = useState<number>(0)
  const [trimInSec, setTrimInSec] = useState<number | null>(null)
  const [trimOutSec, setTrimOutSec] = useState<number | null>(null)
  const [videoDims, setVideoDims] = useState<{ w: number; h: number }>({ w: 1280, h: 720 })

  const [isExtracting, setIsExtracting] = useState<boolean>(false)
  const [extractPct, setExtractPct] = useState<number>(0)
  const [extractStatusText, setExtractStatusText] = useState<string>('')

  const [useSmoothing, setUseSmoothing] = useState<boolean>(true)
  const [faceMask, setFaceMask] = useState<boolean>(true)
  const [showGuide, setShowGuide] = useState<boolean>(true)
  const [showPlumbLine, setShowPlumbLine] = useState<boolean>(true)
  const [showAngleArcs, setShowAngleArcs] = useState<boolean>(true)
  const [protractorEnabled, setProtractorEnabled] = useState<boolean>(false)
  const [protractorPoints, setProtractorPoints] = useState<ProtractorPoint[]>([])

  const [trackingBadge, setTrackingBadge] = useState<TrackingAssessment>(IDLE_ASSESSMENT)
  const [liveKinematics, setLiveKinematics] = useState<FrameKinematics | null>(null)
  const [liveLandmarks, setLiveLandmarks] = useState<LandmarkSample[] | null>(null)

  const [isRecording, setIsRecording] = useState<boolean>(false)
  const [recordedCount, setRecordedCount] = useState<number>(0)
  const [captureCapped, setCaptureCapped] = useState<boolean>(false)
  const [latestCapture, setLatestCapture] = useState<RawCaptureSession | null>(null)

  const [replayFrameIdx, setReplayFrameIdx] = useState<number>(0)
  const [replayPlaying, setReplayPlaying] = useState<boolean>(false)

  const stageModeRef = useRef(stageMode)
  const facingModeRef = useRef(facingMode)
  const videoLoadedRef = useRef(videoLoaded)
  const useSmoothingRef = useRef(useSmoothing)
  const faceMaskRef = useRef(faceMask)
  const showGuideRef = useRef(showGuide)
  const showPlumbRef = useRef(showPlumbLine)
  const showArcsRef = useRef(showAngleArcs)
  const protractorPointsRef = useRef(protractorPoints)
  const drillRef = useRef(drill)
  const cameraPlaneRef = useRef(cameraPlane)
  const horizonRef = useRef(horizonTiltDeg)
  const recordedFpsRef = useRef(recordedFps)
  const modelQualityRef = useRef(modelQuality)
  const onCaptureReadyRef = useRef(onCaptureReady)
  const onModeChangeRef = useRef(onModeChange)
  const onPlaybackTimeRef = useRef(onPlaybackTimeChange)
  const replayFrameIdxRef = useRef(replayFrameIdx)

  useEffect(() => {
    stageModeRef.current = stageMode
    facingModeRef.current = facingMode
    videoLoadedRef.current = videoLoaded
    useSmoothingRef.current = useSmoothing
    faceMaskRef.current = faceMask
    showGuideRef.current = showGuide
    showPlumbRef.current = showPlumbLine
    showArcsRef.current = showAngleArcs
    protractorPointsRef.current = protractorPoints
    drillRef.current = drill
    cameraPlaneRef.current = cameraPlane
    horizonRef.current = horizonTiltDeg
    recordedFpsRef.current = recordedFps
    modelQualityRef.current = modelQuality
    onCaptureReadyRef.current = onCaptureReady
    onModeChangeRef.current = onModeChange
    onPlaybackTimeRef.current = onPlaybackTimeChange
    replayFrameIdxRef.current = replayFrameIdx
  }, [
    stageMode,
    facingMode,
    videoLoaded,
    useSmoothing,
    faceMask,
    showGuide,
    showPlumbLine,
    showAngleArcs,
    protractorPoints,
    drill,
    cameraPlane,
    horizonTiltDeg,
    recordedFps,
    modelQuality,
    onCaptureReady,
    onModeChange,
    onPlaybackTimeChange,
    replayFrameIdx,
  ])

  const cancelCountdown = useCallback(() => {
    if (countdownTimerRef.current !== null) {
      window.clearInterval(countdownTimerRef.current)
      countdownTimerRef.current = null
    }
    setCountdownRemaining(null)
  }, [])

  const cancelLoop = useCallback(() => {
    const video = videoRef.current
    const handle = loopHandleRef.current
    if (!handle) return
    if (handle.type === 'rvfc' && video) {
      getRvfcApi(video)?.cancel(handle.id)
    } else if (handle.type === 'raf') {
      cancelAnimationFrame(handle.id)
    }
    loopHandleRef.current = null
  }, [])

  const cancelReplayLoop = useCallback(() => {
    if (replayRafRef.current !== null) {
      cancelAnimationFrame(replayRafRef.current)
      replayRafRef.current = null
    }
    setReplayPlaying(false)
  }, [])

  const stopStream = useCallback(() => {
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop()
      }
      streamRef.current = null
    }
    setCameraActive(false)
  }, [])

  const drawCurrentOverlay = useCallback(
    (pts: readonly LandmarkSample[] | null, isReplayBackdrop: boolean) => {
      const canvas = canvasRef.current
      if (!canvas) return
      const dims = videoDimsRef.current
      const aspectRatio = dims.w > 0 && dims.h > 0 ? dims.w / dims.h : 16 / 9
      const mirrored = stageModeRef.current === 'live' && facingModeRef.current === 'user'

      drawStageOverlay(canvas, pts, {
        faceMask: faceMaskRef.current,
        showGuide: showGuideRef.current,
        showPlumbLine: showPlumbRef.current,
        showAngleArcs: showArcsRef.current,
        showReplayBackdrop: isReplayBackdrop,
        cameraPlane: cameraPlaneRef.current,
        mirrored,
        protractorPoints: protractorPointsRef.current,
        aspectRatio,
      })
    },
    [],
  )

  const renderReplayFrameAtIndex = useCallback(
    (capture: RawCaptureSession, idx: number) => {
      const canvas = canvasRef.current
      if (!canvas || capture.frames.length === 0) return
      const safeIdx = Math.max(0, Math.min(capture.frames.length - 1, idx))
      const frame = capture.frames[safeIdx]
      const targetW = 1280
      const targetH = Math.max(360, Math.round(targetW / (capture.aspectRatio || 16 / 9)))
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW
        canvas.height = targetH
      }
      if (videoDimsRef.current.w !== targetW || videoDimsRef.current.h !== targetH) {
        videoDimsRef.current = { w: targetW, h: targetH }
        setVideoDims({ w: targetW, h: targetH })
      }

      lastRawRef.current = frame.landmarks
      lastSmoothedRef.current = frame.landmarks
      lastWorldRef.current = frame.worldLandmarks ?? null
      drawCurrentOverlay(frame.landmarks, true)

      const kin = extractFrameKinematics(frame.landmarks, frame.timestampMs, {
        aspectRatio: capture.aspectRatio,
        cameraPlane: cameraPlaneRef.current,
        horizonTiltDeg: horizonRef.current,
        worldLandmarks: frame.worldLandmarks ?? null,
      })
      setReplayFrameIdx(safeIdx)
      setCurrentTime(frame.timestampMs / 1000)
      setLiveKinematics(kin)
      setLiveLandmarks(frame.landmarks)
      setTrackingBadge(evaluateTrackingQuality(frame.landmarks))
      onPlaybackTimeRef.current?.(frame.timestampMs / 1000)
    },
    [drawCurrentOverlay],
  )

  // Activate animated Reference Trial replay whenever referenceCapture changes
  useEffect(() => {
    if (!referenceCapture || referenceCapture.frames.length === 0) return
    cancelCountdown()
    cancelLoop()
    cancelReplayLoop()
    stopStream()
    extractAbortRef.current?.abort()
    setIsExtracting(false)
    setVideoLoaded(false)
    setVideoName(referenceCapture.demoLabel ?? 'Reference Trial')
    setStageMode('replay')
    setDuration(referenceCapture.durationSec)
    setRecordedFps(referenceCapture.recordedFps)
    setRecordedCount(referenceCapture.frameCount)
    setLatestCapture(referenceCapture)
    setProtractorPoints([])
    activeTrimStartSecRef.current = 0
    onModeChangeRef.current?.('video')

    requestAnimationFrame(() => {
      renderReplayFrameAtIndex(referenceCapture, 0)
    })
  }, [referenceCapture, cancelCountdown, cancelLoop, cancelReplayLoop, renderReplayFrameAtIndex, stopStream])

  // Replay animation loop
  useEffect(() => {
    if (!replayPlaying || stageMode !== 'replay' || !referenceCapture || referenceCapture.frames.length < 2) {
      return
    }
    const frames = referenceCapture.frames
    const maxMs = frames[frames.length - 1].timestampMs
    let currentMs = frames[replayFrameIdxRef.current]?.timestampMs ?? 0
    if (currentMs >= maxMs - 5) currentMs = 0
    let lastNow = performance.now()

    const tick = (now: number) => {
      const dtMs = Math.min(80, now - lastNow) * playbackRate
      lastNow = now
      currentMs += dtMs
      if (currentMs >= maxMs) {
        renderReplayFrameAtIndex(referenceCapture, frames.length - 1)
        setReplayPlaying(false)
        replayRafRef.current = null
        return
      }
      const nextIdx = findNearestFrameIndex(frames, currentMs)
      renderReplayFrameAtIndex(referenceCapture, nextIdx)
      replayRafRef.current = requestAnimationFrame(tick)
    }

    replayRafRef.current = requestAnimationFrame(tick)
    return () => {
      if (replayRafRef.current !== null) {
        cancelAnimationFrame(replayRafRef.current)
        replayRafRef.current = null
      }
    }
  }, [replayPlaying, stageMode, referenceCapture, playbackRate, renderReplayFrameAtIndex])

  const finishLiveRecording = useCallback((cappedOverride = false) => {
    const wasActive = isRecordingRef.current
    isRecordingRef.current = false
    recordingStartMsRef.current = null
    setIsRecording(false)

    const frames = recordedFramesRef.current
    if (!wasActive && frames.length === 0) return
    setRecordedCount(frames.length)
    if (frames.length === 0) return

    const durationSec =
      frames.length > 1 ? (frames[frames.length - 1].timestampMs - frames[0].timestampMs) / 1000 : 0
    const dims = videoDimsRef.current
    const aspectRatio = dims.w > 0 && dims.h > 0 ? dims.w / dims.h : 16 / 9

    const session: RawCaptureSession = {
      schemaVersion: '1.0-capture',
      createdAtIso: new Date().toISOString(),
      drill: drillRef.current.id,
      mode: 'live',
      cameraPlane: cameraPlaneRef.current,
      recordedFps: 30,
      modelQuality: modelQualityRef.current,
      aspectRatio,
      frameCount: frames.length,
      durationSec,
      capped: cappedOverride || frames.length >= MAX_RECORDED_FRAMES,
      snapshotDataUrl: liveSnapRef.current,
      telemetry: {
        method: 'live_stream',
        targetFps: 30,
        effectiveFps: durationSec > 0 ? Math.round((frames.length / durationSec) * 10) / 10 : 30,
        requestedFrames: frames.length,
        extractedFrames: frames.length,
        missedDetections: 0,
        meanInferenceMs: inferenceMs,
        trimStartSec: 0,
        trimEndSec: durationSec,
        strideApplied: false,
      },
      frames: frames.map((f) => ({
        timestampMs: f.timestampMs,
        landmarks: f.landmarks.map((lm) => ({ ...lm })),
        worldLandmarks: f.worldLandmarks?.map((lm) => ({ ...lm })),
      })),
    }

    setLatestCapture(session)
    onCaptureReadyRef.current?.(session)
  }, [inferenceMs])

  const clearCapture = useCallback(() => {
    isRecordingRef.current = false
    recordingStartMsRef.current = null
    recordedFramesRef.current = []
    liveSnapRef.current = undefined
    setIsRecording(false)
    setRecordedCount(0)
    setCaptureCapped(false)
    setLatestCapture(null)
    onCaptureReadyRef.current?.(null)
  }, [])

  const processFrame = useCallback(
    (timestampMs: number, isLiveFeed: boolean) => {
      const video = videoRef.current
      const canvas = canvasRef.current
      const tracker = trackerRef.current
      if (!video || !canvas || !tracker || video.readyState < 2) return
      if (video.videoWidth === 0 || video.videoHeight === 0) return

      if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
        canvas.width = video.videoWidth
        canvas.height = video.videoHeight
      }
      if (
        videoDimsRef.current.w !== video.videoWidth ||
        videoDimsRef.current.h !== video.videoHeight
      ) {
        videoDimsRef.current = { w: video.videoWidth, h: video.videoHeight }
        setVideoDims({ w: video.videoWidth, h: video.videoHeight })
      }

      const detected = tracker.detectPoseFrame(video, timestampMs)
      const info = tracker.getInfo()
      if (!detected) {
        lastRawRef.current = null
        lastSmoothedRef.current = null
        lastWorldRef.current = null
        drawCurrentOverlay(null, false)
        const now = performance.now()
        if (now - lastUiTickRef.current > 180) {
          lastUiTickRef.current = now
          setDelegateUsed(info.delegate)
          setGpuFailover(info.gpuFailover)
          setLiveKinematics(null)
          setLiveLandmarks(null)
          setTrackingBadge({
            quality: 'poor',
            avgVisibility: 0,
            minVisibility: 0,
            message: 'No player detected in frame',
          })
          if (!isLiveFeed) {
            setCurrentTime(video.currentTime)
            onPlaybackTimeRef.current?.(Math.max(0, video.currentTime - activeTrimStartSecRef.current))
          }
        }
        return
      }

      const smoothed = smootherRef.current.smooth(detected.landmarks, timestampMs)
      lastRawRef.current = detected.landmarks
      lastSmoothedRef.current = smoothed
      lastWorldRef.current = detected.worldLandmarks
      const displayPts = useSmoothingRef.current ? smoothed : detected.landmarks
      drawCurrentOverlay(displayPts, false)

      let frameAdded = false
      let hitCap = false
      if (isLiveFeed && isRecordingRef.current) {
        if (recordingStartMsRef.current === null) {
          recordingStartMsRef.current = timestampMs
        }
        const relMs = timestampMs - recordingStartMsRef.current
        const result = appendRecordedFrame(
          recordedFramesRef.current,
          relMs,
          detected.landmarks,
          MAX_RECORDED_FRAMES,
          detected.worldLandmarks,
        )
        frameAdded = result.added
        hitCap = result.capped
        if (frameAdded && !liveSnapRef.current && recordedFramesRef.current.length >= 10) {
          liveSnapRef.current = captureLiveSnapshot(
            video,
            canvas,
            facingModeRef.current === 'user',
          )
        }
        if (hitCap) {
          setCaptureCapped(true)
          finishLiveRecording(true)
        }
      }

      const now = performance.now()
      if (now - lastUiTickRef.current > (isLiveFeed ? 120 : 50) || hitCap) {
        lastUiTickRef.current = now
        const aspectRatio = video.videoWidth / video.videoHeight
        setInferenceMs(detected.inferenceMs)
        setDelegateUsed(detected.delegate)
        setGpuFailover(info.gpuFailover)
        setTrackingBadge(evaluateTrackingQuality(displayPts))
        setLiveLandmarks(displayPts)
        setLiveKinematics(
          extractFrameKinematics(displayPts, timestampMs, {
            aspectRatio,
            cameraPlane: cameraPlaneRef.current,
            horizonTiltDeg: horizonRef.current,
            worldLandmarks: detected.worldLandmarks,
          }),
        )
        if (!isLiveFeed) {
          setCurrentTime(video.currentTime)
          onPlaybackTimeRef.current?.(Math.max(0, video.currentTime - activeTrimStartSecRef.current))
        }
        if (frameAdded || hitCap) {
          setRecordedCount(recordedFramesRef.current.length)
        }
      }
    },
    [drawCurrentOverlay, finishLiveRecording],
  )

  const startLoop = useCallback(
    (isLiveFeed: boolean) => {
      cancelLoop()
      const video = videoRef.current
      if (!video) return

      const rvfc = getRvfcApi(video)
      if (rvfc) {
        const tick: RvfcCallback = (now, metadata) => {
          const tsMs = isLiveFeed
            ? now
            : typeof metadata.mediaTime === 'number' && Number.isFinite(metadata.mediaTime)
              ? metadata.mediaTime * 1000
              : video.currentTime * 1000
          processFrame(tsMs, isLiveFeed)
          const active = isLiveFeed ? Boolean(streamRef.current) : !video.paused && !video.ended
          if (active) {
            loopHandleRef.current = { type: 'rvfc', id: rvfc.request(tick) }
          }
        }
        loopHandleRef.current = { type: 'rvfc', id: rvfc.request(tick) }
      } else {
        const tick = (now: number) => {
          const tsMs = isLiveFeed ? now : video.currentTime * 1000
          processFrame(tsMs, isLiveFeed)
          const active = isLiveFeed ? Boolean(streamRef.current) : !video.paused && !video.ended
          if (active) {
            loopHandleRef.current = { type: 'raf', id: requestAnimationFrame(tick) }
          }
        }
        loopHandleRef.current = { type: 'raf', id: requestAnimationFrame(tick) }
      }
    },
    [cancelLoop, processFrame],
  )

  // Handle bidirectional external seek requests (e.g. clicking Recharts or a Rep row)
  useEffect(() => {
    if (!externalSeek) return
    if (stageModeRef.current === 'replay' && referenceCapture && referenceCapture.frames.length > 0) {
      cancelReplayLoop()
      const idx = findNearestFrameIndex(referenceCapture.frames, externalSeek.timeSec * 1000)
      renderReplayFrameAtIndex(referenceCapture, idx)
      return
    }
    if (stageModeRef.current === 'video' && videoLoadedRef.current && videoRef.current) {
      const video = videoRef.current
      video.pause()
      cancelLoop()
      setIsPlaying(false)
      const targetSec = Math.max(
        0,
        Math.min(video.duration || 0, activeTrimStartSecRef.current + externalSeek.timeSec),
      )
      void seekVideoDeterministic(video, targetSec, undefined, 1500).then(() => {
        setCurrentTime(video.currentTime)
        processFrame(video.currentTime * 1000, false)
      })
    }
  }, [externalSeek, referenceCapture, cancelLoop, cancelReplayLoop, processFrame, renderReplayFrameAtIndex])

  // Initialize / switch MediaPipe model
  useEffect(() => {
    let cancelled = false
    const tracker = trackerRef.current ?? new PitchFormPoseTracker()
    trackerRef.current = tracker

    setModelStatus('loading')
    setErrorMsg(null)

    tracker
      .init(modelQuality)
      .then((ready) => {
        if (cancelled || !ready) return
        const info = tracker.getInfo()
        setModelStatus('ready')
        setDelegateUsed(info.delegate)
        setGpuFailover(info.gpuFailover)

        const video = videoRef.current
        if (
          stageModeRef.current === 'video' &&
          videoLoadedRef.current &&
          video &&
          video.readyState >= 2
        ) {
          smootherRef.current.reset()
          processFrame(video.currentTime * 1000, false)
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setModelStatus('error')
        setErrorMsg(err instanceof Error ? err.message : String(err))
      })

    return () => {
      cancelled = true
    }
  }, [modelQuality, modelReloadNonce, processFrame])

  // Redraw overlay immediately on visual toggle or protractor updates
  useEffect(() => {
    const pts = useSmoothing ? lastSmoothedRef.current : lastRawRef.current
    drawCurrentOverlay(pts, stageMode === 'replay')
  }, [
    useSmoothing,
    faceMask,
    showGuide,
    showPlumbLine,
    showAngleArcs,
    protractorPoints,
    cameraPlane,
    stageMode,
    drawCurrentOverlay,
  ])

  // Full cleanup on unmount
  useEffect(() => {
    return () => {
      cameraReqIdRef.current += 1
      cancelCountdown()
      cancelLoop()
      cancelReplayLoop()
      extractAbortRef.current?.abort()
      stopStream()
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current)
        objectUrlRef.current = null
      }
      trackerRef.current?.close()
      trackerRef.current = null
    }
  }, [cancelCountdown, cancelLoop, cancelReplayLoop, stopStream])

  const startCamera = useCallback(
    async (requestedFacing: 'user' | 'environment' = facingMode) => {
      const reqId = ++cameraReqIdRef.current
      setErrorMsg(null)
      cancelCountdown()
      cancelReplayLoop()
      extractAbortRef.current?.abort()
      setIsExtracting(false)
      finishLiveRecording()
      clearCapture()
      cancelLoop()
      stopStream()
      smootherRef.current.reset()

      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
        setErrorMsg('Camera API unavailable here. Use localhost/HTTPS or upload a recorded clip.')
        return
      }
      const video = videoRef.current
      if (!video) return

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: requestedFacing,
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        })
        if (reqId !== cameraReqIdRef.current) {
          for (const track of stream.getTracks()) track.stop()
          return
        }
        if (objectUrlRef.current) {
          URL.revokeObjectURL(objectUrlRef.current)
          objectUrlRef.current = null
        }

        streamRef.current = stream
        video.srcObject = stream
        video.removeAttribute('src')
        video.defaultPlaybackRate = 1
        video.playbackRate = 1
        setStageMode('live')
        onModeChangeRef.current?.('live')
        setVideoLoaded(false)
        setVideoName(null)
        setDuration(0)
        setCurrentTime(0)
        setProtractorPoints([])

        await video.play()
        if (reqId !== cameraReqIdRef.current) {
          stopStream()
          return
        }
        setCameraActive(true)
        setIsPlaying(true)
        startLoop(true)
      } catch (err) {
        if (reqId !== cameraReqIdRef.current) return
        stopStream()
        setErrorMsg(err instanceof Error ? `Camera error: ${err.message}` : 'Camera access denied.')
      }
    },
    [
      cancelCountdown,
      cancelLoop,
      cancelReplayLoop,
      clearCapture,
      facingMode,
      finishLiveRecording,
      startLoop,
      stopStream,
    ],
  )

  const stopCamera = useCallback(() => {
    cameraReqIdRef.current += 1
    cancelCountdown()
    finishLiveRecording()
    cancelLoop()
    stopStream()
    if (videoRef.current) videoRef.current.srcObject = null
    setIsPlaying(false)
    lastRawRef.current = null
    lastSmoothedRef.current = null
    lastWorldRef.current = null
    setLiveKinematics(null)
    setLiveLandmarks(null)
    drawCurrentOverlay(null, false)
    setTrackingBadge(IDLE_ASSESSMENT)
  }, [cancelCountdown, cancelLoop, drawCurrentOverlay, finishLiveRecording, stopStream])

  const loadVideoFile = useCallback(
    (file: File) => {
      if (!isSupportedVideoFile(file.name, file.type)) {
        setErrorMsg('Select a supported video file (.mp4, .mov, .webm, .mkv, or .m4v).')
        return
      }
      cameraReqIdRef.current += 1
      setErrorMsg(null)
      cancelCountdown()
      cancelReplayLoop()
      extractAbortRef.current?.abort()
      setIsExtracting(false)
      finishLiveRecording()
      clearCapture()
      cancelLoop()
      stopStream()
      smootherRef.current.reset()
      lastRawRef.current = null
      lastSmoothedRef.current = null
      lastWorldRef.current = null
      activeTrimStartSecRef.current = 0

      if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current)
      const url = URL.createObjectURL(file)
      objectUrlRef.current = url

      const video = videoRef.current
      if (!video) return
      video.srcObject = null
      video.defaultPlaybackRate = playbackRate
      video.src = url
      video.load()

      setStageMode('video')
      onModeChangeRef.current?.('video')
      setVideoName(file.name)
      setVideoLoaded(true)
      setIsPlaying(false)
      setCurrentTime(0)
      setDuration(0)
      setTrimInSec(null)
      setTrimOutSec(null)
      setProtractorPoints([])
      setModelQuality('heavy')
      setTrackingBadge({
        quality: 'warn',
        avgVisibility: 0,
        minVisibility: 0,
        message: 'Clip loaded - optionally trim [In/Out], then run 0-Drop Extract',
      })
    },
    [
      cancelCountdown,
      cancelLoop,
      cancelReplayLoop,
      clearCapture,
      finishLiveRecording,
      playbackRate,
      stopStream,
    ],
  )

  const handleUploadChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (file) loadVideoFile(file)
  }

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    if (!isDragging) setIsDragging(true)
  }

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setIsDragging(false)
    }
  }

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setIsDragging(false)
    const file = event.dataTransfer.files?.[0]
    if (file) loadVideoFile(file)
  }

  const togglePlayPause = useCallback(async () => {
    if (stageMode === 'replay' && referenceCapture) {
      setReplayPlaying((p) => !p)
      return
    }
    const video = videoRef.current
    if (!video || !videoLoaded || stageMode !== 'video' || isExtracting) return
    if (video.paused || video.ended) {
      if (video.ended || (duration > 0 && video.currentTime >= duration - 0.005)) {
        video.currentTime = 0
        smootherRef.current.reset()
      }
      video.playbackRate = playbackRate
      try {
        await video.play()
        setIsPlaying(true)
        startLoop(false)
      } catch (err) {
        setErrorMsg(err instanceof Error ? `Playback error: ${err.message}` : 'Playback blocked.')
      }
    } else {
      video.pause()
      cancelLoop()
      setIsPlaying(false)
      processFrame(video.currentTime * 1000, false)
    }
  }, [
    cancelLoop,
    duration,
    isExtracting,
    playbackRate,
    processFrame,
    referenceCapture,
    stageMode,
    startLoop,
    videoLoaded,
  ])

  const changeRate = (rate: number) => {
    setPlaybackRate(rate)
    if (videoRef.current && stageMode === 'video') {
      videoRef.current.defaultPlaybackRate = rate
      videoRef.current.playbackRate = rate
    }
  }

  const stepFrame = useCallback(
    (direction: -1 | 1) => {
      if (stageMode === 'replay' && referenceCapture) {
        cancelReplayLoop()
        renderReplayFrameAtIndex(referenceCapture, replayFrameIdxRef.current + direction)
        return
      }
      const video = videoRef.current
      if (!video || !videoLoaded || stageMode !== 'video' || isExtracting) return
      video.pause()
      cancelLoop()
      setIsPlaying(false)
      const next = computeNextFrameTime(video.currentTime, video.duration, recordedFps, direction)
      video.currentTime = next
      setCurrentTime(next)
    },
    [
      cancelLoop,
      cancelReplayLoop,
      isExtracting,
      recordedFps,
      referenceCapture,
      renderReplayFrameAtIndex,
      stageMode,
      videoLoaded,
    ],
  )

  const handleScrub = (event: ChangeEvent<HTMLInputElement>) => {
    const target = Number(event.target.value)
    if (stageMode === 'replay' && referenceCapture) {
      cancelReplayLoop()
      const idx = findNearestFrameIndex(referenceCapture.frames, target * 1000)
      renderReplayFrameAtIndex(referenceCapture, idx)
      return
    }
    const video = videoRef.current
    if (!video || !videoLoaded || stageMode !== 'video' || isExtracting) return
    video.pause()
    cancelLoop()
    setIsPlaying(false)
    video.currentTime = target
    setCurrentTime(target)
  }

  const startLiveRecordingImmediate = useCallback(() => {
    clearCapture()
    recordingStartMsRef.current = null
    isRecordingRef.current = true
    setIsRecording(true)
    playCountdownTone(980, 140)
  }, [clearCapture])

  const toggleLiveRecording = () => {
    if (!cameraActive) return
    if (countdownRemaining !== null) {
      cancelCountdown()
      return
    }
    if (isRecordingRef.current) {
      finishLiveRecording()
      return
    }
    if (countdownSec <= 0) {
      startLiveRecordingImmediate()
      return
    }

    let remaining = countdownSec
    setCountdownRemaining(remaining)
    playCountdownTone(620, 80)
    countdownTimerRef.current = window.setInterval(() => {
      remaining -= 1
      if (remaining <= 0) {
        cancelCountdown()
        startLiveRecordingImmediate()
      } else {
        setCountdownRemaining(remaining)
        playCountdownTone(620, 80)
      }
    }, 1000)
  }

  const runDeterministicExtraction = async () => {
    const video = videoRef.current
    const tracker = trackerRef.current
    if (!video || !tracker || !videoLoaded || stageMode !== 'video' || modelStatus !== 'ready') {
      return
    }
    if (isExtracting) {
      extractAbortRef.current?.abort()
      return
    }

    clearCapture()
    cancelLoop()
    video.pause()
    setIsPlaying(false)
    setErrorMsg(null)

    const controller = new AbortController()
    extractAbortRef.current = controller
    setIsExtracting(true)
    setExtractPct(0)
    setExtractStatusText('Initializing deterministic 0-drop extractor...')

    const bounds = buildTrimBounds(trimInSec, trimOutSec, video.duration)
    activeTrimStartSecRef.current = bounds.startSec

    try {
      const result = await extractClipDeterministic({
        video,
        tracker,
        targetFps: recordedFps,
        trimStartSec: bounds.startSec,
        trimEndSec: bounds.endSec,
        signal: controller.signal,
        onProgress: (prog) => {
          setExtractPct(prog.progressPct)
          setCurrentTime(prog.currentTimeSec)
          setRecordedCount(prog.detectedCount)
          setInferenceMs(prog.meanInferenceMs)
          setExtractStatusText(
            `Frame ${prog.currentIndex} / ${prog.totalFrames} (${prog.progressPct}%) · ${prog.meanInferenceMs.toFixed(0)} ms/f`,
          )
          if (prog.latestLandmarks) {
            lastRawRef.current = prog.latestLandmarks
            lastSmoothedRef.current = prog.latestLandmarks
            drawCurrentOverlay(prog.latestLandmarks, false)
          }
        },
      })

      if (result.aborted) {
        setExtractStatusText('Extraction canceled.')
        return
      }

      if (result.frames.length === 0) {
        setErrorMsg('No pose landmarks detected across the selected clip window.')
        return
      }

      const aspectRatio =
        video.videoWidth > 0 && video.videoHeight > 0 ? video.videoWidth / video.videoHeight : 16 / 9
      const durationSec =
        result.frames.length > 1
          ? (result.frames[result.frames.length - 1].timestampMs - result.frames[0].timestampMs) /
            1000
          : 0

      setExtractStatusText('Capturing per-rep peak-load snapshots...')
      const previewAnalysis = analyzeSession({
        frames: result.frames,
        drill: drillRef.current.id,
        mode: 'video',
        cameraPlane: cameraPlaneRef.current,
        recordedFps: result.telemetry.effectiveFps,
        modelQuality: modelQualityRef.current,
        aspectRatio,
        horizonTiltDeg: horizonRef.current,
      })

      const repSnapshots = await captureRepPeakSnapshots({
        video,
        frames: result.frames,
        repDetails: previewAnalysis.repDetails,
        trimStartSec: result.telemetry.trimStartSec,
        cameraPlane: cameraPlaneRef.current,
        faceMask: faceMaskRef.current,
        showPlumbLine: showPlumbRef.current,
        showAngleArcs: showArcsRef.current,
      })

      const session: RawCaptureSession = {
        schemaVersion: '1.0-capture',
        createdAtIso: new Date().toISOString(),
        drill: drillRef.current.id,
        mode: 'video',
        cameraPlane: cameraPlaneRef.current,
        recordedFps: result.telemetry.effectiveFps,
        modelQuality: modelQualityRef.current,
        aspectRatio,
        frameCount: result.frames.length,
        durationSec,
        capped: result.capped,
        snapshotDataUrl: repSnapshots[0]?.dataUrl,
        repSnapshots,
        telemetry: result.telemetry,
        frames: result.frames,
      }

      setCaptureCapped(result.capped)
      setLatestCapture(session)
      onCaptureReadyRef.current?.(session)
    } catch (err) {
      setErrorMsg(err instanceof Error ? `Extraction failed: ${err.message}` : 'Extraction error.')
    } finally {
      setIsExtracting(false)
      extractAbortRef.current = null
    }
  }

  const handleStageCanvasClick = (event: MouseEvent<HTMLDivElement>) => {
    if (!protractorEnabled) return
    const canvas = canvasRef.current
    if (!canvas) return
    const rect = canvas.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return

    let nx = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width))
    const ny = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height))
    if (stageMode === 'live' && facingMode === 'user') {
      nx = 1 - nx
    }

    setProtractorPoints((prev) => (prev.length >= 3 ? [{ x: nx, y: ny }] : [...prev, { x: nx, y: ny }]))
  }

  const downloadCaptureJson = () => {
    if (!latestCapture) return
    const blob = new Blob([JSON.stringify(latestCapture, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = formatCaptureExportFilename(latestCapture.drill, latestCapture.recordedFps)
    document.body.appendChild(anchor)
    anchor.click()
    document.body.removeChild(anchor)
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  // Keyboard shortcuts for clip & replay inspection
  useEffect(() => {
    if ((stageMode !== 'video' || !videoLoaded) && stageMode !== 'replay') return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey || isExtracting) return
      const target = event.target instanceof HTMLElement ? event.target : null
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'SELECT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return
      }
      if (event.code === 'Space') {
        if (target && (target.tagName === 'BUTTON' || target.tagName === 'A')) return
        event.preventDefault()
        void togglePlayPause()
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault()
        stepFrame(-1)
      } else if (event.key === 'ArrowRight') {
        event.preventDefault()
        stepFrame(1)
      } else if (event.key === '[' && stageMode === 'video') {
        setTrimInSec(videoRef.current?.currentTime ?? 0)
      } else if (event.key === ']' && stageMode === 'video') {
        setTrimOutSec(videoRef.current?.currentTime ?? duration)
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [stageMode, videoLoaded, isExtracting, duration, stepFrame, togglePlayPause])

  const hasMedia = cameraActive || videoLoaded || stageMode === 'replay'
  const safeDuration = Number.isFinite(duration) && duration > 0 ? duration : 0
  const aspect = videoDims.w > 0 && videoDims.h > 0 ? videoDims.w / videoDims.h : 16 / 9
  const viewportStyle: CSSProperties = hasMedia
    ? {
        aspectRatio: `${videoDims.w} / ${videoDims.h}`,
        maxWidth: `min(100%, calc(64vh * ${aspect}))`,
      }
    : { aspectRatio: '16 / 9' }

  const protractorAngle =
    protractorPoints.length === 3
      ? computeProtractorAngleDeg(protractorPoints[0], protractorPoints[1], protractorPoints[2], aspect)
      : null

  const trimBounds = buildTrimBounds(trimInSec, trimOutSec, safeDuration)
  const isPlayingAny = stageMode === 'replay' ? replayPlaying : isPlaying

  return (
    <div className="space-y-3">
      {/* Studio Instrument Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-hairline bg-surface p-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {!cameraActive ? (
            <button
              type="button"
              onClick={() => void startCamera(facingMode)}
              disabled={modelStatus === 'loading' || isExtracting}
              className="inline-flex items-center gap-1.5 rounded-md bg-accent-orange px-3 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-[#ff703d] disabled:opacity-50"
            >
              <Camera className="h-3.5 w-3.5" />
              Live Camera
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={stopCamera}
                className="inline-flex items-center gap-1.5 rounded-md border border-hairline-strong bg-surface-raised px-3 py-1.5 text-xs font-medium text-zinc-200 transition hover:border-zinc-500"
              >
                <CameraOff className="h-3.5 w-3.5" />
                Stop
              </button>
              <button
                type="button"
                onClick={toggleLiveRecording}
                className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-semibold transition ${
                  isRecording || countdownRemaining !== null
                    ? 'border-rose-500/60 bg-rose-500/15 text-rose-200'
                    : 'border-accent-orange/60 bg-accent-orange/15 text-orange-200 hover:bg-accent-orange/25'
                }`}
              >
                {isRecording ? (
                  <Square className="h-3 w-3 fill-current" />
                ) : (
                  <Circle className="h-3 w-3 fill-current" />
                )}
                {countdownRemaining !== null
                  ? `Cancel (${countdownRemaining}s)`
                  : isRecording
                    ? `Stop & Analyze (${recordedCount})`
                    : 'Record Rep'}
              </button>
              <div className="inline-flex items-center rounded-md border border-hairline bg-obsidian p-0.5 text-[11px]">
                <Timer className="mx-1.5 h-3 w-3 text-zinc-500" />
                {COUNTDOWN_OPTIONS.map((sec) => (
                  <button
                    key={sec}
                    type="button"
                    onClick={() => setCountdownSec(sec)}
                    className={`rounded px-1.5 py-0.5 font-mono transition ${
                      countdownSec === sec
                        ? 'bg-surface-raised text-zinc-100'
                        : 'text-zinc-500 hover:text-zinc-300'
                    }`}
                  >
                    {sec}s
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => {
                  const next = facingMode === 'user' ? 'environment' : 'user'
                  setFacingMode(next)
                  void startCamera(next)
                }}
                className="inline-flex items-center gap-1 rounded-md border border-hairline bg-surface-raised px-2.5 py-1.5 text-xs text-zinc-300 transition hover:border-hairline-strong"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Flip
              </button>
            </>
          )}

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={modelStatus === 'loading' || isExtracting}
            className="inline-flex items-center gap-1.5 rounded-md border border-hairline-strong bg-surface-raised px-3 py-1.5 text-xs font-medium text-zinc-100 transition hover:border-zinc-400 disabled:opacity-50"
          >
            <Upload className="h-3.5 w-3.5 text-accent-purple" />
            Upload Video / Slow-Mo
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="video/*,.mov,.mp4,.webm,.mkv,.m4v"
            onChange={handleUploadChange}
            className="hidden"
          />
        </div>

        {/* Overlay & Model Switches */}
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <button
            type="button"
            disabled={isExtracting}
            onClick={() => setModelQuality((q) => (q === 'full' ? 'heavy' : 'full'))}
            className="rounded-md border border-hairline bg-obsidian px-2.5 py-1.5 font-mono text-zinc-300 transition hover:border-hairline-strong disabled:opacity-50"
          >
            MODEL: <span className="text-accent-orange">{modelQuality.toUpperCase()}</span>
          </button>
          <button
            type="button"
            onClick={() => setUseSmoothing((s) => !s)}
            className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 font-medium transition ${
              useSmoothing
                ? 'border-hairline-strong bg-surface-raised text-zinc-100'
                : 'border-hairline bg-obsidian text-zinc-500'
            }`}
          >
            <Activity className="h-3 w-3 text-accent-purple" />
            {useSmoothing ? '1E Filter' : 'Raw'}
          </button>
          <button
            type="button"
            onClick={() => setShowPlumbLine((p) => !p)}
            className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 font-medium transition ${
              showPlumbLine
                ? 'border-hairline-strong bg-surface-raised text-zinc-100'
                : 'border-hairline bg-obsidian text-zinc-500'
            }`}
          >
            <Crosshair className="h-3 w-3" />
            Plumb
          </button>
          <button
            type="button"
            onClick={() => setShowAngleArcs((a) => !a)}
            className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 font-medium transition ${
              showAngleArcs
                ? 'border-hairline-strong bg-surface-raised text-zinc-100'
                : 'border-hairline bg-obsidian text-zinc-500'
            }`}
          >
            <Compass className="h-3 w-3" />
            Arcs
          </button>
          <button
            type="button"
            onClick={() => {
              setProtractorEnabled((p) => !p)
              setProtractorPoints([])
            }}
            className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 font-medium transition ${
              protractorEnabled
                ? 'border-sky-500/60 bg-sky-500/15 text-sky-200'
                : 'border-hairline bg-obsidian text-zinc-400 hover:text-zinc-200'
            }`}
          >
            Protractor
          </button>
          <button
            type="button"
            onClick={() => setShowGuide((g) => !g)}
            className={`inline-flex items-center gap-1 rounded-md border px-2 py-1.5 font-medium transition ${
              showGuide
                ? 'border-hairline-strong bg-surface-raised text-zinc-200'
                : 'border-hairline bg-obsidian text-zinc-500'
            }`}
          >
            <Frame className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={() => setFaceMask((f) => !f)}
            title="Toggle Face Privacy Mask"
            className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 font-medium transition ${
              faceMask
                ? 'border-accent-orange/50 bg-accent-orange/10 text-orange-200'
                : 'border-hairline bg-obsidian text-zinc-500'
            }`}
          >
            <EyeOff className="h-3 w-3" />
            Mask
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3.5 py-2 text-xs text-rose-200">
          <span>{errorMsg}</span>
          {modelStatus === 'error' && (
            <button
              type="button"
              onClick={() => setModelReloadNonce((n) => n + 1)}
              className="rounded border border-rose-400/50 bg-rose-500/20 px-2.5 py-1 font-semibold text-rose-100"
            >
              Retry Model
            </button>
          )}
        </div>
      )}

      {/* Split Desktop Studio Layout: Unified Stage (Left) + Live Telemetry Rail (Right) */}
      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_272px]">
        <div className="space-y-3">
          {/* Unified Viewport */}
          <div
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            onClick={handleStageCanvasClick}
            className={`relative overflow-hidden rounded-lg border bg-[#050608] transition ${
              isDragging
                ? 'border-accent-orange ring-1 ring-accent-orange'
                : protractorEnabled
                  ? 'cursor-crosshair border-sky-500/60'
                  : 'border-hairline'
            }`}
          >
            <div className="relative mx-auto w-full" style={viewportStyle}>
              <video
                ref={videoRef}
                playsInline
                muted
                onLoadedMetadata={(e) => {
                  const v = e.currentTarget
                  if (Number.isFinite(v.duration) && v.duration > 0) setDuration(v.duration)
                  if (v.videoWidth > 0 && v.videoHeight > 0) {
                    videoDimsRef.current = { w: v.videoWidth, h: v.videoHeight }
                    setVideoDims({ w: v.videoWidth, h: v.videoHeight })
                  }
                  if (stageModeRef.current === 'video') v.playbackRate = playbackRate
                }}
                onLoadedData={(e) => {
                  if (stageModeRef.current === 'video' && !isExtracting) {
                    processFrame(e.currentTarget.currentTime * 1000, false)
                  }
                }}
                onSeeked={(e) => {
                  if (stageModeRef.current === 'video' && !isExtracting) {
                    processFrame(e.currentTarget.currentTime * 1000, false)
                  }
                }}
                onEnded={() => {
                  cancelLoop()
                  setIsPlaying(false)
                }}
                className={`absolute inset-0 h-full w-full object-contain ${
                  stageMode === 'replay' ? 'hidden' : ''
                } ${stageMode === 'live' && facingMode === 'user' ? '-scale-x-100' : ''}`}
              />
              <canvas
                ref={canvasRef}
                className={`pointer-events-none absolute inset-0 h-full w-full object-contain ${
                  stageMode === 'live' && facingMode === 'user' ? '-scale-x-100' : ''
                }`}
              />

              {/* Top-left protocol bar */}
              {hasMedia && (
                <div className="pointer-events-none absolute left-2.5 top-2.5 flex items-center gap-2 rounded border border-hairline bg-obsidian/85 px-2.5 py-1 font-mono text-[10px] text-zinc-300 backdrop-blur">
                  <span className="uppercase text-zinc-100">{drill.shortLabel}</span>
                  <span className="text-zinc-600">|</span>
                  <span className="uppercase">{cameraPlane}</span>
                  {stageMode === 'replay' && (
                    <>
                      <span className="text-zinc-600">|</span>
                      <span className="text-accent-orange">SYNTHETIC REPLAY</span>
                    </>
                  )}
                </div>
              )}

              {/* Bottom-left leg color key */}
              {hasMedia && (
                <div className="pointer-events-none absolute bottom-2.5 left-2.5 flex items-center gap-3 rounded border border-hairline bg-obsidian/85 px-2.5 py-1 font-mono text-[10px] backdrop-blur">
                  <span className="inline-flex items-center gap-1.5 text-zinc-300">
                    <span className="h-1.5 w-1.5 rounded-full bg-accent-purple" /> LEFT
                  </span>
                  <span className="inline-flex items-center gap-1.5 text-zinc-300">
                    <span className="h-1.5 w-1.5 rounded-full bg-accent-orange" /> RIGHT
                  </span>
                  {protractorEnabled && (
                    <span className="text-sky-300">
                      CLICK 3 PTS ({protractorPoints.length}/3)
                    </span>
                  )}
                </div>
              )}

              {/* Recording indicator */}
              {isRecording && (
                <div className="pointer-events-none absolute right-2.5 top-2.5 inline-flex items-center gap-1.5 rounded border border-rose-500/50 bg-obsidian/90 px-2.5 py-1 font-mono text-[10px] font-semibold text-rose-300">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-rose-500" />
                  REC · {recordedCount}f
                </div>
              )}

              {/* Solo Countdown Overlay */}
              {countdownRemaining !== null && (
                <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center bg-obsidian/70 backdrop-blur-xs">
                  <div className="font-mono text-7xl font-bold tabular-nums text-accent-orange">
                    {countdownRemaining}
                  </div>
                  <div className="mt-2 font-mono text-xs uppercase tracking-widest text-zinc-300">
                    STEP INTO FRAME - RECORDING STARTS AUTOMATICALLY
                  </div>
                </div>
              )}

              {/* Deterministic Extraction Overlay */}
              {isExtracting && (
                <div className="absolute inset-x-3 bottom-3 rounded-md border border-hairline-strong bg-obsidian/95 p-3 backdrop-blur">
                  <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                    <span className="text-zinc-200">{extractStatusText}</span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        extractAbortRef.current?.abort()
                      }}
                      className="inline-flex items-center gap-1 rounded border border-rose-500/50 bg-rose-500/15 px-2 py-0.5 text-[10px] text-rose-200 hover:bg-rose-500/25"
                    >
                      <X className="h-3 w-3" /> Cancel
                    </button>
                  </div>
                  <div className="mt-2 h-1.5 w-full overflow-hidden rounded-sm bg-surface-raised">
                    <div
                      className="h-full bg-accent-orange transition-all duration-75"
                      style={{ width: `${extractPct}%` }}
                    />
                  </div>
                </div>
              )}

              {/* Standby Stage */}
              {!hasMedia && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 bg-surface px-6 text-center">
                  <div className="font-mono text-[11px] uppercase tracking-widest text-zinc-500">
                    CAPTURE STAGE STANDBY // {drill.shortLabel.toUpperCase()} ({cameraPlane.toUpperCase()})
                  </div>
                  <p className="max-w-md text-xs leading-relaxed text-zinc-400">
                    {drill.framingHint}. Start live camera, drop a 60-240 fps clip onto this
                    viewport for deterministic 0-drop extraction, or load a Reference Trial.
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* Playback, Trim Handles & 0-Drop Extraction Deck (Video or Reference Replay) */}
          {((stageMode === 'video' && videoLoaded) || stageMode === 'replay') && (
            <div className="space-y-2.5 rounded-lg border border-hairline bg-surface p-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400">
                <span className="truncate font-mono text-zinc-200">{videoName}</span>
                <span className="font-mono text-[10px] text-zinc-500">
                  SPACE: PLAY · ARROWS: STEP{stageMode === 'video' ? ' · [ / ]: TRIM IN/OUT' : ''}
                </span>
              </div>

              {/* Scrubber with trim bar visualization */}
              <div className="relative">
                {stageMode === 'video' && safeDuration > 0 && (trimInSec !== null || trimOutSec !== null) && (
                  <div className="pointer-events-none mb-1 h-1 w-full overflow-hidden rounded-sm bg-obsidian">
                    <div
                      className="h-full bg-accent-orange/70"
                      style={{
                        marginLeft: `${(trimBounds.startSec / safeDuration) * 100}%`,
                        width: `${((trimBounds.endSec - trimBounds.startSec) / safeDuration) * 100}%`,
                      }}
                    />
                  </div>
                )}
                <input
                  type="range"
                  min={0}
                  max={safeDuration || 1}
                  step={1 / Math.max(1, recordedFps)}
                  value={Math.min(currentTime, safeDuration || 1)}
                  disabled={safeDuration <= 0 || isExtracting}
                  onChange={handleScrub}
                  className="w-full accent-accent-orange disabled:opacity-40"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={isExtracting}
                    onClick={() => stepFrame(-1)}
                    title="Previous frame (Left Arrow)"
                    className="rounded-md border border-hairline bg-surface-raised p-1.5 text-zinc-200 transition hover:border-hairline-strong disabled:opacity-40"
                  >
                    <SkipBack className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={isExtracting}
                    onClick={() => void togglePlayPause()}
                    className="inline-flex items-center gap-1.5 rounded-md bg-accent-orange px-3 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-[#ff703d] disabled:opacity-40"
                  >
                    {isPlayingAny ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                    {isPlayingAny ? 'Pause' : 'Play'}
                  </button>
                  <button
                    type="button"
                    disabled={isExtracting}
                    onClick={() => stepFrame(1)}
                    title="Next frame (Right Arrow)"
                    className="rounded-md border border-hairline bg-surface-raised p-1.5 text-zinc-200 transition hover:border-hairline-strong disabled:opacity-40"
                  >
                    <SkipForward className="h-3.5 w-3.5" />
                  </button>

                  {stageMode === 'video' && (
                    <>
                      <button
                        type="button"
                        disabled={isExtracting}
                        onClick={() => setTrimInSec(currentTime)}
                        title="Set Trim In ([)"
                        className="inline-flex items-center gap-1 rounded-md border border-hairline bg-obsidian px-2 py-1.5 font-mono text-[10px] text-zinc-300 hover:border-hairline-strong"
                      >
                        <Scissors className="h-3 w-3 text-accent-orange" />
                        IN {trimInSec !== null ? `${trimInSec.toFixed(2)}s` : ''}
                      </button>
                      <button
                        type="button"
                        disabled={isExtracting}
                        onClick={() => setTrimOutSec(currentTime)}
                        title="Set Trim Out (])"
                        className="inline-flex items-center gap-1 rounded-md border border-hairline bg-obsidian px-2 py-1.5 font-mono text-[10px] text-zinc-300 hover:border-hairline-strong"
                      >
                        OUT {trimOutSec !== null ? `${trimOutSec.toFixed(2)}s` : ''}
                      </button>
                      {(trimInSec !== null || trimOutSec !== null) && (
                        <button
                          type="button"
                          disabled={isExtracting}
                          onClick={() => {
                            setTrimInSec(null)
                            setTrimOutSec(null)
                          }}
                          className="rounded border border-hairline px-1.5 py-1 font-mono text-[10px] text-zinc-500 hover:text-zinc-200"
                        >
                          CLR
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void runDeterministicExtraction()}
                        disabled={modelStatus !== 'ready'}
                        className={`ml-1 inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-semibold transition disabled:opacity-40 ${
                          isExtracting
                            ? 'border-rose-500/60 bg-rose-500/15 text-rose-200'
                            : 'border-accent-orange/60 bg-accent-orange/15 text-orange-200 hover:bg-accent-orange/25'
                        }`}
                      >
                        {isExtracting ? 'Abort Extract' : '0-Drop Extract & Analyze'}
                      </button>
                    </>
                  )}

                  <span className="ml-1 font-mono text-[11px] tabular-nums text-zinc-400">
                    {formatMediaTime(currentTime)} / {safeDuration.toFixed(2)}s
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex items-center gap-0.5 rounded-md border border-hairline bg-obsidian p-0.5">
                    {PLAYBACK_RATES.map((rate) => (
                      <button
                        key={rate}
                        type="button"
                        onClick={() => changeRate(rate)}
                        className={`rounded px-2 py-0.5 font-mono text-[11px] transition ${
                          playbackRate === rate
                            ? 'bg-surface-raised text-zinc-100'
                            : 'text-zinc-500 hover:text-zinc-200'
                        }`}
                      >
                        {rate}&times;
                      </button>
                    ))}
                  </div>

                  {stageMode === 'video' && (
                    <label className="flex items-center gap-1.5 font-mono text-[11px] text-zinc-400">
                      FPS
                      <select
                        value={recordedFps}
                        disabled={isExtracting}
                        onChange={(e) => setRecordedFps(Number(e.target.value))}
                        className="rounded-md border border-hairline bg-obsidian px-2 py-1 font-mono text-[11px] text-zinc-100"
                      >
                        {RECORDED_FPS_OPTIONS.map((fps) => (
                          <option key={fps} value={fps}>
                            {fps}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Compact Buffer Status Strip */}
          {latestCapture && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-hairline bg-surface px-3.5 py-2 text-[11px]">
              <div className="flex flex-wrap items-center gap-2 font-mono text-zinc-300 tabular-nums">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                <span>{latestCapture.frameCount} FRAMES</span>
                <span className="text-zinc-600">|</span>
                <span>{latestCapture.durationSec.toFixed(2)}s</span>
                {latestCapture.telemetry && (
                  <>
                    <span className="text-zinc-600">|</span>
                    <span>{latestCapture.telemetry.effectiveFps} FPS EFF</span>
                    <span className="text-zinc-600">|</span>
                    <span>{latestCapture.telemetry.missedDetections} MISSED</span>
                  </>
                )}
                {captureCapped && (
                  <span className="text-amber-300">(CAP {MAX_RECORDED_FRAMES})</span>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={downloadCaptureJson}
                  className="inline-flex items-center gap-1 rounded-md border border-hairline bg-surface-raised px-2.5 py-1 font-mono text-[10px] text-zinc-200 transition hover:border-hairline-strong"
                >
                  <Download className="h-3 w-3 text-accent-orange" />
                  RAW JSON
                </button>
                <button
                  type="button"
                  onClick={clearCapture}
                  title="Clear capture"
                  className="rounded-md border border-hairline bg-surface-raised p-1 text-zinc-400 transition hover:border-rose-500/40 hover:text-rose-300"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Right-Side Live Telemetry Rail */}
        <TelemetryRail
          drillId={drill.id}
          cameraPlane={cameraPlane}
          kinematics={liveKinematics}
          landmarks={liveLandmarks}
          tracking={trackingBadge}
          protractorDeg={protractorAngle}
          runtime={{
            stageMode,
            modelStatus,
            modelQuality,
            delegate: delegateUsed,
            gpuFailover,
            inferenceMs,
            recordedCount,
            isRecording,
            isExtracting,
          }}
        />
      </div>
    </div>
  )
}