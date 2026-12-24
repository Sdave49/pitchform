export interface Vec3 {
  x: number
  y: number
  z: number
}

export type Mat3 = [
  [number, number, number],
  [number, number, number],
  [number, number, number],
]

export interface EigenResult {
  eigenvalues: number[]
  /** eigenvectors[row][col] where column k corresponds to eigenvalues[k] */
  eigenvectors: number[][]
}

export function vec3(x: number, y: number, z: number): Vec3 {
  return { x, y, z }
}

export function add3(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z }
}

export function sub3(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z }
}

export function scale3(a: Vec3, s: number): Vec3 {
  return { x: a.x * s, y: a.y * s, z: a.z * s }
}

export function dot3(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z
}

export function cross3(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  }
}

export function norm3(a: Vec3): number {
  return Math.hypot(a.x, a.y, a.z)
}

export function dist3(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
}

export function normalize3(a: Vec3): Vec3 {
  const n = norm3(a)
  if (n < 1e-12) return { x: 0, y: 0, z: 0 }
  return { x: a.x / n, y: a.y / n, z: a.z / n }
}

export function lerp3(a: Vec3, b: Vec3, t: number): Vec3 {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    z: a.z + (b.z - a.z) * t,
  }
}

export function mat3Identity(): Mat3 {
  return [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ]
}

export function mat3Transpose(m: Mat3): Mat3 {
  return [
    [m[0][0], m[1][0], m[2][0]],
    [m[0][1], m[1][1], m[2][1]],
    [m[0][2], m[1][2], m[2][2]],
  ]
}

export function mat3Mul(a: Mat3, b: Mat3): Mat3 {
  const out: Mat3 = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ]
  for (let r = 0; r < 3; r += 1) {
    for (let c = 0; c < 3; c += 1) {
      out[r][c] = a[r][0] * b[0][c] + a[r][1] * b[1][c] + a[r][2] * b[2][c]
    }
  }
  return out
}

export function mat3MulVec(m: Mat3, v: Vec3): Vec3 {
  return {
    x: m[0][0] * v.x + m[0][1] * v.y + m[0][2] * v.z,
    y: m[1][0] * v.x + m[1][1] * v.y + m[1][2] * v.z,
    z: m[2][0] * v.x + m[2][1] * v.y + m[2][2] * v.z,
  }
}

export function mat3Det(m: Mat3): number {
  return (
    m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) -
    m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) +
    m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0])
  )
}

export function mat3Inv(m: Mat3): Mat3 | null {
  const det = mat3Det(m)
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null
  const invDet = 1 / det
  return [
    [
      (m[1][1] * m[2][2] - m[1][2] * m[2][1]) * invDet,
      (m[0][2] * m[2][1] - m[0][1] * m[2][2]) * invDet,
      (m[0][1] * m[1][2] - m[0][2] * m[1][1]) * invDet,
    ],
    [
      (m[1][2] * m[2][0] - m[1][0] * m[2][2]) * invDet,
      (m[0][0] * m[2][2] - m[0][2] * m[2][0]) * invDet,
      (m[0][2] * m[1][0] - m[0][0] * m[1][2]) * invDet,
    ],
    [
      (m[1][0] * m[2][1] - m[1][1] * m[2][0]) * invDet,
      (m[0][1] * m[2][0] - m[0][0] * m[2][1]) * invDet,
      (m[0][0] * m[1][1] - m[0][1] * m[1][0]) * invDet,
    ],
  ]
}

/**
 * Rodrigues' rotation formula: exp([w]_x) for rotation vector w (radians).
 */
export function rodriguesToMat3(w: Vec3): Mat3 {
  const theta = norm3(w)
  if (theta < 1e-12) return mat3Identity()
  const kx = w.x / theta
  const ky = w.y / theta
  const kz = w.z / theta
  const c = Math.cos(theta)
  const s = Math.sin(theta)
  const v = 1 - c

  return [
    [kx * kx * v + c, kx * ky * v - kz * s, kx * kz * v + ky * s],
    [ky * kx * v + kz * s, ky * ky * v + c, ky * kz * v - kx * s],
    [kz * kx * v - ky * s, kz * ky * v + kx * s, kz * kz * v + c],
  ]
}

/**
 * Cyclic Jacobi eigendecomposition for real symmetric n x n matrices.
 */
