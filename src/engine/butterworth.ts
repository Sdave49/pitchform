import type { FilterAblationMetric, LandmarkSample, RecordedFrame } from '../types/report'

// Winter (2009) dual-pass cutoff correction for a 2nd-order Butterworth applied forward & backward.
// Gives -3.01 dB attenuation at the requested cutoff frequency with effective 4th-order roll-off.
const WINTER_DUAL_PASS_C = Math.pow(Math.SQRT2 - 1, 0.25)

interface BiquadCoeffs {
  b0: number
  b1: number
  b2: number
  a1: number
  a2: number
}

function designButterworth2nd(sampleRateHz: number, cutoffHz: number): BiquadCoeffs | null {
  if (
    !Number.isFinite(sampleRateHz) ||
    !Number.isFinite(cutoffHz) ||
    sampleRateHz <= 0 ||
    cutoffHz <= 0
  ) {
    return null
  }

  const correctedFc = Math.min(sampleRateHz * 0.42, cutoffHz / WINTER_DUAL_PASS_C)
  if (correctedFc <= 0 || correctedFc >= sampleRateHz * 0.49) return null

  const omega = Math.tan((Math.PI * correctedFc) / sampleRateHz)
  const k1 = Math.SQRT2 * omega
  const k2 = omega * omega
  const a0 = 1 + k1 + k2

  return {
    b0: k2 / a0,
    b1: (2 * k2) / a0,
    b2: k2 / a0,
    a1: (2 * (k2 - 1)) / a0,
    a2: (1 - k1 + k2) / a0,
  }
}

function runBiquadForward(input: readonly number[], c: BiquadCoeffs): number[] {
  const n = input.length
  if (n === 0) return []
  const out = new Array<number>(n)
  let x1 = input[0]
  let x2 = input[0]
  let y1 = input[0]
  let y2 = input[0]

  for (let i = 0; i < n; i += 1) {
    const x0 = input[i]
    const y0 = c.b0 * x0 + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2
    out[i] = y0
    x2 = x1
    x1 = x0
    y2 = y1
    y1 = y0
  }
  return out
}

function interpolateGaps(values: readonly number[]): number[] | null {
  const n = values.length
  const clean = [...values]
  let lastValid = -1

  for (let i = 0; i < n; i += 1) {
    if (Number.isFinite(clean[i])) {
      if (lastValid === -1 && i > 0) {
        for (let k = 0; k < i; k += 1) clean[k] = clean[i]
      } else if (lastValid >= 0 && i - lastValid > 1) {
        const span = i - lastValid
        const startVal = clean[lastValid]
        const endVal = clean[i]
        for (let k = 1; k < span; k += 1) {
          clean[lastValid + k] = startVal + ((endVal - startVal) * k) / span
        }
      }
      lastValid = i
    }
  }

  if (lastValid === -1) return null
  for (let k = lastValid + 1; k < n; k += 1) {
    clean[k] = clean[lastValid]
  }
  return clean
}

/**
 * Zero-phase 4th-order Butterworth low-pass filter (forward + reverse pass) with odd-symmetry
 * reflection padding to curb boundary transients and keep peak timing aligned.
 */
export function zeroPhaseButterworth1D(
  values: readonly number[],
  sampleRateHz: number,
  cutoffHz = 10,
): number[] {
  const n = values.length
  if (n < 6) return [...values]

  const coeffs = designButterworth2nd(sampleRateHz, cutoffHz)
  if (!coeffs) return [...values]

  const clean = interpolateGaps(values)
  if (!clean) return values.map((v) => (Number.isFinite(v) ? v : 0))

  const padLen = Math.min(15, n - 1)
  const padded = new Array<number>(n + padLen * 2)

  for (let i = 0; i < padLen; i += 1) {
    padded[i] = 2 * clean[0] - clean[padLen - i]
  }
  for (let i = 0; i < n; i += 1) {
    padded[padLen + i] = clean[i]
  }
  for (let i = 0; i < padLen; i += 1) {
    padded[padLen + n + i] = 2 * clean[n - 1] - clean[n - 2 - i]
  }

  const forward = runBiquadForward(padded, coeffs)
  forward.reverse()
  const backward = runBiquadForward(forward, coeffs)
  backward.reverse()

  return backward.slice(padLen, padLen + n)
}

export function estimateSampleRateHz(frames: readonly RecordedFrame[], fallbackFps = 60): number {
  const safeFallback = Number.isFinite(fallbackFps) && fallbackFps > 0 ? fallbackFps : 60
  if (frames.length < 2) return safeFallback

  const dts: number[] = []
  for (let i = 1; i < frames.length; i += 1) {
    const dt = frames[i].timestampMs - frames[i - 1].timestampMs
    if (Number.isFinite(dt) && dt > 0.5 && dt < 250) {
      dts.push(dt)
    }
  }
  if (dts.length === 0) return safeFallback

  dts.sort((a, b) => a - b)
  const medianDtMs = dts[Math.floor(dts.length / 2)]
  const hz = 1000 / medianDtMs
  return Math.max(10, Math.min(480, hz))
}

/**
 * Applies visibility-gated zero-phase Butterworth smoothing across a sequence of landmark frames.
 * Occluded samples (visibility < minVisibility) are interpolated before filtering so dropout
 * artifacts do not smear backward or forward into clean neighboring frames.
 */
