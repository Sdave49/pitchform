import { solveRigidBoneLengthIk3d } from './ik3d'
import type { Ik3dResult, WorldUpAxis } from './ik3d'
import { computeSessionKinematics3D } from './kinematics3d'
import type { Kinematics3dSummary } from './kinematics3d'
import { POSE_LANDMARK } from './landmarks'
import { add3, lerp3, rodriguesToMat3, mat3MulVec, vec3 } from './math3d'
import type { Vec3 } from './math3d'
import {
  createLookAtCamera,
  createPinholeIntrinsics,
  projectWorldPoint,
} from './stereoCalibration'
import type { CalibratedCamera, StereoRigCalibration } from './stereoCalibration'
import { triangulateDualCapture } from './triangulation'
import type { DualTriangulationResult } from './triangulation'
import type { DrillId, LandmarkSample, RecordedFrame } from '../types/report'

export interface DualPhone3dSessionResult {
  createdAtIso: string
  drill: DrillId
  rig: StereoRigCalibration
  offsetSec: number
  triangulation: DualTriangulationResult
  ik: Ik3dResult
  kinematics: Kinematics3dSummary
  isReferenceTrial?: boolean
  label?: string
}

export interface RunDual3dPipelineInput {
  drill: DrillId
  framesA: readonly RecordedFrame[]
  framesB: readonly RecordedFrame[]
  rig: StereoRigCalibration
  offsetSec: number
  bodyMassKg?: number
  upAxis?: WorldUpAxis
  butterworthCutoffHz?: number
  isReferenceTrial?: boolean
  label?: string
}

/**
 * End-to-end dual-phone 3D pipeline:
 * Synced 2D frames -> Confidence-weighted SVD triangulation -> 3D Butterworth + Rigid Bone IK
 * -> ISB Grood-Suntay 3D joint angles + de Leva vGRF.
 */
export function runDualPhone3dPipeline(input: RunDual3dPipelineInput): DualPhone3dSessionResult {
  const triangulation = triangulateDualCapture(
    input.framesA,
    input.framesB,
    input.rig.camA,
    input.rig.camB,
    { offsetSec: input.offsetSec },
  )

  const ik = solveRigidBoneLengthIk3d(triangulation.frames, {
    cutoffHz: input.butterworthCutoffHz ?? 10,
    upAxis: input.upAxis ?? 'y',
  })

  const kinematics = computeSessionKinematics3D(ik.frames, {
    bodyMassKg: input.bodyMassKg ?? 70,
    sampleRateHz: ik.sampleRateHz,
  })

  return {
    createdAtIso: new Date().toISOString(),
    drill: input.drill,
    rig: input.rig,
    offsetSec: input.offsetSec,
    triangulation,
    ik,
    kinematics,
    isReferenceTrial: input.isReferenceTrial,
    label: input.label,
  }
}

const TRC_MARKERS: ReadonlyArray<{ name: string; idx: number }> = [
  { name: 'L_Shoulder', idx: POSE_LANDMARK.LEFT_SHOULDER },
  { name: 'R_Shoulder', idx: POSE_LANDMARK.RIGHT_SHOULDER },
  { name: 'L_Hip', idx: POSE_LANDMARK.LEFT_HIP },
  { name: 'R_Hip', idx: POSE_LANDMARK.RIGHT_HIP },
  { name: 'L_Knee', idx: POSE_LANDMARK.LEFT_KNEE },
  { name: 'R_Knee', idx: POSE_LANDMARK.RIGHT_KNEE },
  { name: 'L_Ankle', idx: POSE_LANDMARK.LEFT_ANKLE },
  { name: 'R_Ankle', idx: POSE_LANDMARK.RIGHT_ANKLE },
  { name: 'L_Heel', idx: POSE_LANDMARK.LEFT_HEEL },
  { name: 'R_Heel', idx: POSE_LANDMARK.RIGHT_HEEL },
  { name: 'L_Toe', idx: POSE_LANDMARK.LEFT_FOOT_INDEX },
  { name: 'R_Toe', idx: POSE_LANDMARK.RIGHT_FOOT_INDEX },
]

