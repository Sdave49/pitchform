import { describe, expect, it } from 'vitest'
import { analyzeSession } from '../src/engine/analyzeSession'
import { DEMO_PRESETS, buildDemoCapture } from '../src/engine/demoSessions'
import { formatMetricValue, formatReportFilename, formatTierLabel } from '../src/engine/reportExport'
import { getDrillConfig } from '../src/engine/drills'

describe('demoSessions end-to-end through analyzeSession', () => {
  it('runs all 3 demo presets cleanly and yields expected biomechanical detections', () => {
    for (const preset of DEMO_PRESETS) {
      const capture = buildDemoCapture(preset.id)
      const result = analyzeSession({
        frames: capture.frames,
        drill: capture.drill,
        mode: capture.mode,
        cameraPlane: capture.cameraPlane ?? getDrillConfig(capture.drill).recommendedPlane,
        recordedFps: capture.recordedFps,
        modelQuality: capture.modelQuality,
        aspectRatio: capture.aspectRatio,
        skipSmoothing: true,
      })

      expect(result.report.repsAnalyzed).toBeGreaterThanOrEqual(1)
      expect(result.report.metrics.length).toBeGreaterThanOrEqual(2)
      expect(result.series.length).toBe(capture.frameCount)
    }

    const squat = buildDemoCapture('demo_sl_squat')
    const squatRes = analyzeSession({
      frames: squat.frames,
      drill: squat.drill,
      mode: squat.mode,
      cameraPlane: 'frontal',
      recordedFps: squat.recordedFps,
      modelQuality: squat.modelQuality,
      aspectRatio: squat.aspectRatio,
      skipSmoothing: true,
    })
    expect(squatRes.report.repsAnalyzed).toBe(2)
    expect(squatRes.report.metrics.find((m) => m.id === 'fppa_excursion')?.tier).toBe('needs_work')
    expect(squatRes.report.metrics.find((m) => m.id === 'limb_symmetry_index')?.tier).toBe(
      'needs_work',
    )

    const cut = buildDemoCapture('demo_sidestep_cut')
    const cutRes = analyzeSession({
      frames: cut.frames,
      drill: cut.drill,
      mode: cut.mode,
      cameraPlane: 'frontal',
      recordedFps: cut.recordedFps,
      modelQuality: cut.modelQuality,
      aspectRatio: cut.aspectRatio,
      skipSmoothing: true,
    })
    expect(cutRes.report.repsAnalyzed).toBe(1)
    expect(cutRes.report.metrics.find((m) => m.id === 'fppa_excursion')?.tier).toBe('watch')
    expect(cutRes.report.metrics.some((m) => m.id === 'cut_frontal_score')).toBe(true)

    const nordic = buildDemoCapture('demo_nordic')
    const nordicRes = analyzeSession({
      frames: nordic.frames,
      drill: nordic.drill,
      mode: nordic.mode,
      cameraPlane: 'sagittal',
      recordedFps: nordic.recordedFps,
      modelQuality: nordic.modelQuality,
      aspectRatio: nordic.aspectRatio,
      skipSmoothing: true,
    })
    expect(nordicRes.report.repsAnalyzed).toBe(1)
    expect(nordicRes.report.metrics.find((m) => m.id === 'nordic_tempo')?.tier).toBe('watch')
  })
})

describe('reportExport formatters', () => {
  it('formats metric values cleanly in Unicode and ASCII PDF modes', () => {
    expect(formatMetricValue(12.34, 'deg')).toBe('12.3°')
    expect(formatMetricValue(12.34, 'deg', true)).toBe('12.3 deg')
    expect(formatMetricValue(88.5, 'pct')).toBe('88.5%')
    expect(formatMetricValue(36.2, 'deg_per_s', true)).toBe('36.2 deg/s')
    expect(formatMetricValue(3, 'score')).toBe('3 / 6')
    expect(formatMetricValue(Number.NaN, 'deg')).toBe('N/A')
  })

  it('formats tier labels and export filenames cleanly', () => {
    expect(formatTierLabel('solid')).toBe('SOLID')
    expect(formatTierLabel('watch')).toBe('WATCH')
    expect(formatTierLabel('needs_work')).toBe('NEEDS WORK')

    const demo = buildDemoCapture('demo_sl_squat')
    const res = analyzeSession({
      frames: demo.frames,
      drill: demo.drill,
      mode: demo.mode,
      cameraPlane: 'frontal',
      recordedFps: 30,
      modelQuality: 'heavy',
      aspectRatio: demo.aspectRatio,
      createdAtIso: '2026-12-24T01:00:00.000Z',
    })
    expect(formatReportFilename(res.report, 'pdf')).toBe(
      'pitchform_report_single_leg_squat_2026-12-24.pdf',
    )
    expect(formatReportFilename(res.report, 'json')).toBe(
      'pitchform_report_single_leg_squat_2026-12-24.json',
    )
  })
})