import { describe, expect, it } from 'vitest'
import {
  appendRecordedFrame,
  buildExtractionSchedule,
  buildTrimBounds,
  computeProtractorAngleDeg,
} from '../src/engine/captureUtils'
import type { LandmarkSample, RecordedFrame } from '../src/types/report'

describe('computeProtractorAngleDeg', () => {
  it('computes exact 90 and 45 deg angles with 16:9 aspect-ratio correction', () => {
    const rightAngle = computeProtractorAngleDeg(
      { x: 0.5, y: 0.2 },
      { x: 0.5, y: 0.5 },
      { x: 0.8, y: 0.5 },
      1,
    )
    expect(rightAngle).toBeCloseTo(90, 4)

    // True 45 deg angle inside 1600x900 pixel coordinates
    const ar = 16 / 9
    const angle45 = computeProtractorAngleDeg(
      { x: 800 / 1600, y: 150 / 900 },
      { x: 800 / 1600, y: 450 / 900 },
      { x: (800 + 300) / 1600, y: 150 / 900 },
      ar,
    )
    expect(angle45).toBeCloseTo(45, 3)
  })

  it('returns null for degenerate zero-length rays or non-finite inputs', () => {
    expect(computeProtractorAngleDeg({ x: 0.5, y: 0.5 }, { x: 0.5, y: 0.5 }, { x: 0.7, y: 0.5 }, 1)).toBeNull()
    expect(computeProtractorAngleDeg({ x: Number.NaN, y: 0.2 }, { x: 0.5, y: 0.5 }, { x: 0.7, y: 0.5 }, 1)).toBeNull()
  })
})

describe('buildTrimBounds and buildExtractionSchedule', () => {
  it('clamps trim bounds safely and resets inverted intervals to full clip', () => {
    expect(buildTrimBounds(0.5, 2.5, 4.0)).toEqual({ startSec: 0.5, endSec: 2.5 })
    expect(buildTrimBounds(-2, 10, 4.0)).toEqual({ startSec: 0, endSec: 4.0 })
    expect(buildTrimBounds(3.0, 2.0, 4.0)).toEqual({ startSec: 0, endSec: 4.0 })
    expect(buildTrimBounds(0, 1, 0)).toEqual({ startSec: 0, endSec: 0 })
  })

  it('produces exact 0-drop timestamps for normal clips and applies uniform stride above cap', () => {
    const sched = buildExtractionSchedule(1.0, 2.0, 60, 3600)
    expect(sched.strideApplied).toBe(false)
    expect(sched.effectiveFps).toBe(60)
    expect(sched.timestampsSec).toHaveLength(61)
    expect(sched.timestampsSec[0]).toBeCloseTo(1.0, 6)
    expect(sched.timestampsSec[60]).toBeCloseTo(2.0, 6)

    // 20s @ 240 fps = 4801 frames > cap 100 -> uniform stride covering full 0..20s span
    const capped = buildExtractionSchedule(0, 20, 240, 100)
    expect(capped.strideApplied).toBe(true)
    expect(capped.timestampsSec).toHaveLength(100)
    expect(capped.timestampsSec[0]).toBeCloseTo(0, 6)
    expect(capped.timestampsSec[99]).toBeCloseTo(20, 6)
    expect(capped.effectiveFps).toBeCloseTo(99 / 20, 3)
  })
})

describe('appendRecordedFrame with 3D worldLandmarks', () => {
  it('stores defensive copies of worldLandmarks alongside 2D landmarks', () => {
    const buffer: RecordedFrame[] = []
    const pts2d: LandmarkSample[] = [{ x: 0.5, y: 0.5, z: 0, visibility: 0.9 }]
    const pts3d: LandmarkSample[] = [{ x: 0.12, y: -0.4, z: 0.05, visibility: 0.92 }]

    const res = appendRecordedFrame(buffer, 16.67, pts2d, 10, pts3d)
    expect(res).toEqual({ added: true, capped: false })
    pts3d[0].z = 99
    expect(buffer[0].worldLandmarks?.[0].z).toBeCloseTo(0.05, 5)
  })
})