export function jacobiSymmetricEigen(matrix: readonly (readonly number[])[], maxSweeps = 100): EigenResult {
  const n = matrix.length
  const a: number[][] = matrix.map((row) => [...row])
  const v: number[][] = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)),
  )

  for (let sweep = 0; sweep < maxSweeps; sweep += 1) {
    let maxOff = 0
    for (let p = 0; p < n; p += 1) {
      for (let q = p + 1; q < n; q += 1) {
        const val = Math.abs(a[p][q])
        if (val > maxOff) maxOff = val
      }
    }
    if (maxOff < 1e-14) break

    for (let p = 0; p < n; p += 1) {
      for (let q = p + 1; q < n; q += 1) {
        const apq = a[p][q]
        if (Math.abs(apq) < 1e-15) continue

        const app = a[p][p]
        const aqq = a[q][q]
        const tau = (aqq - app) / (2 * apq)
        const t =
          tau >= 0
            ? 1 / (tau + Math.sqrt(1 + tau * tau))
            : -1 / (-tau + Math.sqrt(1 + tau * tau))
        const c = 1 / Math.sqrt(1 + t * t)
        const s = t * c

        a[p][p] = app - t * apq
        a[q][q] = aqq + t * apq
        a[p][q] = 0
        a[q][p] = 0

        for (let r = 0; r < n; r += 1) {
          if (r === p || r === q) continue
          const arp = a[r][p]
          const arq = a[r][q]
          a[r][p] = c * arp - s * arq
          a[p][r] = a[r][p]
          a[r][q] = s * arp + c * arq
          a[q][r] = a[r][q]
        }

        for (let r = 0; r < n; r += 1) {
          const vrp = v[r][p]
          const vrq = v[r][q]
          v[r][p] = c * vrp - s * vrq
          v[r][q] = s * vrp + c * vrq
        }
      }
    }
  }

  return {
    eigenvalues: Array.from({ length: n }, (_, i) => a[i][i]),
    eigenvectors: v,
  }
}

/**
 * Finds the unit right singular vector corresponding to the smallest singular value of m x n
 * matrix A (minimizing ||A x|| subject to ||x|| = 1) via Jacobi eigendecomposition of A^T A.
 */
export function smallestRightSingularVector(A: readonly (readonly number[])[]): number[] {
  const m = A.length
  if (m === 0) return []
  const n = A[0].length
  if (n === 0) return []

  const ata: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0))
  let maxAbs = 0
  for (let i = 0; i < n; i += 1) {
    for (let j = i; j < n; j += 1) {
      let sum = 0
      for (let r = 0; r < m; r += 1) {
        sum += A[r][i] * A[r][j]
      }
      ata[i][j] = sum
      ata[j][i] = sum
      const absVal = Math.abs(sum)
      if (absVal > maxAbs) maxAbs = absVal
    }
  }

  if (maxAbs > 1e-18) {
    for (let i = 0; i < n; i += 1) {
      for (let j = 0; j < n; j += 1) {
        ata[i][j] /= maxAbs
      }
    }
  }

  const { eigenvalues, eigenvectors } = jacobiSymmetricEigen(ata, 120)
  let minIdx = 0
  for (let i = 1; i < n; i += 1) {
    if (eigenvalues[i] < eigenvalues[minIdx]) minIdx = i
  }

  const vec = Array.from({ length: n }, (_, r) => eigenvectors[r][minIdx])
  const len = Math.hypot(...vec)
  return len > 1e-12 ? vec.map((x) => x / len) : vec
}

/**
 * Projects an approximate 3x3 rotation matrix onto the closest exact proper rotation in SO(3)
 * (minimizing Frobenius norm via polar decomposition R_opt = R * (R^T R)^{-1/2}).
 */
export function projectToSO3(raw: Mat3): Mat3 {
  const rt = mat3Transpose(raw)
  const s = mat3Mul(rt, raw)
  const { eigenvalues, eigenvectors } = jacobiSymmetricEigen(s, 80)

  const invSqrtS: Mat3 = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ]
  for (let k = 0; k < 3; k += 1) {
    const lam = Math.max(1e-12, eigenvalues[k])
    const invSqrt = 1 / Math.sqrt(lam)
    for (let r = 0; r < 3; r += 1) {
      for (let c = 0; c < 3; c += 1) {
        invSqrtS[r][c] += eigenvectors[r][k] * invSqrt * eigenvectors[c][k]
      }
    }
  }

  const rOpt = mat3Mul(raw, invSqrtS)
  if (mat3Det(rOpt) < 0) {
    rOpt[0][2] = -rOpt[0][2]
    rOpt[1][2] = -rOpt[1][2]
    rOpt[2][2] = -rOpt[2][2]
  }
  return rOpt
}

/**
 * Solves dense linear system A x = b using Gaussian elimination with partial pivoting.
 */
export function solveLinearSystem(A: readonly (readonly number[])[], b: readonly number[]): number[] | null {
  const n = b.length
  if (n === 0 || A.length !== n) return null

  const aug: number[][] = A.map((row, i) => [...row, b[i]])

  for (let col = 0; col < n; col += 1) {
    let pivotRow = col
    let maxVal = Math.abs(aug[col][col])
    for (let r = col + 1; r < n; r += 1) {
      const val = Math.abs(aug[r][col])
      if (val > maxVal) {
        maxVal = val
        pivotRow = r
      }
    }
    if (!Number.isFinite(maxVal) || maxVal < 1e-12) return null

    if (pivotRow !== col) {
      const tmp = aug[col]
      aug[col] = aug[pivotRow]
      aug[pivotRow] = tmp
    }

    const pivot = aug[col][col]
    for (let r = col + 1; r < n; r += 1) {
      const factor = aug[r][col] / pivot
      if (factor === 0) continue
      for (let c = col; c <= n; c += 1) {
        aug[r][c] -= factor * aug[col][c]
      }
    }
  }

  const x = new Array<number>(n).fill(0)
  for (let r = n - 1; r >= 0; r -= 1) {
    let sum = aug[r][n]
    for (let c = r + 1; c < n; c += 1) {
      sum -= aug[r][c] * x[c]
    }
    x[r] = sum / aug[r][r]
    if (!Number.isFinite(x[r])) return null
  }
  return x
}