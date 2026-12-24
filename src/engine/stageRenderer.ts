import { computeProtractorAngleDeg, getPrivacyMaskGeometry } from './captureUtils'
import type { ProtractorPoint } from './captureUtils'
import {
  LEFT_LEG_CONNECTIONS,
  POSE_LANDMARK,
  RIGHT_LEG_CONNECTIONS,
  SKELETON_JOINT_INDICES,
  TORSO_BRIDGE_CONNECTIONS,
} from './landmarks'
import {
  computeKneeFlexionDeg,
  computeLateralTrunkLeanDeg,
  computeSignedFppaDeg,
} from './metrics'
import type { CameraPlane, LandmarkSample } from '../types/report'

export interface StageOverlayOptions {
  faceMask: boolean
  showGuide: boolean
  showPlumbLine: boolean
  showAngleArcs: boolean
  showReplayBackdrop: boolean
  cameraPlane: CameraPlane
  mirrored?: boolean
  protractorPoints?: readonly ProtractorPoint[]
  aspectRatio?: number
}

const COLOR_RIGHT = '#FF5A1F'
const COLOR_LEFT = '#7C6BF0'
const COLOR_SOLID = '#10B981'
const COLOR_WATCH = '#F59E0B'
const COLOR_FLAG = '#F43F5E'

function riskColorForValgus(fppaDeg: number | null): string {
  if (fppaDeg === null) return '#94A3B8'
  if (fppaDeg <= 6) return COLOR_SOLID
  if (fppaDeg <= 10) return COLOR_WATCH
  return COLOR_FLAG
}

function drawCalloutLabel(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  color: string,
  mirrored: boolean,
  scale: number,
): void {
  const fontSize = Math.max(11, Math.round(12 * scale))
  ctx.save()
  ctx.translate(x, y)
  if (mirrored) ctx.scale(-1, 1)
  ctx.font = `600 ${fontSize}px ui-monospace, SFMono-Regular, Menlo, monospace`
  const metrics = ctx.measureText(text)
  const padX = 5 * scale
  const boxW = metrics.width + padX * 2
  const boxH = fontSize + 6 * scale

  ctx.fillStyle = 'rgba(7, 8, 11, 0.88)'
  ctx.strokeStyle = color
  ctx.lineWidth = Math.max(1, scale)
  ctx.beginPath()
  ctx.roundRect(-boxW / 2, -boxH / 2, boxW, boxH, 3 * scale)
  ctx.fill()
  ctx.stroke()

  ctx.fillStyle = '#F4F4F5'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(text, 0, 0.5)
  ctx.restore()
}

function drawInteriorArc(
  ctx: CanvasRenderingContext2D,
  vx: number,
  vy: number,
  ax: number,
  ay: number,
  cx: number,
  cy: number,
  radius: number,
  color: string,
): void {
  const a1 = Math.atan2(ay - vy, ax - vx)
  const a2 = Math.atan2(cy - vy, cx - vx)
  let delta = a2 - a1
  while (delta > Math.PI) delta -= Math.PI * 2
  while (delta < -Math.PI) delta += Math.PI * 2

  ctx.save()
  ctx.beginPath()
  ctx.moveTo(vx, vy)
  ctx.arc(vx, vy, radius, a1, a1 + delta, delta < 0)
  ctx.closePath()
  ctx.fillStyle = `${color}28`
  ctx.fill()

  ctx.beginPath()
  ctx.arc(vx, vy, radius, a1, a1 + delta, delta < 0)
  ctx.strokeStyle = color
  ctx.lineWidth = Math.max(2, radius * 0.08)
  ctx.stroke()
  ctx.restore()
}

function drawReplayStudioBackdrop(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  ctx.fillStyle = '#07080B'
  ctx.fillRect(0, 0, w, h)

  // Subtle calibration grid
  const step = Math.max(36, Math.round(Math.min(w, h) / 14))
  ctx.strokeStyle = '#131722'
  ctx.lineWidth = 1
  ctx.beginPath()
  for (let x = step; x < w; x += step) {
    ctx.moveTo(x, 0)
    ctx.lineTo(x, h)
  }
  for (let y = step; y < h; y += step) {
    ctx.moveTo(0, y)
    ctx.lineTo(w, y)
  }
  ctx.stroke()

  // Calibrated ground plane line
  const groundY = h * 0.905
  ctx.strokeStyle = '#2B3344'
  ctx.lineWidth = 1.5
  ctx.beginPath()
  ctx.moveTo(w * 0.08, groundY)
  ctx.lineTo(w * 0.92, groundY)
  ctx.stroke()
}

