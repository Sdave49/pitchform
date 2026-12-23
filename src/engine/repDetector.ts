import { round1 } from './metrics'
import type { FrameKinematics } from './metrics'
import type { CameraPlane, DrillId, RepSummary } from '../types/report'

export interface DetectedRepDetail {
  summary: RepSummary
  startFrameIndex: number
  peakFrameIndex: number
  endFrameIndex: number
  hipDropPct: number | null
  nordicHipBreakDeg: number | null
  peakStanceWidthRatio: number | null
}

interface PhaseThresholds {
  enter: number
  exit: number
  minPeak: number
  minDurationMs: number
  minPeakLeadMs: number
  minInterRepGapMs: number
  allowOpenEndedClose: boolean
}

function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)))
  return sorted[idx]
}

function median(values: readonly number[]): number | null {
  return percentile(values, 0.5)
}

function computeBaselineLegSpan(frames: readonly FrameKinematics[]): number | null {
  const spans: number[] = []
  for (const f of frames) {
    if (f.leftLegSpanY !== null && f.rightLegSpanY !== null) {
      spans.push(Math.max(f.leftLegSpanY, f.rightLegSpanY))
    } else if (f.leftLegSpanY !== null) {
      spans.push(f.leftLegSpanY)
    } else if (f.rightLegSpanY !== null) {
      spans.push(f.rightLegSpanY)
    }
  }
  return percentile(spans, 0.9)
}

function computeFrontalCompressionSeries(
  frames: readonly FrameKinematics[],
  baselineLegSpan: number | null,
): Array<number | null> {
  if (baselineLegSpan === null || baselineLegSpan <= 0.02) {
    return frames.map(() => null)
  }
  return frames.map((f) => {
    let activeSpan: number | null = null
    if (f.leftLegSpanY !== null && f.rightLegSpanY !== null) {
      // Lower ankle (larger y) represents the planted leg during single-leg tasks
      if (f.leftAnkleY !== null && f.rightAnkleY !== null && Math.abs(f.leftAnkleY - f.rightAnkleY) > baselineLegSpan * 0.04) {
        activeSpan = f.leftAnkleY > f.rightAnkleY ? f.leftLegSpanY : f.rightLegSpanY
      } else {
        activeSpan = (f.leftLegSpanY + f.rightLegSpanY) / 2
      }
    } else {
      activeSpan = f.leftLegSpanY ?? f.rightLegSpanY
    }

    if (activeSpan === null) return null
    return Math.max(0, (1 - activeSpan / baselineLegSpan) * 100)
  })
}

function getThresholds(drill: DrillId, cameraPlane: CameraPlane): PhaseThresholds {
  if (drill === 'nordic_lower') {
    return {
      enter: 15,
      exit: 10,
      minPeak: 25,
      minDurationMs: 250,
      minPeakLeadMs: 200,
      minInterRepGapMs: 250,
      allowOpenEndedClose: true,
    }
  }

  if (cameraPlane === 'sagittal') {
    return {
      enter: 24,
      exit: 18,
      minPeak: 30,
      minDurationMs: 200,
      minPeakLeadMs: 100,
      minInterRepGapMs: 180,
      allowOpenEndedClose: drill === 'sidestep_cut',
    }
  }

  // Frontal view: jump-invariant hip-to-ankle compression (%)
  if (drill === 'sidestep_cut') {
    return {
      enter: 9,
      exit: 5,
      minPeak: 14,
      minDurationMs: 120,
      minPeakLeadMs: 60,
      minInterRepGapMs: 180,
      allowOpenEndedClose: true,
    }
  }

  return {
    enter: 10,
    exit: 6,
    minPeak: 15,
    minDurationMs: 220,
    minPeakLeadMs: 100,
    minInterRepGapMs: 200,
    allowOpenEndedClose: false,
  }
}

