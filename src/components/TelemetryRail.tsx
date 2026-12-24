import type { TrackingAssessment } from '../engine/captureUtils'
import { POSE_LANDMARK } from '../engine/landmarks'
import type { FrameKinematics } from '../engine/metrics'
import type { CameraPlane, DrillId, LandmarkSample } from '../types/report'

export interface EngineRuntimeHud {
  stageMode: 'live' | 'video' | 'replay'
  modelStatus: 'loading' | 'ready' | 'error'
  modelQuality: 'full' | 'heavy'
  delegate: 'GPU' | 'CPU'
  gpuFailover: boolean
  inferenceMs: number
  recordedCount: number
  isRecording: boolean
  isExtracting: boolean
}

interface TelemetryRailProps {
  drillId: DrillId
  cameraPlane: CameraPlane
  kinematics: FrameKinematics | null
  landmarks: readonly LandmarkSample[] | null
  tracking: TrackingAssessment
  runtime: EngineRuntimeHud
  protractorDeg: number | null
}

const JOINT_CELLS: ReadonlyArray<{ label: string; idx: number; side: 'L' | 'R' }> = [
  { label: 'L HIP', idx: POSE_LANDMARK.LEFT_HIP, side: 'L' },
  { label: 'R HIP', idx: POSE_LANDMARK.RIGHT_HIP, side: 'R' },
  { label: 'L KNEE', idx: POSE_LANDMARK.LEFT_KNEE, side: 'L' },
  { label: 'R KNEE', idx: POSE_LANDMARK.RIGHT_KNEE, side: 'R' },
  { label: 'L ANK', idx: POSE_LANDMARK.LEFT_ANKLE, side: 'L' },
  { label: 'R ANK', idx: POSE_LANDMARK.RIGHT_ANKLE, side: 'R' },
  { label: 'L HEEL', idx: POSE_LANDMARK.LEFT_HEEL, side: 'L' },
  { label: 'R HEEL', idx: POSE_LANDMARK.RIGHT_HEEL, side: 'R' },
]

function fmtDeg(val: number | null | undefined, signed = false): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '--'
  const prefix = signed && val > 0 ? '+' : ''
  return `${prefix}${val.toFixed(1)}\u00b0`
}

function dotColorForVis(vis: number): string {
  if (vis >= 0.72) return 'bg-emerald-400'
  if (vis >= 0.45) return 'bg-amber-400'
  return 'bg-rose-500'
}

