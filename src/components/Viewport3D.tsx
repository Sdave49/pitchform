import { useEffect, useRef, useState } from 'react'
import type { PointerEvent, WheelEvent } from 'react'
import { RotateCcw } from 'lucide-react'
import { computeOrbitEyePosition } from '../engine/dual3dHelpers'
import { convertPointToYUp } from '../engine/ik3d'
import type { WorldUpAxis } from '../engine/ik3d'
import type { FrameKinematics3D } from '../engine/kinematics3d'
import {
  LEFT_LEG_CONNECTIONS,
  POSE_LANDMARK,
  RIGHT_LEG_CONNECTIONS,
  TORSO_BRIDGE_CONNECTIONS,
} from '../engine/landmarks'
import { add3, lerp3, mat3MulVec, mat3Transpose, scale3, vec3 } from '../engine/math3d'
import type { Vec3 } from '../engine/math3d'
import {
  createLookAtCamera,
  createPinholeIntrinsics,
  projectWorldPoint,
} from '../engine/stereoCalibration'
import type { CalibratedCamera } from '../engine/stereoCalibration'
import type { TriangulatedFrame3D } from '../engine/triangulation'

interface Viewport3DProps {
  frame: TriangulatedFrame3D | null
  kinematics: FrameKinematics3D | null
  camA?: CalibratedCamera | null
  camB?: CalibratedCamera | null
  upAxis?: WorldUpAxis
  showCameras?: boolean
}

const VIEW_PRESETS: ReadonlyArray<{ id: string; label: string; yaw: number; pitch: number; dist: number }> = [
  { id: 'iso', label: 'ISO', yaw: 34, pitch: 18, dist: 3.4 },
  { id: 'front', label: 'FRONT', yaw: 0, pitch: 8, dist: 3.1 },
  { id: 'side', label: 'SIDE', yaw: 90, pitch: 8, dist: 3.1 },
  { id: 'top', label: 'TOP', yaw: 0, pitch: 76, dist: 3.6 },
]

const JOINT_INDICES_3D: readonly number[] = [
  POSE_LANDMARK.NOSE,
  POSE_LANDMARK.LEFT_SHOULDER,
  POSE_LANDMARK.RIGHT_SHOULDER,
  POSE_LANDMARK.LEFT_HIP,
  POSE_LANDMARK.RIGHT_HIP,
  POSE_LANDMARK.LEFT_KNEE,
  POSE_LANDMARK.RIGHT_KNEE,
  POSE_LANDMARK.LEFT_ANKLE,
  POSE_LANDMARK.RIGHT_ANKLE,
  POSE_LANDMARK.LEFT_HEEL,
  POSE_LANDMARK.RIGHT_HEEL,
  POSE_LANDMARK.LEFT_FOOT_INDEX,
  POSE_LANDMARK.RIGHT_FOOT_INDEX,
]

function drawCameraFrustum3D(
  ctx: CanvasRenderingContext2D,
  viewCam: CalibratedCamera,
  rigCam: CalibratedCamera,
  upAxis: WorldUpAxis,
  color: string,
  label: string,
): void {
  const rt = mat3Transpose(rigCam.R)
  const localToWorld = (localPt: Vec3): Vec3 => {
    const rawW = add3(rigCam.centerWorld, mat3MulVec(rt, localPt))
    return convertPointToYUp(rawW, upAxis)
  }

  const apex = convertPointToYUp(rigCam.centerWorld, upAxis)
  const d = 0.34
  const hw = 0.19
  const hh = 0.11
  const corners = [
    localToWorld(vec3(-hw, -hh, d)),
    localToWorld(vec3(hw, -hh, d)),
    localToWorld(vec3(hw, hh, d)),
    localToWorld(vec3(-hw, hh, d)),
  ]

  const pApex = projectWorldPoint(viewCam.intrinsics, viewCam.R, viewCam.t, apex)
  const pCorners = corners.map((c) => projectWorldPoint(viewCam.intrinsics, viewCam.R, viewCam.t, c))
  if (!pApex || pCorners.some((p) => p === null)) return

  ctx.save()
  ctx.strokeStyle = color
  ctx.lineWidth = 1.4
  ctx.beginPath()
  for (const pc of pCorners) {
    if (!pc) continue
    ctx.moveTo(pApex.u, pApex.v)
    ctx.lineTo(pc.u, pc.v)
  }
  for (let i = 0; i < 4; i += 1) {
    const a = pCorners[i]!
    const b = pCorners[(i + 1) % 4]!
    ctx.moveTo(a.u, a.v)
    ctx.lineTo(b.u, b.v)
  }
  ctx.stroke()

  ctx.fillStyle = color
  ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace'
  ctx.fillText(label, pApex.u + 6, pApex.v - 6)
  ctx.restore()
}