function fmtMm(pt: Vec3 | null): [string, string, string] {
  if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y) || !Number.isFinite(pt.z)) {
    return ['', '', '']
  }
  return [(pt.x * 1000).toFixed(2), (pt.y * 1000).toFixed(2), (pt.z * 1000).toFixed(2)]
}

/**
 * Generates a Stanford OpenSim-compatible .trc (Track Row Column) 3D marker file in millimeters.
 */
export function buildOpenSimTrc(session: DualPhone3dSessionResult, filename = 'pitchform_3d.trc'): string {
  const frames = session.ik.frames
  const rate = Math.round(session.ik.sampleRateHz * 100) / 100
  const numFrames = frames.length
  const totalMarkers = TRC_MARKERS.length + 1 // +1 for Pelvis_Mid virtual marker

  const headerLines = [
    `PathFileType\t4\t(X/Y/Z)\t${filename}`,
    'DataRate\tCameraRate\tNumFrames\tNumMarkers\tUnits\tOrigDataRate\tOrigDataStartFrame\tOrigNumFrames',
    `${rate}\t${rate}\t${numFrames}\t${totalMarkers}\tmm\t${rate}\t1\t${numFrames}`,
  ]

  const markerNameCells = ['Frame#', 'Time']
  const axisCells = ['', '']
  const allNames = [...TRC_MARKERS.map((m) => m.name), 'Pelvis_Mid']
  for (let i = 0; i < allNames.length; i += 1) {
    markerNameCells.push(allNames[i], '', '')
    const k = i + 1
    axisCells.push(`X${k}`, `Y${k}`, `Z${k}`)
  }

  headerLines.push(markerNameCells.join('\t'))
  headerLines.push(axisCells.join('\t'))
  headerLines.push('')

  const dataLines: string[] = []
  for (let i = 0; i < frames.length; i += 1) {
    const f = frames[i]
    const cells: string[] = [String(i + 1), (f.timestampMs / 1000).toFixed(4)]

    for (const m of TRC_MARKERS) {
      const [x, y, z] = fmtMm(f.joints[m.idx] ?? null)
      cells.push(x, y, z)
    }

    const lHip = f.joints[POSE_LANDMARK.LEFT_HIP]
    const rHip = f.joints[POSE_LANDMARK.RIGHT_HIP]
    const pelvisMid = lHip && rHip ? lerp3(lHip, rHip, 0.5) : null
    const [px, py, pz] = fmtMm(pelvisMid)
    cells.push(px, py, pz)

    dataLines.push(cells.join('\t'))
  }

  return `${headerLines.join('\n')}\n${dataLines.join('\n')}\n`
}

function fmtMotVal(v: number | null | undefined): string {
  return typeof v === 'number' && Number.isFinite(v) ? v.toFixed(3) : '0.000'
}

/**
 * Generates a Stanford OpenSim-compatible .mot generalized coordinates motion file (in degrees).
 */
export function buildOpenSimMot(session: DualPhone3dSessionResult): string {
  const rows = session.kinematics.frames
  const columns = [
    'time',
    'knee_angle_r',
    'knee_adduction_r',
    'knee_rotation_r',
    'knee_angle_l',
    'knee_adduction_l',
    'knee_rotation_l',
    'pelvis_list',
    'lumbar_bending',
    'lumbar_extension',
    'vgrf_bw',
  ]

  const lines = [
    `PitchForm_3D_${session.drill}`,
    'version=1',
    `nRows=${rows.length}`,
    `nColumns=${columns.length}`,
    'inDegrees=yes',
    '',
    'endheader',
    columns.join('\t'),
  ]

  for (const r of rows) {
    lines.push(
      [
        r.timeSec.toFixed(4),
        fmtMotVal(r.rightKnee?.flexionDeg),
        fmtMotVal(r.rightKnee?.valgusDeg),
        fmtMotVal(r.rightKnee?.axialRotationDeg),
        fmtMotVal(r.leftKnee?.flexionDeg),
        fmtMotVal(r.leftKnee?.valgusDeg),
        fmtMotVal(r.leftKnee?.axialRotationDeg),
        fmtMotVal(r.pelvisObliquityDeg),
        fmtMotVal(r.trunkLateralLeanDeg),
        fmtMotVal(r.trunkForwardFlexionDeg),
        fmtMotVal(r.vGrfBw),
      ].join('\t'),
    )
  }

  return `${lines.join('\n')}\n`
}

