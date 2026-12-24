import {
  cross3,
  dist3,
  dot3,
  mat3Inv,
  mat3Mul,
  mat3MulVec,
  mat3Transpose,
  norm3,
  normalize3,
  projectToSO3,
  rodriguesToMat3,
  scale3,
  smallestRightSingularVector,
  solveLinearSystem,
  sub3,
  vec3,
} from './math3d'
import type { Mat3, Vec3 } from './math3d'

export interface Point2D {
  x: number
  y: number
}

export interface PlanarCorrespondence {
  /** World planar coordinates in meters (Z = 0 plane). */
  worldX: number
  worldY: number
  /** Observed pixel coordinates in the camera image. */
  u: number
  v: number
}

export interface CameraIntrinsics {
  width: number
  height: number
  fx: number
  fy: number
  cx: number
  cy: number
  K: Mat3
  KInv: Mat3
}

export interface CalibratedCamera {
  id: 'camA' | 'camB'
  intrinsics: CameraIntrinsics
  /** World-to-camera rotation R (3x3 in SO(3)). */
  R: Mat3
  /** World-to-camera translation t (meters). */
  t: Vec3
  /** 3x4 projection matrix P = K [R | t]. */
  P: [
    [number, number, number, number],
    [number, number, number, number],
    [number, number, number, number],
  ]
  /** Camera optical center in world coordinates (meters): C = -R^T t. */
  centerWorld: Vec3
  reprojectionRmsePx: number
}

export interface StereoRigCalibration {
  camA: CalibratedCamera
  camB: CalibratedCamera
  baselineMeters: number
  convergenceAngleDeg: number
  meanReprojectionRmsePx: number
  quality: 'good' | 'warn' | 'poor'
  note: string
}

/**
 * Builds a standard pinhole camera intrinsic matrix K from resolution and horizontal FOV.
 * Default 66 deg matches modern iPhone/Android 1x main cameras (~26 mm full-frame equiv).
 */
export function createPinholeIntrinsics(
  width: number,
  height: number,
  horizontalFovDeg = 66,
): CameraIntrinsics {
  const safeW = Math.max(1, width)
  const safeH = Math.max(1, height)
  const fovRad = (Math.max(20, Math.min(140, horizontalFovDeg)) * Math.PI) / 180
  const fx = safeW / (2 * Math.tan(fovRad / 2))
  const fy = fx
  const cx = safeW / 2
  const cy = safeH / 2

  const K: Mat3 = [
    [fx, 0, cx],
    [0, fy, cy],
    [0, 0, 1],
  ]
  const KInv: Mat3 = [
    [1 / fx, 0, -cx / fx],
    [0, 1 / fy, -cy / fy],
    [0, 0, 1],
  ]

  return { width: safeW, height: safeH, fx, fy, cx, cy, K, KInv }
}

export function buildProjectionMatrix(
  K: Mat3,
  R: Mat3,
  t: Vec3,
): [
  [number, number, number, number],
  [number, number, number, number],
  [number, number, number, number],
] {
  const kr = mat3Mul(K, R)
  const kt = mat3MulVec(K, t)
  return [
    [kr[0][0], kr[0][1], kr[0][2], kt.x],
    [kr[1][0], kr[1][1], kr[1][2], kt.y],
    [kr[2][0], kr[2][1], kr[2][2], kt.z],
  ]
}

export function projectWorldPoint(
  intrinsics: CameraIntrinsics,
  R: Mat3,
  t: Vec3,
  worldPt: Vec3,
): { u: number; v: number; depth: number } | null {
  const camPt = {
    x: R[0][0] * worldPt.x + R[0][1] * worldPt.y + R[0][2] * worldPt.z + t.x,
    y: R[1][0] * worldPt.x + R[1][1] * worldPt.y + R[1][2] * worldPt.z + t.y,
    z: R[2][0] * worldPt.x + R[2][1] * worldPt.y + R[2][2] * worldPt.z + t.z,
  }
  if (camPt.z <= 1e-6) return null
  return {
    u: (intrinsics.fx * camPt.x) / camPt.z + intrinsics.cx,
    v: (intrinsics.fy * camPt.y) / camPt.z + intrinsics.cy,
    depth: camPt.z,
  }
}

