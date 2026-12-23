import type { LandmarkSample } from '../types/report'

export interface OneEuroOptions {
  /** Minimum cutoff frequency in Hz (lower = smoother when stationary). */
  minCutoff?: number
  /** Speed coefficient for normalized [0, 1] coordinates (higher = less lag during fast cuts). */
  beta?: number
  /** Derivative cutoff frequency in Hz. */
  dCutoff?: number
  /** Reset filter state if frame gap exceeds this threshold (seconds). */
  maxGapSec?: number
  /** Minimum landmark visibility required to update filter state (holds last valid point below). */
  minVisibility?: number
}

const DEFAULT_OPTIONS: Required<OneEuroOptions> = {
  minCutoff: 1.2,
  beta: 4.0,
  dCutoff: 1.0,
  maxGapSec: 0.5,
  minVisibility: 0.25,
}

function smoothingFactor(dtSec: number, cutoffHz: number): number {
  const r = 2 * Math.PI * cutoffHz * dtSec
  return r / (r + 1)
}

function clampVisibility(value: number): number {
  if (!Number.isFinite(value)) return 0
  if (value < 0) return 0
  if (value > 1) return 1
  return value
}

function sanitizeLandmark(lm: LandmarkSample): LandmarkSample {
  return {
    x: Number.isFinite(lm.x) ? lm.x : 0,
    y: Number.isFinite(lm.y) ? lm.y : 0,
    z: Number.isFinite(lm.z) ? lm.z : 0,
    visibility: clampVisibility(lm.visibility),
  }
}

/**
 * Pure TypeScript One Euro Filter (Casiez et al., 2012) tuned for normalized [0, 1] coordinates.
 */
export class OneEuroFilter1D {
  private readonly minCutoff: number
  private readonly beta: number
  private readonly dCutoff: number
  private readonly maxGapSec: number
  private lastTimestampSec: number | null = null
  private prevRaw: number | null = null
  private prevFiltered: number | null = null
  private prevDerivative = 0

  constructor(options: OneEuroOptions = {}) {
    const rawMinCutoff = options.minCutoff ?? DEFAULT_OPTIONS.minCutoff
    const rawBeta = options.beta ?? DEFAULT_OPTIONS.beta
    const rawDCutoff = options.dCutoff ?? DEFAULT_OPTIONS.dCutoff
    const rawMaxGap = options.maxGapSec ?? DEFAULT_OPTIONS.maxGapSec

    this.minCutoff = Number.isFinite(rawMinCutoff)
      ? Math.max(1e-4, rawMinCutoff)
      : DEFAULT_OPTIONS.minCutoff
    this.beta = Number.isFinite(rawBeta) ? Math.max(0, rawBeta) : DEFAULT_OPTIONS.beta
    this.dCutoff = Number.isFinite(rawDCutoff) ? Math.max(1e-4, rawDCutoff) : DEFAULT_OPTIONS.dCutoff
    this.maxGapSec = Number.isFinite(rawMaxGap) ? Math.max(0.05, rawMaxGap) : DEFAULT_OPTIONS.maxGapSec
  }

  filter(value: number, timestampSec: number): number {
    if (!Number.isFinite(value)) {
      return this.prevFiltered ?? 0
    }
    if (!Number.isFinite(timestampSec)) {
      return this.prevFiltered ?? value
    }

    if (this.lastTimestampSec === null || this.prevRaw === null || this.prevFiltered === null) {
      this.lastTimestampSec = timestampSec
      this.prevRaw = value
      this.prevFiltered = value
      this.prevDerivative = 0
      return value
    }

    const dtSec = timestampSec - this.lastTimestampSec
    if (dtSec === 0) {
      return this.prevFiltered
    }
    if (dtSec < 0 || dtSec > this.maxGapSec) {
      this.lastTimestampSec = timestampSec
      this.prevRaw = value
      this.prevFiltered = value
      this.prevDerivative = 0
      return value
    }

    const rawDx = (value - this.prevRaw) / dtSec
    const aD = smoothingFactor(dtSec, this.dCutoff)
    const filteredDx = aD * rawDx + (1 - aD) * this.prevDerivative
    const cutoff = this.minCutoff + this.beta * Math.abs(filteredDx)
    const a = smoothingFactor(dtSec, cutoff)
    const filtered = a * value + (1 - a) * this.prevFiltered

    this.lastTimestampSec = timestampSec
    this.prevRaw = value
    this.prevFiltered = filtered
    this.prevDerivative = filteredDx
    return filtered
  }

