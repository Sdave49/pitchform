import { useMemo, useRef, useState } from 'react'
import type { ChangeEvent } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FlaskConical,
  RotateCcw,
  ShieldAlert,
  Upload,
} from 'lucide-react'
import {
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import {
  SAMPLE_VALIDATION_TRIALS,
  computeValidationStats,
  getValidationCsvTemplate,
  parseValidationCsv,
} from '../engine/validationStats'
import type { BlandAltmanPoint, ValidationTrial } from '../engine/validationStats'

interface ScatterTooltipProps {
  active?: boolean
  payload?: ReadonlyArray<{
    payload?: BlandAltmanPoint
  }>
}

function ValidationTooltip({ active, payload }: ScatterTooltipProps) {
  const pt = payload?.[0]?.payload
  if (!active || !pt) return null
  return (
    <div className="rounded-xl border border-zinc-700 bg-obsidian/95 px-3 py-2 text-xs shadow-xl backdrop-blur">
      <div className="font-mono font-semibold text-white">
        {pt.trial} &middot; <span className="text-zinc-400">{pt.metric}</span>
      </div>
      <div className="mt-1 space-y-0.5 font-mono text-[11px]">
        <div className="flex justify-between gap-4 text-zinc-300">
          <span>Reference (Kinovea):</span>
          <span>{pt.referenceDeg.toFixed(1)}&deg;</span>
        </div>
        <div className="flex justify-between gap-4 text-orange-300">
          <span>PitchForm:</span>
          <span>{pt.pitchformDeg.toFixed(1)}&deg;</span>
        </div>
        <div className="flex justify-between gap-4 text-purple-300">
          <span>Diff (PF - Ref):</span>
          <span>
            {pt.diffDeg >= 0 ? '+' : ''}
            {pt.diffDeg.toFixed(1)}&deg;
          </span>
        </div>
      </div>
    </div>
  )
}

export function ValidationView() {
  const csvInputRef = useRef<HTMLInputElement | null>(null)
  const [trials, setTrials] = useState<readonly ValidationTrial[]>(SAMPLE_VALIDATION_TRIALS)
  const [datasetLabel, setDatasetLabel] = useState<string>('Synthetic Demo Dataset (Sample Only)')
  const [isSample, setIsSample] = useState<boolean>(true)
  const [warnings, setWarnings] = useState<string[]>([])

  const stats = useMemo(() => computeValidationStats(trials), [trials])

  const identityBounds = useMemo(() => {
    if (stats.points.length === 0) return { min: 0, max: 90 }
    let lo = Number.POSITIVE_INFINITY
    let hi = Number.NEGATIVE_INFINITY
    for (const p of stats.points) {
      lo = Math.min(lo, p.referenceDeg, p.pitchformDeg)
      hi = Math.max(hi, p.referenceDeg, p.pitchformDeg)
    }
    const pad = Math.max(4, (hi - lo) * 0.1)
    return {
      min: Math.floor(Math.max(0, lo - pad)),
      max: Math.ceil(hi + pad),
    }
  }, [stats.points])

  const handleCsvUpload = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return

    const text = await file.text()
    const parsed = parseValidationCsv(text)
    setWarnings(parsed.warnings)
    if (parsed.trials.length > 0) {
      setTrials(parsed.trials)
      setDatasetLabel(file.name)
      setIsSample(false)
    }
  }

  const handleDownloadTemplate = () => {
    const blob = new Blob([getValidationCsvTemplate()], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = 'pitchform_kinovea_validation_template.csv'
    document.body.appendChild(anchor)
    anchor.click()
    document.body.removeChild(anchor)
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const resetToSample = () => {
    setTrials(SAMPLE_VALIDATION_TRIALS)
    setDatasetLabel('Synthetic Demo Dataset (Sample Only)')
    setIsSample(true)
    setWarnings([])
  }

  const degUnit = '\u00b0'

  return (
    <div className="space-y-5">
      <section className="rounded-3xl border border-zinc-800/90 bg-surface p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5">
            <div className="inline-flex items-center gap-1.5 rounded-full border border-accent-purple/40 bg-accent-purple/15 px-3 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-purple-200">
              <FlaskConical className="h-3.5 w-3.5" />
              2D Reference Validation Lab
            </div>
            <h2 className="text-xl font-bold tracking-tight text-white">
              Kinovea vs. PitchForm Agreement Benchmark
            </h2>
            <p className="max-w-2xl text-xs leading-relaxed text-zinc-400">
              Upload paired angles measured manually in <strong className="text-zinc-200">Kinovea</strong>{' '}
              (2D video reference, not a 3D optical lab gold standard) alongside PitchForm outputs
              to compute MAE, RMSE, absolute-agreement ICC(2,1), and 95% Bland-Altman limits.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => csvInputRef.current?.click()}
              className="inline-flex items-center gap-2 rounded-xl bg-accent-orange px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-[#ff7f47]"
            >
              <Upload className="h-4 w-4" />
              Upload Kinovea CSV
            </button>
            <input
              ref={csvInputRef}
              type="file"
              accept=".csv,text/csv"
              onChange={(e) => void handleCsvUpload(e)}
              className="hidden"
            />
            <button
              type="button"
              onClick={handleDownloadTemplate}
              className="inline-flex items-center gap-2 rounded-xl border border-zinc-700 bg-surface-raised px-3.5 py-2 text-xs font-semibold text-zinc-100 transition hover:border-accent-purple/60"
            >
              <Download className="h-4 w-4 text-accent-purple" />
              CSV Template
            </button>
            {!isSample && (
              <button
                type="button"
                onClick={resetToSample}
                className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-800 bg-surface-raised px-3 py-2 text-xs text-zinc-300 hover:border-zinc-600"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reset Sample
              </button>
            )}
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2 text-xs">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 font-medium ${
              isSample
                ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
            }`}
          >
            {isSample ? <AlertTriangle className="h-3.5 w-3.5" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
            Active Dataset: {datasetLabel} ({stats.n} paired trials)
          </span>
        </div>

        {warnings.length > 0 && (
          <div className="mt-3 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
            {warnings.join(' ')}
          </div>
        )}

        <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div className="rounded-2xl border border-zinc-800 bg-obsidian/70 p-4">
            <div className="text-[11px] font-medium text-zinc-400">Mean Absolute Error</div>
            <div className="mt-1 font-mono text-2xl font-bold text-white">
              {stats.maeDeg.toFixed(2)}&deg;
            </div>
            <div className="mt-1 text-[11px] text-zinc-500">
              RMSE: {stats.rmseDeg.toFixed(2)}&deg;
            </div>
          </div>

          <div className="rounded-2xl border border-zinc-800 bg-obsidian/70 p-4">
            <div className="text-[11px] font-medium text-zinc-400">ICC(2,1) Agreement</div>
            <div className="mt-1 font-mono text-2xl font-bold text-accent-orange">
              {stats.icc21 !== null ? stats.icc21.toFixed(3) : '--'}
            </div>
            <div className="mt-1 text-[11px] text-zinc-500">Two-way random, absolute</div>
          </div>

          <div className="rounded-2xl border border-zinc-800 bg-obsidian/70 p-4">
            <div className="text-[11px] font-medium text-zinc-400">Pearson Correlation (r)</div>
            <div className="mt-1 font-mono text-2xl font-bold text-purple-300">
              {stats.pearsonR !== null ? stats.pearsonR.toFixed(3) : '--'}
            </div>
            <div className="mt-1 text-[11px] text-zinc-500">Linear tracking consistency</div>
          </div>

          <div className="rounded-2xl border border-zinc-800 bg-obsidian/70 p-4">
            <div className="text-[11px] font-medium text-zinc-400">Signed Bias (PF - Ref)</div>
            <div className="mt-1 font-mono text-2xl font-bold text-white">
              {stats.biasDeg >= 0 ? '+' : ''}
              {stats.biasDeg.toFixed(2)}&deg;
            </div>
            <div className="mt-1 text-[11px] text-zinc-500">
              SD of diff: &plusmn;{stats.sdDiffDeg.toFixed(2)}&deg;
            </div>
          </div>

          <div className="rounded-2xl border border-zinc-800 bg-obsidian/70 p-4">
            <div className="text-[11px] font-medium text-zinc-400">95% Bland-Altman LoA</div>
            <div className="mt-1 font-mono text-lg font-bold text-zinc-100">
              [{stats.lowerLoaDeg.toFixed(1)}&deg;, {stats.upperLoaDeg >= 0 ? '+' : ''}
              {stats.upperLoaDeg.toFixed(1)}&deg;]
            </div>
            <div className="mt-1 text-[11px] text-zinc-500">Bias &plusmn; 1.96 &times; SD</div>
          </div>
        </div>

        <div className="mt-5 grid gap-4 lg:grid-cols-2">
          <div className="rounded-2xl border border-zinc-800 bg-obsidian/70 p-4">
            <div className="mb-2 flex items-center justify-between text-xs">
              <span className="font-semibold text-zinc-200">Bland-Altman Agreement Plot</span>
              <span className="text-[11px] text-zinc-500">
                X: Mean (&deg;) &middot; Y: PF &minus; Ref (&deg;)
              </span>
            </div>
            <div className="h-64 w-full min-w-0">
              <ResponsiveContainer width="100%" height="100%">
                <ScatterChart margin={{ top: 12, right: 16, left: -12, bottom: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#27272A" />
                  <XAxis
                    type="number"
                    dataKey="meanDeg"
                    name="Mean"
                    unit={degUnit}
                    stroke="#71717A"
                    tick={{ fontSize: 11 }}
                  />
                  <YAxis
                    type="number"
                    dataKey="diffDeg"
                    name="Difference"
                    unit={degUnit}
                    stroke="#71717A"
                    tick={{ fontSize: 11 }}
                  />
                  <Tooltip
                    content={<ValidationTooltip />}
                    cursor={{ strokeDasharray: '3 3', stroke: '#52525B' }}
                  />
                  <ReferenceLine y={0} stroke="#52525B" />
                  <ReferenceLine
                    y={stats.biasDeg}
                    stroke="#FF6B2C"
                    strokeDasharray="4 2"
                    label={{
                      value: `Bias ${stats.biasDeg.toFixed(1)}${degUnit}`,
                      fill: '#FF6B2C',
                      fontSize: 10,
                      position: 'insideTopRight',
                    }}
                  />
                  <ReferenceLine
                    y={stats.upperLoaDeg}
                    stroke="#8B5CF6"
                    strokeDasharray="4 4"
                    label={{
                      value: `+1.96 SD (${stats.upperLoaDeg.toFixed(1)}${degUnit})`,
                      fill: '#C4B5FD',
                      fontSize: 10,
                      position: 'insideTopRight',
                    }}
                  />
                  <ReferenceLine
                    y={stats.lowerLoaDeg}
                    stroke="#8B5CF6"
                    strokeDasharray="4 4"
                    label={{
                      value: `-1.96 SD (${stats.lowerLoaDeg.toFixed(1)}${degUnit})`,
                      fill: '#C4B5FD',
                      fontSize: 10,
                      position: 'insideBottomRight',
                    }}
                  />
                  <Scatter name="Trials" data={stats.points} fill="#FF6B2C" />
                </ScatterChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="rounded-2xl border border-zinc-800 bg-obsidian/70 p-4">
            <div className="mb-2 flex items-center justify-between text-xs">
              <span className="font-semibold text-zinc-200">
                Reference vs. PitchForm (Identity Line)
              </span>
              <span className="text-[11px] text-zinc-500">Dashed line: y = x</span>
            </div>
            <div className="h-64 w-full min-w-0">
              <ResponsiveContainer width="100%" height="100%">
                <ScatterChart margin={{ top: 12, right: 16, left: -12, bottom: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#27272A" />
                  <XAxis
                    type="number"
                    dataKey="referenceDeg"
                    name="Reference"
                    unit={degUnit}
                    domain={[identityBounds.min, identityBounds.max]}
                    stroke="#71717A"
                    tick={{ fontSize: 11 }}
                  />
                  <YAxis
                    type="number"
                    dataKey="pitchformDeg"
                    name="PitchForm"
                    unit={degUnit}
                    domain={[identityBounds.min, identityBounds.max]}
                    stroke="#71717A"
                    tick={{ fontSize: 11 }}
                  />
                  <Tooltip
                    content={<ValidationTooltip />}
                    cursor={{ strokeDasharray: '3 3', stroke: '#52525B' }}
                  />
                  <ReferenceLine
                    segment={[
                      { x: identityBounds.min, y: identityBounds.min },
                      { x: identityBounds.max, y: identityBounds.max },
                    ]}
                    stroke="#71717A"
                    strokeDasharray="5 5"
                  />
                  <Scatter name="Trials" data={stats.points} fill="#8B5CF6" />
                </ScatterChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>
      </section>

      <section className="rounded-3xl border border-zinc-800/90 bg-surface p-5 sm:p-6">
        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-accent-orange">
          <ShieldAlert className="h-4 w-4" />
          Known Failure Modes &amp; Scientific Scope
        </div>
        <div className="mt-3 grid gap-3 text-xs text-zinc-300 md:grid-cols-2">
          <div className="rounded-2xl border border-zinc-800 bg-obsidian/60 p-3.5">
            <div className="font-semibold text-white">
              Camera Perspective (&gt;15&deg; Off-Axis)
            </div>
            <p className="mt-1 text-zinc-400">
              Single-camera 2D angles distort if the athlete rotates out of plane. Film perpendicular
              to the movement plane and keep Frontal vs. Sagittal drills separated.
            </p>
          </div>
          <div className="rounded-2xl border border-zinc-800 bg-obsidian/60 p-3.5">
            <div className="font-semibold text-white">60 Hz Display Cap on Slow-Mo Clips</div>
            <p className="mt-1 text-zinc-400">
              Playing a 120-240 fps clip at 1&times; on a 60 Hz screen skips frames. Scan clips at
              0.25&times; or step frame-by-frame to inspect the critical first 40-80 ms landing window.
            </p>
          </div>
          <div className="rounded-2xl border border-zinc-800 bg-obsidian/60 p-3.5">
            <div className="font-semibold text-white">Clothing Occlusion &amp; Motion Blur</div>
            <p className="mt-1 text-zinc-400">
              Baggy shorts, dark socks on dark turf, and harsh backlighting drop landmark visibility
              and add jagged knee jitter. Use fitted athletic gear and check the live Tracking Badge.
            </p>
          </div>
          <div className="rounded-2xl border border-zinc-800 bg-obsidian/60 p-3.5">
            <div className="font-semibold text-white">Coaching Tool &mdash; Not a Tear Predictor</div>
            <p className="mt-1 text-zinc-400">
              PitchForm flags observable neuromuscular form cues to guide warm-ups and technique. It
              does not diagnose injuries or predict tear probability.
            </p>
          </div>
        </div>
      </section>
    </div>
  )
}

export default ValidationView