function computeHartleyTransform(pts: readonly Point2D[]): { T: Mat3; normPts: Point2D[] } {
  const n = pts.length
  let mx = 0
  let my = 0
  for (const p of pts) {
    mx += p.x
    my += p.y
  }
  mx /= n
  my /= n

  let meanDist = 0
  for (const p of pts) {
    meanDist += Math.hypot(p.x - mx, p.y - my)
  }
  meanDist /= n
  const s = meanDist > 1e-12 ? Math.SQRT2 / meanDist : 1

  const T: Mat3 = [
    [s, 0, -s * mx],
    [0, s, -s * my],
    [0, 0, 1],
  ]
  const normPts = pts.map((p) => ({ x: s * (p.x - mx), y: s * (p.y - my) }))
  return { T, normPts }
}

/**
 * Computes 3x3 planar homography H mapping (worldX, worldY, 1) -> (u, v, 1)
 * using Hartley-normalized DLT and SVD.
 */
export function computePlanarHomography(correspondences: readonly PlanarCorrespondence[]): Mat3 | null {
  if (correspondences.length < 4) return null

  const worldPts = correspondences.map((c) => ({ x: c.worldX, y: c.worldY }))
  const imgPts = correspondences.map((c) => ({ x: c.u, y: c.v }))
  const { T: Tw, normPts: wNorm } = computeHartleyTransform(worldPts)
  const { T: Ti, normPts: iNorm } = computeHartleyTransform(imgPts)
  const TiInv = mat3Inv(Ti)
  if (!TiInv) return null

  const A: number[][] = []
  for (let i = 0; i < correspondences.length; i += 1) {
    const x = wNorm[i].x
    const y = wNorm[i].y
    const u = iNorm[i].x
    const v = iNorm[i].y
    A.push([-x, -y, -1, 0, 0, 0, u * x, u * y, u])
    A.push([0, 0, 0, -x, -y, -1, v * x, v * y, v])
  }

  const h = smallestRightSingularVector(A)
  if (h.length !== 9) return null

  const hNorm: Mat3 = [
    [h[0], h[1], h[2]],
    [h[3], h[4], h[5]],
    [h[6], h[7], h[8]],
  ]

  const H = mat3Mul(TiInv, mat3Mul(hNorm, Tw))
  const scale = Math.abs(H[2][2]) > 1e-12 ? H[2][2] : 1
  return [
    [H[0][0] / scale, H[0][1] / scale, H[0][2] / scale],
    [H[1][0] / scale, H[1][1] / scale, H[1][2] / scale],
    [H[2][0] / scale, H[2][1] / scale, H[2][2] / scale],
  ]
}

function evalPlanarResiduals(
  intrinsics: CameraIntrinsics,
  R: Mat3,
  t: Vec3,
  correspondences: readonly PlanarCorrespondence[],
): number[] | null {
  const res: number[] = []
  for (const c of correspondences) {
    const proj = projectWorldPoint(intrinsics, R, t, vec3(c.worldX, c.worldY, 0))
    if (!proj) return null
    res.push(proj.u - c.u, proj.v - c.v)
  }
  return res
}

