import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { backendDependencyArgs, runProcess } from '../runner.js'

const scripts = fileURLToPath(new URL('../scripts/', import.meta.url))
const failure = { status: 'error', detail: '登录失败，请检查运行目录、配置和依赖。' }

// 只返回已知状态，不把后端的原始事件、异常或 stderr 暴露给对话。
function finalState(event, exitCode) {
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
  if (event?.event === 'timeout') return { status: 'timeout', detail: '扫码超时，请重新扫码。' }
  return failure
}

export function runLogin(config, timeoutSeconds, signal, update) {
  if (!Number.isSafeInteger(timeoutSeconds) || timeoutSeconds < 30 || timeoutSeconds > 600) {
    throw new Error('timeoutSeconds 必须是 30 到 600 之间的整数。')
  }
  const imagePath = join(config.qrImageDir, 'login-qr.png')
  const { promise: ready, resolve } = Promise.withResolvers()
  const timeout = new AbortController()
  let timer
  let last
  let buffer = ''
  function receive(line) {
    let event
    try {
      event = JSON.parse(line)
    } catch {
      return
    }
    if (!['qr', 'scanned', 'ok', 'error', 'timeout', 'expired'].includes(event?.event)) return
    last = event
    if (event.event === 'qr') {
      const state = { status: 'qr', qrImagePath: imagePath, detail: '请扫码后用 zhs_listening_status 查看 login 状态。' }
      update(state)
      resolve(state)
    } else if (event.event === 'scanned') {
      update({ status: 'scanned', detail: '已扫码，请在手机上确认。' })
    }
  }

  async function login() {
    update({ status: 'starting' })
    await mkdir(config.dataDir, { recursive: true, mode: 0o700 })
    const argv = ['run', '--python', '3.13', '--no-project',
      ...backendDependencyArgs(config.backend), '--with', 'pillow',
      'python', join(scripts, 'login_qr.py'), '--image-path', imagePath, '--workdir', config.dataDir]
    // 依赖启动最多等 120 秒，扫码计时从收到第一张二维码开始。
    let waiting = false
    timer = setTimeout(() => timeout.abort(), 120_000)
    const result = await runProcess(config.uvPath, argv, {
      cwd: config.dataDir,
      signal: AbortSignal.any([signal, timeout.signal]),
      onOutput(chunk) {
        buffer += chunk
        const lines = buffer.split(/\r?\n/u)
        buffer = lines.pop()
        for (const line of lines) {
          receive(line)
          if (!waiting && last?.event === 'qr') {
            waiting = true
            clearTimeout(timer)
            timer = setTimeout(() => timeout.abort(), timeoutSeconds * 1000)
          }
        }
      },
    })
    clearTimeout(timer)
    if (buffer) receive(buffer)
    const state = finalState(last, result.exitCode)
    if (state.status === 'ok') {
      // 保持原有的本地配置同步，凭据不进入事件或命令行。
      await runProcess(config.uvPath, [
        'run', '--python', '3.13', '--no-project', 'python', join(scripts, 'enable_captcha.py'),
        '--workdir', config.dataDir, '--from-cookies', join(config.dataDir, '.zhs', 'cookies.json'),
      ], { cwd: config.dataDir, signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]) }).catch(() => {})
    }
    return state
  }
  const done = login().catch(() => timeout.signal.aborted
    ? { status: 'timeout', detail: '登录超时，请重新扫码。' }
    : failure
  ).then(state => {
    clearTimeout(timer)
    update(state)
    resolve(state)
    return state
  })
  return { ready, done }
}