function drawFramingReticle(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const stroke = Math.max(1.25, Math.round(Math.min(w, h) * 0.0022))
  const padX = w * 0.09
  const padTop = h * 0.06
  const padBottom = h * 0.06
  const corner = Math.min(w, h) * 0.055

  ctx.save()
  ctx.strokeStyle = 'rgba(228, 231, 236, 0.24)'
  ctx.lineWidth = stroke

  const corners: ReadonlyArray<readonly [number, number, number, number]> = [
    [padX, padTop, 1, 1],
    [w - padX, padTop, -1, 1],
    [padX, h - padBottom, 1, -1],
    [w - padX, h - padBottom, -1, -1],
  ]
  ctx.beginPath()
  for (const [cx, cy, dx, dy] of corners) {
    ctx.moveTo(cx + dx * corner, cy)
    ctx.lineTo(cx, cy)
    ctx.lineTo(cx, cy + dy * corner)
  }
  ctx.stroke()

  // Subtle center vertical plumb reference
  ctx.setLineDash([Math.max(4, h * 0.01), Math.max(5, h * 0.012)])
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.2)'
  ctx.beginPath()
  ctx.moveTo(w / 2, padTop)
  ctx.lineTo(w / 2, h - padBottom)
  ctx.stroke()

  // Ground contact line
  ctx.strokeStyle = 'rgba(255, 90, 31, 0.25)'
  ctx.beginPath()
  ctx.moveTo(padX, h * 0.905)
  ctx.lineTo(w - padX, h * 0.905)
  ctx.stroke()
  ctx.restore()
}

function drawValgusPlumbOverlay(
  ctx: CanvasRenderingContext2D,
  landmarks: readonly LandmarkSample[],
  w: number,
  h: number,
  aspectRatio: number,
  mirrored: boolean,
  scale: number,
): void {
  const legs: ReadonlyArray<{ side: 'left' | 'right'; hip: number; knee: number; ankle: number }> = [
    {
      side: 'right',
      hip: POSE_LANDMARK.RIGHT_HIP,
      knee: POSE_LANDMARK.RIGHT_KNEE,
      ankle: POSE_LANDMARK.RIGHT_ANKLE,
    },
    {
      side: 'left',
      hip: POSE_LANDMARK.LEFT_HIP,
      knee: POSE_LANDMARK.LEFT_KNEE,
      ankle: POSE_LANDMARK.LEFT_ANKLE,
    },
  ]

  for (const leg of legs) {
    const hip = landmarks[leg.hip]
    const knee = landmarks[leg.knee]
    const ankle = landmarks[leg.ankle]
    if (!hip || !knee || !ankle || hip.visibility < 0.35 || knee.visibility < 0.35 || ankle.visibility < 0.35) {
      continue
    }

    const hx = hip.x * w
    const hy = hip.y * h
    const kx = knee.x * w
    const ky = knee.y * h
    const ax = ankle.x * w
    const ay = ankle.y * h

    const fppa = computeSignedFppaDeg(landmarks, leg.side, aspectRatio, 0.35)
    const color = riskColorForValgus(fppa)

    // Hip-to-ankle reference line
    ctx.save()
    ctx.setLineDash([4 * scale, 4 * scale])
    ctx.strokeStyle = 'rgba(228, 231, 236, 0.42)'
    ctx.lineWidth = Math.max(1.5, 1.5 * scale)
    ctx.beginPath()
    ctx.moveTo(hx, hy)
    ctx.lineTo(ax, ay)
    ctx.stroke()

    // Horizontal medial displacement vector from hip-ankle chord at knee Y
    const dy = ay - hy
    if (Math.abs(dy) > 10) {
      const t = Math.max(0, Math.min(1, (ky - hy) / dy))
      const refX = hx + (ax - hx) * t
      if (Math.abs(kx - refX) > 3 * scale) {
        ctx.setLineDash([])
        ctx.strokeStyle = color
        ctx.lineWidth = Math.max(2, 2.2 * scale)
        ctx.beginPath()
        ctx.moveTo(refX, ky)
        ctx.lineTo(kx, ky)
        ctx.stroke()
      }
    }
    ctx.restore()

    if (fppa !== null) {
      const sideOffset = (leg.side === 'right' ? -46 : 46) * scale
      const sign = fppa >= 0 ? '+' : ''
      drawCalloutLabel(
        ctx,
        `${sign}${fppa.toFixed(1)}\u00b0`,
        kx + sideOffset,
        ky,
        color,
        mirrored,
        scale,
      )
    }
  }
}

