import { describe, expect, it } from 'vitest'
import {
  SAMPLE_VALIDATION_TRIALS,
  computeValidationStats,
  getValidationCsvTemplate,
  parseValidationCsv,
} from '../src/engine/validationStats'

describe('computeValidationStats', () => {
  it('returns exact 0 error and ICC(2,1) = 1.0 on identical measurements', () => {
    const res = computeValidationStats([
      { trial: '1', drill: 'd', metric: 'm', referenceDeg: 10, pitchformDeg: 10 },
      { trial: '2', drill: 'd', metric: 'm', referenceDeg: 25, pitchformDeg: 25 },
      { trial: '3', drill: 'd', metric: 'm', referenceDeg: 40, pitchformDeg: 40 },
    ])
    expect(res.n).toBe(3)
    expect(res.maeDeg).toBe(0)
    expect(res.rmseDeg).toBe(0)
    expect(res.biasDeg).toBe(0)
    expect(res.sdDiffDeg).toBe(0)
    expect(res.pearsonR).toBe(1)
    expect(res.icc21).toBe(1)
  })

  it('penalizes constant systematic bias in ICC(2,1) while Pearson r stays 1.0', () => {
    const res = computeValidationStats([
      { trial: '1', drill: 'd', metric: 'm', referenceDeg: 10, pitchformDeg: 20 },
      { trial: '2', drill: 'd', metric: 'm', referenceDeg: 20, pitchformDeg: 30 },
      { trial: '3', drill: 'd', metric: 'm', referenceDeg: 30, pitchformDeg: 40 },
      { trial: '4', drill: 'd', metric: 'm', referenceDeg: 40, pitchformDeg: 50 },
    ])
    expect(res.biasDeg).toBe(10)
    expect(res.maeDeg).toBe(10)
    expect(res.sdDiffDeg).toBe(0)
    expect(res.pearsonR).toBe(1)
    expect(res.icc21).toBeCloseTo(0.769, 3)
  })

  it('computes Bland-Altman 95% limits and RMSE >= MAE for mixed signed errors', () => {
    const res = computeValidationStats(SAMPLE_VALIDATION_TRIALS)
    expect(res.n).toBe(SAMPLE_VALIDATION_TRIALS.length)
    expect(res.rmseDeg).toBeGreaterThanOrEqual(res.maeDeg)
    expect(res.upperLoaDeg).toBeCloseTo(res.biasDeg + 1.96 * res.sdDiffDeg, 1)
    expect(res.lowerLoaDeg).toBeCloseTo(res.biasDeg - 1.96 * res.sdDiffDeg, 1)
    expect(res.icc21).not.toBeNull()
    expect(res.icc21 as number).toBeGreaterThan(0.95)
  })

  it('handles empty and single-row inputs without NaN', () => {
    const empty = computeValidationStats([])
    expect(empty.n).toBe(0)
    expect(empty.icc21).toBeNull()
    expect(empty.pearsonR).toBeNull()

    const single = computeValidationStats([
      { trial: '1', drill: 'd', metric: 'm', referenceDeg: 15, pitchformDeg: 17 },
    ])
    expect(single.n).toBe(1)
    expect(single.maeDeg).toBe(2)
    expect(single.biasDeg).toBe(2)
    expect(single.icc21).toBeNull()
    expect(single.pearsonR).toBeNull()
  })
})

describe('parseValidationCsv', () => {
  it('parses template CSV cleanly and handles BOM, comments, and malformed rows', () => {
    const templateRes = parseValidationCsv(getValidationCsvTemplate())
    expect(templateRes.trials).toHaveLength(SAMPLE_VALIDATION_TRIALS.length)
    expect(templateRes.skippedRows).toBe(0)

    const messy = '\uFEFF# Kinovea export\r\ntrial,kinovea_deg,pitchform_deg\r\nT1,12.5,13.1\r\nT2,bad,14.0\r\nT3,20.0,19.2\r\n'
    const parsed = parseValidationCsv(messy)
    expect(parsed.trials).toHaveLength(2)
    expect(parsed.skippedRows).toBe(1)
    expect(parsed.trials[0].referenceDeg).toBeCloseTo(12.5, 4)
    expect(parsed.trials[1].pitchformDeg).toBeCloseTo(19.2, 4)
  })

  it('supports headerless 2-column CSV fallback', () => {
    const raw = '10.5,11.0\n22.0,21.2\n'
    const parsed = parseValidationCsv(raw)
    expect(parsed.trials).toHaveLength(2)
    expect(parsed.trials[0].trial).toBe('T1')
    expect(parsed.trials[1].referenceDeg).toBe(22)
  })
})