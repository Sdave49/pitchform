export interface ValidationTrial {
  trial: string
  drill: string
  metric: string
  referenceDeg: number
  pitchformDeg: number
}

export interface BlandAltmanPoint {
  trial: string
  drill: string
  metric: string
  referenceDeg: number
  pitchformDeg: number
  meanDeg: number
  diffDeg: number
}

export interface ValidationSummary {
  n: number
  maeDeg: number
  rmseDeg: number
  maxAbsErrorDeg: number
  within5DegPct: number
  biasDeg: number
  sdDiffDeg: number
  semDeg: number
  mdc95Deg: number
  upperLoaDeg: number
  lowerLoaDeg: number
  proportionalBiasSlope: number | null
  pearsonR: number | null
  icc21: number | null
  points: BlandAltmanPoint[]
}

export interface StratifiedValidationGroup {
  metric: string
  label: string
  summary: ValidationSummary
}

export interface StratifiedValidationReport {
  overall: ValidationSummary
  byMetric: StratifiedValidationGroup[]
  pooledInflationWarning: string | null
}

export interface CsvParseResult {
  trials: ValidationTrial[]
  skippedRows: number
  warnings: string[]
}

function round2(value: number): number {
  if (!Number.isFinite(value)) return 0
  const r = Math.round(value * 100) / 100
  return Object.is(r, -0) ? 0 : r
}

function round3(value: number): number {
  if (!Number.isFinite(value)) return 0
  const r = Math.round(value * 1000) / 1000
  return Object.is(r, -0) ? 0 : r
}

const METRIC_LABELS: Record<string, string> = {
  fppa_deg: 'Knee Valgus (FPPA)',
  knee_flexion_deg: 'Knee Flexion Depth',
  hip_break_deg: 'Nordic Hip Break',
  trunk_lean_deg: 'Lateral Trunk Lean',
  pelvic_drop_deg: 'Pelvic Obliquity',
}

function formatMetricGroupLabel(metricKey: string): string {
  const mapped = METRIC_LABELS[metricKey]
  if (mapped) return mapped
  return metricKey
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase())
}

/**
 * Full clinical method-comparison suite (PitchForm vs. 2D reference such as Kinovea):
 * MAE, RMSE, Max Error, % within 5 deg, Bias, SD, SEM, MDC95, 95% Bland-Altman LoA,
 * proportional bias slope (diff vs. mean), Pearson r, and absolute-agreement ICC(2,1).
 */
export function computeValidationStats(trials: readonly ValidationTrial[]): ValidationSummary {
  const valid = trials.filter(
    (t) => Number.isFinite(t.referenceDeg) && Number.isFinite(t.pitchformDeg),
  )
  const n = valid.length

  if (n === 0) {
    return {
      n: 0,
      maeDeg: 0,
      rmseDeg: 0,
      maxAbsErrorDeg: 0,
      within5DegPct: 0,
      biasDeg: 0,
      sdDiffDeg: 0,
      semDeg: 0,
      mdc95Deg: 0,
      upperLoaDeg: 0,
      lowerLoaDeg: 0,
      proportionalBiasSlope: null,
      pearsonR: null,
      icc21: null,
      points: [],
    }
  }

  const points: BlandAltmanPoint[] = valid.map((t) => {
    const meanDeg = (t.referenceDeg + t.pitchformDeg) / 2
    const diffDeg = t.pitchformDeg - t.referenceDeg
    return {
      trial: t.trial,
      drill: t.drill,
      metric: t.metric,
      referenceDeg: round2(t.referenceDeg),
      pitchformDeg: round2(t.pitchformDeg),
      meanDeg: round2(meanDeg),
      diffDeg: round2(diffDeg),
    }
  })

  let sumAbs = 0
  let sumSq = 0
  let sumDiff = 0
  let sumRef = 0
  let sumPf = 0
  let maxAbs = 0
  let within5Count = 0

  for (const t of valid) {
    const d = t.pitchformDeg - t.referenceDeg
    const ad = Math.abs(d)
    sumAbs += ad
    sumSq += d * d
    sumDiff += d
    sumRef += t.referenceDeg
    sumPf += t.pitchformDeg
    if (ad > maxAbs) maxAbs = ad
    if (ad <= 5) within5Count += 1
  }

  const mae = sumAbs / n
  const rmse = Math.sqrt(sumSq / n)
  const bias = sumDiff / n
  const meanRef = sumRef / n
  const meanPf = sumPf / n
  const grandMean = (meanRef + meanPf) / 2

  let sumDiffDevSq = 0
  let covSum = 0
  let varRefSum = 0
  let varPfSum = 0
  let ssTargets = 0
  let baCovSum = 0
  let baMeanVarSum = 0

  for (const t of valid) {
    const d = t.pitchformDeg - t.referenceDeg
    const rowMean = (t.referenceDeg + t.pitchformDeg) / 2
    sumDiffDevSq += (d - bias) * (d - bias)

    const dr = t.referenceDeg - meanRef
    const dp = t.pitchformDeg - meanPf
    covSum += dr * dp
    varRefSum += dr * dr
    varPfSum += dp * dp

    const dm = rowMean - grandMean
    ssTargets += 2 * dm * dm
    baCovSum += dm * (d - bias)
    baMeanVarSum += dm * dm
  }

  const sdDiff = n >= 2 ? Math.sqrt(sumDiffDevSq / (n - 1)) : 0
  const sem = sdDiff / Math.SQRT2
  const mdc95 = 1.96 * Math.SQRT2 * sem
  const upperLoa = bias + 1.96 * sdDiff
  const lowerLoa = bias - 1.96 * sdDiff

  const proportionalBiasSlope =
    n >= 3 && baMeanVarSum > 1e-9 ? round3(baCovSum / baMeanVarSum) : null

  let pearsonR: number | null = null
  const rDenom = Math.sqrt(varRefSum * varPfSum)
  if (n >= 2 && rDenom > 1e-9) {
    pearsonR = round3(Math.max(-1, Math.min(1, covSum / rDenom)))
  }

  let icc21: number | null = null
  if (n >= 2) {
    const msR = ssTargets / (n - 1)
    const msC = (n * bias * bias) / 2
    const msE = (sdDiff * sdDiff) / 2
    const iccDenom = msR + msE + (2 / n) * (msC - msE)
    if (iccDenom > 1e-9) {
      icc21 = round3(Math.max(-1, Math.min(1, (msR - msE) / iccDenom)))
    }
  }

  return {
    n,
    maeDeg: round2(mae),
    rmseDeg: round2(rmse),
    maxAbsErrorDeg: round2(maxAbs),
    within5DegPct: round2((within5Count / n) * 100),
    biasDeg: round2(bias),
    sdDiffDeg: round2(sdDiff),
    semDeg: round2(sem),
    mdc95Deg: round2(mdc95),
    upperLoaDeg: round2(upperLoa),
    lowerLoaDeg: round2(lowerLoa),
    proportionalBiasSlope,
    pearsonR,
    icc21,
    points,
  }
}

