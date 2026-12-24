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

export interface Svd3x3Result {
  U: Mat3
  S: [number, number, number]
  V: Mat3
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

export function skew3(v: Vec3): Mat3 {
  return [
    [0, -v.z, v.y],
    [v.z, 0, -v.x],
    [-v.y, v.x, 0],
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
 * Full 3x3 Singular Value Decomposition A = U * diag(S) * V^T with S[0] >= S[1] >= S[2] >= 0.
 */
export function svd3x3(A: Mat3): Svd3x3Result {
  const ata = mat3Mul(mat3Transpose(A), A)
  const { eigenvalues, eigenvectors } = jacobiSymmetricEigen(ata, 100)

  const order = [0, 1, 2].sort((i, j) => eigenvalues[j] - eigenvalues[i])
  const s0 = Math.sqrt(Math.max(0, eigenvalues[order[0]]))
  const s1 = Math.sqrt(Math.max(0, eigenvalues[order[1]]))
  const s2 = Math.sqrt(Math.max(0, eigenvalues[order[2]]))

  const vCols: [Vec3, Vec3, Vec3] = [
    normalize3(vec3(eigenvectors[0][order[0]], eigenvectors[1][order[0]], eigenvectors[2][order[0]])),
    normalize3(vec3(eigenvectors[0][order[1]], eigenvectors[1][order[1]], eigenvectors[2][order[1]])),
    normalize3(vec3(eigenvectors[0][order[2]], eigenvectors[1][order[2]], eigenvectors[2][order[2]])),
  ]

  let V: Mat3 = [
    [vCols[0].x, vCols[1].x, vCols[2].x],
    [vCols[0].y, vCols[1].y, vCols[2].y],
    [vCols[0].z, vCols[1].z, vCols[2].z],
  ]
  if (mat3Det(V) < 0) {
    vCols[2] = scale3(vCols[2], -1)
    V = [
      [vCols[0].x, vCols[1].x, vCols[2].x],
      [vCols[0].y, vCols[1].y, vCols[2].y],
      [vCols[0].z, vCols[1].z, vCols[2].z],
    ]
  }

  const pickOrtho = (a: Vec3): Vec3 => {
    const ref = Math.abs(a.x) < 0.8 ? vec3(1, 0, 0) : vec3(0, 1, 0)
    return normalize3(cross3(a, ref))
  }

  const u0 = s0 > 1e-10 ? normalize3(mat3MulVec(A, vCols[0])) : vec3(1, 0, 0)
  let u1 = s1 > 1e-10 ? normalize3(mat3MulVec(A, vCols[1])) : pickOrtho(u0)
  u1 = normalize3(sub3(u1, scale3(u0, dot3(u1, u0))))
  if (norm3(u1) < 0.5) u1 = pickOrtho(u0)

  let u2 = normalize3(cross3(u0, u1))
  if (s2 > 1e-10 && dot3(u2, mat3MulVec(A, vCols[2])) < 0) {
    u2 = scale3(u2, -1)
  }

  const U: Mat3 = [
    [u0.x, u1.x, u2.x],
    [u0.y, u1.y, u2.y],
    [u0.z, u1.z, u2.z],
  ]

  return { U, S: [s0, s1, s2], V }
}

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