function inferRepSide(
  frames: readonly FrameKinematics[],
  startIdx: number,
  peakIdx: number,
  drill: DrillId,
  baselineLegSpan: number | null,
): 'left' | 'right' | 'bilateral' {
  if (drill === 'nordic_lower') {
    const peakSide = frames[peakIdx]?.nordicSide
    return peakSide ?? 'bilateral'
  }

  const threshold = (baselineLegSpan ?? 0.4) * 0.04
  const ankleDiffs: number[] = []
  for (let i = startIdx; i <= peakIdx; i += 1) {
    const f = frames[i]
    if (f.leftAnkleY !== null && f.rightAnkleY !== null) {
      ankleDiffs.push(f.leftAnkleY - f.rightAnkleY)
    }
  }
  const medDiff = median(ankleDiffs)
  if (medDiff !== null) {
    if (medDiff > threshold) return 'left'
    if (medDiff < -threshold) return 'right'
  }

  if (drill === 'sidestep_cut') {
    const peak = frames[peakIdx]
    const lAbs = peak.leftFppaDeg !== null ? Math.abs(peak.leftFppaDeg) : -1
    const rAbs = peak.rightFppaDeg !== null ? Math.abs(peak.rightFppaDeg) : -1
    if (lAbs >= 0 || rAbs >= 0) {
      if (Math.abs(lAbs - rAbs) > 2) {
        return lAbs > rAbs ? 'left' : 'right'
      }
    }
  }

  return 'bilateral'
}

function computeFppaExcursionForWindow(
  frames: readonly FrameKinematics[],
  startIdx: number,
  peakIdx: number,
  side: 'left' | 'right' | 'bilateral',
): number | null {
  const computeSideExcursion = (leg: 'left' | 'right'): number | null => {
    const startVal =
      leg === 'left' ? frames[startIdx].leftFppaDeg : frames[startIdx].rightFppaDeg
    if (startVal === null) return null

    let maxValgusShift: number | null = null
    for (let i = startIdx; i <= peakIdx; i += 1) {
      const val = leg === 'left' ? frames[i].leftFppaDeg : frames[i].rightFppaDeg
      if (val === null) continue
      const shift = val - startVal
      if (maxValgusShift === null || shift > maxValgusShift) {
        maxValgusShift = shift
      }
    }
    return maxValgusShift
  }

  if (side === 'left') return computeSideExcursion('left')
  if (side === 'right') return computeSideExcursion('right')

  const leftShift = computeSideExcursion('left')
  const rightShift = computeSideExcursion('right')
  if (leftShift !== null && rightShift !== null) return Math.max(leftShift, rightShift)
  return leftShift ?? rightShift
}

