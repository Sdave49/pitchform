import { describe, expect, it } from 'vitest'
import { estimateAudioSyncOffset, fftRadix2 } from '../src/engine/audioSync'
import {
  dist3,
  jacobiSymmetricEigen,
  mat3Det,
  mat3Mul,
  mat3Transpose,
  projectToSO3,
  rodriguesToMat3,
  smallestRightSingularVector,
  solveLinearSystem,
  vec3,
} from '../src/engine/math3d'
import {
  calibrateStereoRigFromPlanarTarget,
  createLookAtCamera,
  createPinholeIntrinsics,
  projectWorldPoint,
} from '../src/engine/stereoCalibration'
import type { PlanarCorrespondence } from '../src/engine/stereoCalibration'
import { triangulateDualCapture, triangulatePoint2View } from '../src/engine/triangulation'
import type { LandmarkSample, RecordedFrame } from '../src/types/report'

function synthesizeClapPcm(
  durationSec: number,
  sampleRate: number,
  clapTimesSec: readonly number[],
  noiseAmp = 0.005,
): Float32Array {
  const n = Math.floor(durationSec * sampleRate)
  const pcm = new Float32Array(n)
  let seed = 1337
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return seed / 4294967296 - 0.5
  }

  for (let i = 0; i < n; i += 1) {
    pcm[i] = nextRand() * noiseAmp
  }

  for (const tClap of clapTimesSec) {
    const start = Math.floor(tClap * sampleRate)
    const burstLen = Math.floor(0.025 * sampleRate)
    for (let k = 0; k < burstLen && start + k < n; k += 1) {
      if (start + k < 0) continue
      const env = Math.exp(-k / (0.005 * sampleRate))
      // High-frequency clap burst
      pcm[start + k] += env * 0.9 * Math.sin((2 * Math.PI * 1850 * k) / sampleRate)
    }
  }
  return pcm
}

describe('math3d linear algebra primitives', () => {
  it('computes accurate Jacobi eigenvalues, SO(3) projection, SVD nullspace, and linear solves', () => {
    const sym = [
      [4, 1, 0],
      [1, 3, 0],
      [0, 0, 2],
    ]
    const eig = jacobiSymmetricEigen(sym)
    const sorted = [...eig.eigenvalues].sort((a, b) => a - b)
    expect(sorted[0]).toBeCloseTo(2, 6)
    expect(sorted[1]).toBeCloseTo(3.5 - Math.sqrt(1.25), 6)
    expect(sorted[2]).toBeCloseTo(3.5 + Math.sqrt(1.25), 6)

    const trueR = rodriguesToMat3(vec3(0.3, -0.5, 0.2))
    const noisyR: [[number, number, number], [number, number, number], [number, number, number]] = [
      [trueR[0][0] * 1.04, trueR[0][1] * 0.97, trueR[0][2] + 0.02],
      [trueR[1][0] - 0.01, trueR[1][1] * 1.03, trueR[1][2] * 0.99],
      [trueR[2][0] + 0.015, trueR[2][1] - 0.01, trueR[2][2] * 1.02],
    ]
    const proj = projectToSO3(noisyR)
    expect(mat3Det(proj)).toBeCloseTo(1, 8)
    const prod = mat3Mul(mat3Transpose(proj), proj)
    expect(prod[0][0]).toBeCloseTo(1, 8)
    expect(prod[0][1]).toBeCloseTo(0, 8)

    // Nullspace test: x + 2y + 3z = 0, 2x - y + z = 0 => proportional to (5, 5, -5) => (1, 1, -1)/sqrt(3)
    const nullVec = smallestRightSingularVector([
      [1, 2, 3],
      [2, -1, 1],
    ])
    const residual = Math.abs(nullVec[0] + 2 * nullVec[1] + 3 * nullVec[2])
    expect(residual).toBeLessThan(1e-8)

    const sol = solveLinearSystem(
      [
        [2, 1, -1],
        [-3, -1, 2],
        [-2, 1, 2],
      ],
      [8, -11, -3],
    )
    expect(sol?.[0]).toBeCloseTo(2, 6)
    expect(sol?.[1]).toBeCloseTo(3, 6)
    expect(sol?.[2]).toBeCloseTo(-1, 6)
  })
})

