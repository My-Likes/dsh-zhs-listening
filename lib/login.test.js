import assert from 'node:assert/strict'
import test from 'node:test'

// 登录超时参数与任务输出的纯逻辑校验

test('登录超时参数应在合理范围内', () => {
  const normalize = value => {
    const n = Number(value ?? 180)
    if (!Number.isSafeInteger(n) || n < 30 || n > 600) {
      throw new Error('timeoutSeconds 必须是 30 到 600 之间的整数。')
    }
    return n
  }
  assert.equal(normalize(undefined), 180)
  assert.equal(normalize(120), 120)
  assert.throws(() => normalize(10), /30 到 600/)
  assert.throws(() => normalize(700), /30 到 600/)
  assert.throws(() => normalize(1.5), /30 到 600/)
})

test('登录事件流按优先级判定最终状态', () => {
  const decide = events => {
    const last = events[events.length - 1] ?? {}
    if (last.event === 'ok') return 'ok'
    if (last.event === 'scanned') return 'timeout'
    if (last.event === 'expired') return 'expired'
    if (last.event === 'timeout') return 'timeout'
    if (last.event === 'error') return 'error'
    return 'error'
  }
  assert.equal(decide([{ event: 'qr' }, { event: 'scanned' }, { event: 'ok' }]), 'ok')
  assert.equal(decide([{ event: 'qr' }, { event: 'scanned' }]), 'timeout')
  assert.equal(decide([{ event: 'qr' }, { event: 'expired' }]), 'expired')
  assert.equal(decide([]), 'error')
})

test('逐行解析 JSON 事件时忽略非 JSON 行', () => {
  const parse = chunk => {
    const out = []
    for (const line of String(chunk).split(/\r?\n/u)) {
      const text = line.trim()
      if (!text.startsWith('{')) continue
      try {
        out.push(JSON.parse(text))
      } catch {
        // 忽略
      }
    }
    return out
  }
  const chunk = [
    'INFO | 日志目录: .zhs\\logs',
    '{"event": "qr", "path": "a.png"}',
    'not json at all',
    '{"event": "ok"}',
    '',
  ].join('\n')
  assert.deepEqual(parse(chunk), [{ event: 'qr', path: 'a.png' }, { event: 'ok' }])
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
