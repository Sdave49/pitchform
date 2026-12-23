import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(__dirname, '..')
const wasmSrcDir = path.join(rootDir, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm')
const wasmDestDir = path.join(rootDir, 'public', 'wasm')
const modelsDestDir = path.join(rootDir, 'public', 'models')

const MODELS = [
  {
    file: 'pose_landmarker_full.task',
    minBytes: 5 * 1024 * 1024,
    urls: [
      'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task',
      'https://huggingface.co/litert-community/MediaPipe-PoseLandmarker-Full/resolve/main/pose_landmarker_full.task',
    ],
  },
  {
    file: 'pose_landmarker_heavy.task',
    minBytes: 20 * 1024 * 1024,
    urls: [
      'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_heavy/float16/1/pose_landmarker_heavy.task',
      'https://huggingface.co/litert-community/MediaPipe-PoseLandmarker-Heavy/resolve/main/pose_landmarker_heavy.task',
    ],
  },
]

function isValidBinary(filePath, minBytes) {
  if (!fs.existsSync(filePath)) return false
  const stat = fs.statSync(filePath)
  if (stat.size < minBytes) return false
  const fd = fs.openSync(filePath, 'r')
  try {
    const buf = Buffer.alloc(1)
    const read = fs.readSync(fd, buf, 0, 1, 0)
    if (read < 1) return false
    return buf[0] !== 60 && buf[0] !== 123
  } finally {
    fs.closeSync(fd)
  }
}

function syncWasm() {
  if (!fs.existsSync(wasmSrcDir)) {
    console.warn('[prepare-assets] MediaPipe WASM source missing; runtime will use CDN fallback.')
    return
  }
  fs.mkdirSync(wasmDestDir, { recursive: true })
  const entries = fs
    .readdirSync(wasmSrcDir)
    .filter((name) => name.startsWith('vision_wasm'))

  let copied = 0
  for (const name of entries) {
    const src = path.join(wasmSrcDir, name)
    const dest = path.join(wasmDestDir, name)
    const srcStat = fs.statSync(src)
    const needsCopy = !fs.existsSync(dest) || fs.statSync(dest).size !== srcStat.size
    if (needsCopy) {
      fs.copyFileSync(src, dest)
      copied += 1
    }
  }
  if (copied > 0) {
    console.log(`[prepare-assets] Synced ${copied} local MediaPipe WASM file(s).`)
  }
}

async function syncModels() {
  fs.mkdirSync(modelsDestDir, { recursive: true })
  for (const model of MODELS) {
    const dest = path.join(modelsDestDir, model.file)
    if (isValidBinary(dest, model.minBytes)) continue

    let ok = false
    for (const url of model.urls) {
      try {
        console.log(`[prepare-assets] Downloading ${model.file}...`)
        const res = await fetch(url, { signal: AbortSignal.timeout(45000) })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const buf = Buffer.from(await res.arrayBuffer())
        fs.writeFileSync(dest, buf)
        if (!isValidBinary(dest, model.minBytes)) {
          fs.rmSync(dest, { force: true })
          throw new Error('Integrity check failed')
        }
        ok = true
        console.log(`[prepare-assets] Saved ${model.file} (${(buf.length / 1048576).toFixed(1)} MB)`)
        break
      } catch (err) {
        fs.rmSync(dest, { force: true })
        console.warn(`[prepare-assets] Mirror failed (${url}): ${err.message}`)
      }
    }
    if (!ok) {
      console.warn(`[prepare-assets] Could not cache ${model.file}; runtime CDN fallback remains active.`)
    }
  }
}

syncWasm()
await syncModels()