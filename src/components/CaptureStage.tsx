import { useCallback, useEffect, useRef, useState } from 'react'
import type { ChangeEvent, CSSProperties, DragEvent } from 'react'
import {
  Activity,
  Camera,
  CameraOff,
  Circle,
  Download,
  EyeOff,
  Frame,
  Pause,
  Play,
  RefreshCw,
  SkipBack,
  SkipForward,
  Square,
  Trash2,
  Upload,
} from 'lucide-react'
import {
  MAX_RECORDED_FRAMES,
  appendRecordedFrame,
  computeNextFrameTime,
  evaluateTrackingQuality,
  formatCaptureExportFilename,
  formatMediaTime,
  getPrivacyMaskGeometry,
  isSupportedVideoFile,
} from '../engine/captureUtils'
import type { RawCaptureSession, TrackingAssessment } from '../engine/captureUtils'
import {
  LEFT_LEG_CONNECTIONS,
  POSE_LANDMARK,
  RIGHT_LEG_CONNECTIONS,
  SKELETON_JOINT_INDICES,
  TORSO_BRIDGE_CONNECTIONS,
} from '../engine/landmarks'
import { PitchFormPoseTracker } from '../engine/poseTracker'
import { LandmarkSmoother } from '../engine/smoothing'
import type {
  CameraPlane,
  CaptureMode,
  DrillConfig,
  LandmarkSample,
  ModelQuality,
  RecordedFrame,
  TrackingQuality,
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

function captureSnapshotDataUrl(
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

interface CaptureStageProps {
  drill: DrillConfig
  cameraPlane: CameraPlane
  onModeChange?: (mode: CaptureMode) => void
  onCaptureReady?: (capture: RawCaptureSession | null) => void
}

const PLAYBACK_RATES = [0.25, 0.5, 1] as const
const RECORDED_FPS_OPTIONS = [30, 60, 120, 240] as const

const IDLE_ASSESSMENT: TrackingAssessment = {
  quality: 'warn',
  avgVisibility: 0,
  minVisibility: 0,
  message: 'Start camera or upload a clip',
}

function drawFramingGuide(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const stroke = Math.max(1.5, Math.round(Math.min(w, h) * 0.0025))
  const padX = w * 0.1
  const padTop = h * 0.06
  const padBottom = h * 0.06
  const corner = Math.min(w, h) * 0.07

  ctx.save()
  ctx.strokeStyle = 'rgba(244, 244, 245, 0.32)'
  ctx.lineWidth = stroke

  const corners: ReadonlyArray<readonly [number, number, number, number]> = [
    [padX, padTop, 1, 1],
    [w - padX, padTop, -1, 1],
    [padX, h - padBottom, 1, -1],
    [w - padX, h - padBottom, -1, -1],
  ]
  ctx.beginPath()
  for (const [cx, cy, dx, dy] of corners) {
    ctx.moveTo(cx + dx * corner, cy)
    ctx.lineTo(cx, cy)
    ctx.lineTo(cx, cy + dy * corner)
  }
  ctx.stroke()

  ctx.setLineDash([Math.max(5, h * 0.012), Math.max(5, h * 0.012)])
  ctx.strokeStyle = 'rgba(139, 92, 246, 0.32)'
  ctx.beginPath()
  ctx.moveTo(w / 2, padTop)
  ctx.lineTo(w / 2, h - padBottom)
  ctx.stroke()

  ctx.strokeStyle = 'rgba(255, 107, 44, 0.28)'
  ctx.beginPath()
  ctx.moveTo(padX, h * 0.9)
  ctx.lineTo(w - padX, h * 0.9)
  ctx.stroke()
  ctx.restore()
}

function drawOverlay(
  canvas: HTMLCanvasElement,
  landmarks: LandmarkSample[] | null,
  faceMask: boolean,
  showGuide: boolean,
): void {
  const ctx = canvas.getContext('2d')
  if (!ctx) return

  const w = canvas.width
  const h = canvas.height
  ctx.clearRect(0, 0, w, h)

  if (showGuide && w > 0 && h > 0) {
    drawFramingGuide(ctx, w, h)
  }
  if (!landmarks) return

  const drawSegments = (segments: ReadonlyArray<readonly [number, number]>, color: string) => {
    ctx.strokeStyle = color
    ctx.lineWidth = Math.max(3, Math.round(Math.min(w, h) * 0.006))
    ctx.lineCap = 'round'
    ctx.beginPath()
    for (const [a, b] of segments) {
      const p1 = landmarks[a]
      const p2 = landmarks[b]
      if (!p1 || !p2 || p1.visibility < 0.25 || p2.visibility < 0.25) continue
      ctx.moveTo(p1.x * w, p1.y * h)
      ctx.lineTo(p2.x * w, p2.y * h)
    }
    ctx.stroke()
  }

  drawSegments(TORSO_BRIDGE_CONNECTIONS, 'rgba(244, 244, 245, 0.72)')
  drawSegments(LEFT_LEG_CONNECTIONS, '#8B5CF6')
  drawSegments(RIGHT_LEG_CONNECTIONS, '#FF6B2C')

  const jointRadius = Math.max(4, Math.round(Math.min(w, h) * 0.0082))
  for (const idx of SKELETON_JOINT_INDICES) {
    const pt = landmarks[idx]
    if (!pt || pt.visibility < 0.25) continue

    ctx.fillStyle = '#0B0C10'
    ctx.beginPath()
    ctx.arc(pt.x * w, pt.y * h, jointRadius + 1.5, 0, Math.PI * 2)
    ctx.fill()

    ctx.fillStyle = idx % 2 === 0 ? '#FF6B2C' : '#8B5CF6'
    ctx.beginPath()
    ctx.arc(pt.x * w, pt.y * h, jointRadius - 0.5, 0, Math.PI * 2)
    ctx.fill()
  }

  if (faceMask) {
    const mask = getPrivacyMaskGeometry(landmarks, w, h)
    if (mask) {
      ctx.fillStyle = 'rgba(11, 12, 16, 0.94)'
      ctx.beginPath()
      ctx.arc(mask.cx, mask.cy, mask.radius, 0, Math.PI * 2)
      ctx.fill()
      ctx.strokeStyle = 'rgba(255, 107, 44, 0.45)'
      ctx.lineWidth = Math.max(2, Math.round(Math.min(w, h) * 0.003))
      ctx.stroke()
    }
  }
}

export function CaptureStage({
  drill,
  cameraPlane,
  onModeChange,
  onCaptureReady,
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

  const lastRawRef = useRef<LandmarkSample[] | null>(null)
  const lastSmoothedRef = useRef<LandmarkSample[] | null>(null)
  const lastUiTickRef = useRef<number>(0)
  const videoDimsRef = useRef<{ w: number; h: number }>({ w: 16, h: 9 })

  const recordedFramesRef = useRef<RecordedFrame[]>([])
  const recordingStartMsRef = useRef<number | null>(null)
  const isRecordingRef = useRef<boolean>(false)
  const isScanningRef = useRef<boolean>(false)
  const peakHipYRef = useRef<number>(-1)
  const lastSnapAtRef = useRef<number>(0)
  const bestSnapshotRef = useRef<string | undefined>(undefined)

  const [mode, setMode] = useState<CaptureMode>('live')
  const [modelQuality, setModelQuality] = useState<ModelQuality>('full')
  const [modelReloadNonce, setModelReloadNonce] = useState<number>(0)
  const [modelStatus, setModelStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [modelMeta, setModelMeta] = useState<string>('')
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  const [cameraActive, setCameraActive] = useState<boolean>(false)
  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('user')
  const [videoLoaded, setVideoLoaded] = useState<boolean>(false)
  const [videoName, setVideoName] = useState<string | null>(null)
  const [isPlaying, setIsPlaying] = useState<boolean>(false)
  const [isDragging, setIsDragging] = useState<boolean>(false)
  const [playbackRate, setPlaybackRate] = useState<number>(1)
  const [recordedFps, setRecordedFps] = useState<number>(60)
  const [currentTime, setCurrentTime] = useState<number>(0)
  const [duration, setDuration] = useState<number>(0)
  const [videoDims, setVideoDims] = useState<{ w: number; h: number }>({ w: 16, h: 9 })

  const [useSmoothing, setUseSmoothing] = useState<boolean>(true)
  const [faceMask, setFaceMask] = useState<boolean>(true)
  const [showGuide, setShowGuide] = useState<boolean>(true)
  const [trackingBadge, setTrackingBadge] = useState<TrackingAssessment>(IDLE_ASSESSMENT)

  const [isRecording, setIsRecording] = useState<boolean>(false)
  const [isScanning, setIsScanning] = useState<boolean>(false)
  const [recordedCount, setRecordedCount] = useState<number>(0)
  const [captureCapped, setCaptureCapped] = useState<boolean>(false)
  const [latestCapture, setLatestCapture] = useState<RawCaptureSession | null>(null)

  const modeRef = useRef(mode)
  const facingModeRef = useRef(facingMode)
  const videoLoadedRef = useRef(videoLoaded)
  const useSmoothingRef = useRef(useSmoothing)
  const faceMaskRef = useRef(faceMask)
  const showGuideRef = useRef(showGuide)
  const drillRef = useRef(drill)
  const cameraPlaneRef = useRef(cameraPlane)
  const recordedFpsRef = useRef(recordedFps)
  const modelQualityRef = useRef(modelQuality)
  const onCaptureReadyRef = useRef(onCaptureReady)
  const onModeChangeRef = useRef(onModeChange)

  useEffect(() => {
    modeRef.current = mode
    facingModeRef.current = facingMode
    videoLoadedRef.current = videoLoaded
    useSmoothingRef.current = useSmoothing
    faceMaskRef.current = faceMask
    showGuideRef.current = showGuide
    drillRef.current = drill
    cameraPlaneRef.current = cameraPlane
    recordedFpsRef.current = recordedFps
    modelQualityRef.current = modelQuality
    onCaptureReadyRef.current = onCaptureReady
    onModeChangeRef.current = onModeChange
  }, [
    mode,
    facingMode,
    videoLoaded,
    useSmoothing,
    faceMask,
    showGuide,
    drill,
    cameraPlane,
    recordedFps,
    modelQuality,
    onCaptureReady,
    onModeChange,
  ])

  const cancelLoop = useCallback(() => {
    const video = videoRef.current
    const handle = loopHandleRef.current
    if (!handle) return
    if (handle.type === 'rvfc' && video) {
      const api = getRvfcApi(video)
      api?.cancel(handle.id)
    } else if (handle.type === 'raf') {
      cancelAnimationFrame(handle.id)
    }
    loopHandleRef.current = null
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

  const finishRecording = useCallback((cappedOverride = false) => {
    const wasActive = isRecordingRef.current || isScanningRef.current
    isRecordingRef.current = false
    isScanningRef.current = false
    recordingStartMsRef.current = null
    setIsRecording(false)
    setIsScanning(false)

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
      mode: modeRef.current,
      cameraPlane: cameraPlaneRef.current,
      recordedFps: recordedFpsRef.current,
      modelQuality: modelQualityRef.current,
      aspectRatio,
      frameCount: frames.length,
      durationSec,
      capped: cappedOverride || frames.length >= MAX_RECORDED_FRAMES,
      snapshotDataUrl: bestSnapshotRef.current,
      frames: frames.map((frame) => ({
        timestampMs: frame.timestampMs,
        landmarks: frame.landmarks.map((lm) => ({ ...lm })),
      })),
    }

    setLatestCapture(session)
    onCaptureReadyRef.current?.(session)
  }, [])

  const clearCapture = useCallback(() => {
    isRecordingRef.current = false
    isScanningRef.current = false
    recordingStartMsRef.current = null
    recordedFramesRef.current = []
    peakHipYRef.current = -1
    lastSnapAtRef.current = 0
    bestSnapshotRef.current = undefined
    setIsRecording(false)
    setIsScanning(false)
    setRecordedCount(0)
    setCaptureCapped(false)
    setLatestCapture(null)
    onCaptureReadyRef.current?.(null)
  }, [])

  const renderCached = useCallback(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const pts = useSmoothingRef.current ? lastSmoothedRef.current : lastRawRef.current
    drawOverlay(canvas, pts, faceMaskRef.current, showGuideRef.current)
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

      const raw = tracker.detectFrame(video, timestampMs)
      if (!raw) {
        lastRawRef.current = null
        lastSmoothedRef.current = null
        drawOverlay(canvas, null, faceMaskRef.current, showGuideRef.current)
        const now = performance.now()
        if (now - lastUiTickRef.current > 180) {
          lastUiTickRef.current = now
          setTrackingBadge({
            quality: 'poor',
            avgVisibility: 0,
            minVisibility: 0,
            message: 'No player detected in frame',
          })
          if (!isLiveFeed) {
            setCurrentTime(video.currentTime)
          }
        }
        return
      }

      const smoothed = smootherRef.current.smooth(raw, timestampMs)
      lastRawRef.current = raw
      lastSmoothedRef.current = smoothed
      const displayPts = useSmoothingRef.current ? smoothed : raw
      drawOverlay(canvas, displayPts, faceMaskRef.current, showGuideRef.current)

      let frameAdded = false
      let hitCap = false
      const now = performance.now()
      if (isRecordingRef.current || isScanningRef.current) {
        if (recordingStartMsRef.current === null) {
          recordingStartMsRef.current = timestampMs
        }
        const relMs = timestampMs - recordingStartMsRef.current
        const result = appendRecordedFrame(recordedFramesRef.current, relMs, raw)
        frameAdded = result.added
        hitCap = result.capped

        if (frameAdded) {
          const lHip = displayPts[POSE_LANDMARK.LEFT_HIP]
          const rHip = displayPts[POSE_LANDMARK.RIGHT_HIP]
          const hipY =
            lHip && rHip ? (lHip.y + rHip.y) / 2 : (lHip?.y ?? rHip?.y ?? -1)
          const isNewLow = hipY > peakHipYRef.current + 0.015
          const shouldSeedSnap = !bestSnapshotRef.current && recordedFramesRef.current.length >= 6
          if ((shouldSeedSnap || isNewLow) && now - lastSnapAtRef.current > 250) {
            if (isNewLow) peakHipYRef.current = hipY
            lastSnapAtRef.current = now
            const mirror = modeRef.current === 'live' && facingModeRef.current === 'user'
            const snap = captureSnapshotDataUrl(video, canvas, mirror)
            if (snap) bestSnapshotRef.current = snap
          }
        }

        if (hitCap) {
          setCaptureCapped(true)
          if (isRecordingRef.current) {
            finishRecording(true)
          } else if (isScanningRef.current) {
            video.pause()
            cancelLoop()
            setIsPlaying(false)
            finishRecording(true)
          }
        }
      }

      if (now - lastUiTickRef.current > (isLiveFeed ? 150 : 60) || hitCap) {
        lastUiTickRef.current = now
        setTrackingBadge(evaluateTrackingQuality(displayPts))
        if (!isLiveFeed) {
          setCurrentTime(video.currentTime)
        }
        if (frameAdded || hitCap) {
          setRecordedCount(recordedFramesRef.current.length)
        }
      }
    },
    [cancelLoop, finishRecording],
  )

  const startLoop = useCallback(
    (isLiveFeed: boolean) => {
      cancelLoop()
      const video = videoRef.current
      if (!video) return

      const rvfc = getRvfcApi(video)
      if (rvfc) {
        const tick: RvfcCallback = (now, metadata) => {
          const tsMs =
            isLiveFeed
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
        setModelMeta(
          `${info.quality.toUpperCase()} · ${info.delegate} · WASM:${info.wasmSource} · MODEL:${info.modelSource}`,
        )

        const video = videoRef.current
        if (modeRef.current === 'video' && videoLoadedRef.current && video && video.readyState >= 2) {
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

  useEffect(() => {
    renderCached()
  }, [useSmoothing, faceMask, showGuide, renderCached])

  useEffect(() => {
    return () => {
      cameraReqIdRef.current += 1
      cancelLoop()
      stopStream()
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current)
        objectUrlRef.current = null
      }
      trackerRef.current?.close()
      trackerRef.current = null
    }
  }, [cancelLoop, stopStream])

  const startCamera = useCallback(
    async (requestedFacing: 'user' | 'environment' = facingMode) => {
      const reqId = ++cameraReqIdRef.current
      setErrorMsg(null)
      finishRecording()
      clearCapture()
      cancelLoop()
      stopStream()
      smootherRef.current.reset()

      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
        setErrorMsg(
          'Camera API is unavailable here. Use localhost/HTTPS or upload a recorded video clip.',
        )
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
          for (const track of stream.getTracks()) {
            track.stop()
          }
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
        setPlaybackRate(1)
        setMode('live')
        onModeChangeRef.current?.('live')
        setVideoLoaded(false)
        setVideoName(null)
        setDuration(0)
        setCurrentTime(0)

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
        setErrorMsg(
          err instanceof Error
            ? `Camera error: ${err.message}`
            : 'Unable to access camera. Check browser permissions.',
        )
      }
    },
    [cancelLoop, clearCapture, facingMode, finishRecording, startLoop, stopStream],
  )

  const stopCamera = useCallback(() => {
    cameraReqIdRef.current += 1
    finishRecording()
    cancelLoop()
    stopStream()
    const video = videoRef.current
    if (video) {
      video.srcObject = null
    }
    setIsPlaying(false)
    lastRawRef.current = null
    lastSmoothedRef.current = null
    if (canvasRef.current) {
      drawOverlay(canvasRef.current, null, faceMaskRef.current, showGuideRef.current)
    }
    setTrackingBadge({
      quality: 'warn',
      avgVisibility: 0,
      minVisibility: 0,
      message: 'Camera paused',
    })
  }, [cancelLoop, finishRecording, stopStream])

  const loadVideoFile = useCallback(
    (file: File) => {
      if (!isSupportedVideoFile(file.name, file.type)) {
        setErrorMsg('Please choose a video file (.mp4, .mov, .webm, .mkv, or .m4v).')
        return
      }

      cameraReqIdRef.current += 1
      setErrorMsg(null)
      finishRecording()
      clearCapture()
      cancelLoop()
      stopStream()
      smootherRef.current.reset()
      lastRawRef.current = null
      lastSmoothedRef.current = null

      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current)
      }
      const url = URL.createObjectURL(file)
      objectUrlRef.current = url

      const video = videoRef.current
      if (!video) return

      video.srcObject = null
      video.defaultPlaybackRate = playbackRate
      video.src = url
      video.load()

      setMode('video')
      onModeChangeRef.current?.('video')
      setVideoName(file.name)
      setVideoLoaded(true)
      setIsPlaying(false)
      setCurrentTime(0)
      setDuration(0)
      setTrackingBadge({
        quality: 'warn',
        avgVisibility: 0,
        minVisibility: 0,
        message: 'Clip loaded — press Play, Scan Clip, or step frames',
      })
      setModelQuality('heavy')
    },
    [cancelLoop, clearCapture, finishRecording, playbackRate, stopStream],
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
    const video = videoRef.current
    if (!video || !videoLoaded || mode !== 'video') return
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
      if (isScanningRef.current) {
        finishRecording()
      }
      processFrame(video.currentTime * 1000, false)
    }
  }, [cancelLoop, duration, finishRecording, mode, playbackRate, processFrame, startLoop, videoLoaded])

  const changeRate = (rate: number) => {
    setPlaybackRate(rate)
    const video = videoRef.current
    if (video && mode === 'video') {
      video.defaultPlaybackRate = rate
      video.playbackRate = rate
    }
  }

  const stepFrame = useCallback(
    (direction: -1 | 1) => {
      const video = videoRef.current
      if (!video || !videoLoaded || mode !== 'video') return
      if (isScanningRef.current) {
        finishRecording()
      }
      video.pause()
      cancelLoop()
      setIsPlaying(false)
      const next = computeNextFrameTime(video.currentTime, video.duration, recordedFps, direction)
      video.currentTime = next
      setCurrentTime(next)
    },
    [cancelLoop, finishRecording, mode, recordedFps, videoLoaded],
  )

  const handleScrub = (event: ChangeEvent<HTMLInputElement>) => {
    const video = videoRef.current
    if (!video || !videoLoaded || mode !== 'video') return
    if (isScanningRef.current) {
      finishRecording()
    }
    video.pause()
    cancelLoop()
    setIsPlaying(false)
    const target = Number(event.target.value)
    video.currentTime = target
    setCurrentTime(target)
  }

  const toggleLiveRecording = () => {
    if (!cameraActive) return
    if (isRecordingRef.current) {
      finishRecording()
    } else {
      clearCapture()
      recordingStartMsRef.current = null
      isRecordingRef.current = true
      setIsRecording(true)
    }
  }

  const startClipScan = async () => {
    const video = videoRef.current
    if (!video || !videoLoaded || mode !== 'video' || modelStatus !== 'ready') return
    if (isScanningRef.current) {
      video.pause()
      cancelLoop()
      setIsPlaying(false)
      finishRecording()
      return
    }

    clearCapture()
    cancelLoop()
    smootherRef.current.reset()
    recordingStartMsRef.current = null
    isScanningRef.current = true
    setIsScanning(true)

    video.currentTime = 0
    video.defaultPlaybackRate = playbackRate
    video.playbackRate = playbackRate

    try {
      await video.play()
      setIsPlaying(true)
      startLoop(false)
    } catch (err) {
      isScanningRef.current = false
      setIsScanning(false)
      setErrorMsg(err instanceof Error ? `Scan failed to start: ${err.message}` : 'Playback error.')
    }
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

  useEffect(() => {
    if (mode !== 'video' || !videoLoaded) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return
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
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [mode, videoLoaded, stepFrame, togglePlayPause])

  const hasMedia = cameraActive || videoLoaded
  const safeDuration = Number.isFinite(duration) && duration > 0 ? duration : 0
  const aspect = videoDims.w > 0 && videoDims.h > 0 ? videoDims.w / videoDims.h : 16 / 9
  const viewportStyle: CSSProperties = hasMedia
    ? {
        aspectRatio: `${videoDims.w} / ${videoDims.h}`,
        maxWidth: `min(100%, calc(68vh * ${aspect}))`,
      }
    : {
        aspectRatio: '16 / 9',
      }

  const badgeColors: Record<TrackingQuality, string> = {
    good: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
    warn: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
    poor: 'border-rose-500/40 bg-rose-500/10 text-rose-300',
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-zinc-800/80 bg-surface p-3">
        <div className="flex flex-wrap items-center gap-2">
          {!cameraActive ? (
            <button
              type="button"
              onClick={() => void startCamera(facingMode)}
              disabled={modelStatus === 'loading'}
              className="inline-flex items-center gap-2 rounded-xl bg-accent-orange px-4 py-2 text-sm font-semibold text-zinc-950 transition hover:bg-[#ff7f47] disabled:opacity-50"
            >
              <Camera className="h-4 w-4" />
              Live Camera
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={stopCamera}
                className="inline-flex items-center gap-2 rounded-xl border border-zinc-700 bg-zinc-900 px-3.5 py-2 text-sm font-medium text-zinc-100 transition hover:border-zinc-500"
              >
                <CameraOff className="h-4 w-4" />
                Stop
              </button>
              <button
                type="button"
                onClick={toggleLiveRecording}
                className={`inline-flex items-center gap-2 rounded-xl border px-3.5 py-2 text-sm font-semibold transition ${
                  isRecording
                    ? 'border-rose-500/60 bg-rose-500/20 text-rose-200 hover:bg-rose-500/30'
                    : 'border-accent-orange/50 bg-accent-orange/15 text-orange-200 hover:bg-accent-orange/25'
                }`}
              >
                {isRecording ? (
                  <Square className="h-3.5 w-3.5 fill-current" />
                ) : (
                  <Circle className="h-3.5 w-3.5 fill-current" />
                )}
                {isRecording ? `Stop & Analyze (${recordedCount})` : 'Record & Analyze'}
              </button>
              <button
                type="button"
                onClick={() => {
                  const next = facingMode === 'user' ? 'environment' : 'user'
                  setFacingMode(next)
                  void startCamera(next)
                }}
                className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-200 transition hover:border-zinc-500"
              >
                <RefreshCw className="h-4 w-4" />
                Flip
              </button>
            </>
          )}

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={modelStatus === 'loading'}
            className="inline-flex items-center gap-2 rounded-xl border border-accent-purple/50 bg-accent-purple/15 px-4 py-2 text-sm font-semibold text-purple-200 transition hover:bg-accent-purple/25 disabled:opacity-50"
          >
            <Upload className="h-4 w-4" />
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

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setModelQuality((q) => (q === 'full' ? 'heavy' : 'full'))}
            className="rounded-lg border border-zinc-700 bg-surface-raised px-2.5 py-1.5 text-xs font-medium text-zinc-200 transition hover:border-zinc-500"
          >
            Model: <span className="text-accent-orange">{modelQuality.toUpperCase()}</span>
          </button>
          <button
            type="button"
            onClick={() => setUseSmoothing((s) => !s)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
              useSmoothing
                ? 'border-accent-purple/50 bg-accent-purple/15 text-purple-200'
                : 'border-zinc-700 bg-surface-raised text-zinc-400'
            }`}
          >
            <Activity className="h-3.5 w-3.5" />
            {useSmoothing ? '1€ Filtered' : 'Raw Joints'}
          </button>
          <button
            type="button"
            onClick={() => setShowGuide((g) => !g)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
              showGuide
                ? 'border-zinc-600 bg-surface-raised text-zinc-100'
                : 'border-zinc-800 bg-surface-raised text-zinc-500'
            }`}
          >
            <Frame className="h-3.5 w-3.5" />
            Guide
          </button>
          <button
            type="button"
            onClick={() => setFaceMask((f) => !f)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
              faceMask
                ? 'border-accent-orange/50 bg-accent-orange/15 text-orange-200'
                : 'border-zinc-700 bg-surface-raised text-zinc-400'
            }`}
          >
            <EyeOff className="h-3.5 w-3.5" />
            Privacy Mask
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 font-medium ${badgeColors[trackingBadge.quality]}`}
          >
            <span className="h-1.5 w-1.5 rounded-full bg-current" />
            {trackingBadge.message}
            {trackingBadge.avgVisibility > 0 && (
              <span className="opacity-75">
                ({Math.round(trackingBadge.avgVisibility * 100)}%)
              </span>
            )}
          </span>
          <span className="rounded-full border border-zinc-800 bg-surface px-3 py-1 text-zinc-400">
            {modelStatus === 'loading'
              ? `Loading ${modelQuality.toUpperCase()} model...`
              : modelStatus === 'error'
                ? 'Model load failed'
                : modelMeta}
          </span>
        </div>

        <span className="text-zinc-500">
          {drill.framingHint} ({cameraPlane} view · {drill.recommendedFps})
        </span>
      </div>

      {errorMsg && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-2.5 text-sm text-rose-200">
          <span>{errorMsg}</span>
          {modelStatus === 'error' && (
            <button
              type="button"
              onClick={() => setModelReloadNonce((n) => n + 1)}
              className="rounded-lg border border-rose-400/50 bg-rose-500/20 px-3 py-1 text-xs font-semibold text-rose-100 hover:bg-rose-500/30"
            >
              Retry Model
            </button>
          )}
        </div>
      )}

      <div
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={`relative overflow-hidden rounded-2xl border bg-black transition ${
          isDragging ? 'border-accent-purple ring-2 ring-accent-purple/40' : 'border-zinc-800'
        }`}
      >
        <div className="relative mx-auto w-full" style={viewportStyle}>
          <video
            ref={videoRef}
            playsInline
            muted
            onLoadedMetadata={(e) => {
              const v = e.currentTarget
              if (Number.isFinite(v.duration) && v.duration > 0) {
                setDuration(v.duration)
              }
              if (v.videoWidth > 0 && v.videoHeight > 0) {
                videoDimsRef.current = { w: v.videoWidth, h: v.videoHeight }
                setVideoDims({ w: v.videoWidth, h: v.videoHeight })
              }
              if (modeRef.current === 'video') {
                v.playbackRate = playbackRate
              }
            }}
            onLoadedData={(e) => {
              if (modeRef.current === 'video') {
                processFrame(e.currentTarget.currentTime * 1000, false)
              }
            }}
            onSeeked={(e) => {
              if (modeRef.current === 'video') {
                processFrame(e.currentTarget.currentTime * 1000, false)
              }
            }}
            onEnded={() => {
              cancelLoop()
              setIsPlaying(false)
              if (isScanningRef.current) {
                finishRecording()
              }
            }}
            className={`absolute inset-0 h-full w-full object-contain ${
              mode === 'live' && facingMode === 'user' ? '-scale-x-100' : ''
            }`}
          />
          <canvas
            ref={canvasRef}
            className={`pointer-events-none absolute inset-0 h-full w-full object-contain ${
              mode === 'live' && facingMode === 'user' ? '-scale-x-100' : ''
            }`}
          />

          {hasMedia && (
            <div className="pointer-events-none absolute bottom-3 left-3 flex flex-wrap items-center gap-3 rounded-lg bg-obsidian/80 px-2.5 py-1 text-[11px] font-medium backdrop-blur">
              <span className="inline-flex items-center gap-1.5 text-purple-300">
                <span className="h-2 w-2 rounded-full bg-accent-purple" /> Left Leg
              </span>
              <span className="inline-flex items-center gap-1.5 text-orange-300">
                <span className="h-2 w-2 rounded-full bg-accent-orange" /> Right Leg
              </span>
            </div>
          )}

          {(isRecording || isScanning) && (
            <div className="pointer-events-none absolute right-3 top-3 inline-flex items-center gap-2 rounded-full border border-rose-500/50 bg-obsidian/85 px-3 py-1 text-[11px] font-semibold text-rose-300 backdrop-blur">
              <span className="h-2 w-2 animate-pulse rounded-full bg-rose-500" />
              {isScanning ? 'SCANNING' : 'REC'} · {recordedCount} frames
            </div>
          )}

          {!hasMedia && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-surface/95 px-6 text-center">
              <div className="rounded-2xl border border-zinc-800 bg-surface-raised p-3 text-accent-orange">
                <Activity className="h-6 w-6" />
              </div>
              <div>
                <p className="text-base font-semibold text-zinc-100">{drill.label}</p>
                <p className="mt-1 max-w-md text-sm text-zinc-400">
                  Start your live camera and hit Record & Analyze, drop a 60–240 fps clip here, or
                  load one of the instant Demo Sessions above.
                </p>
              </div>
            </div>
          )}
        </div>
      </div>

      {mode === 'video' && videoLoaded && (
        <div className="space-y-3 rounded-2xl border border-zinc-800/80 bg-surface p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-400">
            <span className="truncate font-medium text-zinc-200">{videoName}</span>
            <span>
              Tip: upload original iPhone Slo-Mo clips · Space (play), ←/→ (step frame)
            </span>
          </div>

          <input
            type="range"
            min={0}
            max={safeDuration || 1}
            step={1 / recordedFps}
            value={Math.min(currentTime, safeDuration || 1)}
            disabled={safeDuration <= 0}
            onChange={handleScrub}
            className="w-full accent-accent-orange disabled:opacity-40"
          />

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => stepFrame(-1)}
                title="Previous frame (Left Arrow)"
                className="rounded-lg border border-zinc-700 bg-surface-raised p-2 text-zinc-200 transition hover:border-zinc-500"
              >
                <SkipBack className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => void togglePlayPause()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-accent-orange px-3.5 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-[#ff7f47]"
              >
                {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                {isPlaying ? 'Pause' : 'Play'}
              </button>
              <button
                type="button"
                onClick={() => stepFrame(1)}
                title="Next frame (Right Arrow)"
                className="rounded-lg border border-zinc-700 bg-surface-raised p-2 text-zinc-200 transition hover:border-zinc-500"
              >
                <SkipForward className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => void startClipScan()}
                disabled={modelStatus !== 'ready'}
                className={`ml-1 inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition disabled:opacity-50 ${
                  isScanning
                    ? 'border-rose-500/60 bg-rose-500/20 text-rose-200'
                    : 'border-accent-purple/50 bg-accent-purple/15 text-purple-200 hover:bg-accent-purple/25'
                }`}
              >
                <Circle className={`h-3 w-3 ${isScanning ? 'fill-current animate-pulse' : ''}`} />
                {isScanning ? 'Stop Scan' : `Scan & Analyze (${playbackRate}×)`}
              </button>
              <span className="ml-2 font-mono text-xs text-zinc-400">
                {formatMediaTime(currentTime)} / {safeDuration.toFixed(2)}s
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-1 rounded-lg border border-zinc-800 bg-obsidian p-1">
                {PLAYBACK_RATES.map((rate) => (
                  <button
                    key={rate}
                    type="button"
                    onClick={() => changeRate(rate)}
                    className={`rounded-md px-2 py-1 text-xs font-medium transition ${
                      playbackRate === rate
                        ? 'bg-accent-purple text-white'
                        : 'text-zinc-400 hover:text-zinc-100'
                    }`}
                  >
                    {rate}×
                  </button>
                ))}
              </div>

              <label className="flex items-center gap-1.5 text-xs text-zinc-400">
                Clip FPS
                <select
                  value={recordedFps}
                  onChange={(e) => setRecordedFps(Number(e.target.value))}
                  className="rounded-lg border border-zinc-700 bg-surface-raised px-2 py-1 text-xs text-zinc-100"
                >
                  {RECORDED_FPS_OPTIONS.map((fps) => (
                    <option key={fps} value={fps}>
                      {fps} fps
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>

          {recordedFps >= 120 && playbackRate === 1 && (
            <p className="text-[11px] text-amber-300/90">
              High-FPS note: on a typical 60 Hz display, playing a {recordedFps} fps clip at 1× can
              skip frames. Switch to 0.25× before running Scan & Analyze for denser landing samples.
            </p>
          )}
        </div>
      )}

      {latestCapture && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-accent-purple/30 bg-surface px-4 py-3 text-xs">
          <div className="flex flex-wrap items-center gap-2 text-zinc-300">
            <span className="font-semibold text-white">Capture analyzed</span>
            <span className="text-zinc-500">·</span>
            <span>{latestCapture.frameCount} raw unmirrored frames</span>
            <span className="text-zinc-500">·</span>
            <span>{latestCapture.durationSec.toFixed(2)}s</span>
            {captureCapped && (
              <span className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-amber-300">
                Buffer cap ({MAX_RECORDED_FRAMES}) reached
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={downloadCaptureJson}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-surface-raised px-3 py-1.5 font-medium text-zinc-100 transition hover:border-accent-orange/60"
            >
              <Download className="h-3.5 w-3.5 text-accent-orange" />
              Raw Landmarks JSON
            </button>
            <button
              type="button"
              onClick={clearCapture}
              title="Clear capture"
              className="rounded-lg border border-zinc-800 bg-surface-raised p-1.5 text-zinc-400 transition hover:border-rose-500/40 hover:text-rose-300"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}
    </div>
  )
}