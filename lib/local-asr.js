// 本地语音转写：云端转写不可用时用 faster-whisper 兜底。
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { childEnvironment } from '../runner.js'

const SCRIPT = `
import json, os, sys, wave
os.environ.setdefault("HF_ENDPOINT", os.environ.get("HF_ENDPOINT", "https://hf-mirror.com"))
import numpy as np
from faster_whisper import WhisperModel

payload = json.loads(sys.stdin.read())
model_size = payload.get("model") or "small.en"
download_root = payload.get("downloadRoot")
files = payload["files"]
out = {}

kw = {"device": "cpu", "compute_type": "int8"}
if download_root:
    kw["download_root"] = download_root
model = WhisperModel(model_size, **kw)

for path in files:
    w = wave.open(path)
    if w.getframerate() != 16000 or w.getnchannels() != 1:
        out[path] = {"error": "需要 16kHz 单声道 WAV，请先用 ffmpeg 转换"}
        continue
    audio = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0
    segs, info = model.transcribe(audio, language="en", beam_size=5, vad_filter=True)
    out[path] = {
        "duration": info.duration,
        "text": " ".join(s.text.strip() for s in segs).strip(),
    }
print(json.dumps(out, ensure_ascii=False))
`

export function localAsrPaths(config) {
  const base = config.asrDir
  return {
    dir: base,
    script: join(base, 'transcribe.py'),
    models: join(base, 'models'),
    wav: join(base, 'wav'),
  }
}

export async function ensureLocalAsr(config) {
  const paths = localAsrPaths(config)
  await mkdir(paths.dir, { recursive: true })
  await mkdir(paths.models, { recursive: true })
  await mkdir(paths.wav, { recursive: true })
  if (!existsSync(paths.script)) await writeFile(paths.script, SCRIPT, 'utf8')
  return paths
}

/** 用 ffmpeg 把任意音频转成 16kHz 单声道 WAV。 */
export async function toWav(config, ffmpegPath, source, target) {
  const argv = ['-y', '-i', source, '-ar', '16000', '-ac', '1', target]
  const result = await runQuiet(ffmpegPath, argv)
  if (result.exitCode !== 0) {
    throw new Error(`ffmpeg 转换失败：${result.stderr.slice(-300) || result.exitCode}`)
  }
  return target
}

/** 批量转写本地 WAV 文件，返回 { 路径: { text, duration } }。 */
export async function transcribeWavs(config, wavPaths, { model = 'small.en' } = {}) {
  const paths = await ensureLocalAsr(config)
  const payload = { model, downloadRoot: paths.models, files: wavPaths }
  const result = await runQuiet(config.uvPath, [
    'run', '--python', '3.13', '--no-project', '--with', 'faster-whisper',
    'python', paths.script,
  ], { input: JSON.stringify(payload) })
  if (result.exitCode !== 0) {
    throw new Error(`本地转写失败：${result.stderr.slice(-400) || result.exitCode}`)
  }
  try {
    return JSON.parse(result.stdout)
  } catch {
    throw new Error('本地转写未返回可解析的 JSON。')
  }
}

function runQuiet(executable, argv, { input } = {}) {
  return new Promise((resolveResult, reject) => {
    const child = spawn(executable, argv, {
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: childEnvironment(),
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
    child.once('error', reject)
    child.once('close', exitCode => resolveResult({ exitCode, stdout, stderr }))
    if (input !== undefined) {
      child.stdin.end(input)
    } else {
      child.stdin.end()
    }
  })
}

export { readFile }
