import { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react'
import { Activity, Box, Database, FlaskConical, PlayCircle } from 'lucide-react'
import { CaptureStage } from './components/CaptureStage'
import type { ExternalSeekRequest } from './components/CaptureStage'
import { analyzeSession } from './engine/analyzeSession'
import type { RawCaptureSession } from './engine/captureUtils'
import { DEMO_PRESETS, buildDemoCapture } from './engine/demoSessions'
import type { DemoPresetId } from './engine/demoSessions'
import { DRILLS, getDrillConfig } from './engine/drills'
import type { DualPhone3dSessionResult } from './engine/opensimExport'
import {
  create2dVaultEntry,
  create3dVaultEntry,
  listVaultEntries,
  saveVaultEntry,
} from './engine/sessionVault'
import type { CameraPlane, CaptureMode, DrillId, FilterMethod } from './types/report'

const ReportView = lazy(() =>
  import('./components/ReportView').then((m) => ({ default: m.ReportView })),
)
const Dual3dStudio = lazy(() =>
  import('./components/Dual3dStudio').then((m) => ({ default: m.Dual3dStudio })),
)
const SessionVaultView = lazy(() =>
  import('./components/SessionVaultView').then((m) => ({ default: m.SessionVaultView })),
)
const ValidationView = lazy(() =>
  import('./components/ValidationView').then((m) => ({ default: m.ValidationView })),
)

type AppTab = 'analyzer' | 'stereo3d' | 'vault' | 'validation'

const FILTER_OPTIONS: ReadonlyArray<{ id: FilterMethod; label: string }> = [
  { id: 'butterworth_zero_phase', label: 'Butterworth 0-Phase' },
  { id: 'one_euro', label: 'One Euro (Causal)' },
  { id: 'raw', label: 'Raw Unfiltered' },
]

export function App() {
  const [activeTab, setActiveTab] = useState<AppTab>('analyzer')
  const [selectedDrillId, setSelectedDrillId] = useState<DrillId>('single_leg_squat')
  const [cameraPlane, setCameraPlane] = useState<CameraPlane>('frontal')
  const [filterMethod, setFilterMethod] = useState<FilterMethod>('butterworth_zero_phase')
  const [horizonTiltDeg, setHorizonTiltDeg] = useState<number>(0)
  const [activeMode, setActiveMode] = useState<CaptureMode>('live')

  const [latestCapture, setLatestCapture] = useState<RawCaptureSession | null>(null)
  const [referenceCapture, setReferenceCapture] = useState<RawCaptureSession | null>(null)
  const [playbackTimeSec, setPlaybackTimeSec] = useState<number | null>(null)
  const [externalSeek, setExternalSeek] = useState<ExternalSeekRequest | null>(null)
  const [vaultCount, setVaultCount] = useState<number>(0)

  const activeDrill = getDrillConfig(selectedDrillId)

  const refreshVaultCount = useCallback(() => {
    void listVaultEntries()
      .then((rows) => setVaultCount(rows.length))
      .catch(() => setVaultCount(0))
  }, [])

  useEffect(() => {
    refreshVaultCount()
  }, [refreshVaultCount])

  const handleSelectDrill = (drillId: DrillId) => {
    const next = getDrillConfig(drillId)
    setSelectedDrillId(drillId)
    setCameraPlane(next.recommendedPlane)
  }

  const handleLoadDemo = (presetId: DemoPresetId) => {
    const demo = buildDemoCapture(presetId)
    setActiveTab('analyzer')
    setSelectedDrillId(demo.drill)
    setCameraPlane(demo.cameraPlane ?? getDrillConfig(demo.drill).recommendedPlane)
    setActiveMode('video')
    setReferenceCapture(demo)
    setLatestCapture(demo)
    setPlaybackTimeSec(0)
  }

  const handleCaptureReady = useCallback((capture: RawCaptureSession | null) => {
    setLatestCapture(capture)
    if (!capture || !capture.isDemo) {
      setReferenceCapture(null)
    }
    if (!capture) {
      setPlaybackTimeSec(null)
    }
  }, [])

  const handleSeekFromReport = useCallback((timeSec: number) => {
    setPlaybackTimeSec(timeSec)
    setExternalSeek((prev) => ({ timeSec, nonce: (prev?.nonce ?? 0) + 1 }))
  }, [])

  const analysis = useMemo(() => {
    if (!latestCapture) return null
    return analyzeSession({
      frames: latestCapture.frames,
      drill: selectedDrillId,
      mode: latestCapture.mode,
      cameraPlane,
      recordedFps: latestCapture.recordedFps,
      modelQuality: latestCapture.modelQuality,
      aspectRatio: latestCapture.aspectRatio,
      horizonTiltDeg,
      filterMethod,
      createdAtIso: latestCapture.createdAtIso,
    })
  }, [latestCapture, selectedDrillId, cameraPlane, horizonTiltDeg, filterMethod])

  const handleSave2dToVault = useCallback(async () => {
    if (!analysis) return
    const entry = create2dVaultEntry(analysis.report, latestCapture?.demoLabel)
    await saveVaultEntry(entry)
    refreshVaultCount()
  }, [analysis, latestCapture?.demoLabel, refreshVaultCount])

  const handleSave3dToVault = useCallback(
    async (session3d: DualPhone3dSessionResult) => {
      const entry = create3dVaultEntry(session3d)
      await saveVaultEntry(entry)
      refreshVaultCount()
    },
    [refreshVaultCount],
  )

  return (
    <div className="min-h-screen bg-obsidian text-zinc-100">
      <header className="sticky top-0 z-20 border-b border-hairline bg-obsidian/95 backdrop-blur">
        <div className="mx-auto flex h-12 max-w-[1400px] items-center justify-between gap-4 px-4">
          <div className="flex items-center gap-3">
            <div className="flex h-7 w-7 items-center justify-center rounded border border-accent-orange/50 bg-accent-orange/15 font-mono text-xs font-bold text-accent-orange">
              PF
            </div>
            <div className="flex items-baseline gap-2">
              <span className="font-mono text-sm font-bold tracking-tight text-white">
                PITCHFORM
              </span>
              <span className="hidden font-mono text-[10px] uppercase tracking-widest text-zinc-500 sm:inline">
                BIOMECHANICS ENGINE v3.0
              </span>
            </div>
          </div>

          <div className="flex items-center gap-3 text-xs">
            <nav className="inline-flex rounded-md border border-hairline bg-surface p-0.5 font-mono text-[11px]">
              <button
                type="button"
                onClick={() => setActiveTab('analyzer')}
                className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 font-medium transition ${
                  activeTab === 'analyzer'
                    ? 'bg-accent-orange font-semibold text-zinc-950'
                    : 'text-zinc-400 hover:text-zinc-100'
                }`}
              >
                <Activity className="h-3.5 w-3.5" />
                2D Studio
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('stereo3d')}
                className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 font-medium transition ${
                  activeTab === 'stereo3d'
                    ? 'bg-accent-orange font-semibold text-zinc-950'
                    : 'text-zinc-400 hover:text-zinc-100'
                }`}
              >
                <Box className="h-3.5 w-3.5" />
                Dual-Phone 3D
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('vault')}
                className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 font-medium transition ${
                  activeTab === 'vault'
                    ? 'bg-surface-raised text-white'
                    : 'text-zinc-400 hover:text-zinc-100'
                }`}
              >
                <Database className="h-3.5 w-3.5 text-emerald-400" />
                Vault
                {vaultCount > 0 && (
                  <span className="rounded bg-obsidian px-1.5 text-[10px] text-zinc-300">
                    {vaultCount}
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('validation')}
                className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 font-medium transition ${
                  activeTab === 'validation'
                    ? 'bg-surface-raised text-white'
                    : 'text-zinc-400 hover:text-zinc-100'
                }`}
              >
                <FlaskConical className="h-3.5 w-3.5 text-accent-purple" />
                Validation
              </button>
            </nav>

            <div className="hidden items-center gap-2 font-mono text-[10px] text-zinc-400 md:flex">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                LOCAL ON-DEVICE
              </span>
              {activeTab === 'analyzer' && (
                <>
                  <span className="text-zinc-700">|</span>
                  <span className="uppercase text-zinc-300">
                    {activeMode === 'live' ? 'LIVE' : 'OFFLINE'}
                  </span>
                </>
              )}
            </div>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1400px] space-y-4 px-4 py-4">
        {activeTab === 'analyzer' ? (
          <>
            <section className="space-y-2.5">
              <div className="grid gap-1.5 sm:grid-cols-3 lg:grid-cols-6">
                {DRILLS.map((drill) => {
                  const active = drill.id === selectedDrillId
                  return (
                    <button
                      key={drill.id}
                      type="button"
                      onClick={() => handleSelectDrill(drill.id)}
                      className={`rounded-md border px-3 py-2 text-left transition ${
                        active
                          ? 'border-accent-orange bg-surface-raised text-white'
                          : 'border-hairline bg-surface text-zinc-400 hover:border-hairline-strong hover:text-zinc-200'
                      }`}
                    >
                      <div className="text-xs font-semibold">{drill.shortLabel}</div>
                      <div className="mt-0.5 font-mono text-[10px] text-zinc-500">
                        {drill.recommendedPlane.toUpperCase()} &middot; {drill.recommendedFps}
                      </div>
                    </button>
                  )
                })}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-hairline bg-surface px-3 py-2 text-[11px]">
                <div className="flex flex-wrap items-center gap-3">
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono text-[10px] uppercase text-zinc-500">PLANE</span>
                    <div className="inline-flex rounded border border-hairline bg-obsidian p-0.5 font-mono text-[10px]">
                      {(['frontal', 'sagittal'] as const).map((plane) => (
                        <button
                          key={plane}
                          type="button"
                          onClick={() => setCameraPlane(plane)}
                          className={`rounded px-2 py-0.5 uppercase transition ${
                            cameraPlane === plane
                              ? 'bg-accent-orange font-semibold text-zinc-950'
                              : 'text-zinc-400 hover:text-zinc-100'
                          }`}
                        >
                          {plane}
                        </button>
                      ))}
                    </div>
                  </div>

                  <label className="flex items-center gap-1.5 font-mono text-[10px] text-zinc-500">
                    FILTER
                    <select
                      value={filterMethod}
                      onChange={(e) => setFilterMethod(e.target.value as FilterMethod)}
                      className="rounded border border-hairline bg-obsidian px-2 py-1 font-mono text-[11px] text-zinc-200"
                    >
                      {FILTER_OPTIONS.map((opt) => (
                        <option key={opt.id} value={opt.id}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="flex items-center gap-1.5 font-mono text-[10px] text-zinc-500">
                    HORIZON
                    <input
                      type="range"
                      min={-8}
                      max={8}
                      step={0.5}
                      value={horizonTiltDeg}
                      onChange={(e) => setHorizonTiltDeg(Number(e.target.value))}
                      className="w-20 accent-accent-orange"
                    />
                    <span className="w-10 tabular-nums text-zinc-300">
                      {horizonTiltDeg >= 0 ? '+' : ''}
                      {horizonTiltDeg.toFixed(1)}&deg;
                    </span>
                  </label>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="inline-flex items-center gap-1 font-mono text-[10px] uppercase text-zinc-500">
                    <PlayCircle className="h-3.5 w-3.5 text-zinc-400" />
                    REFERENCE TRIALS:
                  </span>
                  {DEMO_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => handleLoadDemo(preset.id)}
                      title={preset.subtitle}
                      className="rounded border border-hairline-strong bg-obsidian px-2 py-1 font-mono text-[10px] text-zinc-300 transition hover:border-accent-orange hover:text-white"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>
            </section>

            <CaptureStage
              drill={activeDrill}
              cameraPlane={cameraPlane}
              horizonTiltDeg={horizonTiltDeg}
              referenceCapture={referenceCapture}
              externalSeek={externalSeek}
              onModeChange={setActiveMode}
              onCaptureReady={handleCaptureReady}
              onPlaybackTimeChange={setPlaybackTimeSec}
            />

            {analysis && (
              <Suspense
                fallback={
                  <div className="rounded-lg border border-hairline bg-surface p-6 text-center font-mono text-xs text-zinc-500">
                    LOADING BIOMECHANICS REPORT...
                  </div>
                }
              >
                <ReportView
                  analysis={analysis}
                  snapshotDataUrl={latestCapture?.snapshotDataUrl}
                  repSnapshots={latestCapture?.repSnapshots}
                  activeTimeSec={playbackTimeSec}
                  isDemo={latestCapture?.isDemo}
                  demoLabel={latestCapture?.demoLabel}
                  onSeekToTime={handleSeekFromReport}
                  onSaveToVault={handleSave2dToVault}
                />
              </Suspense>
            )}
          </>
        ) : activeTab === 'stereo3d' ? (
          <Suspense
            fallback={
              <div className="rounded-lg border border-hairline bg-surface p-6 text-center font-mono text-xs text-zinc-500">
                LOADING DUAL-PHONE 3D STUDIO...
              </div>
            }
          >
            <Dual3dStudio onSave3dToVault={handleSave3dToVault} />
          </Suspense>
        ) : activeTab === 'vault' ? (
          <Suspense
            fallback={
              <div className="rounded-lg border border-hairline bg-surface p-6 text-center font-mono text-xs text-zinc-500">
                LOADING ATHLETE SESSION VAULT...
              </div>
            }
          >
            <SessionVaultView onVaultChanged={setVaultCount} />
          </Suspense>
        ) : (
          <Suspense
            fallback={
              <div className="rounded-lg border border-hairline bg-surface p-6 text-center font-mono text-xs text-zinc-500">
                LOADING VALIDATION LAB...
              </div>
            }
          >
            <ValidationView />
          </Suspense>
        )}

        <footer className="border-t border-hairline pt-3 pb-4 text-center font-mono text-[10px] text-zinc-600">
          PITCHFORM v3.0.0 // MOVEMENT-QUALITY &amp; 3D KINEMATICS SCREENING TOOL (NOT A MEDICAL DIAGNOSTIC) // 100% LOCAL EXECUTION
        </footer>
      </main>
    </div>
  )
}

export default App