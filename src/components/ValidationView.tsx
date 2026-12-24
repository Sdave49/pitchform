import { useMemo, useRef, useState } from 'react'
import type { ChangeEvent } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  Download,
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
  computeStratifiedValidation,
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
    <div className="rounded-md border border-hairline-strong bg-obsidian/95 px-2.5 py-2 font-mono text-[11px] shadow-xl backdrop-blur">
      <div className="font-semibold text-white">
        {pt.trial} &middot; <span className="text-zinc-400">{pt.metric}</span>
      </div>
      <div className="mt-1 space-y-0.5 tabular-nums">
        <div className="flex justify-between gap-4 text-zinc-300">
          <span>Reference:</span>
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
  const [datasetLabel, setDatasetLabel] = useState<string>('Synthetic Sample Dataset (Placeholder)')
  const [isSample, setIsSample] = useState<boolean>(true)
  const [selectedMetricKey, setSelectedMetricKey] = useState<string>('__all__')
  const [warnings, setWarnings] = useState<string[]>([])

  const stratified = useMemo(() => computeStratifiedValidation(trials), [trials])

  const activeGroup = useMemo(() => {
    if (selectedMetricKey === '__all__') return null
    return stratified.byMetric.find((g) => g.metric === selectedMetricKey) ?? null
  }, [stratified.byMetric, selectedMetricKey])

  const stats = activeGroup ? activeGroup.summary : stratified.overall

  const identityBounds = useMemo(() => {
    if (stats.points.length === 0) return { min: 0, max: 90 }
    let lo = Number.POSITIVE_INFINITY
    let hi = Number.NEGATIVE_INFINITY
    for (const p of stats.points) {
      lo = Math.min(lo, p.referenceDeg, p.pitchformDeg)
      hi = Math.max(hi, p.referenceDeg, p.pitchformDeg)
    }
    const pad = Math.max(3, (hi - lo) * 0.12)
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
      setSelectedMetricKey('__all__')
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
    setDatasetLabel('Synthetic Sample Dataset (Placeholder)')
    setIsSample(true)
    setSelectedMetricKey('__all__')
    setWarnings([])
  }

  const degUnit = '\u00b0'

  return (
    <div className="space-y-4">
      <section className="rounded-lg border border-hairline bg-surface p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-hairline pb-4">
          <div className="space-y-1">
            <div className="font-mono text-[10px] font-semibold uppercase tracking-widest text-accent-orange">
              METHOD-COMPARISON VALIDATION LAB // STRATIFIED ICC(2,1) &amp; BLAND-ALTMAN
            </div>
            <h2 className="text-base font-semibold tracking-tight text-white">
              Kinovea 2D Reference vs. PitchForm Agreement
            </h2>
            <p className="max-w-2xl text-xs leading-relaxed text-zinc-400">
              Upload paired angles from Kinovea or mechanical phantom trials to compute stratified
              MAE, RMSE, SEM, MDC95, proportional bias slope, absolute-agreement ICC(2,1), and 95%
              Bland-Altman Limits of Agreement.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => csvInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-md bg-accent-orange px-3 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-[#ff703d]"
            >
              <Upload className="h-3.5 w-3.5" />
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
              className="inline-flex items-center gap-1.5 rounded-md border border-hairline-strong bg-surface-raised px-3 py-1.5 font-mono text-[11px] text-zinc-200 transition hover:border-zinc-500"
            >
              <Download className="h-3.5 w-3.5 text-accent-purple" />
              CSV Template
            </button>
            {!isSample && (
              <button
                type="button"
                onClick={resetToSample}
                className="inline-flex items-center gap-1 rounded-md border border-hairline bg-obsidian px-2.5 py-1.5 font-mono text-[11px] text-zinc-400 hover:text-zinc-200"
              >
                <RotateCcw className="h-3 w-3" />
                Reset
              </button>
            )}
          </div>
        </div>

        {/* Dataset Status + Per-Metric Stratification Tabs */}
        <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-zinc-300">
            {isSample ? (
              <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />
            ) : (
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
            )}
            <span>{datasetLabel}</span>
            <span className="text-zinc-500">({stats.n} trials shown)</span>
          </span>

          {stratified.byMetric.length > 1 && (
            <div className="flex flex-wrap items-center gap-1 rounded-md border border-hairline bg-obsidian p-0.5 font-mono text-[10px]">
              <button
                type="button"
                onClick={() => setSelectedMetricKey('__all__')}
                className={`rounded px-2 py-1 transition ${
                  selectedMetricKey === '__all__'
                    ? 'bg-surface-raised text-white'
                    : 'text-zinc-500 hover:text-zinc-200'
                }`}
              >
                ALL POOLED ({stratified.overall.n})
              </button>
              {stratified.byMetric.map((group) => (
                <button
                  key={group.metric}
                  type="button"
                  onClick={() => setSelectedMetricKey(group.metric)}
                  className={`rounded px-2 py-1 transition ${
                    selectedMetricKey === group.metric
                      ? 'bg-accent-orange font-semibold text-zinc-950'
                      : 'text-zinc-400 hover:text-zinc-100'
                  }`}
                >
                  {group.label} ({group.summary.n})
                </button>
              ))}
            </div>
          )}
        </div>

        {selectedMetricKey === '__all__' && stratified.pooledInflationWarning && (
          <div className="mt-3 flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
            <span>{stratified.pooledInflationWarning}</span>
          </div>
        )}

        {warnings.length > 0 && (
          <div className="mt-3 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
            {warnings.join(' ')}
          </div>
        )}

        {/* Clinical Statistics Grid */}
        <div className="mt-4 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
          <div className="rounded-md border border-hairline bg-obsidian p-3">
            <div className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
              MAE / RMSE
            </div>
            <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-white">
              {stats.maeDeg.toFixed(2)}&deg;
            </div>
            <div className="mt-0.5 font-mono text-[10px] tabular-nums text-zinc-500">
              RMSE {stats.rmseDeg.toFixed(2)}&deg; &middot; MAX {stats.maxAbsErrorDeg.toFixed(1)}&deg;
            </div>
          </div>

          <div className="rounded-md border border-hairline bg-obsidian p-3">
            <div className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
              ICC(2,1) / PEARSON r
            </div>
            <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-accent-orange">
              {stats.icc21 !== null ? stats.icc21.toFixed(3) : '--'}
            </div>
            <div className="mt-0.5 font-mono text-[10px] tabular-nums text-zinc-500">
              r = {stats.pearsonR !== null ? stats.pearsonR.toFixed(3) : '--'} (abs. agreement)
            </div>
          </div>

          <div className="rounded-md border border-hairline bg-obsidian p-3">
            <div className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
              SEM / MDC95
            </div>
            <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-white">
              {stats.mdc95Deg.toFixed(2)}&deg;
            </div>
            <div className="mt-0.5 font-mono text-[10px] tabular-nums text-zinc-500">
              SEM {stats.semDeg.toFixed(2)}&deg; &middot; Min real change
            </div>
          </div>

          <div className="rounded-md border border-hairline bg-obsidian p-3">
            <div className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
              BIAS / PROP. SLOPE
            </div>
            <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-white">
              {stats.biasDeg >= 0 ? '+' : ''}
              {stats.biasDeg.toFixed(2)}&deg;
            </div>
            <div className="mt-0.5 font-mono text-[10px] tabular-nums text-zinc-500">
              Slope:{' '}
              {stats.proportionalBiasSlope !== null ? stats.proportionalBiasSlope.toFixed(3) : '--'}
            </div>
          </div>

          <div className="rounded-md border border-hairline bg-obsidian p-3">
            <div className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
              95% LOA / &le;5&deg; RATE
            </div>
            <div className="mt-1 font-mono text-base font-semibold tabular-nums text-zinc-100">
              [{stats.lowerLoaDeg.toFixed(1)}&deg;, {stats.upperLoaDeg >= 0 ? '+' : ''}
              {stats.upperLoaDeg.toFixed(1)}&deg;]
            </div>
            <div className="mt-0.5 font-mono text-[10px] tabular-nums text-emerald-400">
              {stats.within5DegPct.toFixed(0)}% within &plusmn;5&deg;
            </div>
          </div>
        </div>

        {/* Bland-Altman & Identity Charts */}
        <div className="mt-4 grid gap-3 lg:grid-cols-2">
          <div className="rounded-md border border-hairline bg-obsidian p-3.5">
            <div className="mb-2 flex items-center justify-between font-mono text-[11px]">
              <span className="font-semibold text-zinc-200">BLAND-ALTMAN AGREEMENT PLOT</span>
              <span className="text-[10px] text-zinc-500">
                X: Mean (&deg;) &middot; Y: PF &minus; Ref (&deg;)
              </span>
            </div>
            <div className="h-64 w-full min-w-0">
              <ResponsiveContainer width="100%" height="100%">
                <ScatterChart margin={{ top: 12, right: 16, left: -12, bottom: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1E2430" />
                  <XAxis
                    type="number"
                    dataKey="meanDeg"
                    name="Mean"
                    unit={degUnit}
                    stroke="#64748B"
                    tick={{ fontSize: 10 }}
                  />
                  <YAxis
                    type="number"
                    dataKey="diffDeg"
                    name="Difference"
                    unit={degUnit}
                    stroke="#64748B"
                    tick={{ fontSize: 10 }}
                  />
                  <Tooltip
                    content={<ValidationTooltip />}
                    cursor={{ strokeDasharray: '3 3', stroke: '#475569' }}
                  />
                  <ReferenceLine y={0} stroke="#334155" />
                  <ReferenceLine
                    y={stats.biasDeg}
                    stroke="#FF5A1F"
                    strokeDasharray="4 2"
                    label={{
                      value: `Bias ${stats.biasDeg.toFixed(1)}${degUnit}`,
                      fill: '#FF5A1F',
                      fontSize: 10,
                      position: 'insideTopRight',
                    }}
                  />
                  <ReferenceLine
                    y={stats.upperLoaDeg}
                    stroke="#7C6BF0"
                    strokeDasharray="4 4"
                    label={{
                      value: `+1.96 SD (${stats.upperLoaDeg.toFixed(1)}${degUnit})`,
                      fill: '#A5B4FC',
                      fontSize: 10,
                      position: 'insideTopRight',
                    }}
                  />
                  <ReferenceLine
                    y={stats.lowerLoaDeg}
                    stroke="#7C6BF0"
                    strokeDasharray="4 4"
                    label={{
                      value: `-1.96 SD (${stats.lowerLoaDeg.toFixed(1)}${degUnit})`,
                      fill: '#A5B4FC',
                      fontSize: 10,
                      position: 'insideBottomRight',
                    }}
                  />
                  <Scatter name="Trials" data={stats.points} fill="#FF5A1F" isAnimationActive={false} />
                </ScatterChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="rounded-md border border-hairline bg-obsidian p-3.5">
            <div className="mb-2 flex items-center justify-between font-mono text-[11px]">
              <span className="font-semibold text-zinc-200">REFERENCE VS. PITCHFORM (IDENTITY)</span>
              <span className="text-[10px] text-zinc-500">DASHED: y = x</span>
            </div>
            <div className="h-64 w-full min-w-0">
              <ResponsiveContainer width="100%" height="100%">
                <ScatterChart margin={{ top: 12, right: 16, left: -12, bottom: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1E2430" />
                  <XAxis
                    type="number"
                    dataKey="referenceDeg"
                    name="Reference"
                    unit={degUnit}
                    domain={[identityBounds.min, identityBounds.max]}
                    stroke="#64748B"
                    tick={{ fontSize: 10 }}
                  />
                  <YAxis
                    type="number"
                    dataKey="pitchformDeg"
                    name="PitchForm"
                    unit={degUnit}
                    domain={[identityBounds.min, identityBounds.max]}
                    stroke="#64748B"
                    tick={{ fontSize: 10 }}
                  />
                  <Tooltip
                    content={<ValidationTooltip />}
                    cursor={{ strokeDasharray: '3 3', stroke: '#475569' }}
                  />
                  <ReferenceLine
                    segment={[
                      { x: identityBounds.min, y: identityBounds.min },
                      { x: identityBounds.max, y: identityBounds.max },
                    ]}
                    stroke="#64748B"
                    strokeDasharray="5 5"
                  />
                  <Scatter name="Trials" data={stats.points} fill="#7C6BF0" isAnimationActive={false} />
                </ScatterChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>
      </section>

      {/* Stratified Summary Table */}
      {stratified.byMetric.length > 0 && (
        <section className="overflow-x-auto rounded-lg border border-hairline bg-surface">
          <div className="border-b border-hairline bg-surface-raised px-4 py-2 font-mono text-[10px] uppercase tracking-widest text-zinc-400">
            STRATIFIED PER-METRIC AGREEMENT SUMMARY
          </div>
          <table className="w-full text-left font-mono text-[11px] tabular-nums">
            <thead className="border-b border-hairline text-[10px] uppercase text-zinc-500">
              <tr>
                <th className="px-4 py-2">Metric Group</th>
                <th className="px-4 py-2">n</th>
                <th className="px-4 py-2">MAE</th>
                <th className="px-4 py-2">RMSE</th>
                <th className="px-4 py-2">ICC(2,1)</th>
                <th className="px-4 py-2">SEM</th>
                <th className="px-4 py-2">MDC95</th>
                <th className="px-4 py-2">95% LoA</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-hairline text-zinc-200">
              {stratified.byMetric.map((g) => (
                <tr key={g.metric} className="hover:bg-surface-raised/50">
                  <td className="px-4 py-2 font-sans text-xs font-medium text-zinc-100">{g.label}</td>
                  <td className="px-4 py-2">{g.summary.n}</td>
                  <td className="px-4 py-2">{g.summary.maeDeg.toFixed(2)}&deg;</td>
                  <td className="px-4 py-2">{g.summary.rmseDeg.toFixed(2)}&deg;</td>
                  <td className="px-4 py-2 text-accent-orange">
                    {g.summary.icc21 !== null ? g.summary.icc21.toFixed(3) : '--'}
                  </td>
                  <td className="px-4 py-2">{g.summary.semDeg.toFixed(2)}&deg;</td>
                  <td className="px-4 py-2">{g.summary.mdc95Deg.toFixed(2)}&deg;</td>
                  <td className="px-4 py-2">
                    [{g.summary.lowerLoaDeg.toFixed(1)}&deg;, {g.summary.upperLoaDeg >= 0 ? '+' : ''}
                    {g.summary.upperLoaDeg.toFixed(1)}&deg;]
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {/* Scientific Limitations & Scope */}
      <section className="rounded-lg border border-hairline bg-surface p-4 sm:p-5">
        <div className="flex items-center gap-2 font-mono text-[10px] font-semibold uppercase tracking-widest text-accent-orange">
          <ShieldAlert className="h-3.5 w-3.5" />
          DOCUMENTED FAILURE MODES &amp; SCIENTIFIC SCOPE
        </div>
        <div className="mt-3 grid gap-2.5 text-xs text-zinc-300 md:grid-cols-2">
          <div className="rounded-md border border-hairline bg-obsidian p-3">
            <div className="font-medium text-zinc-100">
              Single-Camera Perspective (&gt;15&deg; Off-Axis)
            </div>
            <p className="mt-1 text-[11px] leading-relaxed text-zinc-400">
              2D angles distort if the athlete rotates out of plane. Use the live 3D Yaw Gauge in
              the Telemetry Rail to verify alignment before accepting measurements.
            </p>
          </div>
          <div className="rounded-md border border-hairline bg-obsidian p-3">
            <div className="font-medium text-zinc-100">Kinovea Is a 2D Reference, Not Vicon 3D</div>
            <p className="mt-1 text-[11px] leading-relaxed text-zinc-400">
              Paired Kinovea checks validate 2D landmark localization, not true 3D multi-planar
              tibial rotation or internal knee abduction moments (which require dual-camera 3D +
              kinetics).
            </p>
          </div>
          <div className="rounded-md border border-hairline bg-obsidian p-3">
            <div className="font-medium text-zinc-100">Occlusion, Motion Blur &amp; Multi-Player Scenes</div>
            <p className="mt-1 text-[11px] leading-relaxed text-zinc-400">
              Baggy shorts, bystanders crossing behind the athlete, or dark kit on dark turf reduce
              joint confidence. Monitor the 8-joint Landmark Confidence matrix.
            </p>
          </div>
          <div className="rounded-md border border-hairline bg-obsidian p-3">
            <div className="font-medium text-zinc-100">Coaching Screening Tool Only</div>
            <p className="mt-1 text-[11px] leading-relaxed text-zinc-400">
              PitchForm provides deterministic movement-quality feedback and is not a medical
              diagnostic device or ACL tear predictor.
            </p>
          </div>
        </div>
      </section>
    </div>
  )
}

export default ValidationView