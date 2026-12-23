import { describe, expect, it } from 'vitest'
import {
  appendRecordedFrame,
  computeNextFrameTime,
  evaluateTrackingQuality,
  formatMediaTime,
  getPrivacyMaskGeometry,
  isSupportedVideoFile,
} from '../src/engine/captureUtils'
import { POSE_LANDMARK } from '../src/engine/landmarks'
import type { LandmarkSample, RecordedFrame } from '../src/types/report'

function makePose(visibility = 0.92): LandmarkSample[] {
  const pose: LandmarkSample[] = Array.from({ length: 33 }, () => ({
    x: 0.5,
    y: 0.5,
    z: 0,
    visibility,
  }))
  pose[POSE_LANDMARK.NOSE] = { x: 0.5, y: 0.2, z: 0, visibility }
  pose[POSE_LANDMARK.LEFT_EAR] = { x: 0.54, y: 0.2, z: 0, visibility }
  pose[POSE_LANDMARK.RIGHT_EAR] = { x: 0.46, y: 0.2, z: 0, visibility }
  return pose
}

describe('evaluateTrackingQuality', () => {
  it('returns good when all lower-body joints are framed with high visibility', () => {
    const result = evaluateTrackingQuality(makePose(0.9))
    expect(result.quality).toBe('good')
    expect(result.avgVisibility).toBeCloseTo(0.9, 5)
    expect(result.minVisibility).toBeCloseTo(0.9, 5)
  })

  it('flags partial ankle occlusion even when average visibility stays above 0.72', () => {
    const pose = makePose(0.95)
    pose[POSE_LANDMARK.LEFT_ANKLE].visibility = 0.35
    pose[POSE_LANDMARK.RIGHT_ANKLE].visibility = 0.35
    const result = evaluateTrackingQuality(pose)
    expect(result.quality).toBe('warn')
    expect(result.minVisibility).toBeCloseTo(0.35, 5)
    expect(result.message).toContain('occlusion')
  })

  it('warns when a core joint touches the edge of the frame', () => {
    const pose = makePose(0.95)
    pose[POSE_LANDMARK.RIGHT_ANKLE].y = 0.995
    const result = evaluateTrackingQuality(pose)
    expect(result.quality).toBe('warn')
    expect(result.message).toContain('Step back')
  })

  it('returns poor for empty frames or missing/non-finite coordinates', () => {
    expect(evaluateTrackingQuality([]).quality).toBe('poor')
    const pose = makePose(0.9)
    pose[POSE_LANDMARK.LEFT_KNEE].x = Number.NaN
    expect(evaluateTrackingQuality(pose).quality).toBe('poor')
  })
})

describe('computeNextFrameTime and formatMediaTime', () => {
  it('steps accurately forward and backward and clamps at bounds', () => {
    expect(computeNextFrameTime(1.0, 2.0, 120, 1)).toBeCloseTo(1 + 1 / 120, 6)
    expect(computeNextFrameTime(0.005, 2.0, 60, -1)).toBe(0)
    expect(computeNextFrameTime(1.995, 2.0, 60, 1)).toBe(2.0)
    expect(computeNextFrameTime(1.0, Number.POSITIVE_INFINITY, 0, 1)).toBeCloseTo(1 + 1 / 30, 6)
  })

  it('formats media times safely', () => {
    expect(formatMediaTime(1.23456)).toBe('1.235s')
    expect(formatMediaTime(-2)).toBe('0.000s')
    expect(formatMediaTime(Number.NaN)).toBe('0.000s')
  })
})

describe('getPrivacyMaskGeometry', () => {
  it('sizes mask from ear span and falls back when ears are hidden', () => {
    const withEars = getPrivacyMaskGeometry(makePose(0.9), 1000, 1000)
    expect(withEars).not.toBeNull()
    expect(withEars?.radius).toBeCloseTo(80 * 0.92, 4)

    const poseNoEars = makePose(0.9)
    poseNoEars[POSE_LANDMARK.LEFT_EAR].visibility = 0.05
    const fallback = getPrivacyMaskGeometry(poseNoEars, 1000, 500)
    expect(fallback).not.toBeNull()
    expect(fallback?.radius).toBeCloseTo(500 * 0.085, 4)

    const hiddenNose = makePose(0.05)
    expect(getPrivacyMaskGeometry(hiddenNose, 1000, 500)).toBeNull()

    const nanNose = makePose(0.9)
    nanNose[POSE_LANDMARK.NOSE].visibility = Number.NaN
    expect(getPrivacyMaskGeometry(nanNose, 1000, 500)).toBeNull()

    const sideProfile = makePose(0.9)
    sideProfile[POSE_LANDMARK.LEFT_EAR].x = 0.5
    sideProfile[POSE_LANDMARK.RIGHT_EAR].x = 0.5
    expect(getPrivacyMaskGeometry(sideProfile, 1920, 1080)?.radius).toBeCloseTo(1080 * 0.045, 4)
  })
})

describe('appendRecordedFrame and isSupportedVideoFile', () => {
  it('enforces strictly increasing timestamps, defensive copies, and buffer caps', () => {
    const buffer: RecordedFrame[] = []
    const pose = makePose(0.9)
    expect(appendRecordedFrame(buffer, 0, pose, 2)).toEqual({ added: true, capped: false })
    pose[0].x = 0.99
    expect(buffer[0].landmarks[0].x).toBeCloseTo(0.5, 5)

    expect(appendRecordedFrame(buffer, 0, pose, 2)).toEqual({ added: false, capped: false })
    expect(appendRecordedFrame(buffer, -5, pose, 2)).toEqual({ added: false, capped: false })
    expect(appendRecordedFrame(buffer, 16.67, pose, 2)).toEqual({ added: true, capped: true })
    expect(appendRecordedFrame(buffer, 33.33, pose, 2)).toEqual({ added: false, capped: true })
    expect(buffer).toHaveLength(2)
  })

  it('recognizes MIME types and common mobile extensions when MIME is empty', () => {
    expect(isSupportedVideoFile('clip.mp4', 'video/mp4')).toBe(true)
    expect(isSupportedVideoFile('IMG_0421.MOV', '')).toBe(true)
    expect(isSupportedVideoFile('notes.pdf', 'application/pdf')).toBe(false)
  })
})