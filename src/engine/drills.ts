import { computeLimbSymmetryIndex, round1 } from './metrics'
import type { DetectedRepDetail } from './repDetector'
import type {
  CameraPlane,
  DrillConfig,
  DrillId,
  MetricFinding,
  MetricTier,
} from '../types/report'

export const DRILLS: readonly DrillConfig[] = [
  {
    id: 'single_leg_squat',
    label: 'Single-Leg Squat',
    shortLabel: 'SL Squat',
    recommendedPlane: 'frontal',
    recommendedFps: '30–60 fps',
    framingHint: 'Phone ~2.5 m away, hips to ankles visible',
  },
  {
    id: 'drop_landing_lunge',
    label: 'Drop Landing / Reverse Lunge',
    shortLabel: 'Drop / Lunge',
    recommendedPlane: 'frontal',
    recommendedFps: '60–240 fps',
    framingHint: 'Face camera straight on, full body framed',
  },
  {
    id: 'nordic_lower',
    label: 'Nordic Hamstring Lower',
    shortLabel: 'Nordic Lower',
    recommendedPlane: 'sagittal',
    recommendedFps: '30–60 fps',
    framingHint: 'Film perpendicular from the side at hip height',
  },
  {
    id: 'sidestep_cut',
    label: '45°–90° Sidestep Cut',
    shortLabel: 'Sidestep Cut',
    recommendedPlane: 'frontal',
    recommendedFps: '120–240 fps',
    framingHint: 'Use slow-mo upload; step frame-by-frame at plant',
  },
]

export function getDrillConfig(id: DrillId): DrillConfig {
  return DRILLS.find((d) => d.id === id) ?? DRILLS[0]
}

function tierHighIsBad(value: number, solidMax: number, watchMax: number): MetricTier {
  if (value <= solidMax) return 'solid'
  if (value <= watchMax) return 'watch'
  return 'needs_work'
}

function tierLowIsBad(value: number, solidMin: number, watchMin: number): MetricTier {
  if (value >= solidMin) return 'solid'
  if (value >= watchMin) return 'watch'
  return 'needs_work'
}

function mean(values: readonly number[]): number | null {
  if (values.length === 0) return null
  return values.reduce((acc, v) => acc + v, 0) / values.length
}

function maxOf(values: readonly number[]): number | null {
  if (values.length === 0) return null
  return values.reduce((acc, v) => (v > acc ? v : acc), values[0])
}