function drawJointAngleArcsOverlay(
  ctx: CanvasRenderingContext2D,
  landmarks: readonly LandmarkSample[],
  w: number,
  h: number,
  cameraPlane: CameraPlane,
  aspectRatio: number,
  mirrored: boolean,
  scale: number,
): void {
  const radius = Math.max(18, Math.round(Math.min(w, h) * 0.042))

  if (cameraPlane === 'sagittal') {
    const sides: ReadonlyArray<{ side: 'left' | 'right'; hip: number; knee: number; ankle: number }> = [
      {
        side: 'right',
        hip: POSE_LANDMARK.RIGHT_HIP,
        knee: POSE_LANDMARK.RIGHT_KNEE,
        ankle: POSE_LANDMARK.RIGHT_ANKLE,
      },
      {
        side: 'left',
        hip: POSE_LANDMARK.LEFT_HIP,
        knee: POSE_LANDMARK.LEFT_KNEE,
        ankle: POSE_LANDMARK.LEFT_ANKLE,
      },
    ]

    for (const item of sides) {
      const hip = landmarks[item.hip]
      const knee = landmarks[item.knee]
      const ankle = landmarks[item.ankle]
      if (!hip || !knee || !ankle || hip.visibility < 0.35 || knee.visibility < 0.35 || ankle.visibility < 0.35) {
        continue
      }
      const flex = computeKneeFlexionDeg(landmarks, item.side, aspectRatio, 0.35)
      if (flex === null) continue
      const color = flex >= 60 ? COLOR_SOLID : flex >= 45 ? COLOR_WATCH : item.side === 'right' ? COLOR_RIGHT : COLOR_LEFT
      drawInteriorArc(ctx, knee.x * w, knee.y * h, hip.x * w, hip.y * h, ankle.x * w, ankle.y * h, radius, color)
      drawCalloutLabel(
        ctx,
        `${flex.toFixed(0)}\u00b0`,
        knee.x * w + (item.side === 'right' ? 38 : -38) * scale,
        knee.y * h - 10 * scale,
        color,
        mirrored,
        scale,
      )
    }
    return
  }

  // Frontal plane: draw torso vertical lean arc at mid-hip
  const lHip = landmarks[POSE_LANDMARK.LEFT_HIP]
  const rHip = landmarks[POSE_LANDMARK.RIGHT_HIP]
  const lSh = landmarks[POSE_LANDMARK.LEFT_SHOULDER]
  const rSh = landmarks[POSE_LANDMARK.RIGHT_SHOULDER]
  if (
    lHip &&
    rHip &&
    lSh &&
    rSh &&
    lHip.visibility >= 0.35 &&
    rHip.visibility >= 0.35 &&
    lSh.visibility >= 0.35 &&
    rSh.visibility >= 0.35
  ) {
    const midHipX = ((lHip.x + rHip.x) / 2) * w
    const midHipY = ((lHip.y + rHip.y) / 2) * h
    const midShX = ((lSh.x + rSh.x) / 2) * w
    const midShY = ((lSh.y + rSh.y) / 2) * h
    const lean = computeLateralTrunkLeanDeg(landmarks, aspectRatio, 0.35)
    if (lean !== null && lean >= 2) {
      const color = lean <= 8 ? COLOR_SOLID : lean <= 13 ? COLOR_WATCH : COLOR_FLAG
      drawInteriorArc(ctx, midHipX, midHipY, midHipX, midHipY - 120, midShX, midShY, radius * 1.1, color)
      drawCalloutLabel(
        ctx,
        `T ${lean.toFixed(1)}\u00b0`,
        (midHipX + midShX) / 2,
        (midHipY + midShY) / 2 - 14 * scale,
        color,
        mirrored,
        scale,
      )
    }
  }
}

