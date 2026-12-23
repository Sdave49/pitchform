# PitchForm - Room Handover Spec (v2.0 FYP Engine Core Complete)

**Tagline:** Track your form. Protect your legs.
**Branch:** `feat/v2-fyp-engine` (`main` locked at `v1.0.0`)
**Stack:** React 19 + TypeScript + Vite 8 + Tailwind v4 + Recharts + jsPDF + Vitest + Vercel

## Completed v2.0 Engine Core (Batches 7A - 7C)
- **Signal Processing (`butterworth.ts`, `smoothing.ts`):** Zero-phase 4th-order Butterworth (`filtfilt` + Winter 2009 dual-pass cutoff correction + odd reflection), visibility-gated One Euro hold, automated Raw vs. 1E vs. Butterworth ablation.
- **3D Tracking (`poseTracker.ts`):** Retains 33 metric `worldLandmarks`, GPU->CPU hot failover after 5 inference faults, clean `resetForNewClip()`.
- **Clinical Biomechanics (`metrics.ts`, `repDetector.ts`, `drills.ts`, `analyzeSession.ts`):** 3D camera-yaw gate (`>15 deg` off-axis flag), scale-invariant frontal depth (`legSpanY / shoulderWidth`), IC onset walk-back, 0-40 ms early valgus burst, peak valgus angular velocity (`deg/s`), Trendelenburg pelvic drop, signed ipsilateral/contralateral trunk lean, pelvis-to-plant-foot cut offset, 6 protocols (adds DVJ Modified LESS & Sprint Deceleration).
- **FYP Validation & Exports (`validationStats.ts`, `reportExport.ts`):** Stratified per-metric `ICC(2,1)` with pooled-range inflation detector, `SEM`, `MDC95`, proportional bias slope, 11-column per-frame CSV, FNV-1a reproducibility manifest, upgraded clinical PDF.

## Next Batches
- **Batch 8:** Anti-AI-Slop Studio Redesign (VALD/Hudl matte obsidian) + Deterministic 0-Drop Slow-Mo Extractor + Clip Trim Handles + 3s/5s Live Countdown + Animated Reference Trial Replay + Angle Arcs/Plumb Line/Protractor + Bidirectional Video <-> Chart Sync + Per-Rep Peak Snapshots.
- **Batch 9:** IndexedDB Athlete Vault + Trends + Dual-Clip Sync Compare + Live Audio Coach + Stratified Validation Lab UI.
- **Batch 10:** Telemetry/Lab Drawer + Waveform-Embedded PDF + Annotated Slow-Mo Clip Export + `v2.0.0` Merge/Tag & Vercel Ship.