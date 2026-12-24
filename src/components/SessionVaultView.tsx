import { useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowRightLeft, Database, Download, Trash2, TrendingUp } from 'lucide-react'
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { DRILLS, getDrillConfig } from '../engine/drills'
import {
  buildVaultTrendSeries,
  clearVault,
  compareVaultEntries,
  deleteVaultEntry,
  exportVaultJson,
  listVaultEntries,
} from '../engine/sessionVault'
import type { VaultEntry, VaultSessionKind } from '../engine/sessionVault'
import type { DrillId } from '../types/report'

interface SessionVaultViewProps {
  onVaultChanged?: (count: number) => void
}

interface TrendTooltipProps {
  active?: boolean
  label?: string | number
  payload?: ReadonlyArray<{
    name?: string | number
    value?: unknown
    color?: string
  }>
}

function TrendTooltip({ active, label, payload }: TrendTooltipProps) {
  if (!active || !payload || payload.length === 0) return null
  return (
    <div className="rounded-md border border-hairline-strong bg-obsidian/95 px-2.5 py-2 font-mono text-[11px] shadow-xl">
      <div className="mb-1 font-semibold text-zinc-200">{String(label ?? '')}</div>
      <div className="space-y-0.5 tabular-nums">
        {payload.map((entry, idx) => (
          <div key={`${String(entry.name)}-${idx}`} className="flex items-center justify-between gap-4">
            <span className="inline-flex items-center gap-1.5 text-zinc-400">
              <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: entry.color ?? '#FF5A1F' }} />
              {String(entry.name ?? '')}
            </span>
            <span className="text-zinc-100">
              {typeof entry.value === 'number' ? `${entry.value.toFixed(1)}\u00b0` : '--'}
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}

function fmtSigned(val: number | null, suffix: string): string {
  if (val === null || !Number.isFinite(val)) return '--'
  return `${val > 0 ? '+' : ''}${val.toFixed(1)}${suffix}`
}

export function SessionVaultView({ onVaultChanged }: SessionVaultViewProps) {
  const [entries, setEntries] = useState<VaultEntry[]>([])
  const [loading, setLoading] = useState<boolean>(true)
  const [drillFilter, setDrillFilter] = useState<DrillId | 'all'>('all')
  const [kindFilter, setKindFilter] = useState<VaultSessionKind | 'all'>('all')
  const [baselineId, setBaselineId] = useState<string>('')
  const [followupId, setFollowupId] = useState<string>('')
  const [confirmClear, setConfirmClear] = useState<boolean>(false)

  const reload = useCallback(async () => {
    setLoading(true)
    try {
      const rows = await listVaultEntries()
      setEntries(rows)
      onVaultChanged?.(rows.length)
    } finally {
      setLoading(false)
    }
  }, [onVaultChanged])

  useEffect(() => {
    void reload()
  }, [reload])

  const filtered = useMemo(() => {
    return entries
      .filter((e) => (drillFilter === 'all' ? true : e.drill === drillFilter))
      .filter((e) => (kindFilter === 'all' ? true : e.kind === kindFilter))
  }, [entries, drillFilter, kindFilter])

  const trends = useMemo(
    () => buildVaultTrendSeries(entries, drillFilter, kindFilter),
    [entries, drillFilter, kindFilter],
  )

  const resolvedBaseline = useMemo(() => {
    if (filtered.length < 2) return null
    return filtered.find((e) => e.id === baselineId) ?? filtered[filtered.length - 1]
  }, [filtered, baselineId])

  const resolvedFollowup = useMemo(() => {
    if (filtered.length < 2) return null
    return filtered.find((e) => e.id === followupId) ?? filtered[0]
  }, [filtered, followupId])

  const comparison = useMemo(() => {
    if (!resolvedBaseline || !resolvedFollowup) return null
    return compareVaultEntries(resolvedBaseline, resolvedFollowup)
  }, [resolvedBaseline, resolvedFollowup])

  const handleDelete = async (id: string) => {
    await deleteVaultEntry(id)
    await reload()
  }

  const handleClearAll = async () => {
    if (!confirmClear) {
      setConfirmClear(true)
      return
    }
    setConfirmClear(false)
    await clearVault()
    await reload()
  }

  const degUnit = '\u00b0'

  return (
    <div className="space-y-4">
      <section className="rounded-lg border border-hairline bg-surface p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-hairline pb-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 font-mono text-[10px] font-semibold uppercase tracking-widest text-accent-orange">
              <Database className="h-3.5 w-3.5" />
              LOCAL INDEXEDDB ATHLETE VAULT // LONGITUDINAL TRENDS &amp; SESSION COMPARE
            </div>
            <h2 className="text-base font-semibold tracking-tight text-white">
              Saved Biomechanics Sessions ({entries.length})
            </h2>
            <p className="max-w-2xl text-xs text-zinc-400">
              All sessions stay 100% on-device inside browser IndexedDB. Compare baseline vs.
              follow-up trials across 2D single-phone and Dual-Phone 3D captures.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={entries.length === 0}
              onClick={() => exportVaultJson(entries)}
              className="inline-flex items-center gap-1.5 rounded-md border border-hairline-strong bg-surface-raised px-3 py-1.5 font-mono text-[11px] text-zinc-100 hover:border-accent-orange disabled:opacity-40"
            >
              <Download className="h-3.5 w-3.5 text-accent-orange" />
              Export Vault JSON
            </button>
            {entries.length > 0 && (
              <button
                type="button"
                onClick={() => void handleClearAll()}
                onMouseLeave={() => setConfirmClear(false)}
                className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 font-mono text-[11px] transition ${
                  confirmClear
                    ? 'border-rose-500 bg-rose-500/20 text-rose-200'
                    : 'border-hairline bg-obsidian text-zinc-400 hover:border-rose-500/50 hover:text-rose-300'
                }`}
              >
                <Trash2 className="h-3.5 w-3.5" />
                {confirmClear ? 'Click Again to Clear' : 'Clear Vault'}
              </button>
            )}
          </div>
        </div>

        {/* Filter Bar */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 font-mono text-[10px]">
          <div className="flex items-center gap-1 rounded border border-hairline bg-obsidian p-0.5">
            {(['all', '2d', '3d'] as const).map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => setKindFilter(k)}
                className={`rounded px-2.5 py-1 uppercase transition ${
                  kindFilter === k
                    ? 'bg-accent-orange font-semibold text-zinc-950'
                    : 'text-zinc-400 hover:text-zinc-100'
                }`}
              >
                {k === 'all' ? 'ALL MODES' : `${k} ONLY`}
              </button>
            ))}
          </div>

          <label className="flex items-center gap-1.5 text-zinc-400">
            DRILL
            <select
              value={drillFilter}
              onChange={(e) => setDrillFilter(e.target.value as DrillId | 'all')}
              className="rounded border border-hairline bg-obsidian px-2 py-1 text-[11px] text-zinc-100"
            >
              <option value="all">All Drills</option>
              {DRILLS.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.shortLabel}
                </option>
              ))}
            </select>
          </label>
        </div>

        {loading ? (
          <div className="py-12 text-center font-mono text-xs text-zinc-500">
            LOADING LOCAL SESSION VAULT...
          </div>
        ) : filtered.length === 0 ? (
          <div className="mt-4 rounded-md border border-hairline bg-obsidian p-8 text-center">
            <div className="font-mono text-xs text-zinc-300">NO SAVED SESSIONS YET</div>
            <p className="mx-auto mt-1.5 max-w-md text-xs text-zinc-500">
              Run a 2D capture, a Reference Trial, or a Dual-Phone 3D reconstruction, then click{' '}
              <span className="font-mono text-zinc-300">Save to Vault</span> to track progression
              trends here.
            </p>
          </div>
        ) : (
          <div className="mt-4 space-y-4">
            {/* Longitudinal Progression Chart + Session Compare */}
            {filtered.length >= 2 && (
              <div className="grid gap-3 lg:grid-cols-3">
                <div className="rounded-md border border-hairline bg-obsidian p-3.5 lg:col-span-2">
                  <div className="mb-2 flex items-center justify-between font-mono text-[11px]">
                    <span className="inline-flex items-center gap-1.5 font-semibold text-zinc-200">
                      <TrendingUp className="h-3.5 w-3.5 text-accent-orange" />
                      LONGITUDINAL PROGRESSION ({trends.length} SESSIONS)
                    </span>
                    <span className="text-[10px] text-zinc-500">OLDEST -&gt; NEWEST</span>
                  </div>
                  <div className="h-56 w-full min-w-0">
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={trends} margin={{ top: 8, right: 12, left: -12, bottom: 4 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#1E2430" />
                        <XAxis dataKey="indexLabel" stroke="#64748B" tick={{ fontSize: 10 }} />
                        <YAxis stroke="#64748B" tick={{ fontSize: 10 }} unit={degUnit} />
                        <Tooltip content={<TrendTooltip />} />
                        <Line
                          type="monotone"
                          dataKey="valgusDeg"
                          name="Peak Valgus"
                          stroke="#FF5A1F"
                          strokeWidth={2}
                          dot={{ r: 3, fill: '#FF5A1F' }}
                          isAnimationActive={false}
                          connectNulls
                        />
                        <Line
                          type="monotone"
                          dataKey="flexionDeg"
                          name="Peak Flexion"
                          stroke="#7C6BF0"
                          strokeWidth={2}
                          dot={{ r: 3, fill: '#7C6BF0' }}
                          isAnimationActive={false}
                          connectNulls
                        />
                      </LineChart>
                    </ResponsiveContainer>
                  </div>
                </div>

                {comparison && (
                  <div className="flex flex-col justify-between space-y-3 rounded-md border border-hairline bg-obsidian p-3.5">
                    <div className="space-y-2">
                      <div className="inline-flex items-center gap-1.5 font-mono text-[11px] font-semibold text-zinc-200">
                        <ArrowRightLeft className="h-3.5 w-3.5 text-accent-purple" />
                        SESSION COMPARE (DELTA)
                      </div>

                      <div className="space-y-1.5 font-mono text-[10px]">
                        <label className="block text-zinc-500">
                          BASELINE
                          <select
                            value={resolvedBaseline?.id ?? ''}
                            onChange={(e) => setBaselineId(e.target.value)}
                            className="mt-0.5 w-full rounded border border-hairline bg-surface px-2 py-1 text-zinc-200"
                          >
                            {filtered.map((e) => (
                              <option key={e.id} value={e.id}>
                                [{e.kind.toUpperCase()}] {e.createdAtIso.slice(0, 10)} - {e.label.slice(0, 26)}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="block text-zinc-500">
                          FOLLOW-UP
                          <select
                            value={resolvedFollowup?.id ?? ''}
                            onChange={(e) => setFollowupId(e.target.value)}
                            className="mt-0.5 w-full rounded border border-hairline bg-surface px-2 py-1 text-zinc-200"
                          >
                            {filtered.map((e) => (
                              <option key={e.id} value={e.id}>
                                [{e.kind.toUpperCase()}] {e.createdAtIso.slice(0, 10)} - {e.label.slice(0, 26)}
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-1.5 font-mono text-[11px] tabular-nums">
                      <div className="rounded border border-hairline bg-surface p-2">
                        <div className="text-[9px] text-zinc-500">VALGUS DELTA</div>
                        <div
                          className={`mt-0.5 font-semibold ${
                            comparison.valgusDeltaDeg === null
                              ? 'text-zinc-500'
                              : comparison.valgusDeltaDeg <= 0
                                ? 'text-emerald-400'
                                : 'text-rose-400'
                          }`}
                        >
                          {fmtSigned(comparison.valgusDeltaDeg, degUnit)}
                        </div>
                      </div>
                      <div className="rounded border border-hairline bg-surface p-2">
                        <div className="text-[9px] text-zinc-500">FLEXION DELTA</div>
                        <div
                          className={`mt-0.5 font-semibold ${
                            comparison.flexionDeltaDeg === null
                              ? 'text-zinc-500'
                              : comparison.flexionDeltaDeg >= 0
                                ? 'text-emerald-400'
                                : 'text-amber-400'
                          }`}
                        >
                          {fmtSigned(comparison.flexionDeltaDeg, degUnit)}
                        </div>
                      </div>
                      <div className="rounded border border-hairline bg-surface p-2">
                        <div className="text-[9px] text-zinc-500">TRUNK DELTA</div>
                        <div className="mt-0.5 font-semibold text-zinc-200">
                          {fmtSigned(comparison.trunkDeltaDeg, degUnit)}
                        </div>
                      </div>
                      <div className="rounded border border-hairline bg-surface p-2">
                        <div className="text-[9px] text-zinc-500">LSI / vGRF DELTA</div>
                        <div className="mt-0.5 font-semibold text-zinc-200">
                          {comparison.lsiDeltaPct !== null
                            ? fmtSigned(comparison.lsiDeltaPct, '%')
                            : fmtSigned(comparison.vgrfDeltaBw, ' BW')}
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Saved Sessions Table */}
            <div className="overflow-x-auto rounded-md border border-hairline bg-obsidian">
              <table className="w-full text-left font-mono text-[11px] tabular-nums">
                <thead className="border-b border-hairline bg-surface-raised text-[10px] uppercase text-zinc-500">
                  <tr>
                    <th className="px-3.5 py-2">Date</th>
                    <th className="px-3.5 py-2">Mode</th>
                    <th className="px-3.5 py-2">Drill / Label</th>
                    <th className="px-3.5 py-2">Valgus</th>
                    <th className="px-3.5 py-2">Flexion</th>
                    <th className="px-3.5 py-2">Trunk</th>
                    <th className="px-3.5 py-2">vGRF / LSI</th>
                    <th className="px-3.5 py-2">Quality</th>
                    <th className="px-3.5 py-2 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline text-zinc-200">
                  {filtered.map((entry) => (
                    <tr key={entry.id} className="hover:bg-surface-raised/50">
                      <td className="px-3.5 py-2 text-zinc-400">
                        {entry.createdAtIso.slice(0, 16).replace('T', ' ')}
                      </td>
                      <td className="px-3.5 py-2">
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                            entry.kind === '3d'
                              ? 'bg-accent-orange/15 text-accent-orange'
                              : 'bg-accent-purple/15 text-purple-300'
                          }`}
                        >
                          {entry.kind}
                        </span>
                      </td>
                      <td className="max-w-[260px] truncate px-3.5 py-2 font-sans text-xs text-zinc-100">
                        <span className="font-semibold">{getDrillConfig(entry.drill).shortLabel}</span>{' '}
                        <span className="text-zinc-500">&middot; {entry.label}</span>
                      </td>
                      <td className="px-3.5 py-2">
                        {entry.peakValgusDeg !== null ? `${entry.peakValgusDeg.toFixed(1)}\u00b0` : '--'}
                      </td>
                      <td className="px-3.5 py-2">
                        {entry.peakFlexionDeg !== null ? `${entry.peakFlexionDeg.toFixed(1)}\u00b0` : '--'}
                      </td>
                      <td className="px-3.5 py-2">
                        {entry.lateralTrunkLeanDeg !== null
                          ? `${entry.lateralTrunkLeanDeg.toFixed(1)}\u00b0`
                          : '--'}
                      </td>
                      <td className="px-3.5 py-2">
                        {entry.peakVgrfBw !== null
                          ? `${entry.peakVgrfBw.toFixed(2)} BW`
                          : entry.lsiPct !== null
                            ? `${entry.lsiPct.toFixed(1)}% LSI`
                            : '--'}
                      </td>
                      <td className="px-3.5 py-2 text-[10px] text-zinc-400">
                        {entry.qualityMetricText}
                      </td>
                      <td className="px-3.5 py-2 text-right">
                        <button
                          type="button"
                          onClick={() => void handleDelete(entry.id)}
                          title="Delete session"
                          className="rounded p-1 text-zinc-500 transition hover:bg-rose-500/15 hover:text-rose-300"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>
    </div>
  )
}

export default SessionVaultView