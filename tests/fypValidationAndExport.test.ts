import { describe, expect, it } from 'vitest'
import { analyzeSession } from '../src/engine/analyzeSession'
import { buildDemoCapture } from '../src/engine/demoSessions'
import {
  buildPerFrameCsv,
  buildReproducibilityManifest,
  computeFnv1aHex,
  formatMetricValue,
  formatReportFilename,
} from '../src/engine/reportExport'
import {
  SAMPLE_VALIDATION_TRIALS,
  computeStratifiedValidation,
  computeValidationStats,
} from '../src/engine/validationStats'
import type { ValidationTrial } from '../src/engine/validationStats'

describe('FYP Validation Metrics: SEM, MDC95, Proportional Bias & Stratification', () => {
  it('computes exact SEM, MDC95, max error, and within-5-deg percentage', () => {
    const trials: ValidationTrial[] = [
      { trial: '1', drill: 'sl', metric: 'fppa_deg', referenceDeg: 10, pitchformDeg: 12 },
      { trial: '2', drill: 'sl', metric: 'fppa_deg', referenceDeg: 15, pitchformDeg: 13 },
      { trial: '3', drill: 'sl', metric: 'fppa_deg', referenceDeg: 20, pitchformDeg: 26 },
      { trial: '4', drill: 'sl', metric: 'fppa_deg', referenceDeg: 25, pitchformDeg: 24 },
    ]
    const res = computeValidationStats(trials)
    expect(res.maxAbsErrorDeg).toBe(6)
    expect(res.within5DegPct).toBe(75)
    expect(res.semDeg).toBeCloseTo(res.sdDiffDeg / Math.SQRT2, 1)
    expect(res.mdc95Deg).toBeCloseTo(1.96 * res.sdDiffDeg, 1)
  })

  it('computes exact proportional bias slope for multiplicative overestimation', () => {
    // 10% proportional overestimation: PF = 1.1 * Ref => diff = (2/21) * mean (~0.095)
    const trials: ValidationTrial[] = [
      { trial: '1', drill: 'd', metric: 'm', referenceDeg: 10, pitchformDeg: 11 },
      { trial: '2', drill: 'd', metric: 'm', referenceDeg: 20, pitchformDeg: 22 },
      { trial: '3', drill: 'd', metric: 'm', referenceDeg: 30, pitchformDeg: 33 },
      { trial: '4', drill: 'd', metric: 'm', referenceDeg: 40, pitchformDeg: 44 },
    ]
    const res = computeValidationStats(trials)
    expect(res.proportionalBiasSlope).toBeCloseTo(2 / 21, 3)
  })

  it('detects pooled-range ICC(2,1) inflation when noisy narrow metrics are combined', () => {
    // Two separate narrow-range metrics with poor internal agreement but huge gap between them (10 vs 80 deg)
    const inflated: ValidationTrial[] = [
      { trial: 'A1', drill: 'sq', metric: 'fppa_deg', referenceDeg: 8, pitchformDeg: 13 },
      { trial: 'A2', drill: 'sq', metric: 'fppa_deg', referenceDeg: 10, pitchformDeg: 7 },
      { trial: 'A3', drill: 'sq', metric: 'fppa_deg', referenceDeg: 12, pitchformDeg: 15 },
      { trial: 'A4', drill: 'sq', metric: 'fppa_deg', referenceDeg: 11, pitchformDeg: 8 },
      { trial: 'B1', drill: 'dl', metric: 'knee_flexion_deg', referenceDeg: 78, pitchformDeg: 83 },
      { trial: 'B2', drill: 'dl', metric: 'knee_flexion_deg', referenceDeg: 80, pitchformDeg: 77 },
      { trial: 'B3', drill: 'dl', metric: 'knee_flexion_deg', referenceDeg: 82, pitchformDeg: 85 },
      { trial: 'B4', drill: 'dl', metric: 'knee_flexion_deg', referenceDeg: 81, pitchformDeg: 78 },
    ]
    const strat = computeStratifiedValidation(inflated)
    expect(strat.byMetric).toHaveLength(2)
    expect(strat.overall.icc21 as number).toBeGreaterThan(0.98)
    expect(strat.byMetric[0].summary.icc21 as number).toBeLessThan(0.5)
    expect(strat.pooledInflationWarning).not.toBeNull()
    expect(strat.pooledInflationWarning).toContain('overstates')
  })

  it('stratifies SAMPLE_VALIDATION_TRIALS into all 3 clean metric groups', () => {
    const strat = computeStratifiedValidation(SAMPLE_VALIDATION_TRIALS)
    expect(strat.byMetric.map((g) => g.metric)).toEqual([
      'fppa_deg',
      'knee_flexion_deg',
      'hip_break_deg',
    ])
    for (const group of strat.byMetric) {
      expect(group.summary.n).toBeGreaterThanOrEqual(4)
      expect(group.summary.icc21).not.toBeNull()
      expect(group.summary.proportionalBiasSlope).not.toBeNull()
    }
  })
})

