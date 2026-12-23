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
  biasDeg: number
  sdDiffDeg: number
  upperLoaDeg: number
  lowerLoaDeg: number
  pearsonR: number | null
  icc21: number | null
  points: BlandAltmanPoint[]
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
      biasDeg: 0,
      sdDiffDeg: 0,
      upperLoaDeg: 0,
      lowerLoaDeg: 0,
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

  for (const t of valid) {
    const d = t.pitchformDeg - t.referenceDeg
    sumAbs += Math.abs(d)
    sumSq += d * d
    sumDiff += d
    sumRef += t.referenceDeg
    sumPf += t.pitchformDeg
  }

  const mae = sumAbs / n
  const rmse = Math.sqrt(sumSq / n)
  const bias = sumDiff / n
  const meanRef = sumRef / n
  const meanPf = sumPf / n

  let sumDiffDevSq = 0
  let covSum = 0
  let varRefSum = 0
  let varPfSum = 0
  const grandMean = (meanRef + meanPf) / 2
  let ssTargets = 0

  for (const t of valid) {
    const d = t.pitchformDeg - t.referenceDeg
    sumDiffDevSq += (d - bias) * (d - bias)

    const dr = t.referenceDeg - meanRef
    const dp = t.pitchformDeg - meanPf
    covSum += dr * dp
    varRefSum += dr * dr
    varPfSum += dp * dp

    const rowMean = (t.referenceDeg + t.pitchformDeg) / 2
    ssTargets += 2 * (rowMean - grandMean) * (rowMean - grandMean)
  }

  const sdDiff = n >= 2 ? Math.sqrt(sumDiffDevSq / (n - 1)) : 0
  const upperLoa = bias + 1.96 * sdDiff
  const lowerLoa = bias - 1.96 * sdDiff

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
    biasDeg: round2(bias),
    sdDiffDeg: round2(sdDiff),
    upperLoaDeg: round2(upperLoa),
    lowerLoaDeg: round2(lowerLoa),
    pearsonR,
    icc21,
    points,
  }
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
  { trial: 'S11', drill: 'nordic_lower', metric: 'hip_break_deg', referenceDeg: 14.5, pitchformDeg: 16.0 },
  { trial: 'S12', drill: 'nordic_lower', metric: 'hip_break_deg', referenceDeg: 21.0, pitchformDeg: 19.6 },
]

export function getValidationCsvTemplate(): string {
  const header = 'trial,drill,metric,reference_deg,pitchform_deg'
  const rows = SAMPLE_VALIDATION_TRIALS.map(
    (t) => `${t.trial},${t.drill},${t.metric},${t.referenceDeg},${t.pitchformDeg}`,
  )
  return `${header}\n${rows.join('\n')}\n`
}