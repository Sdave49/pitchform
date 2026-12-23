import { getDrillConfig } from './drills'
import type { MetricFinding, MetricTier, SessionReportV1 } from '../types/report'

export function formatMetricValue(
  value: number,
  unit: MetricFinding['unit'],
  asciiOnly = false,
): string {
  if (!Number.isFinite(value)) return 'N/A'
  const deg = asciiOnly ? ' deg' : '°'
  if (unit === 'deg') return `${value.toFixed(1)}${deg}`
  if (unit === 'pct') return `${value.toFixed(1)}%`
  if (unit === 'deg_per_s') return `${value.toFixed(1)}${deg}/s`
  if (unit === 's') return `${value.toFixed(2)}s`
  return `${Math.round(value)} / 6`
}

export function formatTierLabel(tier: MetricTier): string {
  if (tier === 'solid') return 'SOLID'
  if (tier === 'watch') return 'WATCH'
  return 'NEEDS WORK'
}

export function formatReportFilename(report: SessionReportV1, ext: 'pdf' | 'json'): string {
  const datePart = report.createdAtIso.slice(0, 10) || new Date().toISOString().slice(0, 10)
  return `pitchform_report_${report.drill}_${datePart}.${ext}`
}

function toPdfAscii(text: string): string {
  return text
    .replace(/°/g, ' deg')
    .replace(/[—–]/g, '-')
    .replace(/≥/g, '>=')
    .replace(/≤/g, '<=')
    .replace(/·/g, '|')
    .replace(/×/g, 'x')
    .replace(/[^\x20-\x7E]/g, '')
}

