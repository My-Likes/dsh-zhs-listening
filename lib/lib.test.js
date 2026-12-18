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

