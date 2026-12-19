import assert from 'node:assert/strict'
import test from 'node:test'

import { normalizeOption, flattenQuestions, readGrades, summarizeGrades, remainingCandidates, buildRedoPlan, compactCheckResult } from './grade.js'
import { parseAnswer, verifyAnswer } from './answer.js'
import { debugFilter } from './logs.js'

test('normalizeOption 忽略 HTML、空白和大小写', () => {
  assert.equal(normalizeOption('<span style="x">By dividing them</span>  into parts.'), 'by dividing them into parts.')
  assert.equal(normalizeOption('  Money&nbsp;can buy  '), 'money can buy')
  assert.equal(normalizeOption('T hey improved'), 't hey improved')
})

test('flattenQuestions 给复合题编 1.1 / 1.2', () => {
  const parts = [
    {
      questionDtos: [
        { id: 1, questionChildrens: [{ id: 11 }, { id: 12 }] },
        { id: 2 },
      ],
    },
  ]
  const flat = flattenQuestions(parts)
  assert.deepEqual(flat.map(q => q.label), ['1.1', '1.2', '2'])
  assert.equal(flat[0].parent.id, 1)
  assert.equal(flat[2].parent, null)
})

test('readGrades 用平台得分判断对错', () => {
  const questions = [
    { label: '1', node: { id: 11, questionScore: '2' } },
    { label: '2', node: { id: 12, questionScore: '1' } },
  ]
  const grades = readGrades(questions, { 11: { score: '2', answer: '100' }, 12: { score: '0', answer: '200' } })
  assert.equal(grades[0].correct, true)
  assert.equal(grades[1].correct, false)
  assert.equal(grades[1].submittedOptionId, '200')
})

test('summarizeGrades 汇总错题', () => {
  const summary = summarizeGrades([
    { label: '1', full: 2, got: 2, correct: true },
    { label: '2', full: 1, got: 0, correct: false },
  ])
  assert.equal(summary.total, 3)
  assert.equal(summary.got, 2)
  assert.equal(summary.perfect, false)
  assert.deepEqual(summary.wrong, ['2'])
})

test('remainingCandidates 用排除法剔除已试过的选项', () => {
  const options = [{ text: 'A 70%' }, { text: 'B 43%' }, { text: 'C 57%' }]
  const left = remainingCandidates(options, ['a 70%', 'C 57%'])
  assert.deepEqual(left.map(o => o.text), ['B 43%'])
})

test('buildRedoPlan 在次数不足时提示', () => {
  const grades = [
    { label: '1', full: 2, got: 0, correct: false },
    { label: '2', full: 2, got: 0, correct: false },
  ]
  const plan = buildRedoPlan(grades, { remainingRedos: 1 })
  assert.match(plan.text, /错题：1、2/)
  assert.match(plan.text, /多于剩余次数/)
})

test('parseAnswer 去掉代码围栏', () => {
  const answer = parseAnswer('```json\n{"option":"A","evidence":"x","explanation":"y"}\n```')
  assert.equal(answer.option, 'A')
  assert.equal(answer.evidence, 'x')
})

test('verifyAnswer 要求选项唯一匹配且引文出现在原文', () => {
  const options = ['Email is the most popular.', 'Texting is the most popular.']
  const material = 'Email is currently the most popular form of online communication.'

  const good = verifyAnswer(
    { option: 'Email is the most popular.', evidence: 'the most popular form of online communication' },
    options,
    material,
  )
  assert.equal(good.ok, true)

  const badQuote = verifyAnswer(
    { option: 'Email is the most popular.', evidence: '这是编造的引文' },
    options,
    material,
  )
  assert.equal(badQuote.ok, false)
  assert.match(badQuote.reason, /引文/)

  const noMatch = verifyAnswer({ option: 'Not an option.', evidence: 'Email' }, options, material)
  assert.equal(noMatch.ok, false)
  assert.match(noMatch.reason, /唯一匹配/)

  const empty = verifyAnswer({ option: null, evidence: '' }, options, material)
  assert.equal(empty.ok, false)
  assert.match(empty.reason, /证据不足/)
})

test('debugFilter 丢掉 DEBUG 行，保留 INFO/WARNING 与业务输出', () => {
  const filter = debugFilter()
  const out = []
  filter.feed('2026-12-17 23:00:00.000 | DEBUG | zhs.api.sso - 认证\n', line => out.push(line))
  filter.feed('2026-12-17 23:00:01.000 | INFO | zhs.cli - 登录成功\n', line => out.push(line))
  filter.feed('第 1 题\n  1. 选项A\n', line => out.push(line))
  filter.flush(line => out.push(line))
  assert.equal(out.length, 3)
  assert.ok(!out.join('').includes('DEBUG'))
  assert.match(out.join(''), /登录成功/)
  assert.match(out.join(''), /第 1 题/)
})

