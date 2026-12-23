import { classifyTrunkLeanDirection, round1 } from './metrics'
import type { FrameKinematics } from './metrics'
import type { CameraPlane, DrillId, RepSummary } from '../types/report'

export interface DetectedRepDetail {
  summary: RepSummary
  icFrameIndex: number
  startFrameIndex: number
  peakFrameIndex: number
  endFrameIndex: number
  hipDropPct: number | null
  nordicHipBreakDeg: number | null
  peakStanceWidthRatio: number | null
  plantFootOffsetRatio: number | null
  icKneeFlexionDeg: number | null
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

function computeBaselineNormLegSpan(frames: readonly FrameKinematics[]): number | null {
  const spans: number[] = []
  for (const f of frames) {
    if (f.leftNormLegSpan !== null && f.rightNormLegSpan !== null) {
      spans.push(Math.max(f.leftNormLegSpan, f.rightNormLegSpan))
    } else if (f.leftNormLegSpan !== null) {
      spans.push(f.leftNormLegSpan)
    } else if (f.rightNormLegSpan !== null) {
      spans.push(f.rightNormLegSpan)
    }
  }
  return percentile(spans, 0.9)
}

function computeFrontalCompressionSeries(
  frames: readonly FrameKinematics[],
  baselineNormSpan: number | null,
): Array<number | null> {
  if (baselineNormSpan === null || baselineNormSpan <= 0.02) {
    return frames.map(() => null)
  }

  return frames.map((f) => {
    let activeSpan: number | null = null
    if (f.leftNormLegSpan !== null && f.rightNormLegSpan !== null) {
      const hipTilt = f.hipTiltDeltaY ?? 0
      const legRef = f.leftLegSpanY ?? f.rightLegSpanY ?? 0.4
      if (
        f.leftAnkleY !== null &&
        f.rightAnkleY !== null &&
        Math.abs(f.leftAnkleY - f.rightAnkleY - hipTilt) > legRef * 0.045
      ) {
        activeSpan = f.leftAnkleY - hipTilt > f.rightAnkleY ? f.leftNormLegSpan : f.rightNormLegSpan
      } else {
        activeSpan = (f.leftNormLegSpan + f.rightNormLegSpan) / 2
      }
    } else {
      activeSpan = f.leftNormLegSpan ?? f.rightNormLegSpan
    }
    return activeSpan !== null ? Math.max(0, (1 - activeSpan / baselineNormSpan) * 100) : null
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
      minDurationMs: 180,
      minPeakLeadMs: 80,
      minInterRepGapMs: 180,
      allowOpenEndedClose: drill === 'sidestep_cut' || drill === 'sprint_deceleration',
    }
  }

  if (drill === 'sidestep_cut' || drill === 'sprint_deceleration') {
    return {
      enter: 9,
      exit: 5,
      minPeak: 14,
      minDurationMs: 110,
      minPeakLeadMs: 50,
      minInterRepGapMs: 180,
      allowOpenEndedClose: true,
    }
  }

  return {
    enter: 10,
    exit: 6,
    minPeak: 15,
    minDurationMs: 200,
    minPeakLeadMs: 90,
    minInterRepGapMs: 200,
    allowOpenEndedClose: false,
  }
}

function inferRepSide(
  frames: readonly FrameKinematics[],
  startIdx: number,
  peakIdx: number,
  drill: DrillId,
): 'left' | 'right' | 'bilateral' {
  if (drill === 'drop_vertical_jump') return 'bilateral'
  if (drill === 'nordic_lower') return frames[peakIdx]?.nordicSide ?? 'bilateral'

  const legSpanRef = frames[startIdx]?.leftLegSpanY ?? frames[startIdx]?.rightLegSpanY ?? 0.4
  const threshold = legSpanRef * 0.045
  const diffs: number[] = []
  for (let i = startIdx; i <= peakIdx; i += 1) {
    const f = frames[i]
    if (f.leftAnkleY !== null && f.rightAnkleY !== null) {
      diffs.push(f.leftAnkleY - f.rightAnkleY - (f.hipTiltDeltaY ?? 0))
    }
  }
  const medDiff = median(diffs)
  if (medDiff !== null) {
    if (medDiff > threshold) return 'left'
    if (medDiff < -threshold) return 'right'
  }

  if (drill === 'sidestep_cut') {
    const peak = frames[peakIdx]
    const lAbs = peak.leftFppaDeg !== null ? Math.abs(peak.leftFppaDeg) : -1
    const rAbs = peak.rightFppaDeg !== null ? Math.abs(peak.rightFppaDeg) : -1
    if ((lAbs >= 0 || rAbs >= 0) && Math.abs(lAbs - rAbs) > 2) {
      return lAbs > rAbs ? 'left' : 'right'
    }
  }
  return 'bilateral'
}

function findInitialContactIndex(
  frames: readonly FrameKinematics[],
  signalSeries: ReadonlyArray<number | null>,
  startIdx: number,
  prevEndIdx: number,
  enterThreshold: number,
): number {
  const startTs = frames[startIdx].timestampMs
  const floorLevel = Math.max(2, enterThreshold * 0.22)
  let icIdx = startIdx

  for (let i = startIdx - 1; i > prevEndIdx; i -= 1) {
    if (startTs - frames[i].timestampMs > 140) break
    const v = signalSeries[i]
    if (v === null) continue
    icIdx = i
    if (v <= floorLevel) break
  }
  return icIdx
}

function interpolateFppaAtTime(
  frames: readonly FrameKinematics[],
  fromIdx: number,
  toIdx: number,
  targetMs: number,
  leg: 'left' | 'right',
): number | null {
  let prevIdx = -1
  for (let i = fromIdx; i <= toIdx; i += 1) {
    const val = leg === 'left' ? frames[i].leftFppaDeg : frames[i].rightFppaDeg
    if (val === null) continue
    const ts = frames[i].timestampMs
    if (ts >= targetMs) {
      if (prevIdx === -1 || ts === frames[prevIdx].timestampMs) return val
      const prevVal = (leg === 'left' ? frames[prevIdx].leftFppaDeg : frames[prevIdx].rightFppaDeg) as number
      const frac = (targetMs - frames[prevIdx].timestampMs) / (ts - frames[prevIdx].timestampMs)
      return prevVal + (val - prevVal) * Math.max(0, Math.min(1, frac))
    }
    prevIdx = i
  }
  return null
}

function computeFppaWindowStats(
  frames: readonly FrameKinematics[],
  icIdx: number,
  peakIdx: number,
  side: 'left' | 'right' | 'bilateral',
): { peakExcursion: number | null; burst40Ms: number | null; peakVelocityDegPerSec: number | null } {
  const target40Ms = frames[icIdx].timestampMs + 40

  const evalLeg = (leg: 'left' | 'right') => {
    const startVal = leg === 'left' ? frames[icIdx].leftFppaDeg : frames[icIdx].rightFppaDeg
    if (startVal === null) return { peak: null, burst: null, vel: null }

    const samples: Array<{ ts: number; val: number }> = []
    let maxShift: number | null = null
    for (let i = icIdx; i <= peakIdx; i += 1) {
      const val = leg === 'left' ? frames[i].leftFppaDeg : frames[i].rightFppaDeg
      if (val === null) continue
      samples.push({ ts: frames[i].timestampMs, val })
      const shift = val - startVal
      if (maxShift === null || shift > maxShift) maxShift = shift
    }

    let burst: number | null = null
    if (frames[peakIdx].timestampMs >= target40Ms) {
      const valAt40 = interpolateFppaAtTime(frames, icIdx, peakIdx, target40Ms, leg)
      if (valAt40 !== null) burst = Math.max(0, valAt40 - startVal)
    }

    // Peak positive valgus angular velocity (deg/s) over >= 15 ms spans to reject tiny-dt noise
    let maxVel: number | null = null
    for (let j = 0; j < samples.length; j += 1) {
      for (let k = j + 1; k < samples.length; k += 1) {
        const dtMs = samples[k].ts - samples[j].ts
        if (dtMs < 15) continue
        const vel = ((samples[k].val - samples[j].val) * 1000) / dtMs
        if (vel >= 0 && (maxVel === null || vel > maxVel)) maxVel = vel
        break
      }
    }

    return { peak: maxShift, burst, vel: maxVel }
  }

  if (side === 'left') {
    const r = evalLeg('left')
    return { peakExcursion: r.peak, burst40Ms: r.burst, peakVelocityDegPerSec: r.vel }
  }
  if (side === 'right') {
    const r = evalLeg('right')
    return { peakExcursion: r.peak, burst40Ms: r.burst, peakVelocityDegPerSec: r.vel }
  }

  const l = evalLeg('left')
  const r = evalLeg('right')
  const pickMax = (a: number | null, b: number | null): number | null =>
    a !== null && b !== null ? Math.max(a, b) : (a ?? b)
  return {
    peakExcursion: pickMax(l.peak, r.peak),
    burst40Ms: pickMax(l.burst, r.burst),
    peakVelocityDegPerSec: pickMax(l.vel, r.vel),
  }
}

export function detectReps(
  frames: readonly FrameKinematics[],
  drill: DrillId,
  cameraPlane: CameraPlane,
): DetectedRepDetail[] {
  if (frames.length < 4) return []

  const baselineNormSpan = computeBaselineNormLegSpan(frames)
  const compressionSeries = computeFrontalCompressionSeries(frames, baselineNormSpan)
  const thresholds = getThresholds(drill, cameraPlane)

  const signalSeries: Array<number | null> = frames.map((f, idx) => {
    if (drill === 'nordic_lower') return f.nordicForwardLeanDeg
    if (cameraPlane === 'sagittal') {
      if (f.leftKneeFlexionDeg !== null && f.rightKneeFlexionDeg !== null) {
        return Math.max(f.leftKneeFlexionDeg, f.rightKneeFlexionDeg)
      }
      return f.leftKneeFlexionDeg ?? f.rightKneeFlexionDeg
    }
    return compressionSeries[idx]
  })

  const rawWindows: Array<{
    icIdx: number
    startIdx: number
    peakIdx: number
    endIdx: number
    peakVal: number
  }> = []

  let inRep = false
  let startIdx = 0
  let peakIdx = 0
  let peakVal = Number.NEGATIVE_INFINITY
  let lastEndMs = Number.NEGATIVE_INFINITY
  let lastEndIdx = -1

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
          const icIdx = findInitialContactIndex(
            frames,
            signalSeries,
            startIdx,
            lastEndIdx,
            thresholds.enter,
          )
          rawWindows.push({ icIdx, startIdx, peakIdx, endIdx: i, peakVal })
          lastEndMs = ts
          lastEndIdx = i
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
      const icIdx = findInitialContactIndex(
        frames,
        signalSeries,
        startIdx,
        lastEndIdx,
        thresholds.enter,
      )
      rawWindows.push({ icIdx, startIdx, peakIdx, endIdx, peakVal })
    }
  }

  return rawWindows.map((win, index) => {
    const side = inferRepSide(frames, win.startIdx, win.peakIdx, drill)
    const icMs = frames[win.icIdx].timestampMs
    const startMs = frames[win.startIdx].timestampMs
    const peakMs = frames[win.peakIdx].timestampMs
    const endMs = frames[win.endIdx].timestampMs

    const fppa =
      cameraPlane === 'frontal' && drill !== 'nordic_lower'
        ? computeFppaWindowStats(frames, win.icIdx, win.peakIdx, side)
        : { peakExcursion: null, burst40Ms: null, peakVelocityDegPerSec: null }

    const pickFlex = (f: FrameKinematics): number | null => {
      if (side === 'left') return f.leftKneeFlexionDeg ?? f.rightKneeFlexionDeg
      if (side === 'right') return f.rightKneeFlexionDeg ?? f.leftKneeFlexionDeg
      if (f.leftKneeFlexionDeg !== null && f.rightKneeFlexionDeg !== null) {
        return Math.max(f.leftKneeFlexionDeg, f.rightKneeFlexionDeg)
      }
      return f.leftKneeFlexionDeg ?? f.rightKneeFlexionDeg
    }

    let peakKneeFlexion: number | null = null
    let icKneeFlexion: number | null = null
    if (cameraPlane === 'sagittal' && drill !== 'nordic_lower') {
      icKneeFlexion = pickFlex(frames[win.icIdx])
      for (let i = win.icIdx; i <= win.endIdx; i += 1) {
        const flex = pickFlex(frames[i])
        if (flex !== null && (peakKneeFlexion === null || flex > peakKneeFlexion)) {
          peakKneeFlexion = flex
        }
      }
    }

    let maxAbsTrunkLean: number | null = null
    let peakSignedTrunkLean: number | null = null
    let maxPelvicDrop: number | null = null
    if (cameraPlane === 'frontal' && drill !== 'nordic_lower') {
      for (let i = win.icIdx; i <= win.endIdx; i += 1) {
        const signed = frames[i].signedTrunkLeanDeg
        if (signed !== null && (maxAbsTrunkLean === null || Math.abs(signed) > maxAbsTrunkLean)) {
          maxAbsTrunkLean = Math.abs(signed)
          peakSignedTrunkLean = signed
        }
        const pd = frames[i].pelvicDropDeg
        if (pd !== null && (maxPelvicDrop === null || pd > maxPelvicDrop)) {
          maxPelvicDrop = pd
        }
      }
    }

    const trunkLeanDirection = classifyTrunkLeanDirection(
      peakSignedTrunkLean,
      side,
      frames[win.peakIdx].facingSign,
    )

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

    const peakFrame = frames[win.peakIdx]
    const plantFootOffsetRatio =
      side === 'left'
        ? peakFrame.leftPlantOffsetRatio
        : side === 'right'
          ? peakFrame.rightPlantOffsetRatio
          : peakFrame.leftPlantOffsetRatio !== null && peakFrame.rightPlantOffsetRatio !== null
            ? Math.max(peakFrame.leftPlantOffsetRatio, peakFrame.rightPlantOffsetRatio)
            : (peakFrame.leftPlantOffsetRatio ?? peakFrame.rightPlantOffsetRatio)

    const groundContactMs =
      drill === 'drop_landing_lunge' ||
      drill === 'drop_vertical_jump' ||
      drill === 'sidestep_cut' ||
      drill === 'sprint_deceleration'
        ? Math.max(0, endMs - icMs)
        : null

    const pelvisWidthCollapsed =
      cameraPlane === 'frontal' &&
      peakFrame.pelvisWidthNorm !== null &&
      peakFrame.pelvisWidthNorm < 0.04

    return {
      summary: {
        repIndex: index + 1,
        side,
        startMs: round1(startMs),
        peakMs: round1(peakMs),
        endMs: round1(endMs),
        icMs: round1(icMs),
        groundContactMs: groundContactMs !== null ? round1(groundContactMs) : null,
        fppaExcursionDeg: fppa.peakExcursion !== null ? round1(fppa.peakExcursion) : null,
        fppa40MsExcursionDeg: fppa.burst40Ms !== null ? round1(fppa.burst40Ms) : null,
        peakValgusVelocityDegPerSec:
          fppa.peakVelocityDegPerSec !== null ? round1(fppa.peakVelocityDegPerSec) : null,
        pelvicDropDeg: maxPelvicDrop !== null ? round1(maxPelvicDrop) : null,
        peakKneeFlexionDeg: peakKneeFlexion !== null ? round1(peakKneeFlexion) : null,
        lateralTrunkLeanDeg: maxAbsTrunkLean !== null ? round1(maxAbsTrunkLean) : null,
        trunkLeanDirection,
        plantFootOffsetRatio: plantFootOffsetRatio !== null ? round1(plantFootOffsetRatio) : null,
        tempoDegPerSec: tempoDegPerSec !== null ? round1(tempoDegPerSec) : null,
        cameraYawDeg: peakFrame.cameraYawDeg !== null ? round1(peakFrame.cameraYawDeg) : null,
        pelvisWidthCollapsed,
      },
      icFrameIndex: win.icIdx,
      startFrameIndex: win.startIdx,
      peakFrameIndex: win.peakIdx,
      endFrameIndex: win.endIdx,
      hipDropPct: hipDropPct !== null ? round1(hipDropPct) : null,
      nordicHipBreakDeg: nordicHipBreak !== null ? round1(nordicHipBreak) : null,
      peakStanceWidthRatio:
        peakFrame.stanceWidthRatio !== null ? round1(peakFrame.stanceWidthRatio) : null,
      plantFootOffsetRatio: plantFootOffsetRatio !== null ? round1(plantFootOffsetRatio) : null,
      icKneeFlexionDeg: icKneeFlexion !== null ? round1(icKneeFlexion) : null,
    }
  })
}