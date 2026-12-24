import type { DualPhone3dSessionResult } from './opensimExport'
import type { DrillId, SessionReportV1 } from '../types/report'

export type VaultSessionKind = '2d' | '3d'

export interface VaultEntry {
  id: string
  createdAtIso: string
  kind: VaultSessionKind
  drill: DrillId
  label: string
  athleteTag: string
  repsAnalyzed: number
  peakValgusDeg: number | null
  peakFlexionDeg: number | null
  lateralTrunkLeanDeg: number | null
  lsiPct: number | null
  peakVgrfBw: number | null
  qualityMetricText: string
  payloadJson: string
}

export interface VaultTrendPoint {
  id: string
  indexLabel: string
  dateLabel: string
  label: string
  kind: VaultSessionKind
  valgusDeg: number | null
  flexionDeg: number | null
  trunkLeanDeg: number | null
  vgrfBw: number | null
  lsiPct: number | null
}

export interface VaultComparisonDelta {
  baseline: VaultEntry
  followup: VaultEntry
  valgusDeltaDeg: number | null
  flexionDeltaDeg: number | null
  trunkDeltaDeg: number | null
  lsiDeltaPct: number | null
  vgrfDeltaBw: number | null
}

const DB_NAME = 'pitchform-vault-v1'
const DB_VERSION = 1
const STORE_NAME = 'sessions'

const memoryFallbackStore = new Map<string, VaultEntry>()

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined' && indexedDB !== null
}

function round1(val: number): number {
  const r = Math.round(val * 10) / 10
  return Object.is(r, -0) ? 0 : r
}

function round2(val: number): number {
  const r = Math.round(val * 100) / 100
  return Object.is(r, -0) ? 0 : r
}

function makeId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8)
  return `${prefix}_${Date.now()}_${rand}`
}

function maxFinite(values: ReadonlyArray<number | null | undefined>): number | null {
  let best: number | null = null
  for (const v of values) {
    if (typeof v === 'number' && Number.isFinite(v)) {
      if (best === null || v > best) best = v
    }
  }
  return best !== null ? round1(best) : null
}

function openVaultDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' })
        store.createIndex('createdAtIso', 'createdAtIso', { unique: false })
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('Failed to open PitchForm IndexedDB vault.'))
  })
}

export function create2dVaultEntry(
  report: SessionReportV1,
  label?: string,
  athleteTag = 'Default Athlete',
): VaultEntry {
  const metricVal = (id: string): number | null => {
    const found = report.metrics.find((m) => m.id === id)
    return found && Number.isFinite(found.value) ? round1(found.value) : null
  }

  const peakValgusDeg =
    metricVal('fppa_excursion') ?? maxFinite(report.reps.map((r) => r.fppaExcursionDeg))
  const peakFlexionDeg =
    metricVal('peak_knee_flexion') ?? maxFinite(report.reps.map((r) => r.peakKneeFlexionDeg))
  const lateralTrunkLeanDeg =
    metricVal('lateral_trunk_lean') ?? maxFinite(report.reps.map((r) => r.lateralTrunkLeanDeg))
  const lsiPct = metricVal('limb_symmetry_index')

  const filterTag = report.filterMethod ?? 'butterworth_zero_phase'
  const confPct = Math.round(report.trackingConfidenceAvg * 100)

  return {
    id: makeId('pf2d'),
    createdAtIso: report.createdAtIso || new Date().toISOString(),
    kind: '2d',
    drill: report.drill,
    label: label?.trim() || `${report.drill} (${report.cameraPlane}, ${report.recordedFps}fps)`,
    athleteTag: athleteTag.trim() || 'Default Athlete',
    repsAnalyzed: report.repsAnalyzed,
    peakValgusDeg,
    peakFlexionDeg,
    lateralTrunkLeanDeg,
    lsiPct,
    peakVgrfBw: null,
    qualityMetricText: `${confPct}% conf · ${filterTag}`,
    payloadJson: JSON.stringify(report),
  }
}

export function create3dVaultEntry(
  session: DualPhone3dSessionResult,
  athleteTag = 'Default Athlete',
): VaultEntry {
  const peakValgusDeg = maxFinite([
    session.kinematics.peakRightValgusDeg,
    session.kinematics.peakLeftValgusDeg,
  ])
  const peakFlexionDeg = maxFinite([
    session.kinematics.peakRightFlexionDeg,
    session.kinematics.peakLeftFlexionDeg,
  ])
  const lateralTrunkLeanDeg = maxFinite(
    session.kinematics.frames.map((f) => f.trunkLateralLeanDeg),
  )

  let lsiPct: number | null = null
  const lFlex = session.kinematics.peakLeftFlexionDeg
  const rFlex = session.kinematics.peakRightFlexionDeg
  if (
    lFlex !== null &&
    rFlex !== null &&
    Number.isFinite(lFlex) &&
    Number.isFinite(rFlex) &&
    Math.max(Math.abs(lFlex), Math.abs(rFlex)) > 1
  ) {
    lsiPct = round1((Math.min(Math.abs(lFlex), Math.abs(rFlex)) / Math.max(Math.abs(lFlex), Math.abs(rFlex))) * 100)
  }

  const compactPayload = {
    createdAtIso: session.createdAtIso,
    drill: session.drill,
    label: session.label,
    offsetSec: session.offsetSec,
    rig: {
      baselineMeters: session.rig.baselineMeters,
      convergenceAngleDeg: session.rig.convergenceAngleDeg,
      quality: session.rig.quality,
      note: session.rig.note,
    },
    triangulation: {
      meanReprojErrorPx: session.triangulation.meanReprojErrorPx,
      p95ReprojErrorPx: session.triangulation.p95ReprojErrorPx,
      meanRayMissMm: session.triangulation.meanRayMissMm,
    },
    ikStability: session.ik.stabilityAblation,
    peaks: {
      peakRightFlexionDeg: session.kinematics.peakRightFlexionDeg,
      peakLeftFlexionDeg: session.kinematics.peakLeftFlexionDeg,
      peakRightValgusDeg: session.kinematics.peakRightValgusDeg,
      peakLeftValgusDeg: session.kinematics.peakLeftValgusDeg,
      peakVgrfBw: session.kinematics.peakVgrfBw,
      peakVgrfNewtons: session.kinematics.peakVgrfNewtons,
      bodyMassKg: session.kinematics.bodyMassKg,
    },
  }

  return {
    id: makeId('pf3d'),
    createdAtIso: session.createdAtIso || new Date().toISOString(),
    kind: '3d',
    drill: session.drill,
    label: session.label?.trim() || `Dual-Phone 3D (${session.drill})`,
    athleteTag: athleteTag.trim() || 'Default Athlete',
    repsAnalyzed: session.ik.frames.length,
    peakValgusDeg,
    peakFlexionDeg,
    lateralTrunkLeanDeg,
    lsiPct,
    peakVgrfBw: session.kinematics.peakVgrfBw !== null ? round2(session.kinematics.peakVgrfBw) : null,
    qualityMetricText: `${session.triangulation.meanReprojErrorPx.toFixed(1)}px reproj · ${session.rig.convergenceAngleDeg.toFixed(0)} deg rig`,
    payloadJson: JSON.stringify(compactPayload),
  }
}