export function filterLandmarkSequenceZeroPhase(
  frames: readonly RecordedFrame[],
  cutoffHz = 10,
  fallbackFps = 60,
  minVisibility = 0.25,
): LandmarkSample[][] {
  const n = frames.length
  if (n === 0) return []
  const count = frames[0].landmarks.length
  if (count === 0) return frames.map(() => [])

  const sampleRateHz = estimateSampleRateHz(frames, fallbackFps)
  const out: LandmarkSample[][] = Array.from({ length: n }, (_, fi) =>
    frames[fi].landmarks.map((lm) => ({ ...lm })),
  )
  if (n < 6) return out

  for (let idx = 0; idx < count; idx += 1) {
    const xs = new Array<number>(n)
    const ys = new Array<number>(n)
    const zs = new Array<number>(n)
    let validCount = 0

    for (let fi = 0; fi < n; fi += 1) {
      const lm = frames[fi].landmarks[idx]
      const usable =
        lm !== undefined &&
        Number.isFinite(lm.x) &&
        Number.isFinite(lm.y) &&
        Number.isFinite(lm.z) &&
        Number.isFinite(lm.visibility) &&
        lm.visibility >= minVisibility

      if (usable) {
        xs[fi] = lm.x
        ys[fi] = lm.y
        zs[fi] = lm.z
        validCount += 1
      } else {
        xs[fi] = Number.NaN
        ys[fi] = Number.NaN
        zs[fi] = Number.NaN
      }
    }

    if (validCount < 2) continue

    const fx = zeroPhaseButterworth1D(xs, sampleRateHz, cutoffHz)
    const fy = zeroPhaseButterworth1D(ys, sampleRateHz, cutoffHz)
    const fz = zeroPhaseButterworth1D(zs, sampleRateHz, cutoffHz)

    for (let fi = 0; fi < n; fi += 1) {
      const target = out[fi][idx]
      if (target) {
        target.x = fx[fi]
        target.y = fy[fi]
        target.z = fz[fi]
      }
    }
  }

  return out
}

function round2(value: number): number {
  if (!Number.isFinite(value)) return 0
  const r = Math.round(value * 100) / 100
  return Object.is(r, -0) ? 0 : r
}

/**
 * Estimates high-frequency waveform roughness using RMS of 2nd finite differences strictly over
 * contiguous valid triples so missing-data gaps do not produce fake roughness spikes.
 */
export function computeWaveformJitterRms(series: ReadonlyArray<number | null>): number {
  let sumSq = 0
  let count = 0

  for (let i = 1; i < series.length - 1; i += 1) {
    const prev = series[i - 1]
    const curr = series[i]
    const next = series[i + 1]
    if (
      prev === null ||
      curr === null ||
      next === null ||
      !Number.isFinite(prev) ||
      !Number.isFinite(curr) ||
      !Number.isFinite(next)
    ) {
      continue
    }
    const d2 = next - 2 * curr + prev
    sumSq += d2 * d2
    count += 1
  }

  return count > 0 ? Math.sqrt(sumSq / count) : 0
}

function findPeakSample(
  series: ReadonlyArray<number | null>,
  timestampsMs: readonly number[],
): { value: number; timestampMs: number } | null {
  let bestVal = Number.NEGATIVE_INFINITY
  let bestTs = 0
  let found = false

  for (let i = 0; i < series.length; i += 1) {
    const v = series[i]
    if (v === null || !Number.isFinite(v)) continue
    if (!found || v > bestVal) {
      bestVal = v
      bestTs = timestampsMs[i] ?? 0
      found = true
    }
  }

  return found ? { value: bestVal, timestampMs: bestTs } : null
}

/**
 * Quantitative signal-processing ablation comparing Raw, Causal One Euro, and Zero-Phase
 * 4th-Order Butterworth waveforms on roughness (jitter RMS) and peak-timing shift (ms).
 */
export function computeFilterAblation(
  rawSeries: ReadonlyArray<number | null>,
  oneEuroSeries: ReadonlyArray<number | null>,
  butterworthSeries: ReadonlyArray<number | null>,
  timestampsMs: readonly number[],
): FilterAblationMetric[] {
  const refPeak =
    findPeakSample(butterworthSeries, timestampsMs) ?? findPeakSample(rawSeries, timestampsMs)
  if (!refPeak) return []

  const buildEntry = (
    method: FilterAblationMetric['method'],
    label: string,
    series: ReadonlyArray<number | null>,
  ): FilterAblationMetric => {
    const peak = findPeakSample(series, timestampsMs)
    return {
      method,
      label,
      rmsJitterDeg: round2(computeWaveformJitterRms(series)),
      peakValueDeg: round2(peak?.value ?? 0),
      peakLagMs: round2(peak ? peak.timestampMs - refPeak.timestampMs : 0),
    }
  }

  return [
    buildEntry('raw', 'Raw Unfiltered', rawSeries),
    buildEntry('one_euro', 'One Euro (Causal)', oneEuroSeries),
    buildEntry('butterworth_zero_phase', '4th-Order Butterworth (Zero-Phase)', butterworthSeries),
  ]
}