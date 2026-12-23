# PitchForm - Room Handover Spec (V1 Complete)

**Tagline:** Track your form. Protect your legs.
**Repo:** `pitchform` | **Stack:** React 19 + TypeScript + Vite 8 + Tailwind v4 + Recharts + jsPDF + Vitest + Vercel

## Completed Phases
- **Phase 0 (Batch 1):** Vite/React/TS/Tailwind v4/Vitest setup, `report.ts` v1 contract, local MediaPipe `.task` models (`full` + `heavy`).
- **Phase 1 (Batches 2-3):** Local WASM runtime (unused `mask_tracker_wasm_*` trimmed), zero-dep One Euro Filter (`smoothing.ts`), `poseTracker.ts`, `CaptureStage.tsx` (live cam, upload, drag-drop, slow-mo `0.25x/0.5x/1x`, frame step, privacy mask, snapshot).
- **Phase 2 (Batch 4):** Pure biomechanics engine (`metrics.ts`, `repDetector.ts`, `drills.ts`, `analyzeSession.ts`) with aspect-ratio correction and plane honesty.
- **Phase 3 (Batch 5):** 3 synthetic demo sessions (`demoSessions.ts`), `ReportView.tsx` (Recharts), lazy `jsPDF` + JSON v1 export (`reportExport.ts`).
- **Phase 4 (Batch 6):** `ValidationView.tsx` + `validationStats.ts` (Kinovea CSV, MAE, RMSE, Pearson r, ICC(2,1), Bland-Altman), lazy code splitting, `.github/workflows/ci.yml`, `vercel.json`, `README.md`.

## Next Milestones (Real-World Validation & V2)
1. Push to GitHub and deploy to Vercel (`vercel.json` ready).
2. Film 10-15 football peers, measure reference angles in Kinovea, and publish real MAE/ICC(2,1)/Bland-Altman results.
3. V2 options: Dual-clip side-by-side compare, WebCodecs annotated MP4 export, optional ONNX drill classifier, and `externalSensorSync` adapter for the team wearable brace.