export async function saveVaultEntry(entry: VaultEntry): Promise<VaultEntry> {
  if (!hasIndexedDb()) {
    memoryFallbackStore.set(entry.id, { ...entry })
    return entry
  }

  const db = await openVaultDb()
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      tx.objectStore(STORE_NAME).put(entry)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error ?? new Error('Failed to save session to vault.'))
    })
    return entry
  } finally {
    db.close()
  }
}

export async function listVaultEntries(): Promise<VaultEntry[]> {
  if (!hasIndexedDb()) {
    return Array.from(memoryFallbackStore.values()).sort((a, b) =>
      b.createdAtIso.localeCompare(a.createdAtIso),
    )
  }

  const db = await openVaultDb()
  try {
    const rows = await new Promise<VaultEntry[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly')
      const req = tx.objectStore(STORE_NAME).getAll()
      req.onsuccess = () => resolve((req.result as VaultEntry[]) ?? [])
      req.onerror = () => reject(req.error ?? new Error('Failed to read vault entries.'))
    })
    return rows.sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso))
  } finally {
    db.close()
  }
}

export async function deleteVaultEntry(id: string): Promise<void> {
  if (!hasIndexedDb()) {
    memoryFallbackStore.delete(id)
    return
  }

  const db = await openVaultDb()
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      tx.objectStore(STORE_NAME).delete(id)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error ?? new Error('Failed to delete vault entry.'))
    })
  } finally {
    db.close()
  }
}

export async function clearVault(): Promise<void> {
  if (!hasIndexedDb()) {
    memoryFallbackStore.clear()
    return
  }

  const db = await openVaultDb()
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      tx.objectStore(STORE_NAME).clear()
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error ?? new Error('Failed to clear vault.'))
    })
  } finally {
    db.close()
  }
}

export function buildVaultTrendSeries(
  entries: readonly VaultEntry[],
  drillFilter: DrillId | 'all' = 'all',
  kindFilter: VaultSessionKind | 'all' = 'all',
): VaultTrendPoint[] {
  const filtered = entries
    .filter((e) => (drillFilter === 'all' ? true : e.drill === drillFilter))
    .filter((e) => (kindFilter === 'all' ? true : e.kind === kindFilter))
    .sort((a, b) => a.createdAtIso.localeCompare(b.createdAtIso))

  return filtered.map((e, idx) => ({
    id: e.id,
    indexLabel: `S${idx + 1}`,
    dateLabel: e.createdAtIso.slice(5, 16).replace('T', ' '),
    label: e.label,
    kind: e.kind,
    valgusDeg: e.peakValgusDeg,
    flexionDeg: e.peakFlexionDeg,
    trunkLeanDeg: e.lateralTrunkLeanDeg,
    vgrfBw: e.peakVgrfBw,
    lsiPct: e.lsiPct,
  }))
}

function deltaOrNull(a: number | null, b: number | null, decimals: 1 | 2 = 1): number | null {
  if (a === null || b === null || !Number.isFinite(a) || !Number.isFinite(b)) return null
  const diff = b - a
  return decimals === 2 ? round2(diff) : round1(diff)
}

export function compareVaultEntries(
  baseline: VaultEntry,
  followup: VaultEntry,
): VaultComparisonDelta {
  return {
    baseline,
    followup,
    valgusDeltaDeg: deltaOrNull(baseline.peakValgusDeg, followup.peakValgusDeg, 1),
    flexionDeltaDeg: deltaOrNull(baseline.peakFlexionDeg, followup.peakFlexionDeg, 1),
    trunkDeltaDeg: deltaOrNull(baseline.lateralTrunkLeanDeg, followup.lateralTrunkLeanDeg, 1),
    lsiDeltaPct: deltaOrNull(baseline.lsiPct, followup.lsiPct, 1),
    vgrfDeltaBw: deltaOrNull(baseline.peakVgrfBw, followup.peakVgrfBw, 2),
  }
}

export function exportVaultJson(entries: readonly VaultEntry[]): void {
  const payload = {
    schemaVersion: '1.0-vault',
    exportedAtIso: new Date().toISOString(),
    count: entries.length,
    sessions: entries,
  }
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `pitchform_vault_${new Date().toISOString().slice(0, 10)}.json`
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}