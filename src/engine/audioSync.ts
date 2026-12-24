export interface AudioSyncResult {
  /**
   * Time offset in seconds such that: t_camB = t_camA + offsetSec.
   * Positive offset means Cam B started recording earlier than Cam A.
   */
  offsetSec: number
  /** Normalized envelope cross-correlation peak in [-1, 1]. */
  peakCorrelation: number
  /** Peak-to-Sidelobe Ratio (z-score above background correlation). */
  peakToSidelobeRatio: number
  confidence: 'locked' | 'weak' | 'failed'
  envelopeRateHz: number
  envelopePreviewA: number[]
  envelopePreviewB: number[]
  note: string
}

export interface AudioSyncOptions {
  /** Maximum sync offset search window in seconds (default 10s). */
  maxOffsetSec?: number
  /** Envelope bin rate in Hz (default 1000 Hz = 1 ms bins). */
  envelopeRateHz?: number
  /** Maximum leading clip duration to analyze for sync (default 15s). */
  maxAnalyzeSec?: number
}

function nextPowerOfTwo(n: number): number {
  let p = 1
  while (p < n) p <<= 1
  return p
}

/**
 * In-place iterative radix-2 Cooley-Tukey FFT (or IFFT when inverse = true).
 */
export function fftRadix2(re: Float64Array, im: Float64Array, inverse = false): void {
  const n = re.length
  if (n <= 1) return

  // Bit-reversal permutation
  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1
    while (j & bit) {
      j ^= bit
      bit >>= 1
    }
    j ^= bit
    if (i < j) {
      const tr = re[i]
      re[i] = re[j]
      re[j] = tr
      const ti = im[i]
      im[i] = im[j]
      im[j] = ti
    }
  }

  const sign = inverse ? 1 : -1
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (sign * 2 * Math.PI) / len
    const wLenRe = Math.cos(ang)
    const wLenIm = Math.sin(ang)
    const half = len >> 1

    for (let i = 0; i < n; i += len) {
      let wRe = 1
      let wIm = 0
      for (let j = 0; j < half; j += 1) {
        const uRe = re[i + j]
        const uIm = im[i + j]
        const vRe = re[i + j + half] * wRe - im[i + j + half] * wIm
        const vIm = re[i + j + half] * wIm + im[i + j + half] * wRe

        re[i + j] = uRe + vRe
        im[i + j] = uIm + vIm
        re[i + j + half] = uRe - vRe
        im[i + j + half] = uIm - vIm

        const nextWRe = wRe * wLenRe - wIm * wLenIm
        wIm = wRe * wLenIm + wIm * wLenRe
        wRe = nextWRe
      }
    }
  }

  if (inverse) {
    for (let i = 0; i < n; i += 1) {
      re[i] /= n
      im[i] /= n
    }
  }
}

/**
 * Computes a high-pass pre-emphasized RMS energy envelope at `envelopeRateHz` (default 1000 Hz)
 * so cross-correlation locks on claps/impacts across different phone codecs and sample rates.
 */
export function computeOnsetEnergyEnvelope(
  pcm: Float32Array,
  sampleRateHz: number,
  envelopeRateHz = 1000,
  maxAnalyzeSec = 15,
): Float64Array {
  if (pcm.length === 0 || !Number.isFinite(sampleRateHz) || sampleRateHz <= 0) {
    return new Float64Array(0)
  }

  const usableSamples = Math.min(pcm.length, Math.floor(sampleRateHz * maxAnalyzeSec))
  const samplesPerBin = sampleRateHz / envelopeRateHz
  const numBins = Math.floor(usableSamples / samplesPerBin)
  if (numBins < 8) return new Float64Array(0)

  const env = new Float64Array(numBins)
  let prev = pcm[0] ?? 0

  for (let b = 0; b < numBins; b += 1) {
    const start = Math.floor(b * samplesPerBin)
    const end = Math.min(usableSamples, Math.max(start + 1, Math.floor((b + 1) * samplesPerBin)))
    let sumSq = 0
    for (let i = start; i < end; i += 1) {
      const cur = pcm[i]
      // High-pass pre-emphasis (strips wind rumble / AC hum, sharpens clap transient)
      const hp = cur - 0.95 * prev
      prev = cur
      sumSq += hp * hp
    }
    env[b] = Math.sqrt(sumSq / (end - start))
  }

  return env
}

