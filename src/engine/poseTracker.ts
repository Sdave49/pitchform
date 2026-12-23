import { FilesetResolver, PoseLandmarker } from '@mediapipe/tasks-vision'
import type { PoseLandmarkerResult } from '@mediapipe/tasks-vision'
import type { LandmarkSample, ModelQuality } from '../types/report'

type WasmFileset = Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>

export interface PoseTrackerInfo {
  quality: ModelQuality
  delegate: 'GPU' | 'CPU'
  wasmSource: 'local' | 'cdn'
  modelSource: 'local' | 'cdn'
  gpuFailover: boolean
  totalErrors: number
}

export interface PoseDetectionOutput {
  landmarks: LandmarkSample[]
  worldLandmarks: LandmarkSample[] | null
  inferenceMs: number
  delegate: 'GPU' | 'CPU'
}

const CDN_WASM_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0/wasm'
const GPU_FAILOVER_THRESHOLD = 5

const CDN_MODEL_PATHS: Record<ModelQuality, string> = {
  full: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task',
  heavy: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_heavy/float16/1/pose_landmarker_heavy.task',
}

function normalizeBaseUrl(rawBase: string | undefined): string {
  if (!rawBase || rawBase === '') return '/'
  return rawBase.endsWith('/') ? rawBase : `${rawBase}/`
}

function clampVisibility(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0
  if (value < 0) return 0
  if (value > 1) return 1
  return value
}

function mapLandmarks(
  raw: ReadonlyArray<{ x: number; y: number; z: number; visibility?: number }>,
): LandmarkSample[] {
  return raw.map((lm) => ({
    x: lm.x,
    y: lm.y,
    z: lm.z,
    visibility: clampVisibility(lm.visibility),
  }))
}

export class PitchFormPoseTracker {
  private landmarker: PoseLandmarker | null = null
  private currentQuality: ModelQuality = 'full'
  private delegateUsed: 'GPU' | 'CPU' = 'GPU'
  private wasmSourceUsed: 'local' | 'cdn' = 'local'
  private modelSourceUsed: 'local' | 'cdn' = 'local'
  private lastMonotonicTimestampMs = -1
  private initToken = 0
  private consecutiveFrameErrors = 0
  private totalFrameErrors = 0
  private isRecovering = false
  private gpuFailoverTriggered = false
  private visionCache = new Map<string, WasmFileset>()

  getInfo(): PoseTrackerInfo {
    return {
      quality: this.currentQuality,
      delegate: this.delegateUsed,
      wasmSource: this.wasmSourceUsed,
      modelSource: this.modelSourceUsed,
      gpuFailover: this.gpuFailoverTriggered,
      totalErrors: this.totalFrameErrors,
    }
  }

  private async createWithDelegate(
    quality: ModelQuality,
    delegates: ReadonlyArray<'GPU' | 'CPU'>,
    token: number,
  ): Promise<boolean> {
    const base = normalizeBaseUrl(import.meta.env.BASE_URL)
    const localWasmUrl = `${base}wasm`
    const localModelUrl = `${base}models/pose_landmarker_${quality}.task`
    const cdnModelUrl = CDN_MODEL_PATHS[quality]

    const attempts: ReadonlyArray<{
      wasmSource: 'local' | 'cdn'
      wasmUrl: string
      modelSource: 'local' | 'cdn'
      modelUrl: string
    }> = [
      { wasmSource: 'local', wasmUrl: localWasmUrl, modelSource: 'local', modelUrl: localModelUrl },
      { wasmSource: 'cdn', wasmUrl: CDN_WASM_URL, modelSource: 'local', modelUrl: localModelUrl },
      { wasmSource: 'local', wasmUrl: localWasmUrl, modelSource: 'cdn', modelUrl: cdnModelUrl },
      { wasmSource: 'cdn', wasmUrl: CDN_WASM_URL, modelSource: 'cdn', modelUrl: cdnModelUrl },
    ]

    let lastError: unknown = null

    for (const attempt of attempts) {
      for (const delegate of delegates) {
        if (token !== this.initToken) return false
        try {
          let vision = this.visionCache.get(attempt.wasmUrl)
          if (!vision) {
            vision = await FilesetResolver.forVisionTasks(attempt.wasmUrl)
            if (token !== this.initToken) return false
            this.visionCache.set(attempt.wasmUrl, vision)
          }

          const instance = await PoseLandmarker.createFromOptions(vision, {
            baseOptions: {
              modelAssetPath: attempt.modelUrl,
              delegate,
            },
            runningMode: 'VIDEO',
            numPoses: 1,
            minPoseDetectionConfidence: 0.5,
            minPosePresenceConfidence: 0.5,
            minTrackingConfidence: 0.5,
          })

          if (token !== this.initToken) {
            instance.close()
            return false
          }

          this.landmarker = instance
          this.currentQuality = quality
          this.delegateUsed = delegate
          this.wasmSourceUsed = attempt.wasmSource
          this.modelSourceUsed = attempt.modelSource
          this.lastMonotonicTimestampMs = -1
          this.consecutiveFrameErrors = 0
          return true
        } catch (err) {
          if (token !== this.initToken) return false
          lastError = err
        }
      }
    }

    throw new Error(
      `Failed to initialize MediaPipe PoseLandmarker (${quality}): ${String(lastError)}`,
    )
  }

