import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

/**
 * 后端来源，优先级：
 * 1. 插件配置 backend（本地源码目录或自建分支，推荐）
 * 2. 环境变量 ZHS_BACKEND
 * 3. 默认指向固定提交的上游仓库，保证可复现
 */
export const DEFAULT_BACKEND = 'git+https://github.com/My-Likes/zhs.git@12b794b738b4d98385a52c471e3dd0e88537c248'
export const BACKEND = process.env.ZHS_BACKEND || DEFAULT_BACKEND

const HOMEWORK_ROUTE = /^#\/webExamList\/dohomework\/(?:[^/?#]+\/){4}[^/?#]+(?:\/[^/?#]+)?\/?$/u
const EXPECTED_DIAGNOSTIC = /^(?:请先在本机运行|请粘贴浏览器中|作业未返回|智慧树请求失败|知到要求验证|没有可保存|第 \d+(?:\.\d+)? 题保存失败|选项已逐题保存|请在 \[ai\]|请配置 \[ai\]|导出目录须)/u

export function readConfig(raw = {}) {
  const timeoutSeconds = raw.timeoutSeconds ?? 900
  if (!Number.isSafeInteger(timeoutSeconds) || timeoutSeconds < 30 || timeoutSeconds > 3600) {
    throw new Error('timeoutSeconds 必须是 30 至 3600 之间的整数。')
  }
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  const dataDir = resolve(raw.dataDir || join(home, 'zhs-listening'))
  return {
    dataDir,
    compactLogs: raw.compactLogs !== false,
    backend: raw.backend || BACKEND,
    uvPath: raw.uvPath || 'uv',
    transcriptionModel: raw.transcriptionModel || '',
    ffmpegPath: raw.ffmpegPath || 'ffmpeg',
    asrDir: resolve(raw.asrDir || join(dataDir, 'asr')),
    asrModel: raw.asrModel || 'small.en',
    // 二维码默认写到运行目录；沙箱不允许写该目录时改到工作区
    qrImageDir: resolve(raw.qrImageDir || dataDir),
    timeoutSeconds,
  }
}

export function homeworkUrl(value) {
  const input = String(value ?? '').trim()
  let url
  try {
    if (/[\r\n\t\0]/u.test(input)) throw new Error('invalid URL')
    url = new URL(input)
  } catch {
    throw new Error('请输入从浏览器复制的知到作业答题页链接。')
  }
  if (
    url.origin !== 'https://onlineexamh5new.zhihuishu.com' ||
    url.username || url.password || url.pathname !== '/stuExamWeb.html' ||
    !HOMEWORK_ROUTE.test(url.hash)
  ) {
    throw new Error('请输入从浏览器复制的知到作业答题页链接。')
  }
  return url.href
}

/** 判断 backend 是否为本地源码目录。 */
export function isLocalBackend(backend) {
  const text = String(backend ?? '')
  return /^[A-Za-z]:[\\/]/u.test(text) || text.startsWith('/') || text.startsWith('./') || text.startsWith('.\\')
}

/** 本地目录用 --with-editable，改动立即生效；git/包名走 --with。 */
export function backendDependencyArgs(backend) {
  return isLocalBackend(backend) ? ['--with-editable', backend] : ['--with', backend]
}

export function backendArgs(backend, ...args) {
  if (isLocalBackend(backend)) {
    return ['run', '--python', '3.13', '--no-project', '--with-editable', backend, 'zhs', ...args]
  }
  return ['tool', 'run', '--python', '3.13', '--from', backend, 'zhs', ...args]
}

export function listeningArgs(config, args) {
  const mode = args.mode ?? 'preview'
  const flags = { inspect: ['--inspect'], preview: [], draft: ['--save'] }
  if (!Object.hasOwn(flags, mode)) throw new Error('mode 必须为 inspect、preview 或 draft。')
  if (args.export !== undefined && typeof args.export !== 'boolean') throw new Error('export 必须为布尔值。')
  const exportDir = args.export ? join(config.dataDir, 'exports', randomUUID()) : null
  const argv = backendArgs(config.backend, 'listen', '--url', homeworkUrl(args.url), ...flags[mode])
  if (config.transcriptionModel) argv.push('--transcription-model', config.transcriptionModel)
  if (exportDir) argv.push('--export', exportDir)
  return { mode, argv, exportDir }
}