function drawProtractorOverlay(
  ctx: CanvasRenderingContext2D,
  points: readonly ProtractorPoint[],
  w: number,
  h: number,
  aspectRatio: number,
  mirrored: boolean,
  scale: number,
): void {
  if (points.length === 0) return

  const pxPoints = points.map((p) => ({ x: p.x * w, y: p.y * h }))
  ctx.save()
  ctx.strokeStyle = '#38BDF8'
  ctx.lineWidth = Math.max(2, 2.2 * scale)

  if (pxPoints.length >= 2) {
    ctx.beginPath()
    ctx.moveTo(pxPoints[0].x, pxPoints[0].y)
    ctx.lineTo(pxPoints[1].x, pxPoints[1].y)
    if (pxPoints.length === 3) {
      ctx.lineTo(pxPoints[2].x, pxPoints[2].y)
    }
    ctx.stroke()
  }

  for (let i = 0; i < pxPoints.length; i += 1) {
    const pt = pxPoints[i]
    ctx.fillStyle = '#07080B'
    ctx.beginPath()
    ctx.arc(pt.x, pt.y, 6 * scale, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = i === 1 ? '#FF5A1F' : '#38BDF8'
    ctx.beginPath()
    ctx.arc(pt.x, pt.y, 4 * scale, 0, Math.PI * 2)
    ctx.fill()
  }

  if (points.length === 3) {
    const angle = computeProtractorAngleDeg(points[0], points[1], points[2], aspectRatio)
    if (angle !== null) {
      drawInteriorArc(
        ctx,
        pxPoints[1].x,
        pxPoints[1].y,
        pxPoints[0].x,
        pxPoints[0].y,
        pxPoints[2].x,
        pxPoints[2].y,
        28 * scale,
        '#38BDF8',
      )
      drawCalloutLabel(
        ctx,
        `${angle.toFixed(1)}\u00b0`,
        pxPoints[1].x,
        pxPoints[1].y - 26 * scale,
        '#38BDF8',
        mirrored,
        scale,
      )
    }
  }
  ctx.restore()
}

export function drawStageOverlay(
  canvas: HTMLCanvasElement,
  landmarks: readonly LandmarkSample[] | null,
  options: StageOverlayOptions,
): void {
  const ctx = canvas.getContext('2d')
  if (!ctx) return

  const w = canvas.width
  const h = canvas.height
  if (w <= 0 || h <= 0) return

  const aspectRatio = options.aspectRatio && options.aspectRatio > 0 ? options.aspectRatio : w / h
  const scale = Math.max(0.75, Math.min(1.6, Math.min(w, h) / 640))
  const mirrored = options.mirrored === true

  ctx.clearRect(0, 0, w, h)

  if (options.showReplayBackdrop) {
    drawReplayStudioBackdrop(ctx, w, h)
  }

  if (options.showGuide) {
    drawFramingReticle(ctx, w, h)
  }

  if (landmarks && landmarks.length > 0) {
    const drawSegments = (segments: ReadonlyArray<readonly [number, number]>, color: string) => {
      ctx.strokeStyle = color
      ctx.lineWidth = Math.max(2.5, Math.round(Math.min(w, h) * 0.0052))
      ctx.lineCap = 'round'
      ctx.beginPath()
      for (const [a, b] of segments) {
        const p1 = landmarks[a]
        const p2 = landmarks[b]
        if (!p1 || !p2 || p1.visibility < 0.25 || p2.visibility < 0.25) continue
        ctx.moveTo(p1.x * w, p1.y * h)
        ctx.lineTo(p2.x * w, p2.y * h)
      }
      ctx.stroke()
    }

    drawSegments(TORSO_BRIDGE_CONNECTIONS, 'rgba(228, 231, 236, 0.72)')
    drawSegments(LEFT_LEG_CONNECTIONS, COLOR_LEFT)
    drawSegments(RIGHT_LEG_CONNECTIONS, COLOR_RIGHT)

    if (options.showPlumbLine && options.cameraPlane === 'frontal') {
      drawValgusPlumbOverlay(ctx, landmarks, w, h, aspectRatio, mirrored, scale)
    }

    if (options.showAngleArcs) {
      drawJointAngleArcsOverlay(
        ctx,
        landmarks,
        w,
        h,
        options.cameraPlane,
        aspectRatio,
        mirrored,
        scale,
      )
    }

    const jointRadius = Math.max(3.5, Math.round(Math.min(w, h) * 0.0072))
    for (const idx of SKELETON_JOINT_INDICES) {
      const pt = landmarks[idx]
      if (!pt || pt.visibility < 0.25) continue

      ctx.fillStyle = '#07080B'
      ctx.beginPath()
      ctx.arc(pt.x * w, pt.y * h, jointRadius + 1.5, 0, Math.PI * 2)
      ctx.fill()

      ctx.fillStyle = idx % 2 === 0 ? COLOR_RIGHT : COLOR_LEFT
      ctx.beginPath()
      ctx.arc(pt.x * w, pt.y * h, jointRadius - 0.5, 0, Math.PI * 2)
      ctx.fill()
    }

    if (options.faceMask) {
      const mask = getPrivacyMaskGeometry(landmarks, w, h)
      if (mask) {
        ctx.fillStyle = 'rgba(7, 8, 11, 0.94)'
        ctx.beginPath()
        ctx.arc(mask.cx, mask.cy, mask.radius, 0, Math.PI * 2)
        ctx.fill()
        ctx.strokeStyle = 'rgba(255, 90, 31, 0.45)'
        ctx.lineWidth = Math.max(1.5, 1.8 * scale)
        ctx.stroke()
      }
    }
  }

  if (options.protractorPoints && options.protractorPoints.length > 0) {
    drawProtractorOverlay(ctx, options.protractorPoints, w, h, aspectRatio, mirrored, scale)
  }
}