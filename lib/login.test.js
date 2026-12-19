import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { apply } from '../index.js'

async function fixture(t, script) {
  const dir = await mkdtemp(join(tmpdir(), '知到 login-'))
  const dataDir = script ? dir : join(dir, 'new')
  const tools = new Map()
  let dispose
  apply({
    tools: { register: t => tools.set(t.name, t) },
    effect(fn) { dispose = fn() },
  }, { uvPath: process.execPath, dataDir })
  t.after(async () => {
    dispose()
    await rm(dir, { recursive: true, force: true })
  })
  if (script) await writeFile(join(dir, 'run'), script)
  return { login: tools.get('zhs_login'), status: tools.get('zhs_listening_status').execute, dataDir }
}

test('登录校验超时，首次调用先创建目录，缺失脚本时返回脱敏错误', async t => {
  const { login, dataDir } = await fixture(t)
  for (const timeoutSeconds of [1, 1.5, 601]) {
    await assert.rejects(login.execute({ timeoutSeconds }), /30 到 600/)
  }
  const result = await login.execute({})
  assert.equal(result.status, 'error')
  assert.ok((await stat(dataDir)).isDirectory())
})

test('保存失败的旧版成功事件不能返回凭据或报告成功', async t => {
  const { login } = await fixture(t, `
    console.log(JSON.stringify({event:'ok',saveError:'secret',cookies:['secret'],fp:'secret'}))
  `)
  const result = await login.execute({})
  assert.equal(result.status, 'error')
  assert.match(result.detail, /保存失败/)
  assert.doesNotMatch(JSON.stringify(login.output.render({}, result)), /secret/)
})

test('分块二维码事件即时返回，最终状态仅含允许公开的字段', { timeout: 10000 }, async t => {
  const { login, status, dataDir } = await fixture(t, `
    const fs = require('node:fs')
    if (process.argv.includes('--image-path')) {
      process.stdout.write('noise\\n{"eve')
      setTimeout(() => console.log('nt":"qr","fp":"secret"}'), 30)
      const timer = setInterval(() => {
        if (!fs.existsSync('confirm')) return
        clearInterval(timer)
        process.stdout.write('{"event":"scanned"}\\n{"event":"ok","cookies":["secret"]}')
      }, 20)
    }
  `)
  const qr = await login.execute({})
  assert.equal(qr.status, 'qr')
  assert.equal(qr.qrImagePath, join(dataDir, 'login-qr.png'))
  assert.doesNotMatch(JSON.stringify(qr), /secret/)
  await assert.rejects(login.execute({}), /运行/)
  await writeFile(join(dataDir, 'confirm'), '')
  let result
  do {
    await delay(25)
    result = await status()
  } while (result.busy)
  assert.equal(result.login.status, 'ok')
  assert.doesNotMatch(JSON.stringify(result), /secret/)
})

test('stderr 回调与 stdout 分开收集', async () => {
  const { runProcess } = await import('../runner.js')
  const outs = []
  const errs = []
  const result = await runProcess(process.execPath, ['-e', 'console.log("OUT"); console.error("ERR")'], {
    onOutput: c => outs.push(c),
    onStderr: c => errs.push(c),
  })
  assert.equal(result.exitCode, 0)
  assert.match(outs.join(''), /OUT/)
  assert.match(errs.join(''), /ERR/)
  assert.doesNotMatch(outs.join(''), /ERR/)
})

test('登录只允许已知方式，拒绝在工具调用中传入凭据', async t => {
  const { login } = await fixture(t)
  assert.deepEqual(login.parameters.properties.method.enum, ['qr', 'session', 'auto', 'password'])
  await assert.rejects(login.execute({ method: 'unknown' }), /不支持/)
  for (const key of ['password', 'account', 'cookies']) {
    await assert.rejects(login.execute({ method: 'password', [key]: 'secret' }), /请勿传入/)
  }
})

test('会话和自动模式复用有效会话，不运行配置写入脚本', async t => {
  const { login, dataDir } = await fixture(t, `
    const method = process.argv[process.argv.indexOf('--method') + 1]
    if (process.argv.includes('--from-cookies')) require('node:fs').writeFileSync('modified', '')
    if (['session', 'auto'].includes(method)) console.log('{"event":"restored","cookies":["secret"]}')
  `)
  for (const method of ['session', 'auto']) {
    const result = await login.execute({ method })
    assert.equal(result.status, 'ok')
    assert.equal(result.method, 'session')
    assert.doesNotMatch(JSON.stringify(result), /secret/)
  }
  await assert.rejects(stat(join(dataDir, 'modified')), { code: 'ENOENT' })
})

test('密码只走标准输入，不进入子进程环境、命令参数和工具结果', async t => {
  const vars = { ZHS_LOGIN_ACCOUNT: 'fixture-user', ZHS_LOGIN_PASSWORD: 'fixture-password' }
  for (const [key, value] of Object.entries(vars)) {
    const old = process.env[key]
    t.after(() => {
      if (old === undefined) delete process.env[key]
      else process.env[key] = old
    })
    process.env[key] = value
  }
  const { login } = await fixture(t, `
    const method = process.argv[process.argv.indexOf('--method') + 1]
    if (process.env.ZHS_LOGIN_ACCOUNT || process.env.ZHS_LOGIN_PASSWORD) process.exit(1)
    if (method === 'session') console.log('{"event":"restored"}')
    if (method === 'password' && process.argv.includes('--credentials-stdin')
        && !process.argv.join(' ').includes('fixture-') && !process.argv.includes('--image-path')) {
      const { account, password } = JSON.parse(require('node:fs').readFileSync(0, 'utf8'))
      if (account !== 'fixture-user' || password !== 'fixture-password') process.exit(1)
      console.log(JSON.stringify({event:'ok', account, password}))
    }
  `)
  for (const method of ['password', 'session']) {
    const result = await login.execute({ method })
    assert.equal(result.method, method)
    assert.equal(result.status, 'ok')
    assert.doesNotMatch(JSON.stringify(result), /fixture-/)
  }
})

test('会话缺失、过期和服务不可用返回不同状态，忽略原始异常内容', async t => {
  for (const state of ['missing', 'expired', 'unavailable']) {
    const { login } = await fixture(t, `
      console.log(JSON.stringify({event:'error',reason:'session_${state}',detail:'secret'}))
      process.exitCode = 1
    `)
    const result = await login.execute({ method: 'session' })
    assert.equal(result.status, state)
    assert.doesNotMatch(JSON.stringify(result), /secret/)
  }
})