/**
 * Stratifies validation statistics per unique metric to guard against pooled-range ICC inflation.
 */
export function computeStratifiedValidation(
  trials: readonly ValidationTrial[],
): StratifiedValidationReport {
  const overall = computeValidationStats(trials)
  const grouped = new Map<string, ValidationTrial[]>()

  for (const t of trials) {
    if (!Number.isFinite(t.referenceDeg) || !Number.isFinite(t.pitchformDeg)) continue
    const key = t.metric.trim().toLowerCase() || 'unspecified'
    const list = grouped.get(key)
    if (list) list.push(t)
    else grouped.set(key, [t])
  }

  const byMetric: StratifiedValidationGroup[] = []
  for (const [metric, list] of grouped.entries()) {
    byMetric.push({
      metric,
      label: formatMetricGroupLabel(metric),
      summary: computeValidationStats(list),
    })
  }

  let pooledInflationWarning: string | null = null
  if (byMetric.length > 1) {
    const subIccs = byMetric
      .map((g) => g.summary.icc21)
      .filter((v): v is number => v !== null && Number.isFinite(v))

    if (overall.icc21 !== null && subIccs.length > 0) {
      const minSubIcc = Math.min(...subIccs)
      if (overall.icc21 - minSubIcc >= 0.02) {
        pooledInflationWarning =
          `Pooled ICC(2,1) (${overall.icc21.toFixed(3)}) overstates the lowest stratified metric ICC(2,1) (${minSubIcc.toFixed(3)}) due to combined angle ranges. Report per-metric ICC(2,1) in academic submissions.`
      } else {
        pooledInflationWarning =
          'Multiple heterogeneous metrics are pooled in the combined view. Inspect per-metric tabs for unbiased ICC(2,1) and MDC95 reporting.'
      }
    }
  }

  return { overall, byMetric, pooledInflationWarning }
}

function splitCsvLine(line: string): string[] {
  const cells: string[] = []
  let current = ''
  let inQuotes = false

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"'
        i += 1
      } else {
        inQuotes = !inQuotes
      }
    } else if (ch === ',' && !inQuotes) {
      cells.push(current.trim())
      current = ''
    } else {
      current += ch
    }
  }
  cells.push(current.trim())
  return cells
}

const REF_ALIASES = new Set([
  'reference_deg',
  'kinovea_deg',
  'reference',
  'kinovea',
  'ref_deg',
  'ref',
  'ground_truth',
])

const PF_ALIASES = new Set([
  'pitchform_deg',
  'measured_deg',
  'pitchform',
  'measured',
  'app_deg',
  'predicted',
])

