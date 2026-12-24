import type { SessionAnalysisResult } from './analyzeSession'
import { getDrillConfig } from './drills'
import type { MetricFinding, MetricTier, SessionReportV1 } from '../types/report'

export interface PdfExportOptions {
  chartDataUrl?: string
  repSnapshots?: ReadonlyArray<{
    repIndex: number
    label: string
    dataUrl: string
  }>
}

export interface ReproducibilityManifest {
  schemaVersion: '1.0-manifest'
  engineVersion: '2.0.0'
  generatedAtIso: string
  reportChecksumFnv1a: string
  frameCount: number
  protocol: {
    drill: SessionReportV1['drill']
    cameraPlane: SessionReportV1['cameraPlane']
    mode: SessionReportV1['mode']
    recordedFps: number
    modelQuality: SessionReportV1['modelQuality']
    filterMethod: string
  }
  trackingConfidenceAvg: number
  cameraCalibration: SessionReportV1['cameraCalibration'] | null
  filterAblation: SessionReportV1['filterAblation']
  lessChecklist: SessionReportV1['lessChecklist'] | null
  repsAnalyzed: number
  metrics: MetricFinding[]
}

export function formatMetricValue(
  value: number,
  unit: MetricFinding['unit'],
  asciiOnly = false,
): string {
  if (!Number.isFinite(value)) return 'N/A'
  const deg = asciiOnly ? ' deg' : '\u00b0'
  if (unit === 'deg') return `${value.toFixed(1)}${deg}`
  if (unit === 'pct') return `${value.toFixed(1)}%`
  if (unit === 'deg_per_s') return `${value.toFixed(1)}${deg}/s`
  if (unit === 's') return `${value.toFixed(2)}s`
  if (unit === 'ms') return `${Math.round(value)} ms`
  return `${Math.round(value)} / 6`
}

export function formatTierLabel(tier: MetricTier): string {
  if (tier === 'solid') return 'SOLID'
  if (tier === 'watch') return 'WATCH'
  return 'NEEDS WORK'
}

export function formatReportFilename(
  report: SessionReportV1,
  ext: 'pdf' | 'json' | 'csv',
  suffix = '',
): string {
  const datePart = report.createdAtIso.slice(0, 10) || new Date().toISOString().slice(0, 10)
  const tag = suffix ? `_${suffix}` : ''
  return `pitchform_report_${report.drill}${tag}_${datePart}.${ext}`
}

function toPdfAscii(text: string): string {
  return text
    .replace(/\u00b0/g, ' deg')
    .replace(/[\u2014\u2013]/g, '-')
    .replace(/\u2265/g, '>=')
    .replace(/\u2264/g, '<=')
    .replace(/\u00b7/g, '|')
    .replace(/\u00d7/g, 'x')
    .replace(/[^\x20-\x7E]/g, '')
}

function csvCell(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return ''
  return String(value)
}

/**
 * Generates an 11-column per-frame kinematics CSV ready for Python, Excel, or Kinovea cross-checks.
 */
export function buildPerFrameCsv(analysis: SessionAnalysisResult): string {
  const header = [
    'time_sec',
    'left_fppa_deg',
    'right_fppa_deg',
    'raw_right_fppa_deg',
    'one_euro_right_fppa_deg',
    'left_knee_flexion_deg',
    'right_knee_flexion_deg',
    'lateral_trunk_lean_deg',
    'pelvic_drop_deg',
    'nordic_forward_lean_deg',
    'camera_yaw_deg',
  ].join(',')

  const rows = analysis.series.map((pt) =>
    [
      csvCell(pt.timeSec),
      csvCell(pt.leftFppaDeg),
      csvCell(pt.rightFppaDeg),
      csvCell(pt.rawRightFppaDeg),
      csvCell(pt.oneEuroRightFppaDeg),
      csvCell(pt.leftKneeFlexionDeg),
      csvCell(pt.rightKneeFlexionDeg),
      csvCell(pt.lateralTrunkLeanDeg),
      csvCell(pt.pelvicDropDeg),
      csvCell(pt.nordicForwardLeanDeg),
      csvCell(pt.cameraYawDeg),
    ].join(','),
  )

  return `${header}\n${rows.join('\n')}\n`
}