describe('audioSync FFT clap alignment', () => {
  it('inverts FFT cleanly back to original signal', () => {
    const re = new Float64Array([1, 2, -1, 4, 0, 3, -2, 1])
    const im = new Float64Array(8)
    const orig = Float64Array.from(re)
    fftRadix2(re, im, false)
    fftRadix2(re, im, true)
    for (let i = 0; i < 8; i += 1) {
      expect(re[i]).toBeCloseTo(orig[i], 8)
    }
  })

  it('recovers positive and negative offsets within < 2 ms across mixed phone sample rates (48 kHz vs 44.1 kHz)', () => {
    // Clap at tA = 1.250s, tB = 2.985s => offsetSec = +1.735s
    const pcmA = synthesizeClapPcm(5.0, 48000, [1.25])
    const pcmB = synthesizeClapPcm(6.0, 44100, [2.985])
    const resPos = estimateAudioSyncOffset(pcmA, 48000, pcmB, 44100)
    expect(resPos.confidence).toBe('locked')
    expect(Math.abs(resPos.offsetSec - 1.735)).toBeLessThan(0.002)

    // Negative offset: clap at tA = 3.412s, tB = 1.000s => offsetSec = -2.412s
    const pcmA2 = synthesizeClapPcm(6.0, 48000, [3.412])
    const pcmB2 = synthesizeClapPcm(5.0, 48000, [1.0])
    const resNeg = estimateAudioSyncOffset(pcmA2, 48000, pcmB2, 48000)
    expect(resNeg.confidence).toBe('locked')
    expect(Math.abs(resNeg.offsetSec - -2.412)).toBeLessThan(0.002)
  })

  it('flags silent tracks cleanly without NaN', () => {
    const silent = new Float32Array(48000)
    const clap = synthesizeClapPcm(2.0, 48000, [0.8])
    const res = estimateAudioSyncOffset(silent, 48000, clap, 48000)
    expect(res.confidence).toBe('failed')
    expect(res.offsetSec).toBe(0)
  })
})

describe('stereoCalibration planar homography + LM pose recovery', () => {
  it('recovers exact 2-camera stereo extrinsics, baseline, and convergence angle from a shared 1m planar target', () => {
    const intr = createPinholeIntrinsics(1920, 1080, 66)
    // Target lies on Z = 0 plane; cameras stand at Z = +3.2m angled ~70 deg apart
    const gtCamA = createLookAtCamera('camA', intr, vec3(-1.9, 1.1, 2.8), vec3(0, 0, 0), vec3(0, 1, 0))
    const gtCamB = createLookAtCamera('camB', intr, vec3(1.9, 1.1, 2.8), vec3(0, 0, 0), vec3(0, 1, 0))

    const targetCorners: ReadonlyArray<[number, number]> = [
      [-0.5, -0.5],
      [0.5, -0.5],
      [0.5, 0.5],
      [-0.5, 0.5],
      [0.0, 0.0],
    ]

    const corrA: PlanarCorrespondence[] = []
    const corrB: PlanarCorrespondence[] = []
    for (const [wx, wy] of targetCorners) {
      const pA = projectWorldPoint(intr, gtCamA.R, gtCamA.t, vec3(wx, wy, 0))
      const pB = projectWorldPoint(intr, gtCamB.R, gtCamB.t, vec3(wx, wy, 0))
      expect(pA).not.toBeNull()
      expect(pB).not.toBeNull()
      corrA.push({ worldX: wx, worldY: wy, u: pA!.u, v: pA!.v })
      corrB.push({ worldX: wx, worldY: wy, u: pB!.u, v: pB!.v })
    }

    const rig = calibrateStereoRigFromPlanarTarget({
      intrinsicsA: intr,
      intrinsicsB: intr,
      correspondencesA: corrA,
      correspondencesB: corrB,
    })

    expect(rig).not.toBeNull()
    expect(rig!.quality).toBe('good')
    expect(rig!.meanReprojectionRmsePx).toBeLessThan(0.01)
    expect(dist3(rig!.camA.centerWorld, gtCamA.centerWorld)).toBeLessThan(0.002)
    expect(dist3(rig!.camB.centerWorld, gtCamB.centerWorld)).toBeLessThan(0.002)
    expect(rig!.baselineMeters).toBeCloseTo(3.8, 2)
    expect(rig!.convergenceAngleDeg).toBeGreaterThan(60)
    expect(rig!.convergenceAngleDeg).toBeLessThan(80)
  })
})

