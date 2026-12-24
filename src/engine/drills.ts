import { computeLimbSymmetryIndex, round1 } from './metrics'
import type { DetectedRepDetail } from './repDetector'
import type {
  CameraPlane,
  DrillConfig,
  DrillId,
  LessCheckItem,
  MetricFinding,
  MetricTier,
} from '../types/report'

export const DRILLS: readonly DrillConfig[] = [
  {
    id: 'single_leg_squat',
    label: 'Single-Leg Squat',
    shortLabel: 'SL Squat',
    recommendedPlane: 'frontal',
    recommendedFps: '30-60 fps',
    framingHint: 'Phone ~2.5 m away, hips to ankles framed straight on',
  },
  {
    id: 'drop_vertical_jump',
    label: 'Drop Vertical Jump (Modified LESS)',
    shortLabel: 'DVJ / LESS',
    recommendedPlane: 'frontal',
    recommendedFps: '120-240 fps',
    framingHint: '30 cm box drop; frontal for valgus/stance, sagittal for stiffness',
  },
  {
    id: 'drop_landing_lunge',
    label: 'Drop Landing / Reverse Lunge',
    shortLabel: 'Drop / Lunge',
    recommendedPlane: 'frontal',
    recommendedFps: '60-240 fps',
    framingHint: 'Face camera straight on or pure side profile',
  },
  {
    id: 'sidestep_cut',
    label: '45-90 deg Sidestep Cut',
    shortLabel: 'Sidestep Cut',
    recommendedPlane: 'frontal',
    recommendedFps: '120-240 fps',
    framingHint: 'Upload slow-mo clip; plant step centered in frame',
  },
  {
    id: 'nordic_lower',
    label: 'Nordic Hamstring Lower',
    shortLabel: 'Nordic Lower',
    recommendedPlane: 'sagittal',
    recommendedFps: '30-60 fps',
    framingHint: 'Film perpendicular from the side at hip height',
  },
  {
    id: 'sprint_deceleration',
    label: 'Sprint Deceleration (Braking)',
    shortLabel: 'Deceleration',
    recommendedPlane: 'sagittal',
    recommendedFps: '120-240 fps',
    framingHint: 'Pure side profile capturing final 2 braking steps',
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
  return values.length > 0 ? values.reduce((a, b) => a + b, 0) / values.length : null
}

function maxOf(values: readonly number[]): number | null {
  return values.length > 0 ? values.reduce((a, b) => (b > a ? b : a), values[0]) : null
}

export function buildLessChecklist(
  reps: readonly DetectedRepDetail[],
  cameraPlane: CameraPlane,
): LessCheckItem[] {
  if (reps.length === 0) return []
  const items: LessCheckItem[] = []

  if (cameraPlane === 'frontal') {
    const worstValgus = maxOf(
      reps.map((r) => r.summary.fppaExcursionDeg).filter((v): v is number => v !== null),
    )
    if (worstValgus !== null) {
      items.push({
        id: 'less_medial_knee',
        label: 'Medial Knee Control (FPPA Shift <= 8 deg)',
        passed: worstValgus <= 8,
        valueText: `${round1(worstValgus).toFixed(1)} deg`,
      })
    }

    const worstTrunk = maxOf(
      reps.map((r) => r.summary.lateralTrunkLeanDeg).filter((v): v is number => v !== null),
    )
    if (worstTrunk !== null) {
      items.push({
        id: 'less_trunk_alignment',
        label: 'Frontal Trunk Stack (<= 8 deg lateral lean)',
        passed: worstTrunk <= 8,
        valueText: `${round1(worstTrunk).toFixed(1)} deg`,
      })
    }

    const stance = mean(
      reps.map((r) => r.peakStanceWidthRatio).filter((v): v is number => v !== null),
    )
    if (stance !== null) {
      items.push({
        id: 'less_stance_width',
        label: 'Landing Stance Width (0.75-1.45x shoulder width)',
        passed: stance >= 0.75 && stance <= 1.45,
        valueText: `${round1(stance).toFixed(2)}x`,
      })
    }

    const drop = mean(reps.map((r) => r.hipDropPct).filter((v): v is number => v !== null))
    if (drop !== null) {
      items.push({
        id: 'less_absorption_depth',
        label: 'Soft Bilateral Absorption (>= 22% hip drop)',
        passed: drop >= 22,
        valueText: `${round1(drop).toFixed(1)}%`,
      })
    }
  } else {
    const icFlex = mean(reps.map((r) => r.icKneeFlexionDeg).filter((v): v is number => v !== null))
    if (icFlex !== null) {
      items.push({
        id: 'less_ic_flexion',
        label: 'Knee Flexion at Initial Contact (>= 30 deg)',
        passed: icFlex >= 30,
        valueText: `${round1(icFlex).toFixed(1)} deg`,
      })
    }
    const peakFlex = mean(
      reps.map((r) => r.summary.peakKneeFlexionDeg).filter((v): v is number => v !== null),
    )
    if (peakFlex !== null) {
      items.push({
        id: 'less_peak_flexion',
        label: 'Peak Landing Flexion Depth (>= 60 deg)',
        passed: peakFlex >= 60,
        valueText: `${round1(peakFlex).toFixed(1)} deg`,
      })
    }
  }

  return items
}

export function buildDrillMetrics(
  reps: readonly DetectedRepDetail[],
  drill: DrillId,
  cameraPlane: CameraPlane,
): MetricFinding[] {
  if (reps.length === 0) return []
  const findings: MetricFinding[] = []

  if (cameraPlane === 'frontal' && drill !== 'nordic_lower') {
    const worstValgus = maxOf(
      reps.map((r) => r.summary.fppaExcursionDeg).filter((v): v is number => v !== null),
    )
    if (worstValgus !== null) {
      const solidMax = drill === 'sidestep_cut' ? 7 : 6
      const watchMax = drill === 'sidestep_cut' ? 11 : 10
      const tier = tierHighIsBad(worstValgus, solidMax, watchMax)
      findings.push({
        id: 'fppa_excursion',
        label: 'Peak Knee Valgus Shift (IC -> Peak)',
        value: round1(worstValgus),
        unit: 'deg',
        tier,
        note:
          tier === 'solid'
            ? 'Knee tracked cleanly over midfoot from initial contact to peak load.'
            : tier === 'watch'
              ? 'Mild inward knee drift at peak load; reinforce hip external-rotation control.'
              : 'Pronounced inward knee collapse (>10 deg excursion) during loading phase.',
      })
    }

    if (drill === 'sidestep_cut' || drill === 'drop_vertical_jump' || drill === 'drop_landing_lunge') {
      const worstBurst = maxOf(
        reps
          .map((r) => r.summary.fppa40MsExcursionDeg)
          .filter((v): v is number => typeof v === 'number' && Number.isFinite(v)),
      )
      if (worstBurst !== null) {
        const tier = tierHighIsBad(worstBurst, 3.5, 6.5)
        findings.push({
          id: 'fppa_40ms_burst',
          label: 'Early 0-40 ms Valgus Burst',
          value: round1(worstBurst),
          unit: 'deg',
          tier,
          note:
            tier === 'solid'
              ? 'Stable knee alignment through the critical first 40 ms post-contact window.'
              : tier === 'watch'
                ? 'Early inward drift inside 0-40 ms; cue glute/ankle pre-activation before touchdown.'
                : 'Rapid early inward buckling inside the 40 ms ACL loading window.',
        })
      }

      const worstVel = maxOf(
        reps
          .map((r) => r.summary.peakValgusVelocityDegPerSec)
          .filter((v): v is number => typeof v === 'number' && Number.isFinite(v)),
      )
      if (worstVel !== null) {
        const tier = tierHighIsBad(worstVel, 85, 145)
        findings.push({
          id: 'valgus_velocity',
          label: 'Peak Valgus Collapse Rate',
          value: round1(worstVel),
          unit: 'deg_per_s',
          tier,
          note:
            tier === 'solid'
              ? 'Controlled frontal-plane angular velocity through ground contact.'
              : tier === 'watch'
                ? 'Elevated inward knee collapse speed during early braking.'
                : 'High-velocity medial buckling spike; prioritize stiff landing deceleration control.',
        })
      }
    }

    let worstTrunkRep: DetectedRepDetail | null = null
    for (const r of reps) {
      const lean = r.summary.lateralTrunkLeanDeg
      if (lean !== null && (worstTrunkRep === null || lean > (worstTrunkRep.summary.lateralTrunkLeanDeg ?? -1))) {
        worstTrunkRep = r
      }
    }
    if (worstTrunkRep && worstTrunkRep.summary.lateralTrunkLeanDeg !== null) {
      const worstTrunk = worstTrunkRep.summary.lateralTrunkLeanDeg
      const dir = worstTrunkRep.summary.trunkLeanDirection
      const dirNote =
        dir === 'ipsilateral'
          ? ' (Ipsilateral - leaning over planted knee).'
          : dir === 'contralateral'
            ? ' (Contralateral - leaning away from planted knee).'
            : '.'
      const tier = tierHighIsBad(worstTrunk, 8, 13)
      findings.push({
        id: 'lateral_trunk_lean',
        label: 'Lateral Trunk Lean',
        value: round1(worstTrunk),
        unit: 'deg',
        tier,
        note:
          tier === 'solid'
            ? `Torso stayed stacked over pelvis through the rep${dirNote}`
            : tier === 'watch'
              ? `Slight lateral torso sway${dirNote}`
              : `Heavy lateral trunk lean shifts ground force outward across the knee${dirNote}`,
      })
    }

    if (drill === 'single_leg_squat') {
      const worstPelvicDrop = maxOf(
        reps
          .map((r) => r.summary.pelvicDropDeg)
          .filter((v): v is number => typeof v === 'number' && Number.isFinite(v)),
      )
      if (worstPelvicDrop !== null) {
        const tier = tierHighIsBad(worstPelvicDrop, 6, 10)
        findings.push({
          id: 'pelvic_drop',
          label: 'Pelvic Obliquity (Trendelenburg)',
          value: round1(worstPelvicDrop),
          unit: 'deg',
          tier,
          note:
            tier === 'solid'
              ? 'Level pelvis under single-leg load (strong glute medius stabilization).'
              : tier === 'watch'
                ? 'Mild contralateral hip drop; reinforce lateral hip stability.'
                : 'Marked pelvic drop (>10 deg) contributing to downstream knee valgus.',
        })
      }
    }

    const avgDrop = mean(reps.map((r) => r.hipDropPct).filter((v): v is number => v !== null))
    if (avgDrop !== null) {
      const tier = tierLowIsBad(avgDrop, 24, 17)
      findings.push({
        id: 'hip_drop_depth',
        label: 'Scale-Invariant Absorption Depth',
        value: round1(avgDrop),
        unit: 'pct',
        tier,
        note:
          tier === 'solid'
            ? 'Consistent hip-and-knee lowering depth (zoom-invariant shoulder normalization).'
            : tier === 'watch'
              ? 'Moderate depth; sink slightly softer into the hips on contact.'
              : 'Shallow/stiff absorption pattern - increase hip and knee bend.',
      })
    }

    if (drill === 'sidestep_cut') {
      const worstPlantOffset = maxOf(
        reps.map((r) => r.plantFootOffsetRatio).filter((v): v is number => v !== null),
      )
      const worstTrunkVal = worstTrunkRep?.summary.lateralTrunkLeanDeg ?? null
      let flags = 0
      if (worstValgus !== null) {
        if (worstValgus > 11) flags += 2
        else if (worstValgus > 7) flags += 1
      }
      if (worstTrunkVal !== null) {
        if (worstTrunkVal > 13) flags += 2
        else if (worstTrunkVal > 8) flags += 1
      }
      if (worstPlantOffset !== null) {
        if (worstPlantOffset > 1.05) flags += 2
        else if (worstPlantOffset > 0.78) flags += 1
      }
      const tier = tierHighIsBad(flags, 1, 3)
      findings.push({
        id: 'cut_frontal_score',
        label: '2D Frontal Cut Flags (CMAS Subset)',
        value: flags,
        unit: 'score',
        tier,
        note:
          worstPlantOffset !== null
            ? `Observable frontal cut mechanics (0-6); peak pelvis-to-plant offset ${round1(worstPlantOffset).toFixed(2)}x shoulder width.`
            : 'Scores observable frontal-plane cut mechanics (0-6); rotational items require multi-angle capture.',
      })
    }
  }

  if (cameraPlane === 'sagittal' && drill !== 'nordic_lower') {
    const avgFlex = mean(
      reps.map((r) => r.summary.peakKneeFlexionDeg).filter((v): v is number => v !== null),
    )
    if (avgFlex !== null) {
      const solidMin = drill === 'sprint_deceleration' ? 55 : 60
      const watchMin = drill === 'sprint_deceleration' ? 45 : 48
      const tier = tierLowIsBad(avgFlex, solidMin, watchMin)
      findings.push({
        id: 'peak_knee_flexion',
        label:
          drill === 'sprint_deceleration'
            ? 'Braking Knee Absorption Depth'
            : 'Peak Knee Flexion Depth',
        value: round1(avgFlex),
        unit: 'deg',
        tier,
        note:
          tier === 'solid'
            ? 'Soft, deep knee bend absorbs impact smoothly.'
            : tier === 'watch'
              ? `Slightly stiff angle; aim for >=${solidMin} deg knee flexion.`
              : `Stiff landing (<${watchMin} deg flexion) elevates quad-dominant joint shear.`,
      })
    }
  }

  if (drill === 'drop_vertical_jump' || drill === 'sidestep_cut' || drill === 'sprint_deceleration') {
    const avgGct = mean(
      reps
        .map((r) => r.summary.groundContactMs)
        .filter((v): v is number => typeof v === 'number' && v > 0),
    )
    if (avgGct !== null) {
      const tier = tierHighIsBad(avgGct, 360, 520)
      findings.push({
        id: 'ground_contact_time',
        label: 'Mean Ground Contact Window',
        value: round1(avgGct),
        unit: 'ms',
        tier,
        note:
          tier === 'solid'
            ? 'Crisp reactive ground contact duration.'
            : 'Extended contact window - track alongside flexion depth to balance absorption and stiffness.',
      })
    }
  }

  if (drill === 'nordic_lower') {
    const avgTempo = mean(
      reps.map((r) => r.summary.tempoDegPerSec).filter((v): v is number => v !== null),
    )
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
              : 'Rapid uncontrolled drop - reduce range or use band assistance to slow tempo.',
      })
    }

    const worstBreak = maxOf(
      reps.map((r) => r.nordicHipBreakDeg).filter((v): v is number => v !== null),
    )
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
        'No complete rep detected - step back so hips, knees, and ankles stay framed and perform one full controlled rep.',
      drills: [
        'Re-record perpendicular to the camera with fitted shorts and clear lighting',
        'Verify Frontal vs. Sagittal plane toggle matches your camera angle',
      ],
    }
  }

  const flagged = findings.filter((f) => f.tier !== 'solid')
  if (flagged.length === 0) {
    return {
      immediateCue: `Clean ${getDrillConfig(drill).shortLabel} mechanics across all tracked metrics - maintain this control as speed increases.`,
      drills: [
        'FIFA 11+ Part 2 progression (single-leg balance & soft landings)',
        'Progress gradually from controlled tempo to match-pace deceleration sticks',
      ],
    }
  }

  const sorted = [...flagged].sort((a, b) =>
    a.tier === b.tier ? 0 : a.tier === 'needs_work' ? -1 : 1,
  )
  const primary = sorted[0]

  const cueMap: Record<string, string> = {
    fppa_excursion: 'Drive your kneecap over your second/third toe - stop the knee from caving inward on load.',
    fppa_40ms_burst: 'Pre-activate glutes and stiffen ankle alignment before footstrike to control the first 40 ms.',
    valgus_velocity: 'Control the initial deceleration brake - resist sudden inward knee snap at contact.',
    pelvic_drop: 'Keep both hip crests level like a spirit level throughout single-leg stance.',
    lateral_trunk_lean: 'Keep your chest stacked tall over your planted hip instead of leaning sideways.',
    peak_knee_flexion: 'Land quieter and sink deeper into your hips and knees (target >=60 deg bend).',
    hip_drop_depth: 'Absorb the landing through a softer hip-and-knee bend rather than locking out stiff.',
    cut_frontal_score: 'Brake earlier on the penultimate step and keep your plant foot closer under your hip.',
    nordic_tempo: 'Slow the descent to a steady 3-second count before catching yourself.',
    nordic_hip_break: 'Lock glutes and brace your core so shoulders, hips, and knees stay in one straight line.',
    limb_symmetry_index: 'Match depth and knee alignment on your weaker leg before adding speed.',
    ground_contact_time: 'Stay light on the forefoot and transition crisply without collapsing into the heel.',
  }

  const drillMap: Record<string, string> = {
    fppa_excursion: 'Mini-band lateral monster walks + slow single-leg squat mirror reps (3x8/side)',
    fppa_40ms_burst: 'Snap-down single-leg landing sticks from low height (3x6/side, hold 2s)',
    valgus_velocity: 'Eccentric step-down taps with band pull cueing external rotation (3x8/side)',
    pelvic_drop: 'Weighted hip hikes on step + banded single-leg glute bridge holds (3x10/side)',
    lateral_trunk_lean: 'Single-leg RDL with pause + side plank hip abductions (3x30s/side)',
    peak_knee_flexion: 'FIFA 11+ soft box drop-and-stick landings (3x6 reps, hold 2s at bottom)',
    hip_drop_depth: 'Tempo split-squat lowers (3s down) + quiet pogo landing sticks (3x6)',
    cut_frontal_score: '45-deg decelerate-and-stick penultimate-step drill (3x5/side)',
    nordic_tempo: 'Band-assisted 3-second eccentric Nordic lowers (2x5 reps, 2x/week)',
    nordic_hip_break: 'Glute bridge march + short-range straight-hip Nordic holds (3x6)',
    limb_symmetry_index: 'Start unilateral sets on the weaker side and match reps strictly (3x8)',
    ground_contact_time: 'Reactive pogo hops into controlled single-leg stick (3x6)',
  }

  const drills: string[] = []
  for (const item of sorted) {
    const rec = drillMap[item.id]
    if (rec && !drills.includes(rec)) drills.push(rec)
    if (drills.length >= 3) break
  }

  return {
    immediateCue: cueMap[primary.id] ?? 'Focus on slow, controlled joint alignment through peak load.',
    drills: drills.length > 0 ? drills : ['FIFA 11+ neuromuscular warm-up (2-3x per week)'],
  }
}