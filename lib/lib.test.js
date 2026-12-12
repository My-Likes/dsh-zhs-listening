import assert from 'node:assert/strict'
import test from 'node:test'

import { normalizeOption, flattenQuestions, readGrades, summarizeGrades, remainingCandidates, buildRedoPlan } from './grade.js'
import { parseAnswer, verifyAnswer } from './answer.js'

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
