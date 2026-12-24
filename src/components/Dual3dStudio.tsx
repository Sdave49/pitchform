import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, MouseEvent } from 'react'
import {
  Activity,
  AlertTriangle,
  Bookmark,
  Box,
  CheckCircle2,
  Crosshair,
  Download,
  Pause,
  Play,
  PlayCircle,
  SkipBack,
  SkipForward,
  Sliders,
  Trash2,
  Upload,
  Volume2,
  X,
} from 'lucide-react'
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { Viewport3D } from './Viewport3D'
import { decodeMediaFileToMonoPcm, estimateAudioSyncOffset } from '../engine/audioSync'
import type { AudioSyncResult } from '../engine/audioSync'
import {
  autoCalibrateStereoFromPoses,
  estimateMotionSyncOffset,
} from '../engine/autoStereoCalibration'
import type { AutoStereoCalibrationResult } from '../engine/autoStereoCalibration'
import { isSupportedVideoFile } from '../engine/captureUtils'
import { extractClipDeterministic, seekVideoDeterministic } from '../engine/clipExtractor'
import { DRILLS } from '../engine/drills'
import {
  CALIBRATION_CORNER_LABELS,
  buildPlanarCorrespondences,
  orientationToUpAxis,
} from '../engine/dual3dHelpers'
import type { CalibrationOrientation } from '../engine/dual3dHelpers'
import {
  buildDual3dReferenceTrial,
  downloadOpenSimMot,
  downloadOpenSimTrc,
  runDualPhone3dPipeline,
} from '../engine/opensimExport'
import type { DualPhone3dSessionResult } from '../engine/opensimExport'
import { PitchFormPoseTracker } from '../engine/poseTracker'
import {
  calibrateStereoRigFromPlanarTarget,
  createPinholeIntrinsics,
} from '../engine/stereoCalibration'
import type { Point2D, StereoRigCalibration } from '../engine/stereoCalibration'
import type { DrillId } from '../types/report'

type CalibrationWorkflow = 'auto_zero_setup' | 'precision_target'

interface Chart3dTooltipProps {
  active?: boolean
  label?: string | number
  payload?: ReadonlyArray<{
    name?: string | number
    value?: unknown
    color?: string
  }>
  unit: string
}

