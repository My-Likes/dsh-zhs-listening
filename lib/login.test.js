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