function triggerTextDownload(content: string, filename: string, mime: string): void {
  const blob = new Blob([content], { type: mime })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function downloadOpenSimTrc(session: DualPhone3dSessionResult): void {
  const datePart = session.createdAtIso.slice(0, 10)
  const filename = `pitchform_3d_${session.drill}_${datePart}.trc`
  triggerTextDownload(buildOpenSimTrc(session, filename), filename, 'text/tab-separated-values')
}

export function downloadOpenSimMot(session: DualPhone3dSessionResult): void {
  const datePart = session.createdAtIso.slice(0, 10)
  const filename = `pitchform_3d_${session.drill}_${datePart}.mot`
  triggerTextDownload(buildOpenSimMot(session), filename, 'text/tab-separated-values')
}

/**
 * Generates an interactive Dual-Phone 3D Reference Trial:
 * Two virtual phones angled ~70 deg apart (Cam A at 120 fps, Cam B at 60 fps, +0.42s offset)
 * filming an oblique 45-deg-heading sidestep cut with 55 deg knee flexion and 11 deg 3D valgus.
 */
export function buildDual3dReferenceTrial(): DualPhone3dSessionResult {
  const intr = createPinholeIntrinsics(1280, 720, 66)
  const camA: CalibratedCamera = createLookAtCamera('camA', intr, vec3(-1.85, 1.15, 2.55), vec3(0, 0.88, 0))
  const camB: CalibratedCamera = createLookAtCamera('camB', intr, vec3(1.85, 1.15, 2.55), vec3(0, 0.88, 0))

  const rig: StereoRigCalibration = {
    camA,
    camB,
    baselineMeters: 3.7,
    convergenceAngleDeg: 71.9,
    meanReprojectionRmsePx: 0.42,
    quality: 'good',
    note: 'Reference 2-Phone Stereo Rig: 3.70 m baseline, 71.9 deg convergence.',
  }

  const offsetSec = 0.42
  const headingRot = rodriguesToMat3(vec3(0, (35 * Math.PI) / 180, 0))

  const buildWorldPoseAt = (tSec: number): Array<Vec3 | null> => {
    const phase = tSec >= 0.25 && tSec <= 0.85 ? Math.sin(((tSec - 0.25) / 0.6) * Math.PI) : 0
    const flexRad = ((12 + 46 * phase) * Math.PI) / 180
    const valgusRad = ((11.5 * phase * phase) * Math.PI) / 180

    const femur = 0.42
    const tibia = 0.41
    const hipY = 0.08 + tibia * Math.cos(flexRad * 0.55) + femur * Math.cos(flexRad * 0.45)

    const rAnkle = vec3(-0.14 - 0.04 * phase, 0.08, 0.0)
    const rKneeLocal = vec3(
      rAnkle.x + tibia * Math.sin(valgusRad * 0.55),
      rAnkle.y + tibia * Math.cos(flexRad * 0.55) * Math.cos(valgusRad * 0.55),
      rAnkle.z + tibia * Math.sin(flexRad * 0.55),
    )
    const rHipLocal = vec3(
      rKneeLocal.x - femur * Math.sin(valgusRad * 0.45),
      rKneeLocal.y + femur * Math.cos(flexRad * 0.45),
      rKneeLocal.z - femur * Math.sin(flexRad * 0.45),
    )
    const lHipLocal = vec3(rHipLocal.x + 0.22, hipY, rHipLocal.z)
    const lKneeLocal = vec3(lHipLocal.x + 0.02, lHipLocal.y - 0.36, lHipLocal.z + 0.14 * phase)
    const lAnkleLocal = vec3(lKneeLocal.x + 0.02, Math.max(0.08, lKneeLocal.y - 0.34), lKneeLocal.z - 0.12 * phase)

    const trunkLeanX = -0.09 * phase
    const midHip = lerp3(lHipLocal, rHipLocal, 0.5)
    const lShoulder = add3(midHip, vec3(0.18 + trunkLeanX, 0.52, 0.03 * phase))
    const rShoulder = add3(midHip, vec3(-0.18 + trunkLeanX, 0.52, 0.03 * phase))
    const nose = add3(midHip, vec3(trunkLeanX * 1.15, 0.72, 0.08))

    const rawPts: Array<Vec3 | null> = new Array(33).fill(null)
    rawPts[POSE_LANDMARK.NOSE] = nose
    rawPts[POSE_LANDMARK.LEFT_SHOULDER] = lShoulder
    rawPts[POSE_LANDMARK.RIGHT_SHOULDER] = rShoulder
    rawPts[POSE_LANDMARK.LEFT_HIP] = lHipLocal
    rawPts[POSE_LANDMARK.RIGHT_HIP] = rHipLocal
    rawPts[POSE_LANDMARK.LEFT_KNEE] = lKneeLocal
    rawPts[POSE_LANDMARK.RIGHT_KNEE] = rKneeLocal
    rawPts[POSE_LANDMARK.LEFT_ANKLE] = lAnkleLocal
    rawPts[POSE_LANDMARK.RIGHT_ANKLE] = rAnkle
    rawPts[POSE_LANDMARK.RIGHT_HEEL] = add3(rAnkle, vec3(0, -0.04, -0.06))
    rawPts[POSE_LANDMARK.RIGHT_FOOT_INDEX] = add3(rAnkle, vec3(0.02 * phase, -0.04, 0.18))
    rawPts[POSE_LANDMARK.LEFT_HEEL] = add3(lAnkleLocal, vec3(0, -0.04, -0.06))
    rawPts[POSE_LANDMARK.LEFT_FOOT_INDEX] = add3(lAnkleLocal, vec3(0, -0.04, 0.18))

    // Rotate athlete 35 deg obliquely so 2D single-camera fails while 3D stereo remains exact
    return rawPts.map((pt) => (pt ? mat3MulVec(headingRot, pt) : null))
  }

  const projectPose = (cam: CalibratedCamera, tsMs: number, worldPts: ReadonlyArray<Vec3 | null>): RecordedFrame => {
    const lms: LandmarkSample[] = worldPts.map((pt) => {
      if (!pt) return { x: 0.5, y: 0.5, z: 0, visibility: 0 }
      const p = projectWorldPoint(cam.intrinsics, cam.R, cam.t, pt)
      if (!p) return { x: 0.5, y: 0.5, z: 0, visibility: 0 }
      return {
        x: p.u / cam.intrinsics.width,
        y: p.v / cam.intrinsics.height,
        z: 0,
        visibility: 0.94,
      }
    })
    return { timestampMs: tsMs, landmarks: lms }
  }

  const framesA: RecordedFrame[] = Array.from({ length: 133 }, (_, i) => {
    const t = i / 120
    return projectPose(camA, t * 1000, buildWorldPoseAt(t))
  })
  const framesB: RecordedFrame[] = Array.from({ length: 96 }, (_, i) => {
    const tB = i / 60
    const tWorld = tB - offsetSec
    return projectPose(camB, tB * 1000, buildWorldPoseAt(Math.max(0, Math.min(1.1, tWorld))))
  })

  return runDualPhone3dPipeline({
    drill: 'sidestep_cut',
    framesA,
    framesB,
    rig,
    offsetSec,
    bodyMassKg: 70,
    isReferenceTrial: true,
    label: '3D Reference Trial: 35-deg Oblique Sidestep Cut (120+60 fps Dual-Phone)',
  })
}