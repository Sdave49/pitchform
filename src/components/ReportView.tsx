import { useMemo, useState } from 'react'
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Download,
  FileJson,
  FileText,
  Sparkles,
  TrendingUp,
} from 'lucide-react'
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import type { AnalysisSeriesPoint, SessionAnalysisResult } from '../engine/analyzeSession'
import { getDrillConfig } from '../engine/drills'
import {
  downloadReportJson,
  downloadReportPdf,
  formatMetricValue,
  formatTierLabel,
} from '../engine/reportExport'
import type { MetricTier } from '../types/report'

interface ReportViewProps {
  analysis: SessionAnalysisResult
  snapshotDataUrl?: string
  isDemo?: boolean
  demoLabel?: string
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
  return (
    <div className="rounded-xl border border-zinc-700 bg-obsidian/95 px-3 py-2 text-xs shadow-xl backdrop-blur">
      <div className="mb-1 font-mono font-semibold text-zinc-300">
        {label}
        {xSuffix}
      </div>
      <div className="space-y-0.5">
        {payload.map((entry, idx) => {
          const val = typeof entry.value === 'number' ? `${entry.value.toFixed(1)}${unit}` : '—'
          return (
            <div key={`${String(entry.name)}-${idx}`} className="flex items-center justify-between gap-4">
              <span className="inline-flex items-center gap-1.5 text-zinc-400">
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: entry.color ?? '#FF6B2C' }}
                />
                {String(entry.name ?? '')}
              </span>
              <span className="font-mono font-medium text-zinc-100">{val}</span>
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

const TIER_STYLES: Record<MetricTier, string> = {
  solid: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
  watch: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
  needs_work: 'border-rose-500/40 bg-rose-500/10 text-rose-300',
}

export function ReportView({ analysis, snapshotDataUrl, isDemo, demoLabel }: ReportViewProps) {
  const [pdfBusy, setPdfBusy] = useState(false)
  const { report, series } = analysis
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
        label: `Rep ${rep.repIndex}`,
        side: rep.side,
        value,
      }
    })
  }, [report.reps, report.drill, report.cameraPlane])

  const repChartLabel =
    report.drill === 'nordic_lower'
      ? 'Eccentric Speed (°/s)'
      : report.cameraPlane === 'sagittal'
        ? 'Peak Knee Flexion (°)'
        : 'Peak Valgus Shift (°)'

  const repChartUnit = report.drill === 'nordic_lower' ? '°/s' : '°'

  const handlePdfDownload = async () => {
    setPdfBusy(true)
    try {
      await downloadReportPdf(report, snapshotDataUrl)
    } finally {
      setPdfBusy(false)
    }
  }

  return (
    <section
      id="pitchform-report"
      className="space-y-5 rounded-3xl border border-zinc-800/90 bg-surface p-5 sm:p-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-zinc-800/80 pb-4">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-accent-orange/40 bg-accent-orange/15 px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-accent-orange">
              <TrendingUp className="h-3 w-3" />
              Session Report v{report.schemaVersion}
            </span>
            {isDemo && (
              <span className="inline-flex items-center gap-1 rounded-full border border-accent-purple/40 bg-accent-purple/15 px-2.5 py-0.5 text-[11px] font-medium text-purple-200">
                <Sparkles className="h-3 w-3" />
                {demoLabel ?? 'Demo Session'}
              </span>
            )}
          </div>
          <h2 className="text-xl font-bold tracking-tight text-white">{drillConfig.label}</h2>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-400">
            <span>Plane: {report.cameraPlane}</span>
            <span>·</span>
            <span>{report.recordedFps} fps</span>
            <span>·</span>
            <span>Model: {report.modelQuality.toUpperCase()}</span>
            <span>·</span>
            <span>{report.repsAnalyzed} reps detected</span>
            <span>·</span>
            <span>Confidence: {Math.round(report.trackingConfidenceAvg * 100)}%</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handlePdfDownload()}
            disabled={pdfBusy}
            className="inline-flex items-center gap-2 rounded-xl bg-accent-orange px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-[#ff7f47] disabled:opacity-50"
          >
            <FileText className="h-4 w-4" />
            {pdfBusy ? 'Building PDF...' : 'Download PDF Report'}
          </button>
          <button
            type="button"
            onClick={() => downloadReportJson(report)}
            className="inline-flex items-center gap-2 rounded-xl border border-zinc-700 bg-surface-raised px-3.5 py-2 text-xs font-semibold text-zinc-100 transition hover:border-accent-purple/60"
          >
            <FileJson className="h-4 w-4 text-accent-purple" />
            Export JSON v1
          </button>
        </div>
      </div>

      {(report.trackingConfidenceAvg < 0.72 || report.repsAnalyzed === 0) && (
        <div className="flex items-start gap-3 rounded-2xl border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
          <p>
            {report.repsAnalyzed === 0
              ? 'No complete rep crossed the movement threshold. Check that the camera plane matches your angle (Frontal vs. Sagittal) and keep hips-to-ankles framed through a full rep.'
              : `Average tracking confidence was ${Math.round(report.trackingConfidenceAvg * 100)}%. Brighter lighting, fitted shorts, and perpendicular framing improve angle stability.`}
          </p>
        </div>
      )}

      {report.metrics.length > 0 && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {report.metrics.map((metric) => (
            <div
              key={metric.id}
              className="flex flex-col justify-between rounded-2xl border border-zinc-800 bg-obsidian/70 p-4"
            >
              <div className="flex items-start justify-between gap-2">
                <span className="text-xs font-medium text-zinc-400">{metric.label}</span>
                <span
                  className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-bold tracking-wider ${TIER_STYLES[metric.tier]}`}
                >
                  {formatTierLabel(metric.tier)}
                </span>
              </div>
              <div className="mt-2 font-mono text-2xl font-bold tracking-tight text-white">
                {formatMetricValue(metric.value, metric.unit)}
              </div>
              <p className="mt-2 text-xs leading-relaxed text-zinc-400">{metric.note}</p>
            </div>
          ))}
        </div>
      )}

      <div className={`grid gap-4 ${snapshotDataUrl ? 'lg:grid-cols-3' : ''}`}>
        <div
          className={`rounded-2xl border border-accent-purple/35 bg-accent-purple/10 p-4 ${
            snapshotDataUrl ? 'lg:col-span-2' : ''
          }`}
        >
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-purple-200">
            <CheckCircle2 className="h-4 w-4 text-accent-purple" />
            Actionable Coaching Plan
          </div>
          <p className="mt-2 text-sm font-semibold text-white">{report.prescription.immediateCue}</p>
          <ol className="mt-3 space-y-1.5 text-xs text-zinc-200">
            {report.prescription.drills.map((item, idx) => (
              <li key={item} className="flex items-start gap-2">
                <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-accent-purple/30 font-mono text-[10px] font-bold text-purple-100">
                  {idx + 1}
                </span>
                <span>{item}</span>
              </li>
            ))}
          </ol>
        </div>

        {snapshotDataUrl && (
          <div className="overflow-hidden rounded-2xl border border-zinc-800 bg-obsidian p-3">
            <div className="mb-2 flex items-center justify-between text-[11px] font-medium text-zinc-400">
              <span>Captured Key Frame</span>
              <span className="text-accent-orange">Privacy-masked</span>
            </div>
            <img
              src={snapshotDataUrl}
              alt="Captured exercise frame with skeleton overlay"
              className="max-h-48 w-full rounded-xl bg-black object-contain"
            />
          </div>
        )}
      </div>

      {chartSeries.length > 1 && (
        <div className="grid gap-4 lg:grid-cols-3">
          <div className="rounded-2xl border border-zinc-800 bg-obsidian/70 p-4 lg:col-span-2">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-zinc-200">
                <TrendingUp className="h-4 w-4 text-accent-orange" />
                {report.drill === 'nordic_lower'
                  ? 'Nordic Forward Lean Over Time'
                  : report.cameraPlane === 'sagittal'
                    ? 'Knee Flexion Angle Over Time'
                    : 'Knee Valgus (FPPA) & Trunk Lean Over Time'}
              </div>
              <span className="text-[11px] text-zinc-500">
                {report.cameraPlane === 'frontal' && report.drill !== 'nordic_lower'
                  ? '+ valgus / - varus'
                  : 'degrees'}
              </span>
            </div>

            <div className="h-64 w-full min-w-0">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={chartSeries} margin={{ top: 8, right: 12, left: -12, bottom: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#27272A" />
                  <XAxis
                    dataKey="timeSec"
                    stroke="#71717A"
                    tick={{ fontSize: 11 }}
                    tickFormatter={formatTimeTick}
                  />
                  <YAxis stroke="#71717A" tick={{ fontSize: 11 }} unit="°" />
                  <Tooltip content={<ChartTooltip unit="°" xSuffix="s" />} />

                  {report.drill === 'nordic_lower' ? (
                    <Line
                      type="monotone"
                      dataKey="nordicForwardLeanDeg"
                      name="Forward Lean"
                      stroke="#FF6B2C"
                      strokeWidth={2.2}
                      dot={false}
                      connectNulls
                    />
                  ) : report.cameraPlane === 'sagittal' ? (
                    <>
                      <ReferenceLine
                        y={60}
                        stroke="#10B981"
                        strokeDasharray="4 4"
                        label={{ value: '60° target', fill: '#10B981', fontSize: 10, position: 'insideTopRight' }}
                      />
                      <Line
                        type="monotone"
                        dataKey="rightKneeFlexionDeg"
                        name="Right Knee"
                        stroke="#FF6B2C"
                        strokeWidth={2}
                        dot={false}
                        connectNulls
                      />
                      <Line
                        type="monotone"
                        dataKey="leftKneeFlexionDeg"
                        name="Left Knee"
                        stroke="#8B5CF6"
                        strokeWidth={2}
                        dot={false}
                        connectNulls
                      />
                    </>
                  ) : (
                    <>
                      <ReferenceLine y={0} stroke="#52525B" />
                      <ReferenceLine
                        y={10}
                        stroke="#F43F5E"
                        strokeDasharray="4 4"
                        label={{ value: '+10° valgus watch', fill: '#FB7185', fontSize: 10, position: 'insideTopRight' }}
                      />
                      <Line
                        type="monotone"
                        dataKey="rightFppaDeg"
                        name="Right FPPA"
                        stroke="#FF6B2C"
                        strokeWidth={2}
                        dot={false}
                        connectNulls
                      />
                      <Line
                        type="monotone"
                        dataKey="leftFppaDeg"
                        name="Left FPPA"
                        stroke="#8B5CF6"
                        strokeWidth={2}
                        dot={false}
                        connectNulls
                      />
                      <Line
                        type="monotone"
                        dataKey="lateralTrunkLeanDeg"
                        name="Trunk Lean"
                        stroke="#A1A1AA"
                        strokeWidth={1.5}
                        strokeDasharray="4 2"
                        dot={false}
                        connectNulls
                      />
                    </>
                  )}
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="rounded-2xl border border-zinc-800 bg-obsidian/70 p-4">
            <div className="mb-3 flex items-center gap-2 text-xs font-semibold text-zinc-200">
              <BarChart3 className="h-4 w-4 text-accent-purple" />
              {repChartLabel}
            </div>
            {repChartData.length === 0 ? (
              <div className="flex h-64 items-center justify-center text-xs text-zinc-500">
                No reps to compare yet.
              </div>
            ) : (
              <div className="h-64 w-full min-w-0">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={repChartData} margin={{ top: 8, right: 8, left: -16, bottom: 4 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#27272A" />
                    <XAxis dataKey="label" stroke="#71717A" tick={{ fontSize: 11 }} />
                    <YAxis stroke="#71717A" tick={{ fontSize: 11 }} />
                    <Tooltip content={<ChartTooltip unit={repChartUnit} />} />
                    <Bar dataKey="value" name={repChartLabel} radius={[6, 6, 0, 0]}>
                      {repChartData.map((entry, idx) => (
                        <Cell
                          key={`${entry.label}-${idx}`}
                          fill={
                            entry.side === 'left'
                              ? '#8B5CF6'
                              : entry.side === 'right'
                                ? '#FF6B2C'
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

      {report.reps.length > 0 && (
        <div className="overflow-x-auto rounded-2xl border border-zinc-800 bg-obsidian/70">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-zinc-800 bg-surface-raised/80 text-[11px] uppercase tracking-wider text-zinc-400">
              <tr>
                <th className="px-4 py-2.5">Rep</th>
                <th className="px-4 py-2.5">Side</th>
                <th className="px-4 py-2.5">Window</th>
                <th className="px-4 py-2.5">Valgus Shift</th>
                <th className="px-4 py-2.5">Peak Flexion</th>
                <th className="px-4 py-2.5">Trunk Lean</th>
                <th className="px-4 py-2.5">Nordic Tempo</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/70 font-mono text-zinc-200">
              {report.reps.map((rep) => (
                <tr key={rep.repIndex} className="hover:bg-surface-raised/40">
                  <td className="px-4 py-2.5 font-semibold text-white">#{rep.repIndex}</td>
                  <td className="px-4 py-2.5 capitalize">
                    <span
                      className={`inline-flex items-center gap-1.5 ${
                        rep.side === 'left'
                          ? 'text-purple-300'
                          : rep.side === 'right'
                            ? 'text-orange-300'
                            : 'text-sky-300'
                      }`}
                    >
                      <span className="h-1.5 w-1.5 rounded-full bg-current" />
                      {rep.side}
                    </span>
                  </td>
                  <td className="px-4 py-2.5 text-zinc-400">
                    {(rep.startMs / 1000).toFixed(2)}s → {(rep.endMs / 1000).toFixed(2)}s
                  </td>
                  <td className="px-4 py-2.5">
                    {rep.fppaExcursionDeg !== null ? `${rep.fppaExcursionDeg.toFixed(1)}°` : '—'}
                  </td>
                  <td className="px-4 py-2.5">
                    {rep.peakKneeFlexionDeg !== null ? `${rep.peakKneeFlexionDeg.toFixed(1)}°` : '—'}
                  </td>
                  <td className="px-4 py-2.5">
                    {rep.lateralTrunkLeanDeg !== null ? `${rep.lateralTrunkLeanDeg.toFixed(1)}°` : '—'}
                  </td>
                  <td className="px-4 py-2.5">
                    {rep.tempoDegPerSec !== null ? `${rep.tempoDegPerSec.toFixed(1)}°/s` : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-800/80 pt-3 text-[11px] text-zinc-500">
        <span>
          Schema contract: <code className="text-zinc-300">session_report.v1.json</code> (
          <code className="text-zinc-400">externalSensorSync: null</code> — ready for V2 app/brace)
        </span>
        <span className="inline-flex items-center gap-1">
          <Download className="h-3 w-3" /> Exported locally; zero server uploads
        </span>
      </div>
    </section>
  )
}