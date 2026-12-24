import { beforeEach, describe, expect, it } from 'vitest'
import { analyzeSession } from '../src/engine/analyzeSession'
import { buildDemoCapture } from '../src/engine/demoSessions'
import { buildDual3dReferenceTrial } from '../src/engine/opensimExport'
import {
  buildVaultTrendSeries,
  clearVault,
  compareVaultEntries,
  create2dVaultEntry,
  create3dVaultEntry,
  deleteVaultEntry,
  listVaultEntries,
  saveVaultEntry,
} from '../src/engine/sessionVault'

describe('IndexedDB Session Vault (with Node in-memory fallback)', () => {
  beforeEach(async () => {
    await clearVault()
  })

  it('builds compact 2D and 3D vault entries with accurate peak metrics', () => {
    const demo2d = buildDemoCapture('demo_sl_squat')
    const analysis2d = analyzeSession({
      frames: demo2d.frames,
      drill: demo2d.drill,
      mode: 'video',
      cameraPlane: 'frontal',
      recordedFps: demo2d.recordedFps,
      modelQuality: 'heavy',
      aspectRatio: demo2d.aspectRatio,
      createdAtIso: '2026-12-20T10:00:00.000Z',
    })
    const entry2d = create2dVaultEntry(analysis2d.report, 'Week 1 SL Squat')
    expect(entry2d.kind).toBe('2d')
    expect(entry2d.repsAnalyzed).toBe(2)
    expect(entry2d.peakValgusDeg as number).toBeGreaterThan(10)
    expect(entry2d.lsiPct as number).toBeGreaterThan(60)

    const session3d = buildDual3dReferenceTrial()
    const entry3d = create3dVaultEntry(session3d)
    expect(entry3d.kind).toBe('3d')
    expect(entry3d.peakFlexionDeg as number).toBeGreaterThan(45)
    expect(entry3d.peakValgusDeg as number).toBeGreaterThan(8)
    expect(entry3d.peakVgrfBw).not.toBeNull()
    expect(entry3d.qualityMetricText).toContain('reproj')
  })

  it('persists, sorts newest-first, deletes single items, and clears cleanly', async () => {
    const demo = buildDemoCapture('demo_dvj')
    const a1 = analyzeSession({
      frames: demo.frames,
      drill: demo.drill,
      mode: 'video',
      cameraPlane: 'frontal',
      recordedFps: 120,
      modelQuality: 'heavy',
      aspectRatio: demo.aspectRatio,
      createdAtIso: '2026-12-18T09:00:00.000Z',
    })
    const a2 = analyzeSession({
      frames: demo.frames,
      drill: demo.drill,
      mode: 'video',
      cameraPlane: 'frontal',
      recordedFps: 120,
      modelQuality: 'heavy',
      aspectRatio: demo.aspectRatio,
      createdAtIso: '2026-12-24T09:00:00.000Z',
    })

    const e1 = await saveVaultEntry(create2dVaultEntry(a1.report, 'Older'))
    const e2 = await saveVaultEntry(create2dVaultEntry(a2.report, 'Newer'))

    const list = await listVaultEntries()
    expect(list).toHaveLength(2)
    expect(list[0].id).toBe(e2.id)
    expect(list[1].id).toBe(e1.id)

    await deleteVaultEntry(e1.id)
    const afterDel = await listVaultEntries()
    expect(afterDel).toHaveLength(1)
    expect(afterDel[0].id).toBe(e2.id)
  })

  it('computes chronological trends and exact Baseline vs Follow-up comparison deltas', () => {
    const base = create3dVaultEntry(buildDual3dReferenceTrial())
    base.createdAtIso = '2026-12-10T10:00:00.000Z'
    base.peakValgusDeg = 14.2
    base.peakFlexionDeg = 48.0
    base.lateralTrunkLeanDeg = 11.5
    base.peakVgrfBw = 2.65

    const follow = create3dVaultEntry(buildDual3dReferenceTrial())
    follow.createdAtIso = '2026-12-24T10:00:00.000Z'
    follow.peakValgusDeg = 8.4
    follow.peakFlexionDeg = 61.5
    follow.lateralTrunkLeanDeg = 6.2
    follow.peakVgrfBw = 2.15

    const trend = buildVaultTrendSeries([follow, base], 'sidestep_cut', '3d')
    expect(trend).toHaveLength(2)
    expect(trend[0].indexLabel).toBe('S1')
    expect(trend[0].valgusDeg).toBe(14.2)
    expect(trend[1].valgusDeg).toBe(8.4)

    const delta = compareVaultEntries(base, follow)
    expect(delta.valgusDeltaDeg).toBeCloseTo(-5.8, 1)
    expect(delta.flexionDeltaDeg).toBeCloseTo(13.5, 1)
    expect(delta.trunkDeltaDeg).toBeCloseTo(-5.3, 1)
    expect(delta.vgrfDeltaBw).toBeCloseTo(-0.5, 2)
  })
})