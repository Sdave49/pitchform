import { describe, expect, it } from 'vitest'
import {
  computeFilterAblation,
  computeWaveformJitterRms,
  estimateSampleRateHz,
  filterLandmarkSequenceZeroPhase,
  zeroPhaseButterworth1D,
} from '../src/engine/butterworth'
import { LandmarkSmoother } from '../src/engine/smoothing'
import type { LandmarkSample, RecordedFrame } from '../src/types/report'

function makePt(x: number, y = 0.5, z = 0, visibility = 0.92): LandmarkSample {
  return { x, y, z, visibility }
}

describe('Zero-Phase 4th-Order Butterworth', () => {
  it('preserves DC constant signals and keeps exact peak alignment (0 ms lag)', () => {
    const dc = new Array<number>(40).fill(12.5)
    const dcOut = zeroPhaseButterworth1D(dc, 60, 10)
    for (const v of dcOut) {
      expect(v).toBeCloseTo(12.5, 5)
    }

    const pulse = Array.from({ length: 61 }, (_, i) =>
      i >= 15 && i <= 45 ? Math.sin(((i - 15) / 30) * Math.PI) * 50 : 0,
    )
    const filtered = zeroPhaseButterworth1D(pulse, 60, 10)
    const peakIdx = filtered.indexOf(Math.max(...filtered))
    expect(peakIdx).toBe(30)
  })

  it('reduces high-frequency alternating jitter by over 75%', () => {
    const raw = Array.from({ length: 80 }, (_, i) => {
      const base = Math.sin((i / 79) * Math.PI) * 20
      return base + (i % 2 === 0 ? 3.5 : -3.5)
    })
    const filt = zeroPhaseButterworth1D(raw, 60, 8)
    expect(computeWaveformJitterRms(filt)).toBeLessThan(computeWaveformJitterRms(raw) * 0.25)
  })

  it('handles NaN gaps, short arrays, and aggressive cutoffs cleanly', () => {
    const shortArr = [1, 2, 3]
    expect(zeroPhaseButterworth1D(shortArr, 60, 10)).toEqual([1, 2, 3])

    const withGap = Array.from({ length: 30 }, (_, i) => (i === 12 || i === 13 ? Number.NaN : 10))
    const outGap = zeroPhaseButterworth1D(withGap, 60, 10)
    expect(outGap.every((v) => Number.isFinite(v))).toBe(true)
    expect(outGap[12]).toBeCloseTo(10, 4)

    const highCutoff = Array.from({ length: 30 }, (_, i) => Math.sin(i * 0.2) * 15)
    const outClamped = zeroPhaseButterworth1D(highCutoff, 24, 15)
    expect(outClamped.every((v) => Number.isFinite(v))).toBe(true)
  })
})

describe('estimateSampleRateHz and visibility-gated sequence filtering', () => {
  it('estimates median frame rate while ignoring pause gaps and duplicate frames', () => {
    const frames: RecordedFrame[] = [
      { timestampMs: 0, landmarks: [makePt(0.5)] },
      { timestampMs: 0, landmarks: [makePt(0.5)] },
      { timestampMs: 8.33, landmarks: [makePt(0.5)] },
      { timestampMs: 16.67, landmarks: [makePt(0.5)] },
      { timestampMs: 800, landmarks: [makePt(0.5)] },
      { timestampMs: 808.33, landmarks: [makePt(0.5)] },
    ]
    expect(estimateSampleRateHz(frames, 30)).toBeCloseTo(120, 0)
  })

  it('interpolates occluded dropout spikes before zero-phase filtering', () => {
    const frames: RecordedFrame[] = Array.from({ length: 40 }, (_, i) => {
      const isDropout = i === 18 || i === 19
      return {
        timestampMs: (i * 1000) / 60,
        landmarks: [makePt(isDropout ? 0.98 : 0.5, 0.5, 0, isDropout ? 0.05 : 0.95)],
      }
    })
    const filtered = filterLandmarkSequenceZeroPhase(frames, 10, 60, 0.25)
    expect(filtered[18][0].x).toBeCloseTo(0.5, 4)
    expect(filtered[19][0].x).toBeCloseTo(0.5, 4)
    expect(filtered[18][0].visibility).toBeCloseTo(0.05, 5)
  })
})

describe('computeWaveformJitterRms and computeFilterAblation', () => {
  it('ignores null gaps instead of producing fake roughness spikes', () => {
    const series: Array<number | null> = [10, 10, 10, null, 20, 20, 20]
    expect(computeWaveformJitterRms(series)).toBeCloseTo(0, 6)
  })

  it('reports zero lag for Butterworth reference and reduced jitter vs raw', () => {
    const raw = Array.from({ length: 61 }, (_, i) => {
      const base = i >= 10 && i <= 50 ? Math.sin(((i - 10) / 40) * Math.PI) * 25 : 0
      return base + (i % 2 === 0 ? 1.5 : -1.5)
    })
    const butter = zeroPhaseButterworth1D(raw, 60, 8)
    const ts = raw.map((_, i) => (i * 1000) / 60)
    const ablation = computeFilterAblation(raw, butter, butter, ts)
    expect(ablation).toHaveLength(3)
    expect(ablation[2].method).toBe('butterworth_zero_phase')
    expect(ablation[2].peakLagMs).toBe(0)
    expect(ablation[2].rmsJitterDeg).toBeLessThan(ablation[0].rmsJitterDeg)
  })
})

describe('LandmarkSmoother visibility gating', () => {
  it('holds last valid coordinates across brief occlusion spikes and reports held count', () => {
    const smoother = new LandmarkSmoother({ minVisibility: 0.25 })
    expect(smoother.smooth([makePt(0.5, 0.5, 0, 0.9)], 0)[0].x).toBeCloseTo(0.5, 5)
    expect(smoother.smooth([makePt(0.5, 0.5, 0, 0.9)], 16.67)[0].x).toBeCloseTo(0.5, 5)

    // Occluded hallucinated jump to 0.95 must be held at 0.5
    const occluded = smoother.smooth([makePt(0.95, 0.1, 0, 0.05)], 33.33)
    expect(occluded[0].x).toBeCloseTo(0.5, 5)
    expect(occluded[0].visibility).toBeCloseTo(0.05, 5)
    expect(smoother.getLastHeldCount()).toBe(1)

    // Clean recovery stays close to 0.505 without dragged transient
    const recovered = smoother.smooth([makePt(0.505, 0.5, 0, 0.92)], 50)
    expect(Math.abs(recovered[0].x - 0.505)).toBeLessThan(0.01)
    expect(smoother.getLastHeldCount()).toBe(0)
  })

  it('clears held state cleanly after a backward seek', () => {
    const smoother = new LandmarkSmoother({ minVisibility: 0.25 })
    smoother.smooth([makePt(0.8, 0.8, 0, 0.95)], 1000)
    const afterSeek = smoother.smooth([makePt(0.2, 0.3, 0, 0.1)], 100)
    expect(afterSeek[0].x).toBeCloseTo(0.2, 5)
    expect(smoother.getLastHeldCount()).toBe(0)
  })
})