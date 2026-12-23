import { FilesetResolver, PoseLandmarker } from '@mediapipe/tasks-vision'
import type { PoseLandmarkerResult } from '@mediapipe/tasks-vision'
import type { LandmarkSample, ModelQuality } from '../types/report'

type WasmFileset = Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>

export interface PoseTrackerInfo {
  quality: ModelQuality
  delegate: 'GPU' | 'CPU'
  wasmSource: 'local' | 'cdn'
  modelSource: 'local' | 'cdn'
}

const CDN_WASM_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0/wasm'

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

export class PitchFormPoseTracker {
  private landmarker: PoseLandmarker | null = null
  private currentQuality: ModelQuality = 'full'
  private delegateUsed: 'GPU' | 'CPU' = 'GPU'
  private wasmSourceUsed: 'local' | 'cdn' = 'local'
  private modelSourceUsed: 'local' | 'cdn' = 'local'
  private lastMonotonicTimestampMs = -1
  private initToken = 0
  private consecutiveFrameErrors = 0

  getInfo(): PoseTrackerInfo {
    return {
      quality: this.currentQuality,
      delegate: this.delegateUsed,
      wasmSource: this.wasmSourceUsed,
      modelSource: this.modelSourceUsed,
    }
  }

  /**
   * Initializes (or switches) the PoseLandmarker instance safely.
   * Returns false if superseded by a newer init() or close() call (e.g. React StrictMode).
   */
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

    const visionCache = new Map<string, WasmFileset>()
    let lastError: unknown = null

    for (const attempt of attempts) {
      for (const delegate of ['GPU', 'CPU'] as const) {
        if (token !== this.initToken) return false
        try {
          let vision = visionCache.get(attempt.wasmUrl)
          if (!vision) {
            vision = await FilesetResolver.forVisionTasks(attempt.wasmUrl)
            if (token !== this.initToken) return false
            visionCache.set(attempt.wasmUrl, vision)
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

  /**
   * Detects pose landmarks on the current video frame.
   * Uses strictly increasing integer-ms timestamps for MediaPipe VIDEO mode only;
   * pass the clip's true float timestamp separately to LandmarkSmoother.
   */
  detectFrame(video: HTMLVideoElement, timestampMs: number): LandmarkSample[] | null {
    if (!this.landmarker || video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
      return null
    }

    const finiteMs = Number.isFinite(timestampMs) && timestampMs >= 0 ? Math.floor(timestampMs) : 0
    const safeMs = Math.max(finiteMs, this.lastMonotonicTimestampMs + 1)
    this.lastMonotonicTimestampMs = safeMs

    let result: PoseLandmarkerResult
    try {
      result = this.landmarker.detectForVideo(video, safeMs)
      this.consecutiveFrameErrors = 0
    } catch (err) {
      this.consecutiveFrameErrors += 1
      if (this.consecutiveFrameErrors === 1) {
        console.warn('[PitchForm] Skipped frame detection due to decode/inference error:', err)
      }
      return null
    }

    const raw = result.landmarks[0]
    if (!raw || raw.length === 0) {
      return null
    }

    return raw.map((lm) => ({
      x: lm.x,
      y: lm.y,
      z: lm.z,
      visibility: clampVisibility(lm.visibility),
    }))
  }

  close(): void {
    this.initToken += 1
    if (this.landmarker) {
      this.landmarker.close()
      this.landmarker = null
    }
    this.lastMonotonicTimestampMs = -1
    this.consecutiveFrameErrors = 0
  }
}