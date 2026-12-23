# Contributing to PitchForm

Thank you for helping improve PitchForm.

## Engineering Rules
1. **Engine Isolation:** Keep everything under `src/engine/` pure TypeScript (no React imports; no DOM access in math, smoothing, rep detection, drill scoring, or validation modules).
2. **Scientific Honesty:** Never emit fabricated injury-tear probabilities. Grade observable biomechanical metrics with transparent thresholds, explicit camera-plane assumptions, and documented failure modes.
3. **Strict TypeScript & Tests:** Every PR must pass all checks locally before opening:

```bash
npm run typecheck
npm test
npm run build
```

## Local MediaPipe Assets
WASM binaries and `.task` pose models are intentionally excluded from Git to keep the repository lightweight. Running `npm run dev`, `npm run build`, or `npm run prepare:assets` automatically syncs local WASM from `node_modules` and downloads the pose models (with automatic CDN fallback if offline).