export async function status(config) {
  const uvVersion = await runProcess(config.uvPath, ['--version'], {
    signal: AbortSignal.timeout(5000),
  }).then(result => result.exitCode === 0 ? result.stdout.trim() : null, () => null)
  const hasFile = async file => stat(join(config.dataDir, '.zhs', file)).then(value => value.isFile(), () => false)
  return {
    uv: uvVersion,
    workingDirectory: config.dataDir,
    hasConfigFile: await hasFile('config.toml'),
    hasSavedLoginFile: await hasFile('cookies.json'),
    backend: config.backend,
    asrDirectory: config.asrDir,
    asrModel: config.asrModel,
  }
}

function terminate(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
  if (process.platform === 'win32') {
    const taskkill = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe')
    const killer = spawn(taskkill, ['/F', '/T', '/PID', String(child.pid)], {
      shell: false,
      stdio: 'ignore',
      windowsHide: true,
    })
    killer.once('error', () => child.kill())
    return
  }
  const signalGroup = signal => {
    try {
      process.kill(-child.pid, signal)
    } catch (error) {
      if (error.code !== 'ESRCH') child.kill(signal)
    }
  }
  signalGroup('SIGTERM')
  const deadline = setTimeout(() => signalGroup('SIGKILL'), 2000)
  deadline.unref()
  child.once('close', () => clearTimeout(deadline))
}

// uv 及依赖安装进程也不应继承登录凭据。
export function childEnvironment() {
  const env = { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' }
  for (const key of Object.keys(env)) {
    if (/^ZHS_LOGIN_(ACCOUNT|PASSWORD)$/iu.test(key)) delete env[key]
  }
  return env
}

export function runProcess(executable, argv, {
  cwd, signal, onOutput, onStderr, fullOutput = false, input,
} = {}) {
  return new Promise((resolveResult, reject) => {
    signal?.throwIfAborted()
    const child = spawn(executable, argv, {
      cwd,
      shell: false,
      detached: process.platform !== 'win32',
      stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: childEnvironment(),
    })
    if (input !== undefined) {
      child.stdin.once('error', error => {
        // 子进程可能在启动阶段就退出，交由 close 回调报告失败。
        if (error.code !== 'EPIPE') reject(error)
      })
      child.stdin.end(input)
    }
    let stdout = ''
    let stderr = ''
    const abort = () => terminate(child)
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) abort()
    child.stdout.setEncoding('utf8').on('data', chunk => {
      stdout = fullOutput ? stdout + chunk : (stdout + chunk).slice(-24_000)
      onOutput?.(chunk)
    })
    child.stderr.setEncoding('utf8').on('data', chunk => {
      stderr = (stderr + chunk).slice(-5000)
      onStderr?.(chunk)
    })
    child.once('error', error => {
      signal?.removeEventListener('abort', abort)
      reject(error)
    })
    child.once('close', exitCode => {
      signal?.removeEventListener('abort', abort)
      if (signal?.aborted) {
        reject(signal.reason)
      } else {
        const diagnostic = stderr.split(/\r?\n/u).map(line => line.trim()).find(line => EXPECTED_DIAGNOSTIC.test(line))
        resolveResult({ exitCode, stdout, diagnostic: diagnostic ?? null })
      }
    })
  })
}

export async function runListening(config, request, signal, onOutput, onStderr) {
  const combined = AbortSignal.any([signal, AbortSignal.timeout(config.timeoutSeconds * 1000)])
  await mkdir(config.dataDir, { recursive: true, mode: 0o700 })
  const result = await runProcess(config.uvPath, request.argv, {
    cwd: config.dataDir,
    signal: combined,
    onOutput,
    onStderr,
  })
  if (result.exitCode === 0) return { status: 'completed', exitCode: 0 }
  return {
    status: 'failed',
    exitCode: result.exitCode ?? 1,
    detail: result.diagnostic ?? '知到命令失败。请核对 zhs_listening_status 的运行环境或在终端运行同一命令。',
  }
}
