import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  BarChart3,
  Bookmark,
  CheckCircle2,
  FileJson,
  FileSpreadsheet,
  FileText,
  Layers,
  ShieldCheck,
  TrendingUp,
} from 'lucide-react'
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import type { AnalysisSeriesPoint, SessionAnalysisResult } from '../engine/analyzeSession'
import type { RepPeakSnapshot } from '../engine/captureUtils'
import { getDrillConfig } from '../engine/drills'
import {
  downloadPerFrameCsv,
  downloadReportJson,
  downloadReportPdf,
  downloadReproducibilityManifest,
  formatMetricValue,
  formatTierLabel,
} from '../engine/reportExport'
import type { MetricTier } from '../types/report'

interface ReportViewProps {
  analysis: SessionAnalysisResult
  snapshotDataUrl?: string
  repSnapshots?: readonly RepPeakSnapshot[]
  activeTimeSec?: number | null
  isDemo?: boolean
  demoLabel?: string
  onSeekToTime?: (timeSec: number) => void
  onSaveToVault?: () => Promise<void> | void
}

interface CustomTooltipProps {
  active?: boolean
  label?: string | number
  payload?: ReadonlyArray<{
    name?: string | number
    value?: unknown
    color?: string
  }>
  unit: string
  xSuffix?: string
}

