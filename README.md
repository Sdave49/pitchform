# PitchForm

**Track your form. Protect your legs.**

PitchForm is an on-device football movement-screening and biomechanics analysis web app. It tracks lower-body form from either a **live webcam** or **uploaded slow-mo video (60-240 fps)**, computes deterministic biomechanical metrics without uploading footage to a server, and outputs tiered coaching cues, Recharts analytics, PDF reports, and versioned JSON (`session_report.v1.json`).

> **Scientific scope:** PitchForm is a neuromuscular movement-quality coaching tool, not a medical diagnostic or ACL tear predictor.

---

## Core Capabilities

- **Dual Capture Modes:** Live camera coaching (MediaPipe `FULL` model) + uploaded slow-mo video analysis (MediaPipe `HEAVY` model) with `0.25x / 0.5x / 1x` playback, `requestVideoFrameCallback()` timestamp sync, and frame-by-frame stepping (Left/Right Arrow).
- **Privacy-First On-Device Processing:** Runs MediaPipe Pose Landmarker (`@mediapipe/tasks-vision`) locally via WebAssembly (`/wasm` + `/models` with CDN fallback) and includes an automatic **Face Privacy Mask** for live previews and exported snapshots.
- **Speed-Adaptive Signal Filtering:** Zero-dependency TypeScript implementation of the **One Euro Filter** (Casiez et al., 2012) tuned for normalized `[0, 1]` coordinates (`minCutoff = 1.2`, `beta = 4.0`) with a live `1E Filtered` vs. `Raw Joints` toggle.
- **4 Football Drills:** Single-Leg Squat (Frontal), Drop Landing / Reverse Lunge (Frontal or Sagittal), Nordic Hamstring Lower (Sagittal), and 45-90 deg Sidestep Cut (Frontal, scoring observable 2D CMAS-subset flags).
- **Deterministic Biomechanics Engine (`src/engine/`):** Aspect-ratio-corrected 2D angles, signed Frontal-Plane Projection Angle (FPPA) valgus shift, lateral trunk lean, knee flexion depth (sagittal), bilateral Limb Symmetry Index (LSI), and Nordic eccentric tempo + hip-break angle.
- **Actionable Reports & Future Integration:** Instant PDF (`jsPDF`) and `session_report.v1.json` exports (`externalSensorSync: null` reserved for V2 wearable/IMU synchronization).
- **2D Reference Validation Lab:** Built-in Kinovea CSV uploader computing **MAE**, **RMSE**, **Pearson r**, two-way random absolute-agreement **ICC(2,1)**, and **95% Bland-Altman plots**.

---

## Running Locally

Requires **Node.js 20.19+ or 22.12+**.

```bash
npm install
npm run dev -- --open
```

### Verification Commands

```bash
npm run typecheck   # Strict TypeScript check
npm test            # Vitest biomechanics, smoothing & validation suites
npm run build       # Production Vite bundle
```

---

## Validating Against Kinovea (2D Reference Workflow)

1. Film 10-15 athletes perpendicular to the movement plane in fitted athletic gear (ideally 120-240 fps for cuts/landings).
2. Measure reference angles on paused peak frames in **Kinovea** (free GPL v2 2D sports analysis tool).
3. Open the **Validation Lab** tab in PitchForm, click **CSV Template**, fill in `reference_deg` and `pitchform_deg`, and upload the CSV to generate your real MAE, ICC(2,1), and Bland-Altman plots.

---

## Known Limitations

- **Perspective distortion:** Single-camera 2D angles degrade if the player rotates more than 15 deg off the camera plane.
- **60 Hz display frame skipping:** Playing 120-240 fps clips at `1x` on a 60 Hz monitor skips frames in `requestVideoFrameCallback()`; switch playback to `0.25x` before running **Scan & Analyze**.
- **Occlusion & motion blur:** Loose clothing, poor lighting, or ankle cut-off reduce landmark visibility (monitored via the live Tracking Quality gate).