function Chart3dTooltip({ active, label, payload, unit }: Chart3dTooltipProps) {
  if (!active || !payload || payload.length === 0) return null
  const t = typeof label === 'number' && Number.isFinite(label) ? `${label.toFixed(2)}s` : String(label ?? '')
  return (
    <div className="rounded-md border border-hairline-strong bg-obsidian/95 px-2.5 py-2 font-mono text-[11px] shadow-xl">
      <div className="mb-1 font-semibold text-zinc-200">{t}</div>
      <div className="space-y-0.5 tabular-nums">
        {payload.map((entry, i) => (
          <div key={`${String(entry.name)}-${i}`} className="flex items-center justify-between gap-4">
            <span className="inline-flex items-center gap-1.5 text-zinc-400">
              <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: entry.color ?? '#FF5A1F' }} />
              {String(entry.name ?? '')}
            </span>
            <span className="text-zinc-100">
              {typeof entry.value === 'number' ? `${entry.value.toFixed(1)}${unit}` : '--'}
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}

function formatSecTick(v: unknown): string {
  return typeof v === 'number' && Number.isFinite(v) ? `${v.toFixed(1)}s` : String(v ?? '')
}

function EnvelopeStrip({ bars, color, label }: { bars: readonly number[]; color: string; label: string }) {
  return (
    <div className="space-y-1">
      <div className="font-mono text-[10px] text-zinc-500">{label}</div>
      <div className="flex h-7 items-end gap-px rounded border border-hairline bg-obsidian px-1 py-0.5">
        {bars.length === 0 ? (
          <span className="m-auto font-mono text-[9px] text-zinc-600">NO AUDIO ENVELOPE</span>
        ) : (
          bars.map((v, idx) => (
            <div
              key={idx}
              className="flex-1 rounded-t-xs"
              style={{ height: `${Math.max(4, Math.round(v * 100))}%`, backgroundColor: color, opacity: 0.85 }}
            />
          ))
        )}
      </div>
    </div>
  )
}

const FPS_CHOICES = [30, 60, 120, 240] as const

interface Dual3dStudioProps {
  onSave3dToVault?: (session: DualPhone3dSessionResult) => Promise<void> | void
}

export function Dual3dStudio({ onSave3dToVault }: Dual3dStudioProps) {
  const inputARef = useRef<HTMLInputElement | null>(null)
  const inputBRef = useRef<HTMLInputElement | null>(null)
  const videoARef = useRef<HTMLVideoElement | null>(null)
  const videoBRef = useRef<HTMLVideoElement | null>(null)
  const urlARef = useRef<string | null>(null)
  const urlBRef = useRef<string | null>(null)
  const trackerRef = useRef<PitchFormPoseTracker | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const rafRef = useRef<number | null>(null)

  const [workflow, setWorkflow] = useState<CalibrationWorkflow>('auto_zero_setup')
  const [drillId, setDrillId] = useState<DrillId>('sidestep_cut')
  const [athleteHeightCm, setAthleteHeightCm] = useState<number>(175)
  const [bodyMassKg, setBodyMassKg] = useState<number>(70)

  const [fileA, setFileA] = useState<File | null>(null)
  const [fileB, setFileB] = useState<File | null>(null)
  const [fpsA, setFpsA] = useState<number>(60)
  const [fpsB, setFpsB] = useState<number>(60)
  const [fovA, setFovA] = useState<number>(66)
  const [fovB, setFovB] = useState<number>(66)
  const [dimsA, setDimsA] = useState<{ w: number; h: number }>({ w: 1280, h: 720 })
  const [dimsB, setDimsB] = useState<{ w: number; h: number }>({ w: 1280, h: 720 })

  const [audioSync, setAudioSync] = useState<AudioSyncResult | null>(null)
  const [syncSourceNote, setSyncSourceNote] = useState<string>('')
  const [syncBusy, setSyncBusy] = useState<boolean>(false)
  const [offsetSec, setOffsetSec] = useState<number>(0)

  const [calOrientation, setCalOrientation] = useState<CalibrationOrientation>('floor_z_up')
  const [targetWidthM, setTargetWidthM] = useState<number>(1.0)
  const [targetHeightM, setTargetHeightM] = useState<number>(1.0)
  const [clicksA, setClicksA] = useState<Point2D[]>([])
  const [clicksB, setClicksB] = useState<Point2D[]>([])
  const [rig, setRig] = useState<StereoRigCalibration | null>(null)
  const [autoCalStats, setAutoCalStats] = useState<AutoStereoCalibrationResult | null>(null)

  const [extractBusy, setExtractBusy] = useState<boolean>(false)
  const [extractPct, setExtractPct] = useState<number>(0)
  const [extractMsg, setExtractMsg] = useState<string>('')
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  const [session, setSession] = useState<DualPhone3dSessionResult | null>(null)
  const [vaultSaved3d, setVaultSaved3d] = useState<boolean>(false)
  const [sessionUpAxis, setSessionUpAxis] = useState<'y' | 'z'>('y')
  const [frameIdx, setFrameIdx] = useState<number>(0)
  const [isPlaying, setIsPlaying] = useState<boolean>(false)
  const [playRate, setPlayRate] = useState<number>(0.5)
  const frameIdxRef = useRef<number>(0)

  useEffect(() => {
    frameIdxRef.current = frameIdx
  }, [frameIdx])

  useEffect(() => {
    setVaultSaved3d(false)
  }, [session])

  useEffect(() => {
    return () => {
      abortRef.current?.abort()
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current)
      if (urlARef.current) URL.revokeObjectURL(urlARef.current)
      if (urlBRef.current) URL.revokeObjectURL(urlBRef.current)
      trackerRef.current?.close()
      trackerRef.current = null
    }
  }, [])

  const loadCameraFile = (cam: 'A' | 'B', file: File) => {
    if (!isSupportedVideoFile(file.name, file.type)) {
      setErrorMsg('Please select a supported video file (.mp4, .mov, .webm, .mkv, .m4v).')
      return
    }
    setErrorMsg(null)
    setAutoCalStats(null)
    const url = URL.createObjectURL(file)
    if (cam === 'A') {
      if (urlARef.current) URL.revokeObjectURL(urlARef.current)
      urlARef.current = url
      setFileA(file)
      setClicksA([])
      setRig(null)
      if (videoARef.current) {
        videoARef.current.src = url
        videoARef.current.load()
      }
    } else {
      if (urlBRef.current) URL.revokeObjectURL(urlBRef.current)
      urlBRef.current = url
      setFileB(file)
      setClicksB([])
      setRig(null)
      if (videoBRef.current) {
        videoBRef.current.src = url
        videoBRef.current.load()
      }
    }
  }

  const handleFileInput = (cam: 'A' | 'B') => (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (file) loadCameraFile(cam, file)
  }

  const handleAutoAudioSync = async (): Promise<AudioSyncResult | null> => {
    if (!fileA || !fileB) return null
    setSyncBusy(true)
    setErrorMsg(null)
    try {
      const [decA, decB] = await Promise.all([
        decodeMediaFileToMonoPcm(fileA),
        decodeMediaFileToMonoPcm(fileB),
      ])
      const res = estimateAudioSyncOffset(decA.pcm, decA.sampleRate, decB.pcm, decB.sampleRate)
      setAudioSync(res)
      if (res.confidence !== 'failed') {
        setOffsetSec(res.offsetSec)
        setSyncSourceNote(res.note)
      }
      return res
    } catch {
      setSyncSourceNote('Audio decode skipped; falling back to motion + epipolar sync.')
      return null
    } finally {
      setSyncBusy(false)
    }
  }

  const handleVideoCornerClick = (cam: 'A' | 'B') => (e: MouseEvent<HTMLDivElement>) => {
    if (workflow !== 'precision_target') return
    const rect = e.currentTarget.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return
    const pt: Point2D = {
      x: Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)),
    }
    if (cam === 'A') {
      setClicksA((prev) => (prev.length >= 4 ? [pt] : [...prev, pt]))
    } else {
      setClicksB((prev) => (prev.length >= 4 ? [pt] : [...prev, pt]))
    }
    setRig(null)
  }

  const handleCalibratePrecisionTarget = () => {
    setErrorMsg(null)
    const corrA = buildPlanarCorrespondences(
      clicksA,
      dimsA.w,
      dimsA.h,
      targetWidthM,
      targetHeightM,
      calOrientation,
    )
    const corrB = buildPlanarCorrespondences(
      clicksB,
      dimsB.w,
      dimsB.h,
      targetWidthM,
      targetHeightM,
      calOrientation,
    )
    if (!corrA || !corrB) {
      setErrorMsg('Click all 4 corners (TL -> TR -> BR -> BL) on both Cam A and Cam B first.')
      return
    }
    const intrA = createPinholeIntrinsics(dimsA.w, dimsA.h, fovA)
    const intrB = createPinholeIntrinsics(dimsB.w, dimsB.h, fovB)
    const calibrated = calibrateStereoRigFromPlanarTarget({
      intrinsicsA: intrA,
      intrinsicsB: intrB,
      correspondencesA: corrA,
      correspondencesB: corrB,
    })
    if (!calibrated) {
      setErrorMsg('Stereo calibration failed to converge. Re-click corners in TL -> TR -> BR -> BL order.')
      return
    }
    setRig(calibrated)
    setAutoCalStats(null)
  }

  const handleRunDual3d = async () => {
    const vidA = videoARef.current
    const vidB = videoBRef.current
    if (!vidA || !vidB || !fileA || !fileB) return
    if (workflow === 'precision_target' && !rig) return

    if (extractBusy) {
      abortRef.current?.abort()
      return
    }

    setErrorMsg(null)
    setExtractBusy(true)
    setExtractPct(0)
    setIsPlaying(false)

    const controller = new AbortController()
    abortRef.current = controller

    try {
      // Tier 1 Sync: Automatic Audio FFT cross-correlation
      let resolvedOffsetSec = offsetSec
      let audioLocked = false
      if (workflow === 'auto_zero_setup') {
        setExtractPct(4)
        setExtractMsg('Tier 1: Checking acoustic FFT sync across Phone A & B...')
        const aRes = await handleAutoAudioSync()
        if (controller.signal.aborted) return
        if (aRes && aRes.confidence === 'locked') {
          resolvedOffsetSec = aRes.offsetSec
          audioLocked = true
        }
      }

      // Deterministic 0-drop pose extraction on both phones
      setExtractPct(8)
      setExtractMsg('Loading MediaPipe HEAVY pose detector...')
      const tracker = trackerRef.current ?? new PitchFormPoseTracker()
      trackerRef.current = tracker
      await tracker.init('heavy')
      if (controller.signal.aborted) return

      setExtractMsg('Extracting Phone A (0-drop)...')
      const resA = await extractClipDeterministic({
        video: vidA,
        tracker,
        targetFps: fpsA,
        trimStartSec: 0,
        trimEndSec: vidA.duration,
        signal: controller.signal,
        onProgress: (p) => {
          setExtractPct(10 + Math.round(p.progressPct * 0.38))
          setExtractMsg(`Phone A: ${p.currentIndex}/${p.totalFrames} frames (${p.meanInferenceMs.toFixed(0)} ms/f)`)
        },
      })
      if (resA.aborted) return

      setExtractMsg('Extracting Phone B (0-drop)...')
      const resB = await extractClipDeterministic({
        video: vidB,
        tracker,
        targetFps: fpsB,
        trimStartSec: 0,
        trimEndSec: vidB.duration,
        signal: controller.signal,
        onProgress: (p) => {
          setExtractPct(48 + Math.round(p.progressPct * 0.38))
          setExtractMsg(`Phone B: ${p.currentIndex}/${p.totalFrames} frames (${p.meanInferenceMs.toFixed(0)} ms/f)`)
        },
      })
      if (resB.aborted) return

      if (resA.frames.length < 6 || resB.frames.length < 6) {
        setErrorMsg('Insufficient pose detections across Phone A / B. Keep full body framed in both angles.')
        return
      }

      // Tier 2 Sync Fallback: Vertical hip-velocity cross-correlation if audio wasn't locked
      if (workflow === 'auto_zero_setup' && !audioLocked) {
        setExtractPct(88)
        setExtractMsg('Tier 2: Syncing start delay via vertical hip-motion cross-correlation...')
        const motionRes = estimateMotionSyncOffset(resA.frames, resB.frames)
        if (motionRes.confidence !== 'failed') {
          resolvedOffsetSec = motionRes.offsetSec
          setOffsetSec(motionRes.offsetSec)
          setSyncSourceNote(motionRes.note)
        }
      }

      // Stage 2: HumanCalib 3D Procrustes + 7-DOF Focal-Length BA + Tier 3 Sub-Frame Time Refiner
      let activeRig = rig
      let upAxis: 'y' | 'z' = orientationToUpAxis(calOrientation)

      if (workflow === 'auto_zero_setup') {
        setExtractPct(92)
        setExtractMsg('Solving camera angles, heights, EIS focal lengths & sub-frame sync (7-DOF BA)...')
        const intrA = createPinholeIntrinsics(dimsA.w, dimsA.h, fovA)
        const intrB = createPinholeIntrinsics(dimsB.w, dimsB.h, fovB)
        const autoRes = autoCalibrateStereoFromPoses(resA.frames, resB.frames, intrA, intrB, {
          offsetSec: resolvedOffsetSec,
          athleteHeightM: athleteHeightCm / 100,
          refineTimeOffset: !audioLocked,
          refineFocalLength: true,
        })
        if (!autoRes) {
          setErrorMsg(
            'Auto-calibration could not converge. Keep both phones stationary (~45-90 deg apart) with full body visible.',
          )
          return
        }
        activeRig = autoRes.rig
        resolvedOffsetSec = autoRes.refinedOffsetSec
        setOffsetSec(autoRes.refinedOffsetSec)
        setRig(autoRes.rig)
        setAutoCalStats(autoRes)
        if (!audioLocked && Math.abs(autoRes.offsetAdjustmentMs) >= 1) {
          setSyncSourceNote(
            `Motion + Epipolar sub-frame lock: ${autoRes.refinedOffsetSec >= 0 ? '+' : ''}${autoRes.refinedOffsetSec.toFixed(4)}s (refined ${autoRes.offsetAdjustmentMs >= 0 ? '+' : ''}${autoRes.offsetAdjustmentMs.toFixed(1)} ms).`,
          )
        }
        upAxis = 'y'
      }

      if (!activeRig) return

      setExtractPct(96)
      setExtractMsg('Running SVD triangulation, 3D Butterworth & Rigid Bone-Length IK...')
      const dualResult = runDualPhone3dPipeline({
        drill: drillId,
        framesA: resA.frames,
        framesB: resB.frames,
        rig: activeRig,
        offsetSec: resolvedOffsetSec,
        bodyMassKg,
        upAxis,
        label: `Dual-Phone 3D (${workflow === 'auto_zero_setup' ? 'Procrustes + 7-DOF BA' : 'Target-Calibrated'}): ${fileA.name} + ${fileB.name}`,
      })

      setSession(dualResult)
      setSessionUpAxis(upAxis)
      setFrameIdx(0)
      setExtractPct(100)
      setExtractMsg('3D reconstruction complete.')
    } catch (err) {
      setErrorMsg(err instanceof Error ? `3D pipeline error: ${err.message}` : '3D pipeline failed.')
    } finally {
      setExtractBusy(false)
      abortRef.current = null
    }
  }

  const handleLoadReference3d = () => {
    setErrorMsg(null)
    setIsPlaying(false)
    const refSession = buildDual3dReferenceTrial()
    setSession(refSession)
    setSessionUpAxis('y')
    setRig(refSession.rig)
    setAutoCalStats(null)
    setOffsetSec(refSession.offsetSec)
    setFrameIdx(0)
  }

  const syncVideosToFrame = useCallback(
    (idx: number) => {
      if (!session || session.isReferenceTrial) return
      const f = session.ik.frames[idx]
      if (!f) return
      const tA = f.timestampMs / 1000
      const tB = Math.max(0, tA + session.offsetSec)
      if (videoARef.current && fileA) {
        void seekVideoDeterministic(videoARef.current, tA, undefined, 800)
      }
      if (videoBRef.current && fileB) {
        void seekVideoDeterministic(videoBRef.current, tB, undefined, 800)
      }
    },
    [session, fileA, fileB],
  )

  const jumpToFrame = useCallback(
    (idx: number) => {
      if (!session || session.ik.frames.length === 0) return
      const safe = Math.max(0, Math.min(session.ik.frames.length - 1, idx))
      setFrameIdx(safe)
      syncVideosToFrame(safe)
    },
    [session, syncVideosToFrame],
  )

  useEffect(() => {
    if (!isPlaying || !session || session.ik.frames.length < 2) return
    const frames = session.ik.frames
    const maxMs = frames[frames.length - 1].timestampMs
    let curMs = frames[frameIdxRef.current]?.timestampMs ?? 0
    if (curMs >= maxMs - 5) curMs = 0
    let lastNow = performance.now()

    const tick = (now: number) => {
      const dtMs = Math.min(80, now - lastNow) * playRate
      lastNow = now
      curMs += dtMs
      if (curMs >= maxMs) {
        setFrameIdx(frames.length - 1)
        setIsPlaying(false)
        rafRef.current = null
        return
      }
      let nextIdx = frameIdxRef.current
      while (nextIdx + 1 < frames.length && frames[nextIdx + 1].timestampMs <= curMs) {
        nextIdx += 1
      }
      if (nextIdx !== frameIdxRef.current) {
        setFrameIdx(nextIdx)
      }
      rafRef.current = requestAnimationFrame(tick)
    }

    rafRef.current = requestAnimationFrame(tick)
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current)
        rafRef.current = null
      }
    }
  }, [isPlaying, session, playRate])

  const chartData = useMemo(() => {
    if (!session) return []
    return session.kinematics.frames.map((f, idx) => ({
      idx,
      timeSec: f.timeSec,
      rFlex: f.rightKnee?.flexionDeg ?? null,
      lFlex: f.leftKnee?.flexionDeg ?? null,
      rValg: f.rightKnee?.valgusDeg ?? null,
      lValg: f.leftKnee?.valgusDeg ?? null,
      vGrfBw: f.vGrfBw,
    }))
  }, [session])

  const activeFrame3d = session?.ik.frames[frameIdx] ?? null
  const activeKin3d = session?.kinematics.frames[frameIdx] ?? null
  const degUnit = '\u00b0'

  const download3dJson = () => {
    if (!session) return
    const blob = new Blob([JSON.stringify(session, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `pitchform_3d_${session.drill}_${session.createdAtIso.slice(0, 10)}.json`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const canLaunch =
    Boolean(fileA && fileB) && (workflow === 'auto_zero_setup' || Boolean(rig))

  return (
    <div className="space-y-4">
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-hairline bg-surface p-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 font-mono text-[10px] font-semibold uppercase tracking-widest text-accent-orange">
            <Box className="h-3.5 w-3.5" />
            DUAL-PHONE 3D STUDIO // PROCRUSTES + 7-DOF FOCAL BUNDLE ADJUSTMENT + 3-TIER SYNC
          </div>
          <p className="max-w-2xl text-xs text-zinc-400">
            Prop two phones stationary ~45&deg;-90&deg; apart at any height or tilt, hit record on
            both, and upload. PitchForm auto-syncs delay (Audio FFT + Motion + Epipolar refiner),
            solves camera poses &amp; EIS lens crop with zero tape/boards, and checks the 15 mrad
            quality gate.
          </p>
        </div>

        <button
          type="button"
          onClick={handleLoadReference3d}
          className="inline-flex items-center gap-1.5 rounded-md border border-hairline-strong bg-surface-raised px-3 py-1.5 font-mono text-[11px] font-semibold text-zinc-100 transition hover:border-accent-orange"
        >
          <PlayCircle className="h-3.5 w-3.5 text-accent-orange" />
          Load 3D Reference Cut
        </button>
      </section>

      {errorMsg && (
        <div className="flex items-start gap-2 rounded-md border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
          <span>{errorMsg}</span>
        </div>
      )}

      <section className="space-y-3 rounded-lg border border-hairline bg-surface p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline pb-3">
          <div className="inline-flex rounded-md border border-hairline bg-obsidian p-0.5 font-mono text-[10px]">
            <button
              type="button"
              onClick={() => setWorkflow('auto_zero_setup')}
              className={`rounded px-2.5 py-1 font-semibold transition ${
                workflow === 'auto_zero_setup'
                  ? 'bg-accent-orange text-zinc-950'
                  : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              ZERO-SETUP AUTO-CALIBRATE
            </button>
            <button
              type="button"
              onClick={() => setWorkflow('precision_target')}
              className={`rounded px-2.5 py-1 font-semibold transition ${
                workflow === 'precision_target'
                  ? 'bg-surface-raised text-white'
                  : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              PRECISION TARGET (LAB / PHANTOM)
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] text-zinc-400">
            <label className="flex items-center gap-1">
              DRILL
              <select
                value={drillId}
                onChange={(e) => setDrillId(e.target.value as DrillId)}
                className="rounded border border-hairline bg-obsidian px-2 py-1 text-[11px] text-zinc-100"
              >
                {DRILLS.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.shortLabel}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-1">
              HEIGHT (CM)
              <input
                type="number"
                min={120}
                max={220}
                value={athleteHeightCm}
                onChange={(e) => setAthleteHeightCm(Math.max(120, Number(e.target.value) || 175))}
                className="w-16 rounded border border-hairline bg-obsidian px-2 py-1 text-[11px] text-zinc-100"
              />
            </label>
            <label className="flex items-center gap-1">
              MASS (KG)
              <input
                type="number"
                min={30}
                max={150}
                value={bodyMassKg}
                onChange={(e) => setBodyMassKg(Math.max(30, Number(e.target.value) || 70))}
                className="w-14 rounded border border-hairline bg-obsidian px-2 py-1 text-[11px] text-zinc-100"
              />
            </label>
          </div>
        </div>

        <div className="grid gap-3 lg:grid-cols-2">
          {(['A', 'B'] as const).map((cam) => {
            const isA = cam === 'A'
            const file = isA ? fileA : fileB
            const clicks = isA ? clicksA : clicksB
            const fps = isA ? fpsA : fpsB
            const fov = isA ? fovA : fovB
            const accent = isA ? 'text-accent-orange' : 'text-accent-purple'
            const strokeHex = isA ? '#FF5A1F' : '#7C6BF0'

            return (
              <div key={cam} className="space-y-2 rounded-md border border-hairline bg-obsidian p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-mono text-[11px] font-semibold">
                    <span className={accent}>PHONE {cam}</span>
                    <span className="max-w-[175px] truncate text-zinc-400">
                      {file ? file.name : 'No clip loaded'}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 font-mono text-[10px]">
                    <select
                      value={fps}
                      onChange={(e) => (isA ? setFpsA(Number(e.target.value)) : setFpsB(Number(e.target.value)))}
                      className="rounded border border-hairline bg-surface px-1.5 py-0.5 text-zinc-200"
                    >
                      {FPS_CHOICES.map((f) => (
                        <option key={f} value={f}>
                          {f}fps
                        </option>
                      ))}
                    </select>
                    <select
                      value={fov}
                      title="Phone Lens FOV (auto-refined for EIS)"
                      onChange={(e) => (isA ? setFovA(Number(e.target.value)) : setFovB(Number(e.target.value)))}
                      className="rounded border border-hairline bg-surface px-1.5 py-0.5 text-zinc-300"
                    >
                      <option value={66}>1x Lens (66&deg;)</option>
                      <option value={105}>0.5x Ultra (105&deg;)</option>
                      <option value={45}>2x Tele (45&deg;)</option>
                    </select>
                    <button
                      type="button"
                      onClick={() => (isA ? inputARef.current?.click() : inputBRef.current?.click())}
                      className="inline-flex items-center gap-1 rounded border border-hairline-strong bg-surface-raised px-2 py-1 text-zinc-100 hover:border-zinc-400"
                    >
                      <Upload className="h-3 w-3" />
                      Upload
                    </button>
                    <input
                      ref={isA ? inputARef : inputBRef}
                      type="file"
                      accept="video/*,.mov,.mp4,.webm,.mkv,.m4v"
                      onChange={handleFileInput(cam)}
                      className="hidden"
                    />
                  </div>
                </div>

                <div
                  onClick={file ? handleVideoCornerClick(cam) : undefined}
                  className={`relative aspect-video w-full overflow-hidden rounded border border-hairline bg-black ${
                    file && workflow === 'precision_target' ? 'cursor-crosshair' : ''
                  }`}
                >
                  <video
                    ref={isA ? videoARef : videoBRef}
                    playsInline
                    muted
                    controls={false}
                    onLoadedMetadata={(e) => {
                      const v = e.currentTarget
                      if (v.videoWidth > 0 && v.videoHeight > 0) {
                        if (isA) setDimsA({ w: v.videoWidth, h: v.videoHeight })
                        else setDimsB({ w: v.videoWidth, h: v.videoHeight })
                      }
                    }}
                    className="h-full w-full object-contain"
                  />

                  {workflow === 'precision_target' && clicks.length > 0 && (
                    <svg
                      viewBox="0 0 100 100"
                      preserveAspectRatio="none"
                      className="pointer-events-none absolute inset-0 h-full w-full"
                    >
                      {clicks.length >= 2 && (
                        <polyline
                          points={clicks
                            .concat(clicks.length === 4 ? [clicks[0]] : [])
                            .map((p) => `${(p.x * 100).toFixed(2)},${(p.y * 100).toFixed(2)}`)
                            .join(' ')}
                          fill={clicks.length === 4 ? `${strokeHex}22` : 'none'}
                          stroke={strokeHex}
                          strokeWidth="0.6"
                        />
                      )}
                      {clicks.map((p, idx) => (
                        <g key={idx}>
                          <circle cx={p.x * 100} cy={p.y * 100} r="1.4" fill={strokeHex} />
                          <text
                            x={p.x * 100 + 1.8}
                            y={p.y * 100 - 1.2}
                            fill="#F4F4F5"
                            fontSize="3.4"
                            fontFamily="monospace"
                          >
                            {CALIBRATION_CORNER_LABELS[idx]}
                          </text>
                        </g>
                      ))}
                    </svg>
                  )}

                  {!file && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 text-center font-mono text-[10px] text-zinc-500">
                      <span>PHONE {cam} ANGLE</span>
                      <span>STATIONARY, ANY HEIGHT/TILT ({isA ? 'FRONT-LEFT' : 'FRONT-RIGHT'})</span>
                    </div>
                  )}
                </div>

                {workflow === 'precision_target' && (
                  <div className="flex items-center justify-between font-mono text-[10px] text-zinc-400">
                    <span>
                      CORNERS ({clicks.length}/4):{' '}
                      {clicks.length < 4 ? `CLICK ${CALIBRATION_CORNER_LABELS[clicks.length]}` : 'READY'}
                    </span>
                    {clicks.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          if (isA) setClicksA([])
                          else setClicksB([])
                          setRig(null)
                        }}
                        className="inline-flex items-center gap-1 text-zinc-500 hover:text-zinc-200"
                      >
                        <Trash2 className="h-3 w-3" /> Clear
                      </button>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>

        {workflow === 'auto_zero_setup' ? (
          <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_320px]">
            <div className="space-y-2 rounded-md border border-hairline bg-obsidian p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-zinc-300">
                  <Volume2 className="h-3.5 w-3.5 text-accent-orange" />
                  3-TIER SYNC &amp; SELF-CALIBRATION TELEMETRY
                </span>
                <div className="flex items-center gap-1.5 font-mono text-[10px]">
                  <span className="text-zinc-500">OFFSET (s)</span>
                  <input
                    type="number"
                    step={0.01}
                    value={offsetSec}
                    onChange={(e) => setOffsetSec(Number(e.target.value) || 0)}
                    className="w-20 rounded border border-hairline bg-surface px-1.5 py-0.5 text-center tabular-nums text-zinc-100"
                  />
                  <button
                    type="button"
                    disabled={!fileA || !fileB || syncBusy}
                    onClick={() => void handleAutoAudioSync()}
                    className="rounded border border-hairline-strong bg-surface-raised px-2 py-0.5 text-zinc-200 hover:border-accent-orange disabled:opacity-40"
                  >
                    {syncBusy ? '...' : 'Test Audio Sync'}
                  </button>
                </div>
              </div>

              <p className="text-[11px] leading-relaxed text-zinc-400">
                Uses 3D-skeleton Procrustes initialization (works even on stationary squats) + 7-DOF
                Bundle Adjustment refining camera angles, heights, tilts, and EIS focal crop, scaled
                to <span className="font-mono text-zinc-200">{athleteHeightCm} cm</span>.
              </p>

              {audioSync && (
                <div className="grid gap-2 sm:grid-cols-2">
                  <EnvelopeStrip bars={audioSync.envelopePreviewA} color="#FF5A1F" label="PHONE A AUDIO" />
                  <EnvelopeStrip bars={audioSync.envelopePreviewB} color="#7C6BF0" label="PHONE B AUDIO" />
                </div>
              )}

              {(syncSourceNote || autoCalStats) && (
                <div className="space-y-1 border-t border-hairline pt-2 font-mono text-[10px] text-zinc-300">
                  {syncSourceNote && <div>SYNC: {syncSourceNote}</div>}
                  {autoCalStats && (
                    <div className="flex items-start gap-1.5">
                      {autoCalStats.rig.quality === 'good' ? (
                        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                      ) : (
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                      )}
                      <span>{autoCalStats.note}</span>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="flex flex-col justify-between gap-2 rounded-md border border-hairline bg-obsidian p-3">
              <div className="space-y-1">
                <div className="inline-flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-zinc-300">
                  <Sliders className="h-3.5 w-3.5 text-emerald-400" />
                  ONE-CLICK 3D PIPELINE
                </div>
                <p className="text-[11px] text-zinc-500">
                  Prop both phones stationary ~45-90&deg; apart, move naturally for 2+ sec, upload
                  both clips, and hit reconstruct.
                </p>
              </div>

              {extractBusy && (
                <div className="space-y-1">
                  <div className="flex justify-between gap-2 font-mono text-[10px] text-zinc-300">
                    <span className="truncate">{extractMsg}</span>
                    <span>{extractPct}%</span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-sm bg-surface-raised">
                    <div className="h-full bg-accent-orange transition-all" style={{ width: `${extractPct}%` }} />
                  </div>
                </div>
              )}

              <button
                type="button"
                disabled={!canLaunch}
                onClick={() => void handleRunDual3d()}
                className={`inline-flex w-full items-center justify-center gap-1.5 rounded-md px-3 py-2.5 text-xs font-semibold transition disabled:opacity-40 ${
                  extractBusy
                    ? 'border border-rose-500/60 bg-rose-500/15 text-rose-200'
                    : 'bg-accent-orange text-zinc-950 hover:bg-[#ff703d]'
                }`}
              >
                {extractBusy ? (
                  <>
                    <X className="h-3.5 w-3.5" /> Abort 3D Pipeline
                  </>
                ) : (
                  <>
                    <Activity className="h-3.5 w-3.5" /> Auto-Sync, Calibrate &amp; Reconstruct 3D
                  </>
                )}
              </button>
            </div>
          </div>
        ) : (
          <div className="grid gap-3 lg:grid-cols-3">
            <div className="space-y-2 rounded-md border border-hairline bg-obsidian p-3">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-zinc-300">
                  <Volume2 className="h-3.5 w-3.5 text-accent-orange" />
                  AUDIO CLAP SYNC
                </span>
                <button
                  type="button"
                  disabled={!fileA || !fileB || syncBusy}
                  onClick={() => void handleAutoAudioSync()}
                  className="rounded border border-hairline-strong bg-surface-raised px-2 py-1 font-mono text-[10px] text-zinc-100 hover:border-accent-orange disabled:opacity-40"
                >
                  {syncBusy ? 'Syncing...' : 'Auto FFT Sync'}
                </button>
              </div>
              <div className="flex items-center gap-1.5 font-mono text-[11px]">
                <button
                  type="button"
                  onClick={() => setOffsetSec((v) => Math.round((v - 0.05) * 10000) / 10000)}
                  className="rounded border border-hairline bg-surface px-1.5 py-1 text-[10px] text-zinc-300"
                >
                  -50ms
                </button>
                <input
                  type="number"
                  step={0.005}
                  value={offsetSec}
                  onChange={(e) => setOffsetSec(Number(e.target.value) || 0)}
                  className="w-full rounded border border-hairline bg-surface px-2 py-1 text-center tabular-nums text-zinc-100"
                />
                <button
                  type="button"
                  onClick={() => setOffsetSec((v) => Math.round((v + 0.05) * 10000) / 10000)}
                  className="rounded border border-hairline bg-surface px-1.5 py-1 text-[10px] text-zinc-300"
                >
                  +50ms
                </button>
              </div>
            </div>

            <div className="space-y-2 rounded-md border border-hairline bg-obsidian p-3">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-zinc-300">
                  <Crosshair className="h-3.5 w-3.5 text-accent-purple" />
                  4-CORNER TARGET
                </span>
                <button
                  type="button"
                  disabled={clicksA.length !== 4 || clicksB.length !== 4}
                  onClick={handleCalibratePrecisionTarget}
                  className="rounded border border-hairline-strong bg-surface-raised px-2 py-1 font-mono text-[10px] text-zinc-100 hover:border-accent-purple disabled:opacity-40"
                >
                  Solve Rig [R|t]
                </button>
              </div>
              <div className="grid grid-cols-3 gap-1.5 font-mono text-[10px]">
                <select
                  value={calOrientation}
                  onChange={(e) => {
                    setCalOrientation(e.target.value as CalibrationOrientation)
                    setRig(null)
                  }}
                  className="col-span-3 rounded border border-hairline bg-surface px-2 py-1 text-zinc-200"
                >
                  <option value="floor_z_up">Floor Tape Square (Z-up)</option>
                  <option value="board_y_up">Upright Board (Y-up)</option>
                </select>
                <label className="text-zinc-500">
                  W (m)
                  <input
                    type="number"
                    step={0.1}
                    min={0.1}
                    value={targetWidthM}
                    onChange={(e) => {
                      setTargetWidthM(Number(e.target.value) || 1)
                      setRig(null)
                    }}
                    className="mt-0.5 w-full rounded border border-hairline bg-surface px-1.5 py-1 text-zinc-100"
                  />
                </label>
                <label className="text-zinc-500">
                  H (m)
                  <input
                    type="number"
                    step={0.1}
                    min={0.1}
                    value={targetHeightM}
                    onChange={(e) => {
                      setTargetHeightM(Number(e.target.value) || 1)
                      setRig(null)
                    }}
                    className="mt-0.5 w-full rounded border border-hairline bg-surface px-1.5 py-1 text-zinc-100"
                  />
                </label>
                <div className="flex flex-col justify-end text-right text-zinc-400">
                  <span>{rig ? `${rig.baselineMeters.toFixed(2)}m` : '--'}</span>
                  <span>{rig ? `${rig.convergenceAngleDeg.toFixed(0)}\u00b0` : 'UNSOLVED'}</span>
                </div>
              </div>
            </div>

            <div className="flex flex-col justify-between space-y-2 rounded-md border border-hairline bg-obsidian p-3">
              <div className="text-[11px] text-zinc-400">
                Use Precision Target mode for mechanical phantom ground-truth benchmarks.
              </div>
              {extractBusy && (
                <div className="space-y-1">
                  <div className="flex justify-between font-mono text-[10px] text-zinc-300">
                    <span className="truncate">{extractMsg}</span>
                    <span>{extractPct}%</span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-sm bg-surface-raised">
                    <div className="h-full bg-accent-orange transition-all" style={{ width: `${extractPct}%` }} />
                  </div>
                </div>
              )}
              <button
                type="button"
                disabled={!canLaunch}
                onClick={() => void handleRunDual3d()}
                className={`inline-flex w-full items-center justify-center gap-1.5 rounded-md px-3 py-2 text-xs font-semibold transition disabled:opacity-40 ${
                  extractBusy
                    ? 'border border-rose-500/60 bg-rose-500/15 text-rose-200'
                    : 'bg-accent-orange text-zinc-950 hover:bg-[#ff703d]'
                }`}
              >
                {extractBusy ? 'Abort Extraction' : 'Reconstruct Precision 3D'}
              </button>
            </div>
          </div>
        )}
      </section>

      {session && (
        <section className="space-y-4 rounded-lg border border-hairline bg-surface p-4">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-hairline pb-3">
            <div>
              <div className="font-mono text-[10px] uppercase tracking-widest text-accent-orange">
                3D METRIC RECONSTRUCTION // {session.ik.frames.length} FRAMES @ {session.ik.sampleRateHz} HZ
              </div>
              <h2 className="mt-0.5 text-sm font-semibold text-white">
                {session.label ?? 'Dual-Phone 3D Session'}
              </h2>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {onSave3dToVault && (
                <button
                  type="button"
                  disabled={vaultSaved3d}
                  onClick={() => {
                    void Promise.resolve(onSave3dToVault(session)).then(() => setVaultSaved3d(true))
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 font-mono text-[11px] transition ${
                    vaultSaved3d
                      ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-300'
                      : 'border-hairline-strong bg-surface-raised text-zinc-100 hover:border-emerald-400'
                  }`}
                >
                  <Bookmark className="h-3.5 w-3.5" />
                  {vaultSaved3d ? 'Saved' : 'Save to Vault'}
                </button>
              )}
              <button
                type="button"
                onClick={() => downloadOpenSimTrc(session)}
                className="inline-flex items-center gap-1.5 rounded-md bg-accent-orange px-3 py-1.5 font-mono text-[11px] font-semibold text-zinc-950 transition hover:bg-[#ff703d]"
              >
                <Download className="h-3.5 w-3.5" />
                OpenSim .TRC (mm)
              </button>
              <button
                type="button"
                onClick={() => downloadOpenSimMot(session)}
                className="inline-flex items-center gap-1.5 rounded-md border border-hairline-strong bg-surface-raised px-3 py-1.5 font-mono text-[11px] text-zinc-100 transition hover:border-accent-purple"
              >
                <Download className="h-3.5 w-3.5 text-accent-purple" />
                OpenSim .MOT (deg)
              </button>
              <button
                type="button"
                onClick={download3dJson}
                className="inline-flex items-center gap-1.5 rounded-md border border-hairline bg-obsidian px-2.5 py-1.5 font-mono text-[11px] text-zinc-300 hover:border-hairline-strong"
              >
                3D JSON
              </button>
            </div>
          </div>

          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
            <div className="rounded-md border border-hairline bg-obsidian p-3">
              <div className="font-mono text-[10px] uppercase text-zinc-500">PEAK 3D KNEE FLEXION</div>
              <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-white">
                {session.kinematics.peakRightFlexionDeg !== null
                  ? `${session.kinematics.peakRightFlexionDeg.toFixed(1)}\u00b0`
                  : '--'}
              </div>
              <div className="mt-0.5 font-mono text-[10px] text-zinc-500">
                L: {session.kinematics.peakLeftFlexionDeg?.toFixed(1) ?? '--'}&deg; (ISB JCS)
              </div>
            </div>

            <div className="rounded-md border border-hairline bg-obsidian p-3">
              <div className="font-mono text-[10px] uppercase text-zinc-500">PEAK 3D VALGUS (ABDUCTION)</div>
              <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-accent-orange">
                {session.kinematics.peakRightValgusDeg !== null
                  ? `${session.kinematics.peakRightValgusDeg.toFixed(1)}\u00b0`
                  : '--'}
              </div>
              <div className="mt-0.5 font-mono text-[10px] text-zinc-500">
                L: {session.kinematics.peakLeftValgusDeg?.toFixed(1) ?? '--'}&deg; &middot; Yaw-invariant
              </div>
            </div>

            <div className="rounded-md border border-hairline bg-obsidian p-3">
              <div className="font-mono text-[10px] uppercase text-zinc-500">EST. PEAK vGRF (DE LEVA)</div>
              <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-emerald-400">
                {session.kinematics.peakVgrfBw !== null
                  ? `${session.kinematics.peakVgrfBw.toFixed(2)} BW`
                  : '--'}
              </div>
              <div className="mt-0.5 font-mono text-[10px] text-zinc-500">
                {session.kinematics.peakVgrfNewtons !== null
                  ? `${Math.round(session.kinematics.peakVgrfNewtons)} N (${session.kinematics.bodyMassKg} kg)`
                  : 'CoM acceleration est.'}
              </div>
            </div>

            <div className="rounded-md border border-hairline bg-obsidian p-3">
              <div className="font-mono text-[10px] uppercase text-zinc-500">QUALITY GATE / REPROJ</div>
              <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-white">
                {autoCalStats
                  ? `${autoCalStats.worstCamAngularErrorMrad.toFixed(1)} mrad`
                  : `${session.triangulation.meanReprojErrorPx.toFixed(2)} px`}
              </div>
              <div className="mt-0.5 font-mono text-[10px] text-zinc-500">
                {session.triangulation.meanReprojErrorPx.toFixed(1)}px &middot; {session.triangulation.meanRayMissMm.toFixed(1)} mm ray
              </div>
            </div>

            <div className="rounded-md border border-hairline bg-obsidian p-3">
              <div className="font-mono text-[10px] uppercase text-zinc-500">SOLVED PHONE RIG</div>
              <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-zinc-100">
                {session.rig.baselineMeters.toFixed(2)} m
              </div>
              <div className="mt-0.5 font-mono text-[10px] text-zinc-500">
                {session.rig.convergenceAngleDeg.toFixed(1)}&deg; &middot; &Delta;H{' '}
                {Math.abs(session.rig.camA.centerWorld.y - session.rig.camB.centerWorld.y).toFixed(2)}m
              </div>
            </div>
          </div>

          <Viewport3D
            frame={activeFrame3d}
            kinematics={activeKin3d}
            camA={session.rig.camA}
            camB={session.rig.camB}
            upAxis={sessionUpAxis}
          />

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-hairline bg-obsidian px-3 py-2">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setIsPlaying(false)
                  jumpToFrame(frameIdx - 1)
                }}
                className="rounded border border-hairline bg-surface-raised p-1.5 text-zinc-200 hover:border-hairline-strong"
              >
                <SkipBack className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setIsPlaying((p) => !p)}
                className="inline-flex items-center gap-1.5 rounded bg-accent-orange px-3 py-1.5 text-xs font-semibold text-zinc-950"
              >
                {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                {isPlaying ? 'Pause' : 'Play 3D'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsPlaying(false)
                  jumpToFrame(frameIdx + 1)
                }}
                className="rounded border border-hairline bg-surface-raised p-1.5 text-zinc-200 hover:border-hairline-strong"
              >
                <SkipForward className="h-3.5 w-3.5" />
              </button>
              <span className="ml-2 font-mono text-[11px] tabular-nums text-zinc-400">
                FRAME {frameIdx + 1} / {session.ik.frames.length} ({activeKin3d ? `${activeKin3d.timeSec.toFixed(3)}s` : '0.000s'})
              </span>
            </div>

            <input
              type="range"
              min={0}
              max={Math.max(0, session.ik.frames.length - 1)}
              value={frameIdx}
              onChange={(e) => {
                setIsPlaying(false)
                jumpToFrame(Number(e.target.value))
              }}
              className="w-full max-w-md accent-accent-orange"
            />

            <div className="flex items-center gap-1 rounded border border-hairline bg-surface p-0.5 font-mono text-[10px]">
              {[0.25, 0.5, 1].map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setPlayRate(r)}
                  className={`rounded px-2 py-0.5 ${
                    playRate === r ? 'bg-surface-raised text-white' : 'text-zinc-500 hover:text-zinc-200'
                  }`}
                >
                  {r}&times;
                </button>
              ))}
            </div>
          </div>

          <div className="grid gap-3 lg:grid-cols-2">
            <div className="rounded-md border border-hairline bg-obsidian p-3.5">
              <div className="mb-2 flex items-center justify-between font-mono text-[11px]">
                <span className="font-semibold text-zinc-200">3D GROOD-SUNTAY KNEE KINEMATICS</span>
                <span className="text-[10px] text-zinc-500">CLICK TRACE TO SEEK 3D</span>
              </div>
              <div className="h-60 w-full min-w-0 cursor-pointer">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart
                    data={chartData}
                    margin={{ top: 8, right: 12, left: -12, bottom: 4 }}
                    onClick={(state) => {
                      const t =
                        typeof state?.activeLabel === 'number'
                          ? state.activeLabel
                          : Number(state?.activeLabel)
                      if (!Number.isFinite(t)) return
                      const idx = chartData.findIndex((d) => d.timeSec >= t)
                      if (idx >= 0) {
                        setIsPlaying(false)
                        jumpToFrame(idx)
                      }
                    }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="#1E2430" />
                    <XAxis
                      type="number"
                      dataKey="timeSec"
                      domain={['dataMin', 'dataMax']}
                      stroke="#64748B"
                      tick={{ fontSize: 10 }}
                      tickFormatter={formatSecTick}
                    />
                    <YAxis stroke="#64748B" tick={{ fontSize: 10 }} unit={degUnit} />
                    <Tooltip content={<Chart3dTooltip unit={degUnit} />} />
                    {activeKin3d && (
                      <ReferenceLine x={activeKin3d.timeSec} stroke="#E4E7EC" strokeDasharray="2 2" />
                    )}
                    <Line type="monotone" dataKey="rFlex" name="R 3D Flexion" stroke="#FF5A1F" strokeWidth={2} dot={false} isAnimationActive={false} connectNulls />
                    <Line type="monotone" dataKey="rValg" name="R 3D Valgus" stroke="#F43F5E" strokeWidth={1.8} strokeDasharray="4 2" dot={false} isAnimationActive={false} connectNulls />
                    <Line type="monotone" dataKey="lFlex" name="L 3D Flexion" stroke="#7C6BF0" strokeWidth={1.6} dot={false} isAnimationActive={false} connectNulls />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="rounded-md border border-hairline bg-obsidian p-3.5">
              <div className="mb-2 flex items-center justify-between font-mono text-[11px]">
                <span className="font-semibold text-zinc-200">3D CoM VERTICAL GRF ESTIMATE (BW)</span>
                <span className="text-[10px] text-zinc-500">DE LEVA (1996) MODEL</span>
              </div>
              <div className="h-60 w-full min-w-0">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={chartData} margin={{ top: 8, right: 12, left: -12, bottom: 4 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#1E2430" />
                    <XAxis
                      type="number"
                      dataKey="timeSec"
                      domain={['dataMin', 'dataMax']}
                      stroke="#64748B"
                      tick={{ fontSize: 10 }}
                      tickFormatter={formatSecTick}
                    />
                    <YAxis stroke="#64748B" tick={{ fontSize: 10 }} unit=" BW" />
                    <Tooltip content={<Chart3dTooltip unit=" BW" />} />
                    <ReferenceLine y={1} stroke="#334155" strokeDasharray="3 3" />
                    {activeKin3d && (
                      <ReferenceLine x={activeKin3d.timeSec} stroke="#E4E7EC" strokeDasharray="2 2" />
                    )}
                    <Line type="monotone" dataKey="vGrfBw" name="Est. vGRF" stroke="#10B981" strokeWidth={2} dot={false} isAnimationActive={false} connectNulls />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>

          {session.ik.stabilityAblation.length > 0 && (
            <div className="overflow-x-auto rounded-md border border-hairline bg-obsidian">
              <div className="border-b border-hairline bg-surface-raised px-3.5 py-2 font-mono text-[10px] uppercase tracking-widest text-zinc-400">
                RIGID BONE-LENGTH 3D IK ABLATION (RAW TRIANGULATED SD VS. IK-CONSTRAINED SD)
              </div>
              <table className="w-full text-left font-mono text-[11px] tabular-nums">
                <thead className="border-b border-hairline text-[10px] uppercase text-zinc-500">
                  <tr>
                    <th className="px-3.5 py-2">Segment</th>
                    <th className="px-3.5 py-2">Solved Length (mm)</th>
                    <th className="px-3.5 py-2">Raw DLT SD (mm)</th>
                    <th className="px-3.5 py-2">Rigid IK SD (mm)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline text-zinc-200">
                  {session.ik.stabilityAblation.map((row) => (
                    <tr key={row.segmentId}>
                      <td className="px-3.5 py-1.5">{row.segmentId}</td>
                      <td className="px-3.5 py-1.5">{row.targetLengthMm.toFixed(1)} mm</td>
                      <td className="px-3.5 py-1.5 text-zinc-400">{row.rawLengthSdMm.toFixed(2)} mm</td>
                      <td className="px-3.5 py-1.5 text-emerald-400">{row.ikLengthSdMm.toFixed(2)} mm</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  )
}

export default Dual3dStudio