export function detectReps(
  frames: readonly FrameKinematics[],
  drill: DrillId,
  cameraPlane: CameraPlane,
): DetectedRepDetail[] {
  if (frames.length < 4) return []

  const baselineLegSpan = computeBaselineLegSpan(frames)
  const compressionSeries = computeFrontalCompressionSeries(frames, baselineLegSpan)
  const thresholds = getThresholds(drill, cameraPlane)

  const signalSeries: Array<number | null> = frames.map((f, idx) => {
    if (drill === 'nordic_lower') {
      return f.nordicForwardLeanDeg
    }
    if (cameraPlane === 'sagittal') {
      if (f.leftKneeFlexionDeg !== null && f.rightKneeFlexionDeg !== null) {
        return Math.max(f.leftKneeFlexionDeg, f.rightKneeFlexionDeg)
      }
      return f.leftKneeFlexionDeg ?? f.rightKneeFlexionDeg
    }
    return compressionSeries[idx]
  })

  const rawWindows: Array<{ startIdx: number; peakIdx: number; endIdx: number; peakVal: number }> = []
  let inRep = false
  let startIdx = 0
  let peakIdx = 0
  let peakVal = Number.NEGATIVE_INFINITY
  let lastEndMs = Number.NEGATIVE_INFINITY

  for (let i = 0; i < frames.length; i += 1) {
    const val = signalSeries[i]
    if (val === null) continue
    const ts = frames[i].timestampMs

    if (!inRep) {
      if (val >= thresholds.enter && ts - lastEndMs >= thresholds.minInterRepGapMs) {
        inRep = true
        startIdx = i
        peakIdx = i
        peakVal = val
      }
    } else {
      if (val > peakVal) {
        peakVal = val
        peakIdx = i
      }

      if (val <= thresholds.exit) {
        const durationMs = ts - frames[startIdx].timestampMs
        const peakLeadMs = frames[peakIdx].timestampMs - frames[startIdx].timestampMs
        if (
          peakVal >= thresholds.minPeak &&
          durationMs >= thresholds.minDurationMs &&
          peakLeadMs >= thresholds.minPeakLeadMs
        ) {
          rawWindows.push({ startIdx, peakIdx, endIdx: i, peakVal })
          lastEndMs = ts
        }
        inRep = false
        peakVal = Number.NEGATIVE_INFINITY
      }
    }
  }

  if (inRep && thresholds.allowOpenEndedClose) {
    const endIdx = frames.length - 1
    const durationMs = frames[endIdx].timestampMs - frames[startIdx].timestampMs
    const peakLeadMs = frames[peakIdx].timestampMs - frames[startIdx].timestampMs
    if (
      peakVal >= thresholds.minPeak &&
      durationMs >= thresholds.minDurationMs &&
      peakLeadMs >= thresholds.minPeakLeadMs
    ) {
      rawWindows.push({ startIdx, peakIdx, endIdx, peakVal })
    }
  }

  return rawWindows.map((win, index) => {
    const side = inferRepSide(frames, win.startIdx, win.peakIdx, drill, baselineLegSpan)
    const startMs = frames[win.startIdx].timestampMs
    const peakMs = frames[win.peakIdx].timestampMs
    const endMs = frames[win.endIdx].timestampMs

    const fppaExcursion =
      cameraPlane === 'frontal' && drill !== 'nordic_lower'
        ? computeFppaExcursionForWindow(frames, win.startIdx, win.peakIdx, side)
        : null

    let peakKneeFlexion: number | null = null
    if (cameraPlane === 'sagittal' && drill !== 'nordic_lower') {
      for (let i = win.startIdx; i <= win.endIdx; i += 1) {
        const f = frames[i]
        const flex =
          side === 'left'
            ? (f.leftKneeFlexionDeg ?? f.rightKneeFlexionDeg)
            : side === 'right'
              ? (f.rightKneeFlexionDeg ?? f.leftKneeFlexionDeg)
              : f.leftKneeFlexionDeg !== null && f.rightKneeFlexionDeg !== null
                ? Math.max(f.leftKneeFlexionDeg, f.rightKneeFlexionDeg)
                : (f.leftKneeFlexionDeg ?? f.rightKneeFlexionDeg)
        if (flex !== null && (peakKneeFlexion === null || flex > peakKneeFlexion)) {
          peakKneeFlexion = flex
        }
      }
    }

    let maxTrunkLean: number | null = null
    if (cameraPlane === 'frontal' && drill !== 'nordic_lower') {
      for (let i = win.startIdx; i <= win.endIdx; i += 1) {
        const lean = frames[i].lateralTrunkLeanDeg
        if (lean !== null && (maxTrunkLean === null || lean > maxTrunkLean)) {
          maxTrunkLean = lean
        }
      }
    }

    let nordicHipBreak: number | null = null
    let tempoDegPerSec: number | null = null
    if (drill === 'nordic_lower') {
      for (let i = win.startIdx; i <= win.peakIdx; i += 1) {
        const hb = frames[i].nordicHipBreakDeg
        if (hb !== null && (nordicHipBreak === null || hb > nordicHipBreak)) {
          nordicHipBreak = hb
        }
      }
      const startLean = frames[win.startIdx].nordicForwardLeanDeg
      const peakLean = frames[win.peakIdx].nordicForwardLeanDeg
      const dtSec = (peakMs - startMs) / 1000
      if (startLean !== null && peakLean !== null && dtSec >= 0.05) {
        tempoDegPerSec = Math.max(0, (peakLean - startLean) / dtSec)
      }
    }

    const hipDropPct =
      cameraPlane === 'frontal' && drill !== 'nordic_lower' ? compressionSeries[win.peakIdx] : null

    return {
      summary: {
        repIndex: index + 1,
        side,
        startMs: round1(startMs),
        peakMs: round1(peakMs),
        endMs: round1(endMs),
        fppaExcursionDeg: fppaExcursion !== null ? round1(fppaExcursion) : null,
        peakKneeFlexionDeg: peakKneeFlexion !== null ? round1(peakKneeFlexion) : null,
        lateralTrunkLeanDeg: maxTrunkLean !== null ? round1(maxTrunkLean) : null,
        tempoDegPerSec: tempoDegPerSec !== null ? round1(tempoDegPerSec) : null,
      },
      startFrameIndex: win.startIdx,
      peakFrameIndex: win.peakIdx,
      endFrameIndex: win.endIdx,
      hipDropPct: hipDropPct !== null ? round1(hipDropPct) : null,
      nordicHipBreakDeg: nordicHipBreak !== null ? round1(nordicHipBreak) : null,
      peakStanceWidthRatio:
        frames[win.peakIdx].stanceWidthRatio !== null
          ? round1(frames[win.peakIdx].stanceWidthRatio as number)
          : null,
    }
  })
}