describe('Per-Frame CSV, Unit Formatting & Reproducibility Manifest', () => {
  it('formats ms unit cleanly and builds CSV/manifest filenames', () => {
    expect(formatMetricValue(324.6, 'ms')).toBe('325 ms')
    expect(formatMetricValue(324.6, 'ms', true)).toBe('325 ms')

    const demo = buildDemoCapture('demo_dvj')
    const analysis = analyzeSession({
      frames: demo.frames,
      drill: demo.drill,
      mode: 'video',
      cameraPlane: 'frontal',
      recordedFps: demo.recordedFps,
      modelQuality: demo.modelQuality,
      aspectRatio: demo.aspectRatio,
      createdAtIso: '2026-12-24T02:15:00.000Z',
    })

    expect(formatReportFilename(analysis.report, 'csv', 'kinematics')).toBe(
      'pitchform_report_drop_vertical_jump_kinematics_2026-12-24.csv',
    )
  })

  it('exports a valid 11-column per-frame kinematics CSV with empty cells for nulls', () => {
    const demo = buildDemoCapture('demo_dvj')
    const analysis = analyzeSession({
      frames: demo.frames,
      drill: demo.drill,
      mode: 'video',
      cameraPlane: 'frontal',
      recordedFps: demo.recordedFps,
      modelQuality: demo.modelQuality,
      aspectRatio: demo.aspectRatio,
    })

    const csv = buildPerFrameCsv(analysis)
    const lines = csv.trim().split('\n')
    expect(lines).toHaveLength(analysis.series.length + 1)
    expect(lines[0].split(',')).toHaveLength(11)
    expect(lines[1].split(',')).toHaveLength(11)
    expect(csv).not.toContain('null')
    expect(csv).not.toContain('NaN')
  })

  it('produces deterministic FNV-1a checksums that change if metrics change', () => {
    expect(computeFnv1aHex('pitchform-v2')).toMatch(/^[0-9a-f]{8}$/)
    expect(computeFnv1aHex('pitchform-v2')).toBe(computeFnv1aHex('pitchform-v2'))
    expect(computeFnv1aHex('pitchform-v2')).not.toBe(computeFnv1aHex('pitchform-v1'))

    const demo = buildDemoCapture('demo_sl_squat')
    const a1 = analyzeSession({
      frames: demo.frames,
      drill: demo.drill,
      mode: 'video',
      cameraPlane: 'frontal',
      recordedFps: 30,
      modelQuality: 'heavy',
      aspectRatio: demo.aspectRatio,
      createdAtIso: '2026-12-24T02:15:00.000Z',
    })
    const m1 = buildReproducibilityManifest(a1)
    const m2 = buildReproducibilityManifest(a1)
    expect(m1.reportChecksumFnv1a).toBe(m2.reportChecksumFnv1a)
    expect(m1.engineVersion).toBe('2.0.0')
    expect(m1.frameCount).toBe(demo.frameCount)
    expect(m1.filterAblation?.length).toBe(3)
  })
})