export function Viewport3D({
  frame,
  kinematics,
  camA = null,
  camB = null,
  upAxis = 'y',
  showCameras = true,
}: Viewport3DProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const dragRef = useRef<{ active: boolean; x: number; y: number }>({ active: false, x: 0, y: 0 })

  const [yawDeg, setYawDeg] = useState<number>(34)
  const [pitchDeg, setPitchDeg] = useState<number>(18)
  const [distanceM, setDistanceM] = useState<number>(3.4)
  const [canvasSize, setCanvasSize] = useState<{ w: number; h: number }>({ w: 720, h: 420 })

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const update = () => {
      const rect = el.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) {
        setCanvasSize({ w: Math.round(rect.width), h: Math.round(rect.height) })
      }
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    const w = canvasSize.w
    const h = canvasSize.h
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr)
      canvas.height = Math.round(h * dpr)
    }

    const ctx = canvas.getContext('2d')
    if (!ctx) return

    ctx.save()
    ctx.scale(dpr, dpr)

    // Matte obsidian backdrop
    ctx.fillStyle = '#06070A'
    ctx.fillRect(0, 0, w, h)

    // Center orbit target near pelvis midpoint if available
    let target = vec3(0, 0.85, 0)
    if (frame) {
      const lHip = frame.joints[POSE_LANDMARK.LEFT_HIP]
      const rHip = frame.joints[POSE_LANDMARK.RIGHT_HIP]
      if (lHip && rHip) {
        const mid = lerp3(lHip, rHip, 0.5)
        target = vec3(mid.x, Math.max(0.55, mid.y), mid.z)
      }
    }

    const intr = createPinholeIntrinsics(w, h, 50)
    const eye = computeOrbitEyePosition(target, yawDeg, pitchDeg, distanceM)
    const viewCam = createLookAtCamera('camA', intr, eye, target, vec3(0, 1, 0))

    const proj = (pt: Vec3) => projectWorldPoint(intr, viewCam.R, viewCam.t, pt)

    // 1. Metric Floor Grid (Y = 0, 0.5 m spacing across -2.5m..+2.5m)
    const gridHalf = 2.5
    const step = 0.5
    ctx.lineWidth = 1
    for (let v = -gridHalf; v <= gridHalf + 1e-6; v += step) {
      const isAxis = Math.abs(v) < 1e-6
      ctx.strokeStyle = isAxis ? '#2B3344' : '#141821'

      const pA = proj(vec3(-gridHalf, 0, v))
      const pB = proj(vec3(gridHalf, 0, v))
      if (pA && pB) {
        ctx.beginPath()
        ctx.moveTo(pA.u, pA.v)
        ctx.lineTo(pB.u, pB.v)
        ctx.stroke()
      }

      const pC = proj(vec3(v, 0, -gridHalf))
      const pD = proj(vec3(v, 0, gridHalf))
      if (pC && pD) {
        ctx.beginPath()
        ctx.moveTo(pC.u, pC.v)
        ctx.lineTo(pD.u, pD.v)
        ctx.stroke()
      }
    }

    // World origin triad (0.45 m axes: X red, Y green, Z blue)
    const o = proj(vec3(0, 0, 0))
    const axX = proj(vec3(0.45, 0, 0))
    const axY = proj(vec3(0, 0.45, 0))
    const axZ = proj(vec3(0, 0, 0.45))
    if (o) {
      const drawAxis = (end: { u: number; v: number } | null, color: string, name: string) => {
        if (!end) return
        ctx.strokeStyle = color
        ctx.lineWidth = 1.6
        ctx.beginPath()
        ctx.moveTo(o.u, o.v)
        ctx.lineTo(end.u, end.v)
        ctx.stroke()
        ctx.fillStyle = color
        ctx.font = '600 9px ui-monospace, SFMono-Regular, Menlo, monospace'
        ctx.fillText(name, end.u + 3, end.v + 3)
      }
      drawAxis(axX, '#F43F5E', '+X')
      drawAxis(axY, '#10B981', '+Y')
      drawAxis(axZ, '#38BDF8', '+Z')
    }

    // 2. Calibrated Stereo Camera Frustums
    if (showCameras && camA && camB) {
      drawCameraFrustum3D(ctx, viewCam, camA, upAxis, '#FF5A1F', 'CAM A')
      drawCameraFrustum3D(ctx, viewCam, camB, upAxis, '#7C6BF0', 'CAM B')
      const pCa = proj(convertPointToYUp(camA.centerWorld, upAxis))
      const pCb = proj(convertPointToYUp(camB.centerWorld, upAxis))
      if (pCa && pCb) {
        ctx.save()
        ctx.setLineDash([4, 4])
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)'
        ctx.lineWidth = 1
        ctx.beginPath()
        ctx.moveTo(pCa.u, pCa.v)
        ctx.lineTo(pCb.u, pCb.v)
        ctx.stroke()
        ctx.restore()
      }
    }

    // 3. Depth-Sorted 3D Skeleton Segments & Ground Shadow
    if (frame) {
      const shadowJoints: Array<{ u: number; v: number }> = []
      for (const idx of JOINT_INDICES_3D) {
        const pt = frame.joints[idx]
        if (!pt) continue
        const sp = proj(vec3(pt.x, 0.002, pt.z))
        if (sp) shadowJoints.push(sp)
      }
      if (shadowJoints.length > 0) {
        ctx.fillStyle = 'rgba(0, 0, 0, 0.55)'
        for (const sp of shadowJoints) {
          ctx.beginPath()
          ctx.arc(sp.u, sp.v, 3.2, 0, Math.PI * 2)
          ctx.fill()
        }
      }

      const drawList: Array<{
        depth: number
        p1: { u: number; v: number }
        p2: { u: number; v: number }
        color: string
        width: number
      }> = []

      const enqueueSegments = (
        pairs: ReadonlyArray<readonly [number, number]>,
        color: string,
        width: number,
      ) => {
        for (const [aIdx, bIdx] of pairs) {
          const a = frame.joints[aIdx]
          const b = frame.joints[bIdx]
          if (!a || !b) continue
          const pa = proj(a)
          const pb = proj(b)
          if (!pa || !pb) continue
          drawList.push({ depth: (pa.depth + pb.depth) / 2, p1: pa, p2: pb, color, width })
        }
      }

      enqueueSegments(TORSO_BRIDGE_CONNECTIONS, '#CBD5E1', 3)
      enqueueSegments(LEFT_LEG_CONNECTIONS, '#7C6BF0', 3.6)
      enqueueSegments(RIGHT_LEG_CONNECTIONS, '#FF5A1F', 3.6)

      // Painter's algorithm: farthest first
      drawList.sort((a, b) => b.depth - a.depth)
      ctx.lineCap = 'round'
      for (const seg of drawList) {
        ctx.strokeStyle = seg.color
        ctx.lineWidth = seg.width
        ctx.beginPath()
        ctx.moveTo(seg.p1.u, seg.p1.v)
        ctx.lineTo(seg.p2.u, seg.p2.v)
        ctx.stroke()
      }

      // Draw Joints
      const jointDraw: Array<{ depth: number; u: number; v: number; color: string; r: number }> = []
      for (const idx of JOINT_INDICES_3D) {
        const pt = frame.joints[idx]
        if (!pt) continue
        const p = proj(pt)
        if (!p) continue
        const color =
          idx === POSE_LANDMARK.NOSE
            ? '#E4E7EC'
            : idx % 2 === 0
              ? '#FF5A1F'
              : '#7C6BF0'
        jointDraw.push({ depth: p.depth, u: p.u, v: p.v, color, r: idx === POSE_LANDMARK.NOSE ? 5 : 4.2 })
      }
      jointDraw.sort((a, b) => b.depth - a.depth)
      for (const j of jointDraw) {
        ctx.fillStyle = '#07080B'
        ctx.beginPath()
        ctx.arc(j.u, j.v, j.r + 1.5, 0, Math.PI * 2)
        ctx.fill()
        ctx.fillStyle = j.color
        ctx.beginPath()
        ctx.arc(j.u, j.v, j.r, 0, Math.PI * 2)
        ctx.fill()
      }

      // 4. Center of Mass & Vertical GRF Force Vector
      if (kinematics?.comWorldM) {
        const com = kinematics.comWorldM
        const pCom = proj(com)
        if (pCom) {
          ctx.fillStyle = '#10B981'
          ctx.strokeStyle = '#07080B'
          ctx.lineWidth = 1.5
          ctx.beginPath()
          ctx.arc(pCom.u, pCom.v, 5.2, 0, Math.PI * 2)
          ctx.fill()
          ctx.stroke()

          if (kinematics.vGrfBw !== null && kinematics.vGrfBw > 0.1) {
            const arrowLenM = Math.min(0.9, kinematics.vGrfBw * 0.28)
            const floorPt = vec3(com.x, 0, com.z)
            const tipPt = add3(floorPt, scale3(vec3(0, 1, 0), arrowLenM))
            const pBase = proj(floorPt)
            const pTip = proj(tipPt)
            if (pBase && pTip) {
              ctx.strokeStyle = '#10B981'
              ctx.lineWidth = 2.4
              ctx.beginPath()
              ctx.moveTo(pBase.u, pBase.v)
              ctx.lineTo(pTip.u, pTip.v)
              ctx.stroke()
              ctx.fillStyle = '#10B981'
              ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace'
              ctx.fillText(`${kinematics.vGrfBw.toFixed(2)} BW`, pTip.u + 6, pTip.v)
            }
          }
        }
      }
    } else {
      ctx.fillStyle = '#64748B'
      ctx.font = '500 12px ui-monospace, SFMono-Regular, Menlo, monospace'
      ctx.textAlign = 'center'
      ctx.fillText('NO 3D RECONSTRUCTION LOADED - RUN DUAL-PHONE 3D OR LOAD REFERENCE TRIAL', w / 2, h / 2)
    }

    ctx.restore()
  }, [frame, kinematics, camA, camB, upAxis, showCameras, yawDeg, pitchDeg, distanceM, canvasSize])

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    dragRef.current = { active: true, x: e.clientX, y: e.clientY }
    e.currentTarget.setPointerCapture(e.pointerId)
  }

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current.active) return
    const dx = e.clientX - dragRef.current.x
    const dy = e.clientY - dragRef.current.y
    dragRef.current.x = e.clientX
    dragRef.current.y = e.clientY
    setYawDeg((y) => y - dx * 0.45)
    setPitchDeg((p) => Math.max(-80, Math.min(80, p + dy * 0.35)))
  }

  const handlePointerUp = (e: PointerEvent<HTMLDivElement>) => {
    dragRef.current.active = false
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
  }

  const handleWheel = (e: WheelEvent<HTMLDivElement>) => {
    setDistanceM((d) => Math.max(1.2, Math.min(8.5, d + e.deltaY * 0.0025)))
  }

  return (
    <div className="space-y-2">
      <div
        ref={containerRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onWheel={handleWheel}
        className="relative h-[420px] w-full cursor-grab overflow-hidden rounded-lg border border-hairline bg-[#06070A] select-none active:cursor-grabbing"
      >
        <canvas ref={canvasRef} className="block h-full w-full" />

        {/* Top-left camera presets */}
        <div
          onPointerDown={(e) => e.stopPropagation()}
          className="absolute left-2.5 top-2.5 flex items-center gap-1 rounded border border-hairline bg-obsidian/90 p-0.5 font-mono text-[10px] backdrop-blur"
        >
          {VIEW_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => {
                setYawDeg(preset.yaw)
                setPitchDeg(preset.pitch)
                setDistanceM(preset.dist)
              }}
              className="rounded px-2 py-0.5 text-zinc-400 transition hover:bg-surface-raised hover:text-white"
            >
              {preset.label}
            </button>
          ))}
          <button
            type="button"
            title="Reset Orbit"
            onClick={() => {
              setYawDeg(34)
              setPitchDeg(18)
              setDistanceM(3.4)
            }}
            className="rounded p-1 text-zinc-400 hover:bg-surface-raised hover:text-white"
          >
            <RotateCcw className="h-3 w-3" />
          </button>
        </div>

        {/* Top-right live 3D angle HUD */}
        {kinematics && (
          <div className="pointer-events-none absolute right-2.5 top-2.5 rounded border border-hairline bg-obsidian/90 px-2.5 py-1.5 font-mono text-[10px] tabular-nums text-zinc-300 backdrop-blur">
            <div className="flex items-center gap-3">
              <span className="text-accent-orange">
                R FLEX {kinematics.rightKnee ? `${kinematics.rightKnee.flexionDeg.toFixed(1)}\u00b0` : '--'}
              </span>
              <span className="text-accent-orange">
                VALG {kinematics.rightKnee ? `${kinematics.rightKnee.valgusDeg.toFixed(1)}\u00b0` : '--'}
              </span>
            </div>
            <div className="mt-0.5 flex items-center gap-3">
              <span className="text-accent-purple">
                L FLEX {kinematics.leftKnee ? `${kinematics.leftKnee.flexionDeg.toFixed(1)}\u00b0` : '--'}
              </span>
              <span className="text-accent-purple">
                VALG {kinematics.leftKnee ? `${kinematics.leftKnee.valgusDeg.toFixed(1)}\u00b0` : '--'}
              </span>
            </div>
            <div className="mt-0.5 border-t border-hairline pt-0.5 text-zinc-400">
              REPROJ {kinematics.meanReprojErrorPx.toFixed(1)}px &middot; RAY {kinematics.meanRayMissMm.toFixed(1)}mm
            </div>
          </div>
        )}

        {/* Bottom-left orbit hint */}
        <div className="pointer-events-none absolute bottom-2.5 left-2.5 rounded border border-hairline bg-obsidian/85 px-2.5 py-1 font-mono text-[10px] text-zinc-400">
          DRAG TO ORBIT &middot; SCROLL TO ZOOM &middot; GRID = 0.5m
        </div>
      </div>
    </div>
  )
}