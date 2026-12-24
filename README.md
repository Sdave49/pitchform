# PitchForm v3.0 — Browser-Native 2D & Zero-Setup Dual-Phone 3D Biomechanics Engine

**Track your form. Protect your legs.**  
100% client-side, privacy-first movement screening and dual-smartphone 3D kinematics in the browser—zero backend, zero video uploads, zero calibration tape required.

---

## Core Capabilities

### 1. Dual-Phone Zero-Setup 3D Stereo Studio (`Dual-Phone 3D` Tab)
Film simultaneously from **two smartphones placed roughly 45°-90° apart at any height or tilt**, upload both clips, enter athlete height, and reconstruct metric 3D kinematics directly in-browser:
- **3-Tier Automatic Temporal Sync (`audioSync.ts`, `autoStereoCalibration.ts`):**
  1. **Web Audio FFT Cross-Correlation** on high-pass acoustic onset envelopes (sub-2 ms lock across mixed 44.1 / 48 kHz codecs).
  2. **Vertical Hip-Motion Cross-Correlation** fallback when clips are muted or windy.
  3. **Epipolar Sub-Frame Time Refiner** minimizing median Sampson angular error around coarse sync.
- **Zero-Setup Self-Calibration (`HumanCalib`-inspired):**
  - Per-camera linear `placeWorldSkeletonInCamera` + trimmed 3D Kabsch Procrustes initialization (immune to planar degeneracy on stationary squats; falls back to 8-point RANSAC Essential Matrix on 2D-only sequences).
  - **7-DOF Levenberg-Marquardt Bundle Adjustment** with Huber loss jointly refining relative camera pose `[R | t]` and both phone focal lengths `(f_A, f_B)` to absorb smartphone EIS video cropping automatically.
  - Automatic gravity (`+Y` up), floor plane (`Y = 0`), metric scale from athlete height, and a **15 mrad reference-free quality gate**.
  - Optional **Precision Target (4-Corner Floor/Board)** mode retained for controlled mechanical-phantom ground-truth benchmarking.
- **3D Biomechanics & OpenSim Research Exports:**
  - Confidence-weighted 2-view **SVD DLT Triangulation** with cheirality + per-joint ray-miss diagnostics (mm).
  - Zero-phase 4th-order 3D Butterworth (`filtfilt`) + **Constant-Bone-Length Rigid 3D IK** with Raw vs. IK bone-stability ablation.
  - True yaw-invariant **ISB / Grood-Suntay (1983) 3D Knee Angles** (3D Flexion, 3D Knee Abduction/Valgus, exploratory Axial Rotation).
  - **de Leva (1996) 3D Center-of-Mass vGRF** trend estimator (Body Weights & Newtons).
  - Interactive hardware-accelerated 2D-canvas **3D Orbit Viewport** (zero WebGL context collision with MediaPipe GPU delegate) + one-click **Stanford OpenSim `.trc` (mm) and `.mot` (deg)** export.

### 2. Single-Phone 2D Clinical Studio (`2D Studio` Tab)
- Live webcam (`FULL` model + `0s / 3s / 5s` countdown) and deterministic **0-Drop Slow-Mo Video Extractor** (`HEAVY` model + `[` / `]` trim handles + per-rep peak filmstrip).
- Visibility-gated causal **One Euro Filter** (live) and **Zero-Phase 4th-Order Butterworth (`filtfilt` + Winter 2009 dual-pass cutoff correction)** with automatic Raw vs. 1E vs. Butterworth ablation.
- 6 protocols: Single-Leg Squat, Drop Vertical Jump (Modified LESS), Drop Landing / Reverse Lunge, 45-90° Sidestep Cut (CMAS frontal subset), Nordic Hamstring Lower, and Sprint Deceleration.
- Bidirectional **Video <-> Recharts click-to-seek**, shaded rep & critical `0-40 ms` early-load zones, on-canvas angle arcs/plumb lines/2D protractor, waveform-embedded PDF reports, 11-column per-frame CSV, and FNV-1a reproducibility manifests.