export function buildDrillMetrics(
  reps: readonly DetectedRepDetail[],
  drill: DrillId,
  cameraPlane: CameraPlane,
): MetricFinding[] {
  if (reps.length === 0) return []

  const findings: MetricFinding[] = []

  // 1. Frontal-plane knee valgus shift (FPPA excursion)
  if (cameraPlane === 'frontal' && drill !== 'nordic_lower') {
    const valgusValues = reps
      .map((r) => r.summary.fppaExcursionDeg)
      .filter((v): v is number => v !== null)
    const worstValgus = maxOf(valgusValues)
    if (worstValgus !== null) {
      const solidMax = drill === 'sidestep_cut' ? 7 : 6
      const watchMax = drill === 'sidestep_cut' ? 11 : 10
      const tier = tierHighIsBad(worstValgus, solidMax, watchMax)
      findings.push({
        id: 'fppa_excursion',
        label: 'Peak Knee Valgus Shift (FPPA)',
        value: round1(worstValgus),
        unit: 'deg',
        tier,
        note:
          tier === 'solid'
            ? 'Knee tracked cleanly over the midfoot with minimal inward collapse.'
            : tier === 'watch'
              ? 'Mild inward knee drift at peak load; reinforce hip external-rotation control.'
              : 'Pronounced inward knee collapse (>10 deg excursion) during loading phase.',
      })
    }

    // 2. Lateral trunk lean
    const trunkValues = reps
      .map((r) => r.summary.lateralTrunkLeanDeg)
      .filter((v): v is number => v !== null)
    const worstTrunk = maxOf(trunkValues)
    if (worstTrunk !== null) {
      const tier = tierHighIsBad(worstTrunk, 8, 13)
      findings.push({
        id: 'lateral_trunk_lean',
        label: 'Lateral Trunk Lean',
        value: round1(worstTrunk),
        unit: 'deg',
        tier,
        note:
          tier === 'solid'
            ? 'Torso stayed stacked over pelvis through the rep.'
            : tier === 'watch'
              ? 'Slight side torso sway over the planted leg.'
              : 'Heavy lateral trunk lean shifts ground force outward across the knee.',
      })
    }

    // 3. Frontal hip-drop depth (compression %)
    const dropValues = reps
      .map((r) => r.hipDropPct)
      .filter((v): v is number => v !== null)
    const avgDrop = mean(dropValues)
    if (avgDrop !== null) {
      const tier = tierLowIsBad(avgDrop, 24, 17)
      findings.push({
        id: 'hip_drop_depth',
        label: 'Landing / Squat Depth (Hip Drop)',
        value: round1(avgDrop),
        unit: 'pct',
        tier,
        note:
          tier === 'solid'
            ? 'Consistent lowering depth to absorb load through hips and knees.'
            : tier === 'watch'
              ? 'Moderate depth; sink slightly softer into the hips on contact.'
              : 'Shallow/stiff absorption pattern — increase hip and knee bend.',
      })
    }

    // 4. Observable 2D frontal cut screening score (0..6, higher = more flags)
    if (drill === 'sidestep_cut') {
      let flags = 0
      if (worstValgus !== null) {
        if (worstValgus > 11) flags += 2
        else if (worstValgus > 7) flags += 1
      }
      if (worstTrunk !== null) {
        if (worstTrunk > 13) flags += 2
        else if (worstTrunk > 8) flags += 1
      }
      const widePlant = maxOf(
        reps.map((r) => r.peakStanceWidthRatio).filter((v): v is number => v !== null),
      )
      if (widePlant !== null) {
        if (widePlant > 1.8) flags += 2
        else if (widePlant > 1.45) flags += 1
      }
      const tier = tierHighIsBad(flags, 1, 3)
      findings.push({
        id: 'cut_frontal_score',
        label: '2D Frontal Cut Flags (CMAS Subset)',
        value: flags,
        unit: 'score',
        tier,
        note: 'Scores observable frontal-plane cut mechanics (0–6); rotational items require multi-angle capture.',
      })
    }
  }

  // 5. Sagittal knee flexion depth
  if (cameraPlane === 'sagittal' && drill !== 'nordic_lower') {
    const flexValues = reps
      .map((r) => r.summary.peakKneeFlexionDeg)
      .filter((v): v is number => v !== null)
    const avgFlex = mean(flexValues)
    if (avgFlex !== null) {
      const tier = tierLowIsBad(avgFlex, 60, 48)
      findings.push({
        id: 'peak_knee_flexion',
        label: 'Peak Knee Flexion Depth',
        value: round1(avgFlex),
        unit: 'deg',
        tier,
        note:
          tier === 'solid'
            ? 'Soft, deep knee bend absorbs impact smoothly.'
            : tier === 'watch'
              ? 'Slightly stiff landing angle; aim for >=60 deg knee flexion.'
              : 'Stiff landing (<48 deg flexion) elevates quad-dominant joint load.',
      })
    }
  }

  // 6. Nordic Hamstring Lower metrics
  if (drill === 'nordic_lower') {
    const tempos = reps
      .map((r) => r.summary.tempoDegPerSec)
      .filter((v): v is number => v !== null)
    const avgTempo = mean(tempos)
    if (avgTempo !== null) {
      const tier = tierHighIsBad(avgTempo, 30, 42)
      findings.push({
        id: 'nordic_tempo',
        label: 'Eccentric Lowering Speed',
        value: round1(avgTempo),
        unit: 'deg_per_s',
        tier,
        note:
          tier === 'solid'
            ? 'Controlled eccentric hamstring descent (<=30 deg/s).'
            : tier === 'watch'
              ? 'Slightly fast drop; aim for a steady 3-second lowering count.'
              : 'Rapid uncontrolled drop — reduce range or use band assistance to slow tempo.',
      })
    }

    const hipBreaks = reps
      .map((r) => r.nordicHipBreakDeg)
      .filter((v): v is number => v !== null)
    const worstBreak = maxOf(hipBreaks)
    if (worstBreak !== null) {
      const tier = tierHighIsBad(worstBreak, 12, 20)
      findings.push({
        id: 'nordic_hip_break',
        label: 'Hip-Hinge Break Angle',
        value: round1(worstBreak),
        unit: 'deg',
        tier,
        note:
          tier === 'solid'
            ? 'Hips stayed locked in a straight knee-to-shoulder plank.'
            : tier === 'watch'
              ? 'Slight hip hinge crept in near the bottom; squeeze glutes.'
              : 'Noticeable hip break reduces hamstring eccentric tension.',
      })
    }
  }

  // 7. Bilateral Limb Symmetry Index (only when both left and right reps exist)
  const leftReps = reps.filter((r) => r.summary.side === 'left')
  const rightReps = reps.filter((r) => r.summary.side === 'right')
  if (leftReps.length > 0 && rightReps.length > 0) {
    const leftMetric =
      cameraPlane === 'sagittal'
        ? mean(leftReps.map((r) => r.summary.peakKneeFlexionDeg).filter((v): v is number => v !== null))
        : mean(leftReps.map((r) => r.hipDropPct).filter((v): v is number => v !== null))
    const rightMetric =
      cameraPlane === 'sagittal'
        ? mean(rightReps.map((r) => r.summary.peakKneeFlexionDeg).filter((v): v is number => v !== null))
        : mean(rightReps.map((r) => r.hipDropPct).filter((v): v is number => v !== null))

    const lsi = computeLimbSymmetryIndex(leftMetric, rightMetric)
    if (lsi !== null) {
      const tier = tierLowIsBad(lsi, 90, 82)
      findings.push({
        id: 'limb_symmetry_index',
        label: 'Left vs. Right Symmetry (LSI)',
        value: round1(lsi),
        unit: 'pct',
        tier,
        note:
          tier === 'solid'
            ? 'Balanced left-to-right movement symmetry (>=90%).'
            : tier === 'watch'
              ? 'Mild side-to-side imbalance; add extra control reps on the weaker side.'
              : 'Clear left/right asymmetry (<82% LSI); prioritize unilateral strength balance.',
      })
    }
  }

  return findings
}

