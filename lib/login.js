import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { backendDependencyArgs, runProcess } from '../runner.js'

export const LOGIN_METHODS = ['qr', 'session', 'auto', 'password']

const scripts = fileURLToPath(new URL('../scripts/', import.meta.url))
const failure = { status: 'error', detail: '登录失败，请检查运行目录、配置和依赖。' }

// 只返回已知状态，不把后端的原始事件、异常或 stderr 暴露给对话。
function finalState(event, exitCode) {
  if (event?.event === 'restored' && exitCode === 0) {
    return { status: 'ok', method: 'session', detail: '已在线验证本地会话，可以继续使用。' }
  }
  if (event?.reason === 'session_missing') {
    return { status: 'missing', detail: '未找到可读取的本地会话，请扫码登录。' }
  }
  if (event?.reason === 'session_expired') {
    return { status: 'expired', detail: '本地会话已失效，请重新登录。' }
  }
  if (event?.reason === 'session_unavailable') {
    return { status: 'unavailable', detail: '暂时无法在线验证会话，请检查网络后重试。已保留本地会话。' }
  }
  if (event?.reason === 'credentials_missing') {
    return { status: 'error', detail: '请在本机成对设置 ZHS_LOGIN_ACCOUNT 和 ZHS_LOGIN_PASSWORD，或使用本地 [login] 配置。不要在对话里输入密码。' }
  }
  if (event?.reason === 'password_failed') {
    return { status: 'error', detail: '密码登录未成功。请检查本机账号配置和平台验证要求，或改用扫码。' }
  }
  if (event?.saveError || event?.reason === 'save_failed') {
    return { status: 'error', detail: '登录凭据保存失败，请检查运行目录写权限。' }
  }
  if (event?.reason === 'save_disabled') {
    return { status: 'error', detail: '配置已关闭 save_cookies，无法保存登录态。' }
  }
  if (event?.event === 'ok' && exitCode === 0) {
    return { status: 'ok', detail: '登录成功，Cookie 已保存。' }
  }
  if (event?.event === 'expired') return { status: 'expired', detail: '二维码已过期，请重新扫码。' }
  if (event?.event === 'timeout') return { status: 'timeout', detail: '登录超时，请重试。' }
  return failure
}

export function runLogin(config, args, signal, update) {
  const { method = 'qr', timeoutSeconds = 180 } = args
  if (Object.keys(args).some(key => !['method', 'timeoutSeconds'].includes(key))) {
    throw new Error('登录只接受 method 和 timeoutSeconds，请勿传入账号、密码或 Cookie。')
  }
  if (!LOGIN_METHODS.includes(method)) throw new Error('不支持的登录方式。')
  const canScan = method === 'qr' || method === 'auto'
  if (!Number.isSafeInteger(timeoutSeconds) || timeoutSeconds < 30 || timeoutSeconds > 600) {
    throw new Error('timeoutSeconds 必须是 30 到 600 之间的整数。')
  }
  const imagePath = join(config.qrImageDir, 'login-qr.png')
  const { promise: ready, resolve } = Promise.withResolvers()
  const timeout = new AbortController()
  let timer
  let waiting = false
  let last
  let buffer = ''
  function receive(line) {
    let event
    try {
      event = JSON.parse(line)
    } catch {
      return
    }
    if (!['qr', 'scanned', 'restored', 'ok', 'error', 'timeout', 'expired'].includes(event?.event)) return
    if (event.event === 'restored' && !['auto', 'session'].includes(method)) return
    if (['qr', 'scanned'].includes(event.event) && !canScan) return
    last = event
    if (event.event === 'qr') {
      if (!waiting) {
        waiting = true
        clearTimeout(timer)
        timer = setTimeout(() => timeout.abort(), timeoutSeconds * 1000)
      }
      const state = { status: 'qr', method: 'qr', qrImagePath: imagePath, detail: '请扫码后用 zhs_listening_status 查看 login 状态。' }
      update(state)
      resolve(state)
    } else if (event.event === 'scanned') {
      update({ status: 'scanned', method: 'qr', detail: '已扫码，请在手机上确认。' })
    }
  }

  async function login() {
    update({ status: 'starting', method })
    await mkdir(config.dataDir, { recursive: true, mode: 0o700 })
    const argv = ['run', '--python', '3.13', '--no-project',
      ...backendDependencyArgs(config.backend), '--with', 'pillow',
      'python', join(scripts, 'login_qr.py'), '--method', method, '--workdir', config.dataDir]
    if (canScan) argv.push('--image-path', imagePath)
    let input
    if (method === 'password') {
      const { ZHS_LOGIN_ACCOUNT: account, ZHS_LOGIN_PASSWORD: password } = process.env
      if (account !== undefined || password !== undefined) {
        argv.push('--credentials-stdin')
        input = JSON.stringify({ account, password })
      }
    }
    timer = setTimeout(() => timeout.abort(), timeoutSeconds * 1000)
    const result = await runProcess(config.uvPath, argv, {
      cwd: config.dataDir,
      input,
      signal: AbortSignal.any([signal, timeout.signal]),
      onOutput(chunk) {
        buffer += chunk
        const lines = buffer.split(/\r?\n/u)
        buffer = lines.pop()
        for (const line of lines) receive(line)
      },
    })
    clearTimeout(timer)
    if (buffer) receive(buffer)
    const state = { method: waiting ? 'qr' : method, ...finalState(last, result.exitCode) }
    if (state.status === 'ok' && state.method !== 'session') {
      // 保持原有的本地配置同步，凭据不进入事件或命令行。
      await runProcess(config.uvPath, [
        'run', '--python', '3.13', '--no-project', 'python', join(scripts, 'enable_captcha.py'),
        '--workdir', config.dataDir, '--from-cookies', join(config.dataDir, '.zhs', 'cookies.json'),
      ], { cwd: config.dataDir, signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]) }).catch(() => {})
    }
    return state
  }
  const done = login().catch(() => timeout.signal.aborted
    ? { status: 'timeout', method, detail: '登录超时，请重试。' }
    : { ...failure, method }
  ).then(state => {
    clearTimeout(timer)
    update(state)
    resolve(state)
    return state
  })
  return { ready, done }
}