function refinePoseLM(
  intrinsics: CameraIntrinsics,
  initR: Mat3,
  initT: Vec3,
  correspondences: readonly PlanarCorrespondence[],
  maxIters = 20,
): { R: Mat3; t: Vec3; rmsePx: number } {
  let R = initR
  let t = initT
  let r = evalPlanarResiduals(intrinsics, R, t, correspondences)
  if (!r) return { R, t, rmsePx: 999 }

  let cost = r.reduce((s, v) => s + v * v, 0)
  let lambda = 1e-3
  const eps = 1e-6

  for (let iter = 0; iter < maxIters; iter += 1) {
    if (cost < 1e-10) break
    const m = r.length
    const J: number[][] = Array.from({ length: m }, () => new Array<number>(6).fill(0))

    // Numeric finite-difference Jacobian over 6-DOF [wx, wy, wz, dtx, dty, dtz]
    for (let p = 0; p < 6; p += 1) {
      let candR = R
      let candT = t
      if (p < 3) {
        const w = vec3(p === 0 ? eps : 0, p === 1 ? eps : 0, p === 2 ? eps : 0)
        candR = mat3Mul(rodriguesToMat3(w), R)
      } else {
        candT = vec3(
          t.x + (p === 3 ? eps : 0),
          t.y + (p === 4 ? eps : 0),
          t.z + (p === 5 ? eps : 0),
        )
      }
      const rPert = evalPlanarResiduals(intrinsics, candR, candT, correspondences)
      if (!rPert) continue
      for (let i = 0; i < m; i += 1) {
        J[i][p] = (rPert[i] - r[i]) / eps
      }
    }

    const H: number[][] = Array.from({ length: 6 }, () => new Array<number>(6).fill(0))
    const g = new Array<number>(6).fill(0)
    for (let i = 0; i < m; i += 1) {
      for (let a = 0; a < 6; a += 1) {
        g[a] -= J[i][a] * r[i]
        for (let b = a; b < 6; b += 1) {
          H[a][b] += J[i][a] * J[i][b]
        }
      }
    }
    for (let a = 0; a < 6; a += 1) {
      for (let b = 0; b < a; b += 1) H[a][b] = H[b][a]
      H[a][a] += lambda * Math.max(1, H[a][a])
    }

    const delta = solveLinearSystem(H, g)
    if (!delta) {
      lambda *= 10
      continue
    }

    const stepR = projectToSO3(mat3Mul(rodriguesToMat3(vec3(delta[0], delta[1], delta[2])), R))
    const stepT = vec3(t.x + delta[3], t.y + delta[4], t.z + delta[5])
    const rNew = evalPlanarResiduals(intrinsics, stepR, stepT, correspondences)
    if (!rNew) {
      lambda *= 10
      continue
    }

    const newCost = rNew.reduce((s, v) => s + v * v, 0)
    if (newCost < cost) {
      const improvement = cost - newCost
      R = stepR
      t = stepT
      r = rNew
      cost = newCost
      lambda = Math.max(1e-7, lambda * 0.3)
      if (improvement < 1e-10) break
    } else {
      lambda *= 5
    }
  }

  const rmsePx = Math.sqrt(cost / Math.max(1, correspondences.length))
  return { R, t, rmsePx }
}

/**
 * Calibrates a single camera's world extrinsics [R | t] from 4+ coplanar target points (Z = 0)
 * using Zhang's homography decomposition + SO(3) polar projection + LM nonlinear refinement.
 */
export function calibrateCameraFromPlanarTarget(
  id: 'camA' | 'camB',
  intrinsics: CameraIntrinsics,
  correspondences: readonly PlanarCorrespondence[],
): CalibratedCamera | null {
  const H = computePlanarHomography(correspondences)
  if (!H) return null

  const M = mat3Mul(intrinsics.KInv, H)
  const m1 = vec3(M[0][0], M[1][0], M[2][0])
  const m2 = vec3(M[0][1], M[1][1], M[2][1])
  const m3 = vec3(M[0][2], M[1][2], M[2][2])

  const n1 = norm3(m1)
  const n2 = norm3(m2)
  if (n1 < 1e-10 || n2 < 1e-10) return null

  let lam = 2 / (n1 + n2)
  if (m3.z * lam < 0) lam = -lam

  const r1 = scale3(m1, lam)
  const r2 = scale3(m2, lam)
  const r3 = cross3(r1, r2)
  const initT = scale3(m3, lam)

  const rawR: Mat3 = [
    [r1.x, r2.x, r3.x],
    [r1.y, r2.y, r3.y],
    [r1.z, r2.z, r3.z],
  ]
  const initR = projectToSO3(rawR)
  const refined = refinePoseLM(intrinsics, initR, initT, correspondences)

  const centerWorld = scale3(mat3MulVec(mat3Transpose(refined.R), refined.t), -1)
  const P = buildProjectionMatrix(intrinsics.K, refined.R, refined.t)

  return {
    id,
    intrinsics,
    R: refined.R,
    t: refined.t,
    P,
    centerWorld,
    reprojectionRmsePx: Math.round(refined.rmsePx * 1000) / 1000,
  }
}