  async init(quality: ModelQuality = 'full'): Promise<boolean> {
    if (this.landmarker && this.currentQuality === quality) {
      return true
    }

    const token = ++this.initToken
    if (this.landmarker) {
      this.landmarker.close()
      this.landmarker = null
    }
    this.lastMonotonicTimestampMs = -1
    this.consecutiveFrameErrors = 0
    this.isRecovering = false
    this.gpuFailoverTriggered = false

    return this.createWithDelegate(quality, ['GPU', 'CPU'], token)
  }

  /**
   * Re-initializes tracker state cleanly before a deterministic offline clip extraction
   * so poses from a previous clip do not carry over across temporal buffers.
   */
  async resetForNewClip(): Promise<boolean> {
    const quality = this.currentQuality
    const delegates: ReadonlyArray<'GPU' | 'CPU'> = this.gpuFailoverTriggered
      ? ['CPU']
      : [this.delegateUsed, 'CPU']
    const token = ++this.initToken
    if (this.landmarker) {
      this.landmarker.close()
      this.landmarker = null
    }
    this.lastMonotonicTimestampMs = -1
    this.consecutiveFrameErrors = 0
    this.isRecovering = false
    return this.createWithDelegate(quality, delegates, token)
  }

  private async failoverToCpu(): Promise<void> {
    if (this.isRecovering || this.gpuFailoverTriggered) return
    this.isRecovering = true
    this.gpuFailoverTriggered = true
    const token = ++this.initToken
    const quality = this.currentQuality

    console.warn('[PitchForm] Repeated GPU inference errors detected; failing over to CPU delegate.')
    if (this.landmarker) {
      this.landmarker.close()
      this.landmarker = null
    }

    try {
      await this.createWithDelegate(quality, ['CPU'], token)
    } catch (err) {
      console.error('[PitchForm] CPU failover failed:', err)
    } finally {
      if (token === this.initToken) {
        this.isRecovering = false
      }
    }
  }

  /**
   * Full detection output returning 2D landmarks, 3D metric worldLandmarks, latency, and delegate.
   */
  detectPoseFrame(video: HTMLVideoElement, timestampMs: number): PoseDetectionOutput | null {
    if (
      this.isRecovering ||
      !this.landmarker ||
      video.readyState < 2 ||
      video.videoWidth === 0 ||
      video.videoHeight === 0
    ) {
      return null
    }

    const finiteMs = Number.isFinite(timestampMs) && timestampMs >= 0 ? Math.floor(timestampMs) : 0
    const safeMs = Math.max(finiteMs, this.lastMonotonicTimestampMs + 1)
    this.lastMonotonicTimestampMs = safeMs

    const t0 = performance.now()
    let result: PoseLandmarkerResult
    try {
      result = this.landmarker.detectForVideo(video, safeMs)
      this.consecutiveFrameErrors = 0
    } catch (err) {
      this.consecutiveFrameErrors += 1
      this.totalFrameErrors += 1
      if (this.consecutiveFrameErrors === 1) {
        console.warn('[PitchForm] Skipped frame due to decode/inference error:', err)
      }
      if (
        this.delegateUsed === 'GPU' &&
        !this.gpuFailoverTriggered &&
        this.consecutiveFrameErrors >= GPU_FAILOVER_THRESHOLD
      ) {
        void this.failoverToCpu()
      }
      return null
    }
    const inferenceMs = performance.now() - t0

    const raw = result.landmarks[0]
    if (!raw || raw.length === 0) {
      return null
    }

    const rawWorld = result.worldLandmarks?.[0]
    return {
      landmarks: mapLandmarks(raw),
      worldLandmarks: rawWorld && rawWorld.length > 0 ? mapLandmarks(rawWorld) : null,
      inferenceMs,
      delegate: this.delegateUsed,
    }
  }

  /**
   * Backward-compatible convenience wrapper returning only 2D landmarks.
   */
  detectFrame(video: HTMLVideoElement, timestampMs: number): LandmarkSample[] | null {
    return this.detectPoseFrame(video, timestampMs)?.landmarks ?? null
  }

  close(): void {
    this.initToken += 1
    if (this.landmarker) {
      this.landmarker.close()
      this.landmarker = null
    }
    this.lastMonotonicTimestampMs = -1
    this.consecutiveFrameErrors = 0
    this.isRecovering = false
  }
}