function ChartTooltip({ active, label, payload, unit, xSuffix = '' }: CustomTooltipProps) {
  if (!active || !payload || payload.length === 0) return null
  const labelText =
    typeof label === 'number' && Number.isFinite(label) ? label.toFixed(2) : String(label ?? '')
  return (
    <div className="rounded-md border border-hairline-strong bg-obsidian/95 px-2.5 py-2 font-mono text-[11px] shadow-xl backdrop-blur">
      <div className="mb-1 font-semibold text-zinc-200">
        {labelText}
        {xSuffix}
      </div>
      <div className="space-y-0.5">
        {payload.map((entry, idx) => {
          const val = typeof entry.value === 'number' ? `${entry.value.toFixed(1)}${unit}` : '--'
          return (
            <div key={`${String(entry.name)}-${idx}`} className="flex items-center justify-between gap-4">
              <span className="inline-flex items-center gap-1.5 text-zinc-400">
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: entry.color ?? '#FF5A1F' }}
                />
                {String(entry.name ?? '')}
              </span>
              <span className="tabular-nums text-zinc-100">{val}</span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

function downsampleSeries(series: readonly AnalysisSeriesPoint[], maxPoints = 360): AnalysisSeriesPoint[] {
  if (series.length <= maxPoints) return [...series]
  const step = Math.ceil(series.length / maxPoints)
  const out: AnalysisSeriesPoint[] = []
  for (let i = 0; i < series.length; i += step) {
    out.push(series[i])
  }
  if (out[out.length - 1] !== series[series.length - 1]) {
    out.push(series[series.length - 1])
  }
  return out
}

function formatTimeTick(value: unknown): string {
  return typeof value === 'number' && Number.isFinite(value) ? `${value.toFixed(1)}s` : String(value ?? '')
}

async function rasterizeChartSvg(container: HTMLDivElement | null): Promise<string | undefined> {
  if (!container) return undefined
  const svg = container.querySelector('svg')
  if (!svg) return undefined
  try {
    const rect = svg.getBoundingClientRect()
    const w = Math.max(480, Math.round(rect.width || 720))
    const h = Math.max(200, Math.round(rect.height || 260))

    const clone = svg.cloneNode(true) as SVGSVGElement
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
    clone.setAttribute('width', String(w))
    clone.setAttribute('height', String(h))

    const bg = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
    bg.setAttribute('x', '0')
    bg.setAttribute('y', '0')
    bg.setAttribute('width', String(w))
    bg.setAttribute('height', String(h))
    bg.setAttribute('fill', '#07080B')
    clone.insertBefore(bg, clone.firstChild)

    const xml = new XMLSerializer().serializeToString(clone)
    const svgUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(xml)}`

    return await new Promise<string | undefined>((resolve) => {
      const img = new Image()
      const timer = window.setTimeout(() => resolve(undefined), 1800)
      img.onload = () => {
        window.clearTimeout(timer)
        try {
          const canvas = document.createElement('canvas')
          canvas.width = w * 2
          canvas.height = h * 2
          const ctx = canvas.getContext('2d')
          if (!ctx) {
            resolve(undefined)
            return
          }
          ctx.scale(2, 2)
          ctx.fillStyle = '#07080B'
          ctx.fillRect(0, 0, w, h)
          ctx.drawImage(img, 0, 0, w, h)
          resolve(canvas.toDataURL('image/png'))
        } catch {
          resolve(undefined)
        }
      }
      img.onerror = () => {
        window.clearTimeout(timer)
        resolve(undefined)
      }
      img.src = svgUrl
    })
  } catch {
    return undefined
  }
}

const TIER_DOT: Record<MetricTier, string> = {
  solid: 'bg-emerald-400',
  watch: 'bg-amber-400',
  needs_work: 'bg-rose-500',
}

const TIER_TEXT: Record<MetricTier, string> = {
  solid: 'text-emerald-400',
  watch: 'text-amber-400',
  needs_work: 'text-rose-400',
}

export function ReportView({
  analysis,
  snapshotDataUrl,
  repSnapshots,
  activeTimeSec = null,
  isDemo,
  demoLabel,
  onSeekToTime,
  onSaveToVault,
}: ReportViewProps) {
  const [pdfBusy, setPdfBusy] = useState(false)
  const [vaultSaved, setVaultSaved] = useState(false)
  const [showRawOverlay, setShowRawOverlay] = useState(false)
  const waveformBoxRef = useRef<HTMLDivElement | null>(null)
  const { report, series } = analysis
  useEffect(() => {
    setVaultSaved(false)
  }, [report.createdAtIso, report.drill])
  const drillConfig = getDrillConfig(report.drill)

  const chartSeries = useMemo(() => downsampleSeries(series, 360), [series])

  const repChartData = useMemo(() => {
    return report.reps.map((rep) => {
      const value =
        report.drill === 'nordic_lower'
          ? (rep.tempoDegPerSec ?? 0)
          : report.cameraPlane === 'sagittal'
            ? (rep.peakKneeFlexionDeg ?? 0)
            : (rep.fppaExcursionDeg ?? 0)
      return {
        label: `#${rep.repIndex}`,
        side: rep.side,
        peakSec: rep.peakMs / 1000,
        value,
      }
    })
  }, [report.reps, report.drill, report.cameraPlane])

  const repChartLabel =
    report.drill === 'nordic_lower'
      ? 'Eccentric Speed (\u00b0/s)'
      : report.cameraPlane === 'sagittal'
        ? 'Peak Knee Flexion (\u00b0)'
        : 'Peak Valgus Shift (\u00b0)'

  const repChartUnit = report.drill === 'nordic_lower' ? '\u00b0/s' : '\u00b0'
  const degUnit = '\u00b0'

  const handlePdfDownload = async () => {
    setPdfBusy(true)
    try {
      const chartDataUrl = await rasterizeChartSvg(waveformBoxRef.current)
      await downloadReportPdf(report, snapshotDataUrl, {
        chartDataUrl,
        repSnapshots: repSnapshots?.map((s) => ({
          repIndex: s.repIndex,
          label: s.label,
          dataUrl: s.dataUrl,
        })),
      })
    } finally {
      setPdfBusy(false)
    }
  }

  const cal = report.cameraCalibration
  const showBurstZones =
    report.cameraPlane === 'frontal' &&
    (report.drill === 'sidestep_cut' ||
      report.drill === 'drop_vertical_jump' ||
      report.drill === 'drop_landing_lunge')

  return (
    <section
      id="pitchform-report"
      className="space-y-4 rounded-lg border border-hairline bg-surface p-4 sm:p-5"
    >
      {/* Header & Clinical Export Bar */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-hairline pb-3.5">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] uppercase tracking-widest text-zinc-400">
            <span className="text-accent-orange">SESSION REPORT // v{report.schemaVersion}</span>
            <span className="text-zinc-600">|</span>
            <span>{report.filterMethod ?? 'butterworth_zero_phase'}</span>
            {isDemo && (
              <>
                <span className="text-zinc-600">|</span>
                <span className="text-zinc-300">{demoLabel ?? 'REFERENCE TRIAL'}</span>
              </>
            )}
          </div>
          <h2 className="text-base font-semibold tracking-tight text-white">{drillConfig.label}</h2>
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono text-[11px] tabular-nums text-zinc-400">
            <span>PLANE: {report.cameraPlane.toUpperCase()}</span>
            <span className="text-zinc-700">/</span>
            <span>{report.recordedFps} FPS</span>
            <span className="text-zinc-700">/</span>
            <span>MODEL: {report.modelQuality.toUpperCase()}</span>
            <span className="text-zinc-700">/</span>
            <span>{report.repsAnalyzed} REPS</span>
            <span className="text-zinc-700">/</span>
            <span>CONF: {Math.round(report.trackingConfidenceAvg * 100)}%</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {onSaveToVault && (
            <button
              type="button"
              disabled={vaultSaved}
              onClick={() => {
                void Promise.resolve(onSaveToVault()).then(() => setVaultSaved(true))
              }}
              className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 font-mono text-[11px] transition ${
                vaultSaved
                  ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-300'
                  : 'border-hairline-strong bg-surface-raised text-zinc-100 hover:border-emerald-400'
              }`}
            >
              <Bookmark className="h-3.5 w-3.5" />
              {vaultSaved ? 'Saved' : 'Save to Vault'}
            </button>
          )}
          <button
            type="button"
            onClick={() => void handlePdfDownload()}
            disabled={pdfBusy}
            className="inline-flex items-center gap-1.5 rounded-md bg-accent-orange px-3 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-[#ff703d] disabled:opacity-50"
          >
            <FileText className="h-3.5 w-3.5" />
            {pdfBusy ? 'Building PDF...' : 'PDF Report'}
          </button>
          <button
            type="button"
            onClick={() => downloadPerFrameCsv(analysis)}
            className="inline-flex items-center gap-1.5 rounded-md border border-hairline-strong bg-surface-raised px-2.5 py-1.5 font-mono text-[11px] text-zinc-200 transition hover:border-zinc-500"
          >
            <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-400" />
            CSV
          </button>
          <button
            type="button"
            onClick={() => downloadReproducibilityManifest(analysis)}
            className="inline-flex items-center gap-1.5 rounded-md border border-hairline-strong bg-surface-raised px-2.5 py-1.5 font-mono text-[11px] text-zinc-200 transition hover:border-zinc-500"
          >
            <ShieldCheck className="h-3.5 w-3.5 text-accent-purple" />
            Manifest
          </button>
          <button
            type="button"
            onClick={() => downloadReportJson(report)}
            className="inline-flex items-center gap-1.5 rounded-md border border-hairline bg-obsidian px-2.5 py-1.5 font-mono text-[11px] text-zinc-300 transition hover:border-hairline-strong"
          >
            <FileJson className="h-3.5 w-3.5 text-zinc-400" />
            JSON v1
          </button>
        </div>
      </div>

      {/* Perspective Yaw & Confidence Advisories */}
      {(cal && !cal.perspectiveReliable) && (
        <div className="flex items-start gap-2.5 rounded-md border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
          <p>{cal.note}</p>
        </div>
      )}

      {(report.trackingConfidenceAvg < 0.72 || report.repsAnalyzed === 0) && (
        <div className="flex items-start gap-2.5 rounded-md border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
          <p>
            {report.repsAnalyzed === 0
              ? 'No complete rep crossed the movement threshold. Confirm Camera Plane (Frontal vs. Sagittal) and keep hips-to-ankles framed.'
              : `Mean landmark visibility was ${Math.round(report.trackingConfidenceAvg * 100)}%. Brighter lighting and fitted athletic gear improve angle precision.`}
          </p>
        </div>
      )}

      {/* Biomechanical Findings Grid */}
      {report.metrics.length > 0 && (
        <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
          {report.metrics.map((metric) => (
            <div
              key={metric.id}
              className="flex flex-col justify-between rounded-md border border-hairline bg-obsidian p-3.5"
            >
              <div className="flex items-start justify-between gap-2">
                <span className="text-[11px] font-medium text-zinc-400">{metric.label}</span>
                <span
                  className={`inline-flex shrink-0 items-center gap-1.5 font-mono text-[10px] font-semibold tracking-wider ${TIER_TEXT[metric.tier]}`}
                >
                  <span className={`h-1.5 w-1.5 rounded-full ${TIER_DOT[metric.tier]}`} />
                  {formatTierLabel(metric.tier)}
                </span>
              </div>
              <div className="mt-2 font-mono text-2xl font-semibold tabular-nums tracking-tight text-white">
                {formatMetricValue(metric.value, metric.unit)}
              </div>
              <p className="mt-1.5 text-[11px] leading-relaxed text-zinc-400">{metric.note}</p>
            </div>
          ))}
        </div>
      )}

      {/* Coaching Prescription + Optional LESS Checklist */}
      <div
        className={`grid gap-3 ${
          report.lessChecklist && report.lessChecklist.length > 0 ? 'lg:grid-cols-2' : ''
        }`}
      >
        <div className="rounded-md border border-hairline bg-obsidian p-4">
          <div className="flex items-center gap-2 font-mono text-[10px] font-semibold uppercase tracking-widest text-zinc-400">
            <CheckCircle2 className="h-3.5 w-3.5 text-accent-orange" />
            ACTIONABLE COACHING PLAN
          </div>
          <p className="mt-2 text-sm font-medium text-zinc-100">{report.prescription.immediateCue}</p>
          <ol className="mt-2.5 space-y-1.5 text-xs text-zinc-400">
            {report.prescription.drills.map((item, idx) => (
              <li key={item} className="flex items-start gap-2">
                <span className="font-mono text-[11px] text-accent-orange">0{idx + 1}.</span>
                <span>{item}</span>
              </li>
            ))}
          </ol>
        </div>

        {report.lessChecklist && report.lessChecklist.length > 0 && (
          <div className="rounded-md border border-hairline bg-obsidian p-4">
            <div className="flex items-center justify-between font-mono text-[10px] font-semibold uppercase tracking-widest text-zinc-400">
              <span>MODIFIED LESS SCREENING CHECKLIST</span>
              <span className="text-zinc-200">
                {report.lessChecklist.filter((i) => i.passed).length} / {report.lessChecklist.length} PASS
              </span>
            </div>
            <div className="mt-2.5 space-y-1.5">
              {report.lessChecklist.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-2 rounded border border-hairline/70 bg-surface px-2.5 py-1.5 text-xs"
                >
                  <span className="text-zinc-300">{item.label}</span>
                  <div className="flex shrink-0 items-center gap-2 font-mono text-[11px] tabular-nums">
                    <span className="text-zinc-400">{item.valueText}</span>
                    <span className={item.passed ? 'text-emerald-400' : 'text-rose-400'}>
                      {item.passed ? 'PASS' : 'FLAG'}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Synchronized Interactive Charts */}
      {chartSeries.length > 1 && (
        <div className="grid gap-3 lg:grid-cols-3">
          <div className="rounded-md border border-hairline bg-obsidian p-3.5 lg:col-span-2">
            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-mono text-[11px] font-semibold uppercase tracking-wider text-zinc-200">
                <TrendingUp className="h-3.5 w-3.5 text-accent-orange" />
                {report.drill === 'nordic_lower'
                  ? 'NORDIC FORWARD LEAN TRACE'
                  : report.cameraPlane === 'sagittal'
                    ? 'KNEE FLEXION TRACE'
                    : 'KNEE VALGUS (FPPA) & TRUNK TRACE'}
              </div>

              <div className="flex items-center gap-2 text-[10px] font-mono">
                {report.cameraPlane === 'frontal' && report.drill !== 'nordic_lower' && (
                  <button
                    type="button"
                    onClick={() => setShowRawOverlay((v) => !v)}
                    className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 transition ${
                      showRawOverlay
                        ? 'border-accent-purple/60 bg-accent-purple/15 text-purple-200'
                        : 'border-hairline bg-surface text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    <Layers className="h-3 w-3" />
                    {showRawOverlay ? 'Raw Overlay ON' : 'Compare Raw'}
                  </button>
                )}
                <span className="text-zinc-500">CLICK TRACE TO SEEK STAGE</span>
              </div>
            </div>

            <div ref={waveformBoxRef} className="h-64 w-full min-w-0 cursor-pointer">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart
                  data={chartSeries}
                  margin={{ top: 8, right: 12, left: -12, bottom: 4 }}
                  onClick={(state) => {
                    const rawLabel = state?.activeLabel
                    const t =
                      typeof rawLabel === 'number'
                        ? rawLabel
                        : typeof rawLabel === 'string'
                          ? Number(rawLabel)
                          : Number.NaN
                    if (Number.isFinite(t)) {
                      onSeekToTime?.(t)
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
                    tickFormatter={formatTimeTick}
                  />
                  <YAxis stroke="#64748B" tick={{ fontSize: 10 }} unit={degUnit} />
                  <Tooltip content={<ChartTooltip unit={degUnit} xSuffix="s" />} />

                  {/* Shaded detected rep windows & critical 0-40 ms early-load zone */}
                  {report.reps.map((rep) => {
                    const x1 = (rep.icMs ?? rep.startMs) / 1000
                    const x2 = rep.endMs / 1000
                    return (
                      <ReferenceArea
                        key={`rep-band-${rep.repIndex}`}
                        x1={x1}
                        x2={x2}
                        fill="#7C6BF0"
                        fillOpacity={0.07}
                        strokeOpacity={0}
                      />
                    )
                  })}
                  {showBurstZones &&
                    report.reps.map((rep) => {
                      const icSec = (rep.icMs ?? rep.startMs) / 1000
                      return (
                        <ReferenceArea
                          key={`burst-band-${rep.repIndex}`}
                          x1={icSec}
                          x2={icSec + 0.04}
                          fill="#F43F5E"
                          fillOpacity={0.22}
                          strokeOpacity={0}
                        />
                      )
                    })}

                  {/* Live synchronized playhead cursor */}
                  {activeTimeSec !== null && Number.isFinite(activeTimeSec) && (
                    <ReferenceLine
                      x={activeTimeSec}
                      stroke="#E4E7EC"
                      strokeWidth={1.5}
                      strokeDasharray="2 2"
                    />
                  )}

                  {report.drill === 'nordic_lower' ? (
                    <Line
                      type="monotone"
                      dataKey="nordicForwardLeanDeg"
                      name="Forward Lean"
                      stroke="#FF5A1F"
                      strokeWidth={2}
                      dot={false}
                      isAnimationActive={false}
                      connectNulls
                    />
                  ) : report.cameraPlane === 'sagittal' ? (
                    <>
                      <ReferenceLine
                        y={60}
                        stroke="#10B981"
                        strokeDasharray="4 4"
                        label={{ value: '60 deg target', fill: '#10B981', fontSize: 10, position: 'insideTopRight' }}
                      />
                      <Line
                        type="monotone"
                        dataKey="rightKneeFlexionDeg"
                        name="Right Knee"
                        stroke="#FF5A1F"
                        strokeWidth={2}
                        dot={false}
                        isAnimationActive={false}
                        connectNulls
                      />
                      <Line
                        type="monotone"
                        dataKey="leftKneeFlexionDeg"
                        name="Left Knee"
                        stroke="#7C6BF0"
                        strokeWidth={2}
                        dot={false}
                        isAnimationActive={false}
                        connectNulls
                      />
                    </>
                  ) : (
                    <>
                      <ReferenceLine y={0} stroke="#334155" />
                      <ReferenceLine
                        y={10}
                        stroke="#F43F5E"
                        strokeDasharray="4 4"
                        label={{ value: '+10 deg watch', fill: '#FB7185', fontSize: 10, position: 'insideTopRight' }}
                      />
                      {showRawOverlay && (
                        <Line
                          type="monotone"
                          dataKey="rawRightFppaDeg"
                          name="Raw Right FPPA"
                          stroke="#64748B"
                          strokeWidth={1.2}
                          strokeDasharray="2 2"
                          dot={false}
                          isAnimationActive={false}
                          connectNulls
                        />
                      )}
                      <Line
                        type="monotone"
                        dataKey="rightFppaDeg"
                        name="Right FPPA"
                        stroke="#FF5A1F"
                        strokeWidth={2}
                        dot={false}
                        isAnimationActive={false}
                        connectNulls
                      />
                      <Line
                        type="monotone"
                        dataKey="leftFppaDeg"
                        name="Left FPPA"
                        stroke="#7C6BF0"
                        strokeWidth={2}
                        dot={false}
                        isAnimationActive={false}
                        connectNulls
                      />
                      <Line
                        type="monotone"
                        dataKey="lateralTrunkLeanDeg"
                        name="Trunk Lean"
                        stroke="#94A3B8"
                        strokeWidth={1.3}
                        strokeDasharray="4 2"
                        dot={false}
                        isAnimationActive={false}
                        connectNulls
                      />
                    </>
                  )}
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="rounded-md border border-hairline bg-obsidian p-3.5">
            <div className="mb-2.5 flex items-center gap-2 font-mono text-[11px] font-semibold uppercase tracking-wider text-zinc-200">
              <BarChart3 className="h-3.5 w-3.5 text-accent-purple" />
              {repChartLabel}
            </div>
            {repChartData.length === 0 ? (
              <div className="flex h-64 items-center justify-center font-mono text-xs text-zinc-500">
                NO REPS DETECTED
              </div>
            ) : (
              <div className="h-64 w-full min-w-0">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={repChartData} margin={{ top: 8, right: 8, left: -16, bottom: 4 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#1E2430" />
                    <XAxis dataKey="label" stroke="#64748B" tick={{ fontSize: 10 }} />
                    <YAxis stroke="#64748B" tick={{ fontSize: 10 }} />
                    <Tooltip content={<ChartTooltip unit={repChartUnit} />} />
                    <Bar dataKey="value" name={repChartLabel} radius={[3, 3, 0, 0]} isAnimationActive={false}>
                      {repChartData.map((entry, idx) => (
                        <Cell
                          key={`${entry.label}-${idx}`}
                          cursor="pointer"
                          onClick={() => onSeekToTime?.(entry.peakSec)}
                          fill={
                            entry.side === 'left'
                              ? '#7C6BF0'
                              : entry.side === 'right'
                                ? '#FF5A1F'
                                : '#38BDF8'
                          }
                        />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Per-Rep Peak Filmstrip or Single Snapshot */}
      {((repSnapshots && repSnapshots.length > 0) || snapshotDataUrl) && (
        <div className="rounded-md border border-hairline bg-obsidian p-3.5">
          <div className="mb-2.5 flex items-center justify-between font-mono text-[10px] uppercase tracking-widest text-zinc-400">
            <span>
              {repSnapshots && repSnapshots.length > 0
                ? 'PER-REP PEAK LOAD FILMSTRIP (CLICK TO INSPECT)'
                : 'CAPTURED KEY FRAME'}
            </span>
            <span className="text-zinc-500">PRIVACY-MASKED</span>
          </div>
          {repSnapshots && repSnapshots.length > 0 ? (
            <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
              {repSnapshots.map((snap) => (
                <button
                  key={`snap-${snap.repIndex}`}
                  type="button"
                  onClick={() => onSeekToTime?.(snap.peakMs / 1000)}
                  className="group overflow-hidden rounded border border-hairline bg-surface text-left transition hover:border-accent-orange/60"
                >
                  <img
                    src={snap.dataUrl}
                    alt={snap.label}
                    className="h-36 w-full bg-black object-contain"
                  />
                  <div className="flex items-center justify-between px-2.5 py-1.5 font-mono text-[10px] text-zinc-300 group-hover:text-white">
                    <span>{snap.label}</span>
                    <span className="text-accent-orange">SEEK</span>
                  </div>
                </button>
              ))}
            </div>
          ) : (
            <img
              src={snapshotDataUrl}
              alt="Captured key exercise frame"
              className="max-h-56 rounded border border-hairline bg-black object-contain"
            />
          )}
        </div>
      )}

      {/* Click-to-Seek Rep Telemetry Table */}
      {report.reps.length > 0 && (
        <div className="overflow-x-auto rounded-md border border-hairline bg-obsidian">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-hairline bg-surface-raised font-mono text-[10px] uppercase tracking-wider text-zinc-400">
              <tr>
                <th className="px-3.5 py-2">Rep</th>
                <th className="px-3.5 py-2">Side</th>
                <th className="px-3.5 py-2">IC -&gt; End</th>
                <th className="px-3.5 py-2">Valgus Shift</th>
                <th className="px-3.5 py-2">0-40ms Burst</th>
                <th className="px-3.5 py-2">Valgus Vel</th>
                <th className="px-3.5 py-2">Knee Flex</th>
                <th className="px-3.5 py-2">Trunk Lean</th>
                <th className="px-3.5 py-2">GCT / Tempo</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-hairline font-mono text-[11px] tabular-nums text-zinc-200">
              {report.reps.map((rep) => (
                <tr
                  key={rep.repIndex}
                  onClick={() => onSeekToTime?.(rep.peakMs / 1000)}
                  title="Click to jump capture stage to this rep's peak load frame"
                  className="cursor-pointer transition hover:bg-surface-raised/80"
                >
                  <td className="px-3.5 py-2 font-semibold text-white">#{rep.repIndex}</td>
                  <td className="px-3.5 py-2 capitalize">
                    <span className="inline-flex items-center gap-1.5">
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          rep.side === 'left'
                            ? 'bg-accent-purple'
                            : rep.side === 'right'
                              ? 'bg-accent-orange'
                              : 'bg-sky-400'
                        }`}
                      />
                      {rep.side}
                    </span>
                  </td>
                  <td className="px-3.5 py-2 text-zinc-400">
                    {((rep.icMs ?? rep.startMs) / 1000).toFixed(2)}s - {(rep.endMs / 1000).toFixed(2)}s
                  </td>
                  <td className="px-3.5 py-2">
                    {rep.fppaExcursionDeg !== null ? `${rep.fppaExcursionDeg.toFixed(1)}\u00b0` : '--'}
                  </td>
                  <td className="px-3.5 py-2">
                    {rep.fppa40MsExcursionDeg !== null && rep.fppa40MsExcursionDeg !== undefined
                      ? `${rep.fppa40MsExcursionDeg.toFixed(1)}\u00b0`
                      : '--'}
                  </td>
                  <td className="px-3.5 py-2">
                    {rep.peakValgusVelocityDegPerSec !== null &&
                    rep.peakValgusVelocityDegPerSec !== undefined
                      ? `${rep.peakValgusVelocityDegPerSec.toFixed(0)}\u00b0/s`
                      : '--'}
                  </td>
                  <td className="px-3.5 py-2">
                    {rep.peakKneeFlexionDeg !== null ? `${rep.peakKneeFlexionDeg.toFixed(1)}\u00b0` : '--'}
                  </td>
                  <td className="px-3.5 py-2">
                    {rep.lateralTrunkLeanDeg !== null
                      ? `${rep.lateralTrunkLeanDeg.toFixed(1)}\u00b0${
                          rep.trunkLeanDirection === 'ipsilateral'
                            ? ' IPSI'
                            : rep.trunkLeanDirection === 'contralateral'
                              ? ' CONTRA'
                              : ''
                        }`
                      : '--'}
                  </td>
                  <td className="px-3.5 py-2">
                    {rep.tempoDegPerSec !== null
                      ? `${rep.tempoDegPerSec.toFixed(1)}\u00b0/s`
                      : rep.groundContactMs !== null && rep.groundContactMs !== undefined
                        ? `${Math.round(rep.groundContactMs)} ms`
                        : '--'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Signal-Processing Filter Ablation Benchmark */}
      {report.filterAblation && report.filterAblation.length > 0 && (
        <div className="overflow-x-auto rounded-md border border-hairline bg-obsidian">
          <div className="flex items-center justify-between border-b border-hairline bg-surface-raised px-3.5 py-2 font-mono text-[10px] uppercase tracking-widest text-zinc-400">
            <span>SIGNAL-PROCESSING FILTER ABLATION (AUTOMATIC BENCHMARK)</span>
            <span className="text-zinc-500">REF: ZERO-PHASE BUTTERWORTH</span>
          </div>
          <table className="w-full text-left font-mono text-[11px] tabular-nums">
            <thead className="border-b border-hairline text-[10px] uppercase text-zinc-500">
              <tr>
                <th className="px-3.5 py-2">Pipeline</th>
                <th className="px-3.5 py-2">RMS Jitter (&deg;)</th>
                <th className="px-3.5 py-2">Peak Value (&deg;)</th>
                <th className="px-3.5 py-2">Peak Timing Lag (ms)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-hairline text-zinc-200">
              {report.filterAblation.map((row) => (
                <tr key={row.method}>
                  <td className="px-3.5 py-2">
                    <span
                      className={
                        row.method === report.filterMethod ? 'font-semibold text-accent-orange' : ''
                      }
                    >
                      {row.label}
                    </span>
                  </td>
                  <td className="px-3.5 py-2">{row.rmsJitterDeg.toFixed(2)}&deg;</td>
                  <td className="px-3.5 py-2">{row.peakValueDeg.toFixed(2)}&deg;</td>
                  <td className="px-3.5 py-2">
                    {row.peakLagMs >= 0 ? '+' : ''}
                    {row.peakLagMs.toFixed(1)} ms
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}