import { describe, expect, it } from 'vitest'
import { LandmarkSmoother, OneEuroFilter1D } from '../src/engine/smoothing'
import type { LandmarkSample } from '../src/types/report'

function makePoint(x: number, y = 0.5, z = 0, visibility = 0.9): LandmarkSample {
  return { x, y, z, visibility }
}

describe('OneEuroFilter1D', () => {
  it('cuts high-frequency stationary jitter by over 60%', () => {
    const filter = new OneEuroFilter1D({ minCutoff: 1.2, beta: 4.0, dCutoff: 1.0 })
    const raw: number[] = [0.5]
    for (let i = 1; i < 20; i += 1) {
      raw.push(i % 2 === 1 ? 0.505 : 0.495)
    }

    const filtered = raw.map((v, i) => filter.filter(v, (i * 1000) / 60 / 1000))
    const rawSlice = raw.slice(6)
    const filteredSlice = filtered.slice(6)
    const rawSpread = Math.max(...rawSlice) - Math.min(...rawSlice)
    const filteredSpread = Math.max(...filteredSlice) - Math.min(...filteredSlice)

    expect(filteredSpread).toBeLessThan(rawSpread * 0.4)
  })

  it('tracks rapid normalized movement with much less lag than low-beta tuning', () => {
    const tuned = new OneEuroFilter1D({ minCutoff: 1.2, beta: 4.0, dCutoff: 1.0 })
    const lowBeta = new OneEuroFilter1D({ minCutoff: 1.2, beta: 0.08, dCutoff: 1.0 })

    let tunedLast = 0
    let lowBetaLast = 0
    let target = 0.2

    for (let i = 0; i <= 15; i += 1) {
      target = 0.2 + i * 0.04
      const tSec = i / 60
      tunedLast = tuned.filter(target, tSec)
      lowBetaLast = lowBeta.filter(target, tSec)
    }

    const tunedLag = Math.abs(target - tunedLast)
    const lowBetaLag = Math.abs(target - lowBetaLast)

    expect(tunedLag).toBeLessThan(0.08)
    expect(tunedLag).toBeLessThan(lowBetaLag)
  })

  it('ignores non-finite inputs without poisoning subsequent frames', () => {
    const filter = new OneEuroFilter1D()
    expect(filter.filter(0.5, 0)).toBeCloseTo(0.5, 6)
    expect(filter.filter(Number.NaN, 1 / 60)).toBeCloseTo(0.5, 6)
    expect(filter.filter(Number.POSITIVE_INFINITY, 2 / 60)).toBeCloseTo(0.5, 6)

    const recovered = filter.filter(0.6, 3 / 60)
    expect(Number.isFinite(recovered)).toBe(true)
    expect(recovered).toBeGreaterThan(0.5)
    expect(recovered).toBeLessThan(0.6)
  })

  it('handles duplicate timestamps, backward seeks, and long pauses cleanly', () => {
    const filter = new OneEuroFilter1D({ maxGapSec: 0.5 })
    expect(filter.filter(0.2, 0)).toBeCloseTo(0.2, 6)

    const step = filter.filter(0.8, 0.5)
    expect(step).toBeGreaterThan(0.2)
    expect(step).toBeLessThan(0.8)

    expect(filter.filter(0.95, 0.5)).toBeCloseTo(step, 6)
    expect(filter.filter(0.25, 0.1)).toBeCloseTo(0.25, 6)
    expect(filter.filter(0.9, 1.2)).toBeCloseTo(0.9, 6)
  })
})

describe('LandmarkSmoother', () => {
  it('handles empty frames and clamps visibility immediately', () => {
    const smoother = new LandmarkSmoother()
    expect(smoother.smooth([], 0)).toEqual([])

    const out = smoother.smooth(
      [
        makePoint(0.5, 0.5, 0, -0.2),
        makePoint(0.5, 0.5, 0, 1.4),
        makePoint(0.5, 0.5, 0, Number.NaN),
        makePoint(0.5, 0.5, 0, 0.87),
      ],
      16.67,
    )

    expect(out.map((p) => p.visibility)).toEqual([0, 1, 0, 0.87])
  })

  it('returns defensive copies and resets when landmark count changes', () => {
    const smoother = new LandmarkSmoother()
    const first = smoother.smooth([makePoint(0.3), makePoint(0.7)], 0)
    first[0].x = 999

    const dup = smoother.smooth([makePoint(0.9), makePoint(0.1)], 0)
    expect(dup[0].x).toBeCloseTo(0.3, 6)

    const resized = smoother.smooth([makePoint(0.45)], 16.67)
    expect(resized).toHaveLength(1)
    expect(resized[0].x).toBeCloseTo(0.45, 6)
  })
})