export function buildPrescription(
  findings: readonly MetricFinding[],
  drill: DrillId,
  repsAnalyzed: number,
): { immediateCue: string; drills: string[] } {
  if (repsAnalyzed === 0 || findings.length === 0) {
    return {
      immediateCue:
        'No complete rep detected — step back so hips, knees, and ankles stay framed and perform one full controlled rep.',
      drills: [
        'Re-record perpendicular to the camera with fitted shorts and clear lighting',
        'For fast cuts or drops, scan at 0.25x playback speed',
      ],
    }
  }

  const flagged = findings.filter((f) => f.tier !== 'solid')
  if (flagged.length === 0) {
    return {
      immediateCue: `Clean ${getDrillConfig(drill).shortLabel} mechanics across all tracked metrics — maintain this control as speed increases.`,
      drills: [
        'FIFA 11+ Part 2 progression (single-leg balance & soft landings)',
        'Progress gradually from controlled tempo to match-pace deceleration sticks',
      ],
    }
  }

  // Prioritize needs_work before watch
  const sorted = [...flagged].sort((a, b) =>
    a.tier === b.tier ? 0 : a.tier === 'needs_work' ? -1 : 1,
  )
  const primary = sorted[0]

  const cueMap: Record<string, string> = {
    fppa_excursion: 'Drive your kneecap over your second/third toe — stop the knee from caving inward on load.',
    lateral_trunk_lean: 'Keep your chest stacked tall over your planted hip instead of leaning sideways.',
    peak_knee_flexion: 'Land quieter and sink deeper into your hips and knees (target >=60 deg bend).',
    hip_drop_depth: 'Absorb the landing through a softer hip-and-knee bend rather than locking out stiff.',
    cut_frontal_score: 'Brake earlier on the penultimate step and keep your plant foot closer under your hip.',
    nordic_tempo: 'Slow the descent to a steady 3-second count before catching yourself.',
    nordic_hip_break: 'Lock glutes and brace your core so shoulders, hips, and knees stay in one straight line.',
    limb_symmetry_index: 'Match depth and knee alignment on your weaker leg before adding speed.',
  }

  const drillMap: Record<string, string> = {
    fppa_excursion: 'Mini-band lateral monster walks + slow single-leg squat mirror reps (3x8/side)',
    lateral_trunk_lean: 'Single-leg RDL with pause + side plank hip abductions (3x30s/side)',
    peak_knee_flexion: 'FIFA 11+ soft box drop-and-stick landings (3x6 reps, hold 2s at bottom)',
    hip_drop_depth: 'Tempo split-squat lowers (3s down) + quiet pogo landing sticks (3x6)',
    cut_frontal_score: '45-deg decelerate-and-stick penultimate-step drill (3x5/side)',
    nordic_tempo: 'Band-assisted 3-second eccentric Nordic lowers (2x5 reps, 2x/week)',
    nordic_hip_break: 'Glute bridge march + short-range straight-hip Nordic holds (3x6)',
    limb_symmetry_index: 'Start unilateral sets on the weaker side and match reps strictly (3x8)',
  }

  const drills: string[] = []
  for (const item of sorted) {
    const rec = drillMap[item.id]
    if (rec && !drills.includes(rec)) {
      drills.push(rec)
    }
    if (drills.length >= 3) break
  }

  return {
    immediateCue: cueMap[primary.id] ?? 'Focus on slow, controlled joint alignment through peak load.',
    drills: drills.length > 0 ? drills : ['FIFA 11+ neuromuscular warm-up (2–3x per week)'],
  }
}