### 3. Local IndexedDB Athlete Vault & Stratified Validation Lab
- **Session Vault (`Vault` Tab):** Local on-device IndexedDB persistence for 2D & 3D sessions, longitudinal progression charts, Baseline vs. Follow-up delta comparisons, and Vault JSON backup.
- **Validation Lab (`Validation` Tab):** Upload paired Kinovea or phantom CSV trials for stratified per-metric `MAE`, `RMSE`, `ICC(2,1)`, `SEM`, `MDC95`, proportional bias slope, 95% Bland-Altman Limits of Agreement, and automatic **pooled-range ICC inflation warnings**.

---

## Honest Expected Accuracy & Scientific Scope

PitchForm is a **movement-quality screening and biomechanics engineering tool—NOT a medical diagnostic device or ACL injury predictor.**

| Measurement | Expected Error vs. Optical Lab (Vicon) | Scope / Interpretation |
| :--- | :--- | :--- |
| **Zero-Setup Self-Calibration vs. Checkerboard** | `~0.5° - 2.0°` drift | Negligible penalty for skipping floor tape/boards when phones remain stationary (`45°-90°` apart) |
| **Dual-Phone 3D Knee Flexion (Squat / DVJ)** | `~5° - 8°` RMSE | Reliable for screening stiff vs. soft absorption and tracking longitudinal changes |
| **Dual-Phone 3D Knee Valgus (Squat / DVJ)** | `~5° - 9°` RMSE | Strong improvement over single-cam 2D when athletes turn diagonally; catches gross collapse |
| **Explosive 90° Sidestep Cut Frontal Valgus** | `~8° - 12°` RMSE | Screening & asymmetry indicator; limited by MediaPipe BlazePose landmark bias |
| **Tibial Axial Rotation / de Leva vGRF** | Exploratory (`10°-15°+` / `~0.35-1.5 BW`) | Relative trend indicators only—not substitutes for optical MoCap or force plates |

---

## Quick Start

```bash
npm install
npm run dev
```

### Verification & Build

```bash
npm run typecheck   # Strict TypeScript check
npm test            # Full Vitest suite (83+ unit & end-to-end math tests)
npm run build       # Prepares local MediaPipe WASM/models & builds dist/
```

### Architecture Overview

```text
src/
  engine/
    math3d.ts                  # Pure TS Jacobi eigen, 3x3 SVD, SO(3) polar projection, linear solver
    audioSync.ts               # Radix-2 FFT acoustic onset cross-correlation (< 2 ms)
    stereoCalibration.ts       # Planar homography + Zhang decomposition + 6-DOF LM pose solver
    autoStereoCalibration.ts   # Zero-setup 3D Procrustes + 7-DOF focal BA + 3-tier spatiotemporal sync
    triangulation.ts           # Confidence-weighted SVD DLT triangulation + cheirality & ray-miss (mm)
    ik3d.ts                    # Zero-phase 3D Butterworth + constant-bone-length rigid IK
    kinematics3d.ts            # ISB Grood-Suntay 3D knee angles + de Leva (1996) 3D CoM vGRF
    opensimExport.ts           # Dual-phone pipeline + OpenSim .trc / .mot exporters + 3D reference trial
    butterworth.ts             # Zero-phase 4th-order Butterworth (Winter 2009) + filter ablation
    smoothing.ts               # Visibility-gated causal One Euro filter
    metrics.ts / repDetector.ts / drills.ts / analyzeSession.ts
    sessionVault.ts            # Local IndexedDB session vault + longitudinal trends & deltas
    validationStats.ts         # Stratified ICC(2,1), SEM, MDC95, Bland-Altman, proportional bias
    reportExport.ts            # Waveform-embedded PDF, 11-col CSV, FNV-1a reproducibility manifest
  components/
    CaptureStage.tsx / TelemetryRail.tsx / ReportView.tsx
    Dual3dStudio.tsx / Viewport3D.tsx
    SessionVaultView.tsx / ValidationView.tsx
```

## License

MIT License — see `LICENSE`.