/**
 * Calibrates a dual-phone stereo rig from a shared floor rectangle or upright checkerboard.
 */
export function calibrateStereoRigFromPlanarTarget(params: {
  intrinsicsA: CameraIntrinsics
  intrinsicsB: CameraIntrinsics
  correspondencesA: readonly PlanarCorrespondence[]
  correspondencesB: readonly PlanarCorrespondence[]
}): StereoRigCalibration | null {
  const camA = calibrateCameraFromPlanarTarget('camA', params.intrinsicsA, params.correspondencesA)
  const camB = calibrateCameraFromPlanarTarget('camB', params.intrinsicsB, params.correspondencesB)
  if (!camA || !camB) return null

  const baselineMeters = dist3(camA.centerWorld, camB.centerWorld)

  // Convergence angle between the two camera optical axes pointing toward the target origin
  const lookA = normalize3(sub3(vec3(0, 0, 0), camA.centerWorld))
  const lookB = normalize3(sub3(vec3(0, 0, 0), camB.centerWorld))
  const cosAng = Math.max(-1, Math.min(1, dot3(lookA, lookB)))
  const convergenceAngleDeg = (Math.acos(cosAng) * 180) / Math.PI
  const meanReprojectionRmsePx = (camA.reprojectionRmsePx + camB.reprojectionRmsePx) / 2

  let quality: StereoRigCalibration['quality'] = 'good'
  let note = `Stereo calibrated: ${baselineMeters.toFixed(2)} m baseline, ${convergenceAngleDeg.toFixed(1)} deg convergence, ${meanReprojectionRmsePx.toFixed(2)} px RMSE.`

  if (meanReprojectionRmsePx > 6 || baselineMeters < 0.35 || convergenceAngleDeg < 18 || convergenceAngleDeg > 155) {
    quality = 'poor'
    note = `Weak stereo geometry (${baselineMeters.toFixed(2)} m baseline, ${convergenceAngleDeg.toFixed(1)} deg angle, ${meanReprojectionRmsePx.toFixed(1)} px RMSE). Place phones 60-90 deg apart and re-click corners carefully.`
  } else if (meanReprojectionRmsePx > 2.5 || convergenceAngleDeg < 35 || convergenceAngleDeg > 125) {
    quality = 'warn'
    note = `Moderate stereo geometry (${baselineMeters.toFixed(2)} m baseline, ${convergenceAngleDeg.toFixed(1)} deg angle, ${meanReprojectionRmsePx.toFixed(2)} px RMSE). Optimal phone separation is 60-90 deg.`
  }

  return {
    camA,
    camB,
    baselineMeters: Math.round(baselineMeters * 1000) / 1000,
    convergenceAngleDeg: Math.round(convergenceAngleDeg * 10) / 10,
    meanReprojectionRmsePx: Math.round(meanReprojectionRmsePx * 1000) / 1000,
    quality,
    note,
  }
}

/**
 * Helper to construct a mathematically exact calibrated camera at world position `eyeWorld`
 * looking at `targetWorld` (used for ground-truth 3D benchmarks and 3D reference trials).
 */
export function createLookAtCamera(
  id: 'camA' | 'camB',
  intrinsics: CameraIntrinsics,
  eyeWorld: Vec3,
  targetWorld: Vec3,
  worldUp: Vec3 = vec3(0, 1, 0),
): CalibratedCamera {
  const zAxis = normalize3(sub3(targetWorld, eyeWorld))
  // Right-handed pinhole camera: +x right, +y down, +z forward
  const xAxis = normalize3(cross3(zAxis, worldUp))
  const yAxis = normalize3(cross3(zAxis, xAxis))

  const R: Mat3 = [
    [xAxis.x, xAxis.y, xAxis.z],
    [yAxis.x, yAxis.y, yAxis.z],
    [zAxis.x, zAxis.y, zAxis.z],
  ]
  const t = scale3(mat3MulVec(R, eyeWorld), -1)
  const P = buildProjectionMatrix(intrinsics.K, R, t)

  return {
    id,
    intrinsics,
    R,
    t,
    P,
    centerWorld: eyeWorld,
    reprojectionRmsePx: 0,
  }
}