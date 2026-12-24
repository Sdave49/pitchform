import { describe, expect, it } from 'vitest'
import {
  buildPlanarCorrespondences,
  computeOrbitEyePosition,
  getPlanarTargetCorners,
  orientationToUpAxis,
} from '../src/engine/dual3dHelpers'
import { dist3, vec3 } from '../src/engine/math3d'

describe('dual3dHelpers planar target and orbit math', () => {
  it('generates exact floor (Z-up) and upright board (Y-up) corner layouts', () => {
    expect(orientationToUpAxis('floor_z_up')).toBe('z')
    expect(orientationToUpAxis('board_y_up')).toBe('y')

    const floor = getPlanarTargetCorners(1.2, 0.8, 'floor_z_up')
    expect(floor).toEqual([
      { worldX: -0.6, worldY: 0.4 },
      { worldX: 0.6, worldY: 0.4 },
      { worldX: 0.6, worldY: -0.4 },
      { worldX: -0.6, worldY: -0.4 },
    ])

    const board = getPlanarTargetCorners(1.0, 0.7, 'board_y_up')
    expect(board[0]).toEqual({ worldX: -0.5, worldY: 0.7 })
    expect(board[2]).toEqual({ worldX: 0.5, worldY: 0 })
  })

  it('maps normalized image clicks into pixel-space planar correspondences and rejects invalid counts', () => {
    expect(buildPlanarCorrespondences([{ x: 0.2, y: 0.2 }], 1920, 1080, 1, 1, 'floor_z_up')).toBeNull()

    const corr = buildPlanarCorrespondences(
      [
        { x: 0.25, y: 0.25 },
        { x: 0.75, y: 0.25 },
        { x: 0.75, y: 0.75 },
        { x: 0.25, y: 0.75 },
      ],
      1000,
      500,
      1.0,
      1.0,
      'floor_z_up',
    )
    expect(corr).toHaveLength(4)
    expect(corr![0]).toEqual({ worldX: -0.5, worldY: 0.5, u: 250, v: 125 })
    expect(corr![2]).toEqual({ worldX: 0.5, worldY: -0.5, u: 750, v: 375 })
  })

  it('computes exact spherical orbit eye distance and clamps polar pitch safely', () => {
    const target = vec3(0, 0.9, 0)
    const eye = computeOrbitEyePosition(target, 0, 0, 3.5)
    expect(eye.x).toBeCloseTo(0, 5)
    expect(eye.y).toBeCloseTo(0.9, 5)
    expect(eye.z).toBeCloseTo(3.5, 5)

    const topEye = computeOrbitEyePosition(target, 45, 120, 4.0)
    expect(dist3(topEye, target)).toBeCloseTo(4.0, 4)
    expect(topEye.y).toBeCloseTo(0.9 + 4.0 * Math.sin((80 * Math.PI) / 180), 4)
  })
})