test('debugFilter 逐块切行，不丢半行', () => {
  const filter = debugFilter()
  const out = []
  filter.feed('第一行\n第二', line => out.push(line))
  assert.equal(out.join(''), '第一行\n')
  filter.feed('行\n第三行', line => out.push(line))
  assert.equal(out.join(''), '第一行\n第二行\n')
  filter.flush(line => out.push(line))
  assert.equal(out.join(''), '第一行\n第二行\n第三行')
})

test('compactCheckResult 默认只回摘要和错题', () => {
  const payload = {
    title: '测试',
    total: 10,
    got: 5,
    remainingRedos: 2,
    questions: [
      { label: '1', full: 5, got: 5, correct: true, submitted: 'A', options: ['A', 'B'] },
      { label: '2', full: 5, got: 0, correct: false, submitted: 'C', options: ['C', 'D'] },
    ],
  }
  const r = compactCheckResult(payload, { 2: ['C'] }, false)
  assert.equal(r.status, 'ok')
  assert.equal(r.perfect, false)
  assert.deepEqual(r.wrong, ['2'])
  assert.equal(r.wrongDetails.length, 1)
  assert.equal(r.wrongDetails[0].got, 0)
  assert.deepEqual(r.candidates, { 2: ['D'] })
  assert.equal('questions' in r, false)
  assert.equal('plan' in r, false)

  const verbose = compactCheckResult(payload, {}, true)
  assert.equal(verbose.questions.length, 2)
  assert.match(verbose.plan, /剩余重做机会/)

  // 旧字段 score 也能兼容
  const legacy = compactCheckResult({
    title: 't', total: 2, got: 1,
    questions: [{ label: '1', full: 2, score: 1, correct: false, options: ['a'] }],
  })
  assert.equal(legacy.wrongDetails[0].got, 1)
  assert.equal(legacy.remainingRedos, 0)
})


test('仅压缩知到 INFO 元数据，保留错误、业务内容、末尾半行和完整日志开关', () => {
  const prefix = '2026-12-17 23:00:01.000 | INFO     | zhs.cli:handler:17 - '
  const content = '材料原文 - A | DEBUG | B / C'
  const warnings = 'WARNING | zhs.cli - 注意\nERROR | zhs.cli - 超时\n'
  for (const compact of [true, false]) {
    const filter = debugFilter({ compact })
    const out = []
    const emit = line => out.push(line)
    filter.feed('DEBUG | zhs.cli - 调试\n', emit)
    filter.feed(prefix.slice(0, 18), emit)
    filter.feed(prefix.slice(18) + content + '\r\n' + warnings + 'INFO    | zhs.cli - 已完成', emit)
    filter.flush(emit)
    assert.equal(out.join(''), (compact ? 'INFO ' : prefix) + content + '\n' + warnings +
      (compact ? 'INFO 已完成' : 'INFO    | zhs.cli - 已完成'))
  }
})

test('判分索引保留正确题候选、未知题号、重复题号与旧版分数字段的处理方式', () => {
  const payload = {
    total: 2, got: 1,
    questions: [
      { label: '1.1', score: 1, full: 1, correct: true, options: ['A', 'B'] },
      { label: '1.1', score: 0, full: 1, correct: false, options: ['C'] },
    ],
  }
  const tried = { '1.1': ['a'], '1.2': [] }
  const compact = compactCheckResult(payload, tried)
  assert.deepEqual(compact.candidates, { '1.1': ['B'] })
  assert.deepEqual(compact.wrong, ['1.1'])
  const { plan, questions, ...rest } = compactCheckResult(payload, tried, true)
  assert.deepEqual(rest, compact)
  assert.match(plan, /得分 1\/2/)
  assert.deepEqual(questions, payload.questions)
})

test('本地转写同批去重，等长不同内容仍分别转写，输出路径及顺序不变', async t => {
  const { mkdtemp, rm, writeFile } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { transcribeWavs } = await import('./local-asr.js')
  const dir = await mkdtemp(join(tmpdir(), 'zhs-asr-'))
  const previous = process.cwd()
  t.after(async () => {
    process.chdir(previous)
    await rm(dir, { recursive: true, force: true })
  })
  const files = ['a', 'b', 'c', 'd'].map(name => join(dir, name + '.wav'))
  for (const [i, data] of ['same', 'diff', 'same', 'longer'].entries()) await writeFile(files[i], data)
  await writeFile(join(dir, 'run'), `
    const {files} = JSON.parse(require('node:fs').readFileSync(0, 'utf8'))
    console.log(JSON.stringify(Object.fromEntries(files.map((file, i) => [file, {text:String(i)}]))))
  `)
  process.chdir(dir)
  const config = { uvPath: process.execPath, asrDir: dir }
  const result = await transcribeWavs(config, files)
  assert.deepEqual(Object.keys(result), files)
  assert.deepEqual(Object.values(result).map(r => r.text), ['0', '1', '0', '2'])
  await writeFile(files[2], 'new!')
  const changed = await transcribeWavs(config, files)
  assert.deepEqual(Object.values(changed).map(r => r.text), ['0', '1', '2', '3'])
})