export function TelemetryRail({
  drillId,
  cameraPlane,
  kinematics,
  landmarks,
  tracking,
  runtime,
  protractorDeg,
}: TelemetryRailProps) {
  const yawErr = kinematics?.planeAlignmentErrorDeg ?? null
  const yawAligned = yawErr === null ? null : yawErr <= 15
  const yawBarPct = yawErr !== null ? Math.min(100, (yawErr / 45) * 100) : 0

  const statusDot =
    tracking.quality === 'good'
      ? 'bg-emerald-400'
      : tracking.quality === 'warn'
        ? 'bg-amber-400'
        : 'bg-rose-500'

  const primaryLeftLabel =
    drillId === 'nordic_lower'
      ? 'FORWARD LEAN'
      : cameraPlane === 'sagittal'
        ? 'L KNEE FLEX'
        : 'L FPPA VALGUS'
  const primaryRightLabel =
    drillId === 'nordic_lower'
      ? 'HIP BREAK'
      : cameraPlane === 'sagittal'
        ? 'R KNEE FLEX'
        : 'R FPPA VALGUS'

  const primaryLeftVal =
    drillId === 'nordic_lower'
      ? fmtDeg(kinematics?.nordicForwardLeanDeg)
      : cameraPlane === 'sagittal'
        ? fmtDeg(kinematics?.leftKneeFlexionDeg)
        : fmtDeg(kinematics?.leftFppaDeg, true)

  const primaryRightVal =
    drillId === 'nordic_lower'
      ? fmtDeg(kinematics?.nordicHipBreakDeg)
      : cameraPlane === 'sagittal'
        ? fmtDeg(kinematics?.rightKneeFlexionDeg)
        : fmtDeg(kinematics?.rightFppaDeg, true)

  return (
    <aside className="flex flex-col gap-3 rounded-lg border border-hairline bg-surface p-3.5 text-xs">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-hairline pb-2.5">
        <span className="font-mono text-[11px] font-semibold uppercase tracking-widest text-zinc-400">
          LIVE TELEMETRY
        </span>
        <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-zinc-300">
          <span className={`h-1.5 w-1.5 rounded-full ${statusDot}`} />
          {tracking.avgVisibility > 0 ? `${Math.round(tracking.avgVisibility * 100)}%` : 'IDLE'}
        </span>
      </div>

      {/* Primary Joint Readouts */}
      <div className="grid grid-cols-2 gap-2">
        <div className="rounded-md border border-hairline bg-obsidian p-2.5">
          <div className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-wider text-zinc-500">
            <span className="h-1.5 w-1.5 rounded-full bg-accent-purple" />
            {primaryLeftLabel}
          </div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-zinc-100">
            {primaryLeftVal}
          </div>
        </div>
        <div className="rounded-md border border-hairline bg-obsidian p-2.5">
          <div className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-wider text-zinc-500">
            <span className="h-1.5 w-1.5 rounded-full bg-accent-orange" />
            {primaryRightLabel}
          </div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-zinc-100">
            {primaryRightVal}
          </div>
        </div>
      </div>

      {/* Secondary Clinical Readouts */}
      <div className="grid grid-cols-2 gap-2">
        <div className="rounded-md border border-hairline bg-obsidian px-2.5 py-2">
          <div className="text-[10px] uppercase tracking-wider text-zinc-500">TRUNK LEAN</div>
          <div className="mt-0.5 font-mono text-sm font-medium tabular-nums text-zinc-200">
            {fmtDeg(kinematics?.lateralTrunkLeanDeg)}
          </div>
        </div>
        <div className="rounded-md border border-hairline bg-obsidian px-2.5 py-2">
          <div className="text-[10px] uppercase tracking-wider text-zinc-500">PELVIC DROP</div>
          <div className="mt-0.5 font-mono text-sm font-medium tabular-nums text-zinc-200">
            {fmtDeg(kinematics?.pelvicDropDeg)}
          </div>
        </div>
      </div>

      {protractorDeg !== null && (
        <div className="flex items-center justify-between rounded-md border border-sky-500/40 bg-sky-500/10 px-2.5 py-2">
          <span className="font-mono text-[10px] uppercase tracking-wider text-sky-300">
            MANUAL PROTRACTOR
          </span>
          <span className="font-mono text-sm font-semibold tabular-nums text-sky-200">
            {protractorDeg.toFixed(1)}&deg;
          </span>
        </div>
      )}

      {/* 3D Camera Perspective Alignment Gate */}
      <div className="space-y-1.5 rounded-md border border-hairline bg-obsidian p-2.5">
        <div className="flex items-center justify-between text-[10px] uppercase tracking-wider">
          <span className="text-zinc-500">3D PLANE YAW OFFSET</span>
          <span
            className={`font-mono font-semibold tabular-nums ${
              yawAligned === null
                ? 'text-zinc-500'
                : yawAligned
                  ? 'text-emerald-400'
                  : 'text-rose-400'
            }`}
          >
            {yawErr !== null ? `${yawErr.toFixed(1)}\u00b0 ${yawAligned ? 'OK' : 'OFF-AXIS'}` : 'NO 3D'}
          </span>
        </div>
        <div className="relative h-1.5 w-full overflow-hidden rounded-sm bg-surface-raised">
          <div
            className="absolute inset-y-0 left-[33.3%] w-px bg-zinc-600"
            title="15 deg perspective limit"
          />
          <div
            className={`h-full transition-all duration-150 ${
              yawAligned === false ? 'bg-rose-500' : 'bg-emerald-500'
            }`}
            style={{ width: `${yawBarPct}%` }}
          />
        </div>
        <div className="flex justify-between font-mono text-[9px] text-zinc-600">
          <span>0&deg;</span>
          <span>15&deg; LIMIT</span>
          <span>45&deg;</span>
        </div>
      </div>

      {/* Lower-Body Joint Visibility Matrix */}
      <div className="space-y-1.5 rounded-md border border-hairline bg-obsidian p-2.5">
        <div className="text-[10px] font-medium uppercase tracking-wider text-zinc-500">
          LANDMARK CONFIDENCE
        </div>
        <div className="grid grid-cols-2 gap-1.5 font-mono text-[10px] tabular-nums">
          {JOINT_CELLS.map((cell) => {
            const vis = landmarks?.[cell.idx]?.visibility ?? 0
            return (
              <div
                key={cell.label}
                className="flex items-center justify-between rounded border border-hairline/70 bg-surface px-2 py-1"
              >
                <span className="text-zinc-400">{cell.label}</span>
                <span className="inline-flex items-center gap-1.5 text-zinc-200">
                  <span className={`h-1.5 w-1.5 rounded-full ${dotColorForVis(vis)}`} />
                  {landmarks ? `${Math.round(vis * 100)}%` : '--'}
                </span>
              </div>
            )
          })}
        </div>
      </div>

      {/* Engine Runtime Status */}
      <div className="mt-auto space-y-1 border-t border-hairline pt-2.5 font-mono text-[10px] text-zinc-400 tabular-nums">
        <div className="flex items-center justify-between">
          <span>STAGE MODE</span>
          <span className="uppercase text-zinc-200">{runtime.stageMode}</span>
        </div>
        <div className="flex items-center justify-between">
          <span>INFERENCE</span>
          <span className="text-zinc-200">
            {runtime.modelQuality.toUpperCase()} / {runtime.delegate}
            {runtime.inferenceMs > 0 ? ` (${runtime.inferenceMs.toFixed(0)} ms)` : ''}
          </span>
        </div>
        <div className="flex items-center justify-between">
          <span>BUFFER</span>
          <span className="text-zinc-200">{runtime.recordedCount} frames</span>
        </div>
        {runtime.gpuFailover && (
          <div className="mt-1 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[10px] text-amber-300">
            GPU fault detected - running on CPU failover.
          </div>
        )}
      </div>
    </aside>
  )
}