/**
 * Deterministic 32-bit FNV-1a checksum in lowercase hex for reproducibility verification.
 */
export function computeFnv1aHex(payload: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < payload.length; i += 1) {
    hash ^= payload.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

export function buildReproducibilityManifest(
  analysis: SessionAnalysisResult,
): ReproducibilityManifest {
  const { report, series } = analysis
  const canonicalPayload = JSON.stringify({
    drill: report.drill,
    cameraPlane: report.cameraPlane,
    recordedFps: report.recordedFps,
    filterMethod: report.filterMethod ?? 'butterworth_zero_phase',
    repsAnalyzed: report.repsAnalyzed,
    metrics: report.metrics,
    reps: report.reps,
  })

  return {
    schemaVersion: '1.0-manifest',
    engineVersion: '2.0.0',
    generatedAtIso: report.createdAtIso,
    reportChecksumFnv1a: computeFnv1aHex(canonicalPayload),
    frameCount: series.length,
    protocol: {
      drill: report.drill,
      cameraPlane: report.cameraPlane,
      mode: report.mode,
      recordedFps: report.recordedFps,
      modelQuality: report.modelQuality,
      filterMethod: report.filterMethod ?? 'butterworth_zero_phase',
    },
    trackingConfidenceAvg: report.trackingConfidenceAvg,
    cameraCalibration: report.cameraCalibration ?? null,
    filterAblation: report.filterAblation ?? [],
    lessChecklist: report.lessChecklist ?? null,
    repsAnalyzed: report.repsAnalyzed,
    metrics: report.metrics,
  }
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function downloadReportJson(report: SessionReportV1): void {
  const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' })
  triggerBlobDownload(blob, formatReportFilename(report, 'json'))
}

export function downloadPerFrameCsv(analysis: SessionAnalysisResult): void {
  const csv = buildPerFrameCsv(analysis)
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
  triggerBlobDownload(blob, formatReportFilename(analysis.report, 'csv', 'kinematics'))
}

export function downloadReproducibilityManifest(analysis: SessionAnalysisResult): void {
  const manifest = buildReproducibilityManifest(analysis)
  const blob = new Blob([JSON.stringify(manifest, null, 2)], { type: 'application/json' })
  triggerBlobDownload(blob, formatReportFilename(analysis.report, 'json', 'manifest'))
}

export async function downloadReportPdf(
  report: SessionReportV1,
  snapshotDataUrl?: string,
  options: PdfExportOptions = {},
): Promise<void> {
  const { jsPDF } = await import('jspdf')
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' })
  const pageW = doc.internal.pageSize.getWidth()
  const margin = 14
  const contentW = pageW - margin * 2

  const ensureSpace = (neededMm: number, currentY: number): number => {
    if (currentY + neededMm > 276) {
      doc.addPage()
      return 18
    }
    return currentY
  }

  // Obsidian clinical header band
  doc.setFillColor(7, 8, 11)
  doc.rect(0, 0, pageW, 30, 'F')
  doc.setFillColor(255, 90, 31)
  doc.rect(0, 29, pageW, 1.2, 'F')

  doc.setTextColor(255, 255, 255)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(17)
  doc.text('PITCHFORM', margin, 13)

  doc.setTextColor(180, 184, 194)
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(9)
  doc.text('BIOMECHANICS ENGINE v2.0 | CLINICAL SESSION REPORT', margin, 20)

  doc.setTextColor(255, 90, 31)
  doc.setFont('helvetica', 'bold')
  doc.text(`Schema v${report.schemaVersion}`, pageW - margin, 13, { align: 'right' })
  doc.setTextColor(160, 165, 178)
  doc.setFont('helvetica', 'normal')
  doc.text(report.createdAtIso.slice(0, 16).replace('T', ' ') + ' UTC', pageW - margin, 20, {
    align: 'right',
  })

  let y = 37

  // Session Overview Bar
  const drillLabel = toPdfAscii(getDrillConfig(report.drill).label)
  doc.setFillColor(244, 245, 248)
  doc.roundedRect(margin, y, contentW, 20, 1.5, 1.5, 'F')
  doc.setTextColor(18, 20, 26)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(11)
  doc.text(drillLabel, margin + 4, y + 6.5)

  doc.setFont('helvetica', 'normal')
  doc.setFontSize(8.2)
  doc.setTextColor(72, 78, 90)
  const filterName = report.filterMethod ?? 'butterworth_zero_phase'
  const metaLine = toPdfAscii(
    `Mode: ${report.mode.toUpperCase()} | Plane: ${report.cameraPlane} | FPS: ${report.recordedFps} | Model: ${report.modelQuality.toUpperCase()} | Filter: ${filterName}`,
  )
  const metaLine2 = toPdfAscii(
    `Reps Analyzed: ${report.repsAnalyzed} | Mean Confidence: ${Math.round(report.trackingConfidenceAvg * 100)}%${
      report.cameraCalibration?.medianYawDeg !== null && report.cameraCalibration?.medianYawDeg !== undefined
        ? ` | 3D Plane Offset: ${report.cameraCalibration.medianYawDeg.toFixed(1)} deg (${report.cameraCalibration.perspectiveReliable ? 'ALIGNED' : 'OFF-AXIS'})`
        : ''
    }`,
  )
  doc.text(metaLine, margin + 4, y + 12)
  doc.text(metaLine2, margin + 4, y + 16.8)
  y += 25

  // Optional embedded waveform chart image
  if (options.chartDataUrl && options.chartDataUrl.startsWith('data:image/')) {
    y = ensureSpace(56, y)
    try {
      const fmt = options.chartDataUrl.startsWith('data:image/png') ? 'PNG' : 'JPEG'
      const props = doc.getImageProperties(options.chartDataUrl)
      const ratio = props.width > 0 && props.height > 0 ? props.width / props.height : 2.2
      const drawW = contentW
      const drawH = Math.min(48, drawW / ratio)
      doc.setFont('helvetica', 'bold')
      doc.setFontSize(9.5)
      doc.setTextColor(20, 22, 28)
      doc.text('Kinematics Waveform Trace', margin, y)
      y += 3
      doc.addImage(options.chartDataUrl, fmt, margin, y, drawW, drawH)
      y += drawH + 6
    } catch {
      // Skip chart image if rasterization fails
    }
  }

  // Optional per-rep peak filmstrip or single snapshot
  const snapshots = options.repSnapshots && options.repSnapshots.length > 0
    ? options.repSnapshots.slice(0, 3)
    : snapshotDataUrl && snapshotDataUrl.startsWith('data:image/jpeg')
      ? [{ repIndex: 1, label: 'Captured Key Frame (Privacy-Masked)', dataUrl: snapshotDataUrl }]
      : []

  if (snapshots.length > 0) {
    y = ensureSpace(58, y)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(9.5)
    doc.setTextColor(20, 22, 28)
    doc.text(
      snapshots.length > 1 ? 'Per-Rep Peak Load Filmstrip (Privacy-Masked)' : snapshots[0].label,
      margin,
      y,
    )
    y += 3
    const gap = 3
    const colW = (contentW - gap * (snapshots.length - 1)) / snapshots.length
    let maxRowH = 0
    for (let i = 0; i < snapshots.length; i += 1) {
      const snap = snapshots[i]
      try {
        const props = doc.getImageProperties(snap.dataUrl)
        const ratio = props.width > 0 && props.height > 0 ? props.width / props.height : 16 / 9
        const drawH = Math.min(46, colW / ratio)
        const drawW = Math.min(colW, drawH * ratio)
        const x = margin + i * (colW + gap)
        doc.addImage(snap.dataUrl, 'JPEG', x, y, drawW, drawH)
        if (snapshots.length > 1) {
          doc.setFont('helvetica', 'normal')
          doc.setFontSize(7.5)
          doc.setTextColor(80, 86, 98)
          doc.text(toPdfAscii(snap.label), x, y + drawH + 3.5)
        }
        if (drawH > maxRowH) maxRowH = drawH
      } catch {
        // Skip broken thumbnail
      }
    }
    y += maxRowH + (snapshots.length > 1 ? 8 : 6)
  }

  // Biomechanical Findings
  y = ensureSpace(22, y)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(10.5)
  doc.setTextColor(20, 22, 28)
  doc.text('Biomechanical Findings', margin, y)
  y += 4.5

  if (report.metrics.length === 0) {
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(8.8)
    doc.setTextColor(90, 95, 105)
    doc.text('No metrics scored (0 complete reps detected in capture).', margin, y + 3)
    y += 9
  } else {
    for (const metric of report.metrics) {
      const noteLines = doc.splitTextToSize(toPdfAscii(metric.note), contentW - 8)
      const blockH = 10.5 + noteLines.length * 3.8
      y = ensureSpace(blockH + 2.5, y)

      doc.setDrawColor(220, 224, 232)
      doc.roundedRect(margin, y, contentW, blockH, 1.2, 1.2, 'S')

      doc.setFont('helvetica', 'bold')
      doc.setFontSize(9)
      doc.setTextColor(20, 22, 28)
      doc.text(toPdfAscii(metric.label), margin + 3.5, y + 5)

      const valText = formatMetricValue(metric.value, metric.unit, true)
      doc.text(valText, pageW - margin - 28, y + 5, { align: 'right' })

      if (metric.tier === 'solid') doc.setTextColor(16, 135, 85)
      else if (metric.tier === 'watch') doc.setTextColor(185, 110, 10)
      else doc.setTextColor(205, 45, 70)
      doc.setFontSize(8)
      doc.text(formatTierLabel(metric.tier), pageW - margin - 3.5, y + 5, { align: 'right' })

      doc.setFont('helvetica', 'normal')
      doc.setFontSize(8.2)
      doc.setTextColor(80, 85, 96)
      doc.text(noteLines, margin + 3.5, y + 9.8)
      y += blockH + 2.5
    }
  }

  // Optional Modified LESS Checklist
  if (report.lessChecklist && report.lessChecklist.length > 0) {
    y = ensureSpace(16 + report.lessChecklist.length * 5.5, y + 2)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(10.5)
    doc.setTextColor(20, 22, 28)
    doc.text('Modified LESS Screening Checklist', margin, y)
    y += 5
    doc.setFontSize(8.3)
    for (const item of report.lessChecklist) {
      doc.setFont('helvetica', 'bold')
      doc.setTextColor(item.passed ? 16 : 205, item.passed ? 135 : 45, item.passed ? 85 : 70)
      doc.text(item.passed ? '[PASS]' : '[FLAG]', margin + 2, y)
      doc.setFont('helvetica', 'normal')
      doc.setTextColor(35, 40, 48)
      doc.text(toPdfAscii(`${item.label} (${item.valueText})`), margin + 18, y)
      y += 5
    }
    y += 2
  }

  // Actionable Cue & Drills
  y = ensureSpace(24, y + 2)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(10.5)
  doc.setTextColor(20, 22, 28)
  doc.text('Immediate Cue & Improvement Plan', margin, y)
  y += 4.5

  const cueLines = doc.splitTextToSize(`Cue: ${toPdfAscii(report.prescription.immediateCue)}`, contentW - 8)
  const drillLinesList = report.prescription.drills.map((d, idx) =>
    doc.splitTextToSize(`${idx + 1}. ${toPdfAscii(d)}`, contentW - 8),
  )
  const totalLines =
    cueLines.length + drillLinesList.reduce((acc, lines) => acc + lines.length, 0)
  const rxH = 9.5 + totalLines * 4
  y = ensureSpace(rxH + 4, y)

  doc.setFillColor(246, 247, 250)
  doc.setDrawColor(205, 210, 220)
  doc.roundedRect(margin, y, contentW, rxH, 1.5, 1.5, 'FD')

  doc.setFont('helvetica', 'bold')
  doc.setFontSize(9)
  doc.setTextColor(22, 24, 30)
  doc.text(cueLines, margin + 4, y + 5.5)

  let innerY = y + 5.5 + cueLines.length * 4.2 + 1.2
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(8.4)
  doc.setTextColor(50, 54, 64)
  for (const lines of drillLinesList) {
    doc.text(lines, margin + 4, innerY)
    innerY += lines.length * 4
  }
  y += rxH + 5

  // Rep-by-Rep Table
  if (report.reps.length > 0) {
    y = ensureSpace(20, y)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(10.5)
    doc.setTextColor(20, 22, 28)
    doc.text('Rep-by-Rep Telemetry', margin, y)
    y += 4.5

    doc.setFillColor(235, 237, 242)
    doc.rect(margin, y, contentW, 6.2, 'F')
    doc.setFontSize(7.6)
    doc.setTextColor(40, 44, 52)
    doc.text('Rep', margin + 2, y + 4.2)
    doc.text('Side', margin + 13, y + 4.2)
    doc.text('Window (ms)', margin + 30, y + 4.2)
    doc.text('Valgus', margin + 62, y + 4.2)
    doc.text('0-40ms', margin + 84, y + 4.2)
    doc.text('Flexion', margin + 106, y + 4.2)
    doc.text('Trunk', margin + 128, y + 4.2)
    doc.text('GCT/Tempo', margin + 152, y + 4.2)
    y += 7.5

    doc.setFont('helvetica', 'normal')
    for (const rep of report.reps) {
      y = ensureSpace(6.5, y)
      doc.setTextColor(30, 32, 38)
      doc.text(`#${rep.repIndex}`, margin + 2, y + 2.8)
      doc.text(rep.side, margin + 13, y + 2.8)
      doc.text(`${Math.round(rep.icMs ?? rep.startMs)}-${Math.round(rep.endMs)}`, margin + 30, y + 2.8)
      doc.text(
        rep.fppaExcursionDeg !== null ? `${rep.fppaExcursionDeg.toFixed(1)} deg` : '-',
        margin + 62,
        y + 2.8,
      )
      doc.text(
        rep.fppa40MsExcursionDeg !== null && rep.fppa40MsExcursionDeg !== undefined
          ? `${rep.fppa40MsExcursionDeg.toFixed(1)} deg`
          : '-',
        margin + 84,
        y + 2.8,
      )
      doc.text(
        rep.peakKneeFlexionDeg !== null ? `${rep.peakKneeFlexionDeg.toFixed(1)} deg` : '-',
        margin + 106,
        y + 2.8,
      )
      doc.text(
        rep.lateralTrunkLeanDeg !== null ? `${rep.lateralTrunkLeanDeg.toFixed(1)} deg` : '-',
        margin + 128,
        y + 2.8,
      )
      const gctOrTempo =
        rep.tempoDegPerSec !== null
          ? `${rep.tempoDegPerSec.toFixed(1)} deg/s`
          : rep.groundContactMs !== null && rep.groundContactMs !== undefined
            ? `${Math.round(rep.groundContactMs)} ms`
            : '-'
      doc.text(gctOrTempo, margin + 152, y + 2.8)
      y += 5.8
    }
  }

  // Signal-Processing Filter Ablation Table
  if (report.filterAblation && report.filterAblation.length > 0) {
    y = ensureSpace(28, y + 3)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(10.5)
    doc.setTextColor(20, 22, 28)
    doc.text('Signal-Processing Filter Ablation', margin, y)
    y += 4.5

    doc.setFillColor(235, 237, 242)
    doc.rect(margin, y, contentW, 6, 'F')
    doc.setFontSize(7.8)
    doc.setTextColor(40, 44, 52)
    doc.text('Filter Pipeline', margin + 2, y + 4)
    doc.text('RMS Jitter (deg)', margin + 92, y + 4)
    doc.text('Peak Value (deg)', margin + 126, y + 4)
    doc.text('Peak Lag (ms)', margin + 158, y + 4)
    y += 7.2

    doc.setFont('helvetica', 'normal')
    for (const row of report.filterAblation) {
      y = ensureSpace(6, y)
      doc.setTextColor(35, 38, 46)
      doc.text(toPdfAscii(row.label), margin + 2, y + 2.6)
      doc.text(row.rmsJitterDeg.toFixed(2), margin + 92, y + 2.6)
      doc.text(row.peakValueDeg.toFixed(2), margin + 126, y + 2.6)
      doc.text(`${row.peakLagMs >= 0 ? '+' : ''}${row.peakLagMs.toFixed(1)}`, margin + 158, y + 2.6)
      y += 5.4
    }
  }

  doc.setFont('helvetica', 'italic')
  doc.setFontSize(7.4)
  doc.setTextColor(120, 124, 134)
  doc.text(
    'PitchForm is a movement-quality coaching tool, not a medical diagnostic or ACL tear predictor. Processed locally on-device.',
    margin,
    288,
  )

  doc.save(formatReportFilename(report, 'pdf'))
}