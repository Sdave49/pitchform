import type { WorldUpAxis } from './ik3d'
import { vec3 } from './math3d'
import type { Vec3 } from './math3d'
import type { PlanarCorrespondence, Point2D } from './stereoCalibration'

export type CalibrationOrientation = 'floor_z_up' | 'board_y_up'

export const CALIBRATION_CORNER_LABELS = ['TL', 'TR', 'BR', 'BL'] as const

export function orientationToUpAxis(orientation: CalibrationOrientation): WorldUpAxis {
  return orientation === 'floor_z_up' ? 'z' : 'y'
}

/**
 * Returns the 4 ordered world corners (TL, TR, BR, BL) on the Z = 0 calibration plane (meters).
 * - floor_z_up: horizontal tape square centered at origin on floor Z = 0 (+Z points up).
 * - board_y_up: upright calibration board standing on Y = 0 (+Y points up).
 */
export function getPlanarTargetCorners(
  widthM: number,
  heightM: number,
  orientation: CalibrationOrientation,
): Array<{ worldX: number; worldY: number }> {
  const w = Number.isFinite(widthM) && widthM > 0.05 ? widthM : 1.0
  const h = Number.isFinite(heightM) && heightM > 0.05 ? heightM : 1.0
  const hw = w / 2

  if (orientation === 'board_y_up') {
    return [
      { worldX: -hw, worldY: h },
      { worldX: hw, worldY: h },
      { worldX: hw, worldY: 0 },
      { worldX: -hw, worldY: 0 },
    ]
  }

  const hh = h / 2
  return [
    { worldX: -hw, worldY: hh },
    { worldX: hw, worldY: hh },
    { worldX: hw, worldY: -hh },
    { worldX: -hw, worldY: -hh },
  ]
}

/**
 * Maps 4 clicked normalized image coordinates (TL, TR, BR, BL in [0, 1]) to pixel-space
 * PlanarCorrespondence tuples for Zhang stereo calibration.
 */
export function buildPlanarCorrespondences(
  normalizedClicks: readonly Point2D[],
  imageWidth: number,
  imageHeight: number,
  widthM: number,
  heightM: number,
  orientation: CalibrationOrientation,
): PlanarCorrespondence[] | null {
  if (normalizedClicks.length !== 4 || imageWidth <= 0 || imageHeight <= 0) {
    return null
  }
  const corners = getPlanarTargetCorners(widthM, heightM, orientation)
  const out: PlanarCorrespondence[] = []
  for (let i = 0; i < 4; i += 1) {
    const pt = normalizedClicks[i]
    if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return null
    out.push({
      worldX: corners[i].worldX,
      worldY: corners[i].worldY,
      u: pt.x * imageWidth,
      v: pt.y * imageHeight,
    })
  }
  return out
}

/**
 * Computes spherical orbit camera eye position around `target` in right-handed Y-up meters.
 */
export function computeOrbitEyePosition(
  target: Vec3,
  yawDeg: number,
  pitchDeg: number,
  distanceM: number,
): Vec3 {
  const safeDist = Number.isFinite(distanceM) ? Math.max(0.8, Math.min(12, distanceM)) : 3.4
  const clampedPitch = Number.isFinite(pitchDeg) ? Math.max(-80, Math.min(80, pitchDeg)) : 18
  const yawRad = ((Number.isFinite(yawDeg) ? yawDeg : 32) * Math.PI) / 180
  const pitchRad = (clampedPitch * Math.PI) / 180

  const horiz = safeDist * Math.cos(pitchRad)
  return vec3(
    target.x + horiz * Math.sin(yawRad),
    target.y + safeDist * Math.sin(pitchRad),
    target.z + horiz * Math.cos(yawRad),
  )
}