  hasState(): boolean {
    return this.prevFiltered !== null
  }

  getLastValue(): number | null {
    return this.prevFiltered
  }

  reset(): void {
    this.lastTimestampSec = null
    this.prevRaw = null
    this.prevFiltered = null
    this.prevDerivative = 0
  }
}

interface AxisFilters {
  x: OneEuroFilter1D
  y: OneEuroFilter1D
  z: OneEuroFilter1D
}

export class LandmarkSmoother {
  private readonly options: Required<OneEuroOptions>
  private filters: AxisFilters[] = []
  private lastTimestampSec: number | null = null
  private lastOutput: LandmarkSample[] | null = null
  private lastHeldCount = 0

  constructor(options: OneEuroOptions = {}) {
    const rawMinVis = options.minVisibility ?? DEFAULT_OPTIONS.minVisibility
    this.options = {
      minCutoff: options.minCutoff ?? DEFAULT_OPTIONS.minCutoff,
      beta: options.beta ?? DEFAULT_OPTIONS.beta,
      dCutoff: options.dCutoff ?? DEFAULT_OPTIONS.dCutoff,
      maxGapSec: options.maxGapSec ?? DEFAULT_OPTIONS.maxGapSec,
      minVisibility: Number.isFinite(rawMinVis) ? clampVisibility(rawMinVis) : DEFAULT_OPTIONS.minVisibility,
    }
  }

  getLastHeldCount(): number {
    return this.lastHeldCount
  }

  private rebuildFilters(count: number): void {
    this.filters = Array.from({ length: count }, () => ({
      x: new OneEuroFilter1D(this.options),
      y: new OneEuroFilter1D(this.options),
      z: new OneEuroFilter1D(this.options),
    }))
  }

  smooth(landmarks: readonly LandmarkSample[], timestampMs: number): LandmarkSample[] {
    if (landmarks.length === 0) {
      this.lastHeldCount = 0
      return []
    }
    if (!Number.isFinite(timestampMs)) {
      this.lastHeldCount = 0
      return landmarks.map(sanitizeLandmark)
    }

    const timestampSec = timestampMs / 1000

    if (this.filters.length !== landmarks.length) {
      this.reset()
      this.rebuildFilters(landmarks.length)
    } else if (this.lastTimestampSec !== null) {
      const dtSec = timestampSec - this.lastTimestampSec
      if (dtSec < 0 || dtSec > this.options.maxGapSec) {
        this.reset()
        this.rebuildFilters(landmarks.length)
      } else if (dtSec === 0 && this.lastOutput !== null) {
        return this.lastOutput.map((pt) => ({ ...pt }))
      }
    }

    let held = 0
    const smoothed: LandmarkSample[] = landmarks.map((lm, idx) => {
      const axis = this.filters[idx]
      const vis = clampVisibility(lm.visibility)

      // Visibility-gated hold: avoid feeding occluded hallucinated jumps into filter derivatives.
      if (vis < this.options.minVisibility) {
        if (axis.x.hasState() && axis.y.hasState() && axis.z.hasState()) {
          held += 1
          return {
            x: axis.x.getLastValue() ?? 0,
            y: axis.y.getLastValue() ?? 0,
            z: axis.z.getLastValue() ?? 0,
            visibility: vis,
          }
        }
        const safe = sanitizeLandmark(lm)
        return { ...safe, visibility: vis }
      }

      return {
        x: axis.x.filter(lm.x, timestampSec),
        y: axis.y.filter(lm.y, timestampSec),
        z: axis.z.filter(lm.z, timestampSec),
        visibility: vis,
      }
    })

    this.lastHeldCount = held
    this.lastTimestampSec = timestampSec
    this.lastOutput = smoothed
    return smoothed.map((pt) => ({ ...pt }))
  }

  reset(): void {
    for (const axis of this.filters) {
      axis.x.reset()
      axis.y.reset()
      axis.z.reset()
    }
    this.lastTimestampSec = null
    this.lastOutput = null
    this.lastHeldCount = 0
  }
}