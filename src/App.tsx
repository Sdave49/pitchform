import { Suspense, lazy, useMemo, useState } from 'react'
import { Activity, Database, FlaskConical, ShieldCheck, SlidersHorizontal, Sparkles } from 'lucide-react'
import { CaptureStage } from './components/CaptureStage'
import { analyzeSession } from './engine/analyzeSession'
import type { RawCaptureSession } from './engine/captureUtils'
import { DEMO_PRESETS, buildDemoCapture } from './engine/demoSessions'
import type { DemoPresetId } from './engine/demoSessions'
import { DRILLS, getDrillConfig } from './engine/drills'
import type { CameraPlane, CaptureMode, DrillId } from './types/report'

const ReportView = lazy(() =>
  import('./components/ReportView').then((m) => ({ default: m.ReportView })),
)
const ValidationView = lazy(() =>
  import('./components/ValidationView').then((m) => ({ default: m.ValidationView })),
)

type AppTab = 'analyzer' | 'validation'

export function App() {
  const [activeTab, setActiveTab] = useState<AppTab>('analyzer')
  const [selectedDrillId, setSelectedDrillId] = useState<DrillId>('single_leg_squat')
  const [cameraPlane, setCameraPlane] = useState<CameraPlane>('frontal')
  const [activeMode, setActiveMode] = useState<CaptureMode>('live')
  const [latestCapture, setLatestCapture] = useState<RawCaptureSession | null>(null)

  const activeDrill = getDrillConfig(selectedDrillId)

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
    setLatestCapture(demo)
    requestAnimationFrame(() => {
      document.getElementById('pitchform-report')?.scrollIntoView({ behavior: 'smooth' })
    })
  }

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
      skipSmoothing: latestCapture.isDemo === true,
      createdAtIso: latestCapture.createdAtIso,
    })
  }, [latestCapture, selectedDrillId, cameraPlane])

  return (
    <div className="min-h-screen bg-obsidian text-zinc-100">
      <header className="border-b border-zinc-800/80 bg-obsidian/90 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-5 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-accent-orange/40 bg-accent-orange/15 text-sm font-black tracking-tight text-accent-orange">
              PF
            </div>
            <div>
              <h1 className="text-lg font-bold tracking-tight text-white">PitchForm</h1>
              <p className="text-xs text-zinc-400">Track your form. Protect your legs.</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <div className="inline-flex rounded-xl border border-zinc-800 bg-surface p-1">
              <button
                type="button"
                onClick={() => setActiveTab('analyzer')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-semibold transition ${
                  activeTab === 'analyzer'
                    ? 'bg-accent-orange text-zinc-950'
                    : 'text-zinc-400 hover:text-zinc-100'
                }`}
              >
                <Activity className="h-3.5 w-3.5" />
                Analyzer
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('validation')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-semibold transition ${
                  activeTab === 'validation'
                    ? 'bg-accent-purple text-white'
                    : 'text-zinc-400 hover:text-zinc-100'
                }`}
              >
                <FlaskConical className="h-3.5 w-3.5" />
                Validation Lab
              </button>
            </div>

            <span className="hidden items-center gap-1.5 rounded-full border border-zinc-800 bg-surface px-3 py-1 text-zinc-300 sm:inline-flex">
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
              On-device
            </span>
            {activeTab === 'analyzer' && (
              <span className="hidden items-center gap-1.5 rounded-full border border-accent-purple/40 bg-accent-purple/10 px-3 py-1 text-purple-200 md:inline-flex">
                <SlidersHorizontal className="h-3.5 w-3.5" />
                {activeMode === 'live' ? 'Live' : 'Slow-Mo'}
              </span>
            )}
            {latestCapture && activeTab === 'analyzer' && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-accent-orange/40 bg-accent-orange/10 px-3 py-1 text-orange-200">
                <Database className="h-3.5 w-3.5" />
                {latestCapture.frameCount} frames
              </span>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-5 px-5 py-6">
        {activeTab === 'analyzer' ? (
          <>
            <section className="space-y-3">
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                {DRILLS.map((drill) => {
                  const active = drill.id === selectedDrillId
                  return (
                    <button
                      key={drill.id}
                      type="button"
                      onClick={() => handleSelectDrill(drill.id)}
                      className={`rounded-xl border px-3.5 py-2.5 text-left transition ${
                        active
                          ? 'border-accent-orange/60 bg-accent-orange/15 text-white'
                          : 'border-zinc-800 bg-surface text-zinc-400 hover:border-zinc-600 hover:text-zinc-200'
                      }`}
                    >
                      <div className="text-sm font-semibold">{drill.shortLabel}</div>
                      <div className="mt-0.5 text-[11px] opacity-75">
                        {drill.recommendedPlane} &middot; {drill.recommendedFps}
                      </div>
                    </button>
                  )
                })}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-zinc-800/80 bg-surface px-4 py-2.5 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-zinc-400">Camera Plane:</span>
                  <div className="inline-flex rounded-lg border border-zinc-800 bg-obsidian p-0.5">
                    {(['frontal', 'sagittal'] as const).map((plane) => (
                      <button
                        key={plane}
                        type="button"
                        onClick={() => setCameraPlane(plane)}
                        className={`rounded-md px-2.5 py-1 text-xs font-medium capitalize transition ${
                          cameraPlane === plane
                            ? 'bg-accent-orange text-zinc-950'
                            : 'text-zinc-400 hover:text-zinc-100'
                        }`}
                      >
                        {plane === 'frontal' ? 'Frontal (Front)' : 'Sagittal (Side)'}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="inline-flex items-center gap-1 font-medium text-purple-300">
                    <Sparkles className="h-3.5 w-3.5" />
                    Instant Demo:
                  </span>
                  {DEMO_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => handleLoadDemo(preset.id)}
                      title={preset.subtitle}
                      className="rounded-lg border border-accent-purple/35 bg-accent-purple/10 px-2.5 py-1 text-[11px] font-medium text-purple-200 transition hover:bg-accent-purple/25"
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
              onModeChange={setActiveMode}
              onCaptureReady={setLatestCapture}
            />

            {analysis ? (
              <Suspense
                fallback={
                  <div className="rounded-3xl border border-zinc-800 bg-surface p-8 text-center text-xs text-zinc-400">
                    Loading interactive biomechanics charts...
                  </div>
                }
              >
                <ReportView
                  analysis={analysis}
                  snapshotDataUrl={latestCapture?.snapshotDataUrl}
                  isDemo={latestCapture?.isDemo}
                  demoLabel={latestCapture?.demoLabel}
                />
              </Suspense>
            ) : (
              <section className="rounded-2xl border border-dashed border-zinc-800 bg-surface/60 px-6 py-8 text-center">
                <p className="text-sm font-semibold text-zinc-200">
                  No session report generated yet
                </p>
                <p className="mx-auto mt-1 max-w-lg text-xs text-zinc-400">
                  Record a live rep, scan an uploaded slow-mo clip, or click any{' '}
                  <span className="text-purple-300">Instant Demo</span> button above to see
                  PitchForm biomechanics charts, tiered metrics, coaching cues, and PDF/JSON
                  exports.
                </p>
              </section>
            )}
          </>
        ) : (
          <Suspense
            fallback={
              <div className="rounded-3xl border border-zinc-800 bg-surface p-8 text-center text-xs text-zinc-400">
                Loading Validation Lab...
              </div>
            }
          >
            <ValidationView />
          </Suspense>
        )}

        <footer className="pb-4 text-center text-[11px] text-zinc-500">
          PitchForm is a movement-quality coaching tool, not a medical diagnosis or injury-tear
          predictor. Video frames are processed locally on-device.
        </footer>
      </main>
    </div>
  )
}

export default App