export function downloadReportJson(report: SessionReportV1): void {
  const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = formatReportFilename(report, 'json')
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export async function downloadReportPdf(
  report: SessionReportV1,
  snapshotDataUrl?: string,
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

  // Dark obsidian studio header band
  doc.setFillColor(11, 12, 16)
  doc.rect(0, 0, pageW, 30, 'F')
  doc.setFillColor(255, 107, 44)
  doc.rect(0, 29, pageW, 1.2, 'F')

  doc.setTextColor(255, 255, 255)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(17)
  doc.text('PITCHFORM', margin, 13)

  doc.setTextColor(180, 180, 190)
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(9.5)
  doc.text('Track your form. Protect your legs. | Session Biomechanics Report', margin, 20)

  doc.setTextColor(255, 107, 44)
  doc.setFont('helvetica', 'bold')
  doc.text(`Schema v${report.schemaVersion}`, pageW - margin, 13, { align: 'right' })
  doc.setTextColor(160, 160, 175)
  doc.setFont('helvetica', 'normal')
  doc.text(report.createdAtIso.slice(0, 16).replace('T', ' ') + ' UTC', pageW - margin, 20, {
    align: 'right',
  })

  let y = 38

  // Session overview bar
  const drillLabel = toPdfAscii(getDrillConfig(report.drill).label)
  doc.setFillColor(244, 245, 248)
  doc.roundedRect(margin, y, contentW, 18, 2, 2, 'F')
  doc.setTextColor(20, 22, 28)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(11)
  doc.text(drillLabel, margin + 4, y + 7)

  doc.setFont('helvetica', 'normal')
  doc.setFontSize(8.5)
  doc.setTextColor(75, 80, 92)
  const metaLine = toPdfAscii(
    `Mode: ${report.mode.toUpperCase()}  |  Plane: ${report.cameraPlane}  |  FPS: ${report.recordedFps}  |  Model: ${report.modelQuality.toUpperCase()}  |  Reps: ${report.repsAnalyzed}  |  Confidence: ${Math.round(report.trackingConfidenceAvg * 100)}%`,
  )
  doc.text(metaLine, margin + 4, y + 13.5)
  y += 24

  // Optional privacy-masked snapshot
  if (snapshotDataUrl && snapshotDataUrl.startsWith('data:image/jpeg')) {
    y = ensureSpace(62, y)
    try {
      const props = doc.getImageProperties(snapshotDataUrl)
      const ratio = props.width > 0 && props.height > 0 ? props.width / props.height : 16 / 9
      const maxH = 54
      const drawW = Math.min(contentW, maxH * ratio)
      const drawH = drawW / ratio
      doc.setFont('helvetica', 'bold')
      doc.setFontSize(9.5)
      doc.setTextColor(20, 22, 28)
      doc.text('Captured Frame Snapshot (Privacy-Masked)', margin, y)
      y += 3
      doc.addImage(snapshotDataUrl, 'JPEG', margin, y, drawW, drawH)
      y += drawH + 7
    } catch {
      // Ignore snapshot embedding errors so PDF still exports cleanly
    }
  }

  // Metrics summary
  y = ensureSpace(24, y)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(11)
  doc.setTextColor(20, 22, 28)
  doc.text('Biomechanical Findings', margin, y)
  y += 5

  if (report.metrics.length === 0) {
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(9)
    doc.setTextColor(90, 95, 105)
    doc.text('No metrics scored (0 complete reps detected in capture).', margin, y + 3)
    y += 10
  } else {
    for (const metric of report.metrics) {
      const noteLines = doc.splitTextToSize(toPdfAscii(metric.note), contentW - 8)
      const blockH = 11 + noteLines.length * 4
      y = ensureSpace(blockH + 3, y)

      doc.setDrawColor(224, 226, 232)
      doc.roundedRect(margin, y, contentW, blockH, 1.5, 1.5, 'S')

      doc.setFont('helvetica', 'bold')
      doc.setFontSize(9.5)
      doc.setTextColor(20, 22, 28)
      doc.text(toPdfAscii(metric.label), margin + 3.5, y + 5.5)

      const valText = formatMetricValue(metric.value, metric.unit, true)
      doc.text(valText, pageW - margin - 28, y + 5.5, { align: 'right' })

      if (metric.tier === 'solid') doc.setTextColor(16, 135, 85)
      else if (metric.tier === 'watch') doc.setTextColor(185, 110, 10)
      else doc.setTextColor(205, 45, 70)
      doc.setFontSize(8.5)
      doc.text(formatTierLabel(metric.tier), pageW - margin - 3.5, y + 5.5, { align: 'right' })

      doc.setFont('helvetica', 'normal')
      doc.setFontSize(8.5)
      doc.setTextColor(80, 85, 96)
      doc.text(noteLines, margin + 3.5, y + 10.5)
      y += blockH + 3
    }
  }

  // Actionable cue & drills
  y = ensureSpace(28, y + 2)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(11)
  doc.setTextColor(20, 22, 28)
  doc.text('Immediate Cue & Improvement Plan', margin, y)
  y += 5

  const cueLines = doc.splitTextToSize(`Cue: ${toPdfAscii(report.prescription.immediateCue)}`, contentW - 8)
  const drillLinesList = report.prescription.drills.map((d, idx) =>
    doc.splitTextToSize(`${idx + 1}. ${toPdfAscii(d)}`, contentW - 8),
  )
  const totalLines =
    cueLines.length + drillLinesList.reduce((acc, lines) => acc + lines.length, 0)
  const rxH = 10 + totalLines * 4.2
  y = ensureSpace(rxH + 4, y)

  doc.setFillColor(250, 246, 255)
  doc.setDrawColor(180, 155, 240)
  doc.roundedRect(margin, y, contentW, rxH, 2, 2, 'FD')

  doc.setFont('helvetica', 'bold')
  doc.setFontSize(9.5)
  doc.setTextColor(65, 35, 130)
  doc.text(cueLines, margin + 4, y + 6)

  let innerY = y + 6 + cueLines.length * 4.5 + 1.5
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(8.8)
  doc.setTextColor(35, 38, 46)
  for (const lines of drillLinesList) {
    doc.text(lines, margin + 4, innerY)
    innerY += lines.length * 4.2
  }
  y += rxH + 6

  // Rep-by-rep table
  if (report.reps.length > 0) {
    y = ensureSpace(20, y)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(11)
    doc.setTextColor(20, 22, 28)
    doc.text('Rep-by-Rep Breakdown', margin, y)
    y += 5

    doc.setFillColor(235, 237, 242)
    doc.rect(margin, y, contentW, 6.5, 'F')
    doc.setFontSize(8)
    doc.setTextColor(40, 44, 52)
    doc.text('Rep', margin + 2, y + 4.5)
    doc.text('Side', margin + 15, y + 4.5)
    doc.text('Window (ms)', margin + 35, y + 4.5)
    doc.text('Valgus Shift', margin + 74, y + 4.5)
    doc.text('Knee Flex', margin + 105, y + 4.5)
    doc.text('Trunk Lean', margin + 132, y + 4.5)
    doc.text('Tempo', margin + 160, y + 4.5)
    y += 8

    doc.setFont('helvetica', 'normal')
    for (const rep of report.reps) {
      y = ensureSpace(7, y)
      doc.setTextColor(30, 32, 38)
      doc.text(`#${rep.repIndex}`, margin + 2, y + 3)
      doc.text(rep.side, margin + 15, y + 3)
      doc.text(`${Math.round(rep.startMs)}-${Math.round(rep.endMs)}`, margin + 35, y + 3)
      doc.text(
        rep.fppaExcursionDeg !== null ? `${rep.fppaExcursionDeg.toFixed(1)} deg` : '-',
        margin + 74,
        y + 3,
      )
      doc.text(
        rep.peakKneeFlexionDeg !== null ? `${rep.peakKneeFlexionDeg.toFixed(1)} deg` : '-',
        margin + 105,
        y + 3,
      )
      doc.text(
        rep.lateralTrunkLeanDeg !== null ? `${rep.lateralTrunkLeanDeg.toFixed(1)} deg` : '-',
        margin + 132,
        y + 3,
      )
      doc.text(
        rep.tempoDegPerSec !== null ? `${rep.tempoDegPerSec.toFixed(1)} deg/s` : '-',
        margin + 160,
        y + 3,
      )
      y += 6
    }
  }

  doc.setFont('helvetica', 'italic')
  doc.setFontSize(7.5)
  doc.setTextColor(120, 124, 134)
  doc.text(
    'PitchForm is a movement-quality coaching tool, not a medical diagnostic or ACL tear predictor. Processed on-device.',
    margin,
    288,
  )

  doc.save(formatReportFilename(report, 'pdf'))
}