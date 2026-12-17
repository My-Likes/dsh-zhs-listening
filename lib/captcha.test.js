import assert from 'node:assert/strict'
import test from 'node:test'

// 验证码 fp 的校验规则，与后端 zhs.captcha.fp.validate_fp_format 保持一致

function validateFp(fp) {
  const problems = []
  if (!fp) return ['fp 为空']
  if (!(fp.length >= 150 && fp.length <= 260)) problems.push(`长度异常: ${fp.length}`)
  if (!/:\d{13}$/u.test(fp)) problems.push('尾段不是 13 位毫秒时间戳')
  if (fp.includes('%')) problems.push('含 %xx，未解码')
  return problems
}

const VALID = `${'a'.repeat(176)}:1797521187762`

test('合法 fp 通过校验', () => {
  assert.equal(VALID.length, 190)
  assert.deepEqual(validateFp(VALID), [])
})

test('空 fp 直接判失败', () => {
  assert.deepEqual(validateFp(''), ['fp 为空'])
})

test('长度越界被拒绝', () => {
  assert.match(validateFp(`abc:1797521187762`)[0], /长度异常/)
  assert.match(validateFp(`${'a'.repeat(300)}:1797521187762`)[0], /长度异常/)
})

test('尾段时间戳格式必须正确', () => {
  assert.match(validateFp(`${'a'.repeat(176)}:123`)[0], /时间戳/)
  assert.match(validateFp(`${'a'.repeat(176)}`)[0], /时间戳/)
})

test('未解码的 %xx 被拒绝', () => {
  // 保持长度合法、尾段时间戳正确，只有 % 这一项不合格
  const bad = `${'a'.repeat(176)}%:1797521187762`
  const problems = validateFp(bad)
  assert.ok(problems.some(p => /未解码/.test(p)), `实际: ${problems.join('; ')}`)
})

test('从 cookie 提取 fp 需要解码', () => {
  // gdxidpyhxdE 的值是 URL 编码的，需 decodeURIComponent
  const encoded = `${'a'.repeat(176)}%3A1797521187762`
  const decoded = decodeURIComponent(encoded)
  assert.ok(decoded.endsWith(':1797521187762'))
  assert.deepEqual(validateFp(decoded), [])
  assert.ok(validateFp(encoded).some(p => /未解码/.test(p)))
})