describe('triangulation 2-view SVD DLT & async dual-FPS alignment', () => {
  it('reconstructs exact 3D millimeter coordinates and handles realistic 2 px noise cleanly', () => {
    const intr = createPinholeIntrinsics(1920, 1080, 66)
    const camA = createLookAtCamera('camA', intr, vec3(-2.0, 1.2, 2.5), vec3(0, 0.9, 0))
    const camB = createLookAtCamera('camB', intr, vec3(2.0, 1.2, 2.5), vec3(0, 0.9, 0))

    const trueKnee = vec3(0.14, 0.52, 0.08)
    const pA = projectWorldPoint(intr, camA.R, camA.t, trueKnee)!
    const pB = projectWorldPoint(intr, camB.R, camB.t, trueKnee)!

    const exact = triangulatePoint2View(camA, pA.u, pA.v, 0.95, camB, pB.u, pB.v, 0.95)
    expect(exact).not.toBeNull()
    expect(dist3(exact!.point, trueKnee) * 1000).toBeLessThan(0.1)
    expect(exact!.meanReprojErrorPx).toBeLessThan(0.01)
    expect(exact!.rayMissMm).toBeLessThan(0.1)

    // Add 2 px pixel jitter -> 3D error should stay well under 8 mm
    const noisy = triangulatePoint2View(camA, pA.u + 2, pA.v - 1.5, 0.9, camB, pB.u - 1.5, pB.v + 2, 0.9)
    expect(noisy).not.toBeNull()
    expect(dist3(noisy!.point, trueKnee) * 1000).toBeLessThan(8)
    expect(noisy!.meanReprojErrorPx).toBeLessThan(3)
  })

  it('triangulates an asynchronous 120 fps Cam A + 60 fps Cam B sequence aligned by audio offset', () => {
    const intr = createPinholeIntrinsics(1280, 720, 66)
    const camA = createLookAtCamera('camA', intr, vec3(-2.0, 1.1, 2.6), vec3(0, 0.9, 0))
    const camB = createLookAtCamera('camB', intr, vec3(2.0, 1.1, 2.6), vec3(0, 0.9, 0))

    const offsetSec = 0.85 // tB = tA + 0.85s
    const worldAtTime = (tSec: number) => vec3(0.15 * Math.sin(2 * tSec), 0.9 - 0.2 * Math.sin(Math.PI * tSec), 0.05)

    const makeFrame = (
      cam: typeof camA,
      tsMs: number,
      worldPos: ReturnType<typeof vec3>,
    ): RecordedFrame => {
      const proj = projectWorldPoint(intr, cam.R, cam.t, worldPos)!
      const lm: LandmarkSample = {
        x: proj.u / intr.width,
        y: proj.v / intr.height,
        z: 0,
        visibility: 0.95,
      }
      return { timestampMs: tsMs, landmarks: [lm] }
    }

    // Cam A: 120 fps for 1.0s (world time 0..1s)
    const framesA: RecordedFrame[] = Array.from({ length: 121 }, (_, i) => {
      const t = i / 120
      return makeFrame(camA, t * 1000, worldAtTime(t))
    })

    // Cam B: 60 fps spanning world time -0.85s..1.15s => camB timestamp 0..2.0s
    const framesB: RecordedFrame[] = Array.from({ length: 121 }, (_, i) => {
      const tB = i / 60
      const tWorld = tB - offsetSec
      return makeFrame(camB, tB * 1000, worldAtTime(tWorld))
    })

    const result = triangulateDualCapture(framesA, framesB, camA, camB, { offsetSec })
    expect(result.frames.length).toBe(121)
    expect(result.meanReprojErrorPx).toBeLessThan(0.5)
    expect(result.meanRayMissMm).toBeLessThan(2)

    const midPt = result.frames[60].joints[0]!
    expect(dist3(midPt, worldAtTime(0.5)) * 1000).toBeLessThan(2)
  })
})