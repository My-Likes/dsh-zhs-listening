import assert from 'node:assert/strict'
import test from 'node:test'

import {
  cacheExportArgs,
  cacheImportArgs,
  courseUrl,
  examArgs,
  fetchArgs,
  homeworkArgs,
  playArgs,
  positiveInt,
  speed,
} from './tasks.js'

test('playArgs 组装基本参数', () => {
  assert.deepEqual(playArgs({ courses: [123, 456] }), ['play', '--course', '123', '--course', '456'])
  assert.deepEqual(playArgs({ url: 'https://studyh5.zhihuishu.com/videoStudy.html#/x' }), [
    'play', '--url', 'https://studyh5.zhihuishu.com/videoStudy.html#/x',
  ])
  assert.deepEqual(playArgs({ aiCourse: 1, aiClass: 2 }), ['play', '--ai-course', '1', '--ai-class', '2'])
})

test('playArgs 校验倍速与课程 ID', () => {
  assert.throws(() => playArgs({ courses: [0] }), /正整数/)
  assert.throws(() => playArgs({ courses: [-1] }), /正整数/)
  assert.throws(() => playArgs({ courses: [1], speed: 3 }), /1 到 2/)
  assert.throws(() => playArgs({}), /请提供/)
  assert.deepEqual(playArgs({ courses: [1], speed: 1.5, limit: 30 }), [
    'play', '--course', '1', '--speed', '1.5', '--limit', '30',
  ])
})

test('courseUrl 拒绝换行注入', () => {
  assert.throws(() => courseUrl('https://a.com/x\n--submit'), /格式不正确/)
  assert.throws(() => courseUrl('not-a-url'), /格式不正确/)
})

test('examArgs 默认不交卷，allowSubmit 才带 --submit', () => {
  assert.deepEqual(examArgs({ courses: [9] }), ['exam', '--course', '9', '--type', 'zhidao'])
  assert.deepEqual(examArgs({ courses: [9], allowSubmit: true }), ['exam', '--course', '9', '--type', 'zhidao', '--submit'])
})

test('homeworkArgs 组装阈值与提交次数', () => {
  assert.deepEqual(homeworkArgs({ courses: [7], allowSubmit: true, threshold: 100, maxSubmit: 3 }), [
    'homework', '--course', '7', '--homework-threshold', '100', '--max-submit', '3',
  ])
  assert.throws(() => homeworkArgs({ courses: [7], allowSubmit: true, threshold: 150 }), /0 到 100/)
})

test('fetchArgs 与 cache 参数', () => {
  assert.deepEqual(fetchArgs({}), ['fetch'])
  assert.deepEqual(fetchArgs({ type: 'course' }), ['fetch', '--type', 'course'])
  assert.deepEqual(cacheExportArgs({ course: 12 }), ['cache', 'export', '--course', '12'])
  assert.deepEqual(cacheImportArgs({ files: ['a.json', 'b.json'] }), ['cache', 'import', 'a.json', 'b.json'])
  assert.throws(() => cacheImportArgs({ files: [] }), /至少一个/)
})

test('positiveInt 与 speed 边界', () => {
  assert.equal(positiveInt(5, 'x'), 5)
  assert.throws(() => positiveInt(0, 'x'), /正整数/)
  assert.throws(() => positiveInt(1.5, 'x'), /正整数/)
  assert.equal(speed(2), 2)
  assert.throws(() => speed(0.5), /1 到 2/)
})

test('缺少、冲突或不完整的目标不能进入后端全课程模式', () => {
  for (const build of [playArgs, homeworkArgs, examArgs]) {
    for (const args of [
      { type: 'ai' }, { aiCourse: 1 }, { aiClass: 2 }, { courses: [] },
      { courses: [7], url: 'https://studyh5.zhihuishu.com/' },
      { courses: [7], aiCourse: 1, aiClass: 2 },
    ]) assert.throws(() => build({ ...args, allowSubmit: true }))
  }
  assert.throws(() => playArgs({ speed: 1.5 }))
  assert.throws(() => examArgs({ type: 'ai', courses: [1] }))
  assert.throws(() => homeworkArgs({ threshold: 80, allowSubmit: true }))
  for (const allowSubmit of [undefined, false, 'true']) {
    assert.throws(() => homeworkArgs({ courses: [7], maxSubmit: 0, allowSubmit }), /allowSubmit/)
  }
})