function downsamplePreview(env: Float64Array, targetBins = 160): number[] {
  if (env.length === 0) return []
  const maxVal = env.reduce((m, v) => (v > m ? v : m), 0)
  const norm = maxVal > 1e-9 ? maxVal : 1
  if (env.length <= targetBins) {
    return Array.from(env, (v) => Math.round((v / norm) * 1000) / 1000)
  }
  const out: number[] = []
  const step = env.length / targetBins
  for (let i = 0; i < targetBins; i += 1) {
    const s = Math.floor(i * step)
    const e = Math.min(env.length, Math.max(s + 1, Math.floor((i + 1) * step)))
    let peak = 0
    for (let k = s; k < e; k += 1) {
      if (env[k] > peak) peak = env[k]
    }
    out.push(Math.round((peak / norm) * 1000) / 1000)
  }
  return out
}

/**
 * Estimates exact temporal offset between Phone A and Phone B via FFT cross-correlation of
 * acoustic onset envelopes with 3-point parabolic sub-millisecond interpolation.
 */
export function estimateAudioSyncOffset(
  pcmA: Float32Array,
  sampleRateA: number,
  pcmB: Float32Array,
  sampleRateB: number,
  options: AudioSyncOptions = {},
): AudioSyncResult {
  const envelopeRateHz = options.envelopeRateHz ?? 1000
  const maxOffsetSec = options.maxOffsetSec ?? 10
  const maxAnalyzeSec = options.maxAnalyzeSec ?? 15

  const envA = computeOnsetEnergyEnvelope(pcmA, sampleRateA, envelopeRateHz, maxAnalyzeSec)
  const envB = computeOnsetEnergyEnvelope(pcmB, sampleRateB, envelopeRateHz, maxAnalyzeSec)
  const previewA = downsamplePreview(envA)
  const previewB = downsamplePreview(envB)

  if (envA.length < 16 || envB.length < 16) {
    return {
      offsetSec: 0,
      peakCorrelation: 0,
      peakToSidelobeRatio: 0,
      confidence: 'failed',
      envelopeRateHz,
      envelopePreviewA: previewA,
      envelopePreviewB: previewB,
      note: 'Audio tracks too short or missing for acoustic sync; align manually.',
    }
  }

  // Zero-mean normalize envelopes
  const meanA = envA.reduce((s, v) => s + v, 0) / envA.length
  const meanB = envB.reduce((s, v) => s + v, 0) / envB.length

  let energyA = 0
  let energyB = 0
  const normA = new Float64Array(envA.length)
  const normB = new Float64Array(envB.length)
  for (let i = 0; i < envA.length; i += 1) {
    normA[i] = envA[i] - meanA
    energyA += normA[i] * normA[i]
  }
  for (let i = 0; i < envB.length; i += 1) {
    normB[i] = envB[i] - meanB
    energyB += normB[i] * normB[i]
  }

  const denom = Math.sqrt(energyA * energyB)
  if (denom < 1e-10) {
    return {
      offsetSec: 0,
      peakCorrelation: 0,
      peakToSidelobeRatio: 0,
      confidence: 'failed',
      envelopeRateHz,
      envelopePreviewA: previewA,
      envelopePreviewB: previewB,
      note: 'One or both clips have silent audio tracks; clap loudly or align manually.',
    }
  }

  const nFft = nextPowerOfTwo(envA.length + envB.length)
  const reA = new Float64Array(nFft)
  const imA = new Float64Array(nFft)
  const reB = new Float64Array(nFft)
  const imB = new Float64Array(nFft)
  reA.set(normA)
  reB.set(normB)

  fftRadix2(reA, imA, false)
  fftRadix2(reB, imB, false)

  // IFFT(conj(FFT(A)) * FFT(B))[lag] = sum_n normA[n] * normB[n + lag]
  const reC = new Float64Array(nFft)
  const imC = new Float64Array(nFft)
  for (let k = 0; k < nFft; k += 1) {
    reC[k] = reA[k] * reB[k] + imA[k] * imB[k]
    imC[k] = reA[k] * imB[k] - imA[k] * reB[k]
  }
  fftRadix2(reC, imC, true)

  const maxLagBins = Math.min(
    Math.floor(maxOffsetSec * envelopeRateHz),
    Math.max(envA.length, envB.length) - 1,
  )

  const corrAtLag = (lag: number): number => {
    const idx = lag >= 0 ? lag : nFft + lag
    return reC[idx] / denom
  }

  let bestLag = 0
  let bestVal = Number.NEGATIVE_INFINITY
  for (let lag = -maxLagBins; lag <= maxLagBins; lag += 1) {
    const val = corrAtLag(lag)
    if (val > bestVal) {
      bestVal = val
      bestLag = lag
    }
  }

  // Parabolic sub-bin refinement around peak
  let refinedLag = bestLag
  if (bestLag > -maxLagBins && bestLag < maxLagBins) {
    const yL = corrAtLag(bestLag - 1)
    const y0 = bestVal
    const yR = corrAtLag(bestLag + 1)
    const curve = yL - 2 * y0 + yR
    if (Math.abs(curve) > 1e-12) {
      const delta = (0.5 * (yL - yR)) / curve
      if (Math.abs(delta) <= 1) {
        refinedLag = bestLag + delta
      }
    }
  }

  // Compute Peak-to-Sidelobe Ratio excluding +/- 50 ms around the peak
  const guardBins = Math.max(10, Math.round(0.05 * envelopeRateHz))
  let bgSum = 0
  let bgSqSum = 0
  let bgCount = 0
  for (let lag = -maxLagBins; lag <= maxLagBins; lag += 1) {
    if (Math.abs(lag - bestLag) <= guardBins) continue
    const v = corrAtLag(lag)
    bgSum += v
    bgSqSum += v * v
    bgCount += 1
  }

  const bgMean = bgCount > 0 ? bgSum / bgCount : 0
  const bgVar = bgCount > 1 ? Math.max(0, bgSqSum / bgCount - bgMean * bgMean) : 0
  const bgStd = Math.sqrt(bgVar)
  const psr = bgStd > 1e-9 ? (bestVal - bgMean) / bgStd : bestVal > 0.5 ? 20 : 0

  const offsetSec = Math.round((refinedLag / envelopeRateHz) * 10000) / 10000
  const peakCorrelation = Math.round(bestVal * 1000) / 1000
  const roundedPsr = Math.round(psr * 10) / 10

  let confidence: AudioSyncResult['confidence'] = 'failed'
  let note = 'Low acoustic correlation; manually nudge offset to match clap frame.'
  if (peakCorrelation >= 0.45 && roundedPsr >= 6) {
    confidence = 'locked'
    note = `Acoustic sync locked (offset ${offsetSec >= 0 ? '+' : ''}${offsetSec.toFixed(4)}s, r=${peakCorrelation.toFixed(2)}, PSR=${roundedPsr.toFixed(1)}).`
  } else if (peakCorrelation >= 0.25 && roundedPsr >= 3.5) {
    confidence = 'weak'
    note = `Weak acoustic lock (r=${peakCorrelation.toFixed(2)}, PSR=${roundedPsr.toFixed(1)}). Verify clap frame alignment visually.`
  }

  return {
    offsetSec,
    peakCorrelation,
    peakToSidelobeRatio: roundedPsr,
    confidence,
    envelopeRateHz,
    envelopePreviewA: previewA,
    envelopePreviewB: previewB,
    note,
  }
}

/**
 * Browser helper: decodes an uploaded video/audio File into mono PCM Float32Array via Web Audio API.
 */
export async function decodeMediaFileToMonoPcm(
  file: File,
): Promise<{ pcm: Float32Array; sampleRate: number }> {
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!AudioCtx) {
    throw new Error('Web Audio API is unavailable in this browser.')
  }
  const arrayBuf = await file.arrayBuffer()
  const ctx = new AudioCtx()
  try {
    const decoded = await ctx.decodeAudioData(arrayBuf.slice(0))
    const len = decoded.length
    const chCount = decoded.numberOfChannels
    const mono = new Float32Array(len)
    for (let ch = 0; ch < chCount; ch += 1) {
      const data = decoded.getChannelData(ch)
      for (let i = 0; i < len; i += 1) {
        mono[i] += data[i] / chCount
      }
    }
    return { pcm: mono, sampleRate: decoded.sampleRate }
  } finally {
    await ctx.close()
  }
}