export function parseValidationCsv(csvText: string): CsvParseResult {
  const clean = csvText.replace(/^\uFEFF/, '')
  const rawLines = clean
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#'))

  if (rawLines.length === 0) {
    return { trials: [], skippedRows: 0, warnings: ['CSV file is empty.'] }
  }

  const firstCells = splitCsvLine(rawLines[0])
  const lowerFirst = firstCells.map((c) => c.toLowerCase().replace(/\s+/g, '_'))

  let refIdx = lowerFirst.findIndex((h) => REF_ALIASES.has(h))
  let pfIdx = lowerFirst.findIndex((h) => PF_ALIASES.has(h))
  let trialIdx = lowerFirst.findIndex((h) => h === 'trial' || h === 'id' || h === 'clip')
  let drillIdx = lowerFirst.findIndex((h) => h === 'drill' || h === 'exercise')
  let metricIdx = lowerFirst.findIndex((h) => h === 'metric' || h === 'angle')

  let startRow = 1
  const warnings: string[] = []

  if (refIdx === -1 || pfIdx === -1) {
    const a = Number(firstCells[0])
    const b = Number(firstCells[1])
    if (firstCells.length >= 2 && Number.isFinite(a) && Number.isFinite(b)) {
      refIdx = 0
      pfIdx = 1
      trialIdx = -1
      drillIdx = -1
      metricIdx = -1
      startRow = 0
    } else {
      return {
        trials: [],
        skippedRows: rawLines.length,
        warnings: [
          'Could not find reference_deg and pitchform_deg columns. Download the CSV template to match the expected headers.',
        ],
      }
    }
  }

  const trials: ValidationTrial[] = []
  let skippedRows = 0

  for (let i = startRow; i < rawLines.length; i += 1) {
    const cells = splitCsvLine(rawLines[i])
    const refVal = Number(cells[refIdx])
    const pfVal = Number(cells[pfIdx])

    if (
      cells[refIdx] === undefined ||
      cells[pfIdx] === undefined ||
      cells[refIdx] === '' ||
      cells[pfIdx] === '' ||
      !Number.isFinite(refVal) ||
      !Number.isFinite(pfVal)
    ) {
      skippedRows += 1
      continue
    }

    trials.push({
      trial: trialIdx >= 0 && cells[trialIdx] ? cells[trialIdx] : `T${trials.length + 1}`,
      drill: drillIdx >= 0 && cells[drillIdx] ? cells[drillIdx] : 'unspecified',
      metric: metricIdx >= 0 && cells[metricIdx] ? cells[metricIdx] : 'knee_angle',
      referenceDeg: refVal,
      pitchformDeg: pfVal,
    })
  }

  if (skippedRows > 0) {
    warnings.push(`Skipped ${skippedRows} row(s) with missing or non-numeric angles.`)
  }
  if (trials.length === 0 && warnings.length === 0) {
    warnings.push('CSV contains headers but no valid numeric rows.')
  }

  return { trials, skippedRows, warnings }
}

export const SAMPLE_VALIDATION_TRIALS: readonly ValidationTrial[] = [
  { trial: 'S01', drill: 'single_leg_squat', metric: 'fppa_deg', referenceDeg: 4.2, pitchformDeg: 5.1 },
  { trial: 'S02', drill: 'single_leg_squat', metric: 'fppa_deg', referenceDeg: 8.6, pitchformDeg: 9.8 },
  { trial: 'S03', drill: 'single_leg_squat', metric: 'fppa_deg', referenceDeg: 13.4, pitchformDeg: 12.1 },
  { trial: 'S04', drill: 'single_leg_squat', metric: 'fppa_deg', referenceDeg: 6.1, pitchformDeg: 6.9 },
  { trial: 'S05', drill: 'sidestep_cut', metric: 'fppa_deg', referenceDeg: 11.2, pitchformDeg: 13.0 },
  { trial: 'S06', drill: 'sidestep_cut', metric: 'fppa_deg', referenceDeg: 15.8, pitchformDeg: 14.3 },
  { trial: 'S07', drill: 'drop_landing_lunge', metric: 'knee_flexion_deg', referenceDeg: 44.0, pitchformDeg: 46.5 },
  { trial: 'S08', drill: 'drop_landing_lunge', metric: 'knee_flexion_deg', referenceDeg: 58.5, pitchformDeg: 55.9 },
  { trial: 'S09', drill: 'drop_landing_lunge', metric: 'knee_flexion_deg', referenceDeg: 67.2, pitchformDeg: 69.1 },
  { trial: 'S10', drill: 'drop_landing_lunge', metric: 'knee_flexion_deg', referenceDeg: 51.4, pitchformDeg: 49.8 },
  { trial: 'S11', drill: 'nordic_lower', metric: 'hip_break_deg', referenceDeg: 9.5, pitchformDeg: 10.4 },
  { trial: 'S12', drill: 'nordic_lower', metric: 'hip_break_deg', referenceDeg: 14.5, pitchformDeg: 16.0 },
  { trial: 'S13', drill: 'nordic_lower', metric: 'hip_break_deg', referenceDeg: 21.0, pitchformDeg: 19.6 },
  { trial: 'S14', drill: 'nordic_lower', metric: 'hip_break_deg', referenceDeg: 26.2, pitchformDeg: 27.4 },
]

export function getValidationCsvTemplate(): string {
  const header = 'trial,drill,metric,reference_deg,pitchform_deg'
  const rows = SAMPLE_VALIDATION_TRIALS.map(
    (t) => `${t.trial},${t.drill},${t.metric},${t.referenceDeg},${t.pitchformDeg}`,
  )
  return `${header}\n${rows.join('\n')}\n`
}