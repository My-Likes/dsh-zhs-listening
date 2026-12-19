import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { apply, inject } from './index.js'
import { BACKEND, backendArgs, backendDependencyArgs, homeworkUrl, isLocalBackend, listeningArgs, runProcess } from './runner.js'

const SAMPLE = 'https://onlineexamh5new.zhihuishu.com/stuExamWeb.html#/webExamList/dohomework/1/student/work/3/4/0'

test('only Zhidao homework links can produce backend arguments', () => {
  assert.equal(homeworkUrl(SAMPLE), SAMPLE)
  for (const url of [
    SAMPLE.replace('https:', 'http:'),
    SAMPLE.replace('onlineexamh5new.zhihuishu.com', 'onlineexamh5new.zhihuishu.com.example.org'),
    SAMPLE.replace('https://', 'https://example@'),
    SAMPLE.replace('dohomework', 'doexamination'),
    SAMPLE + '\n--submit',
  ]) {
    assert.throws(() => homeworkUrl(url), /知到作业/)
  }
  const config = { dataDir: tmpdir(), backend: BACKEND }
  assert.deepEqual(listeningArgs(config, { url: SAMPLE }).argv, [
    'tool', 'run', '--python', '3.13', '--from', BACKEND, 'zhs', 'listen', '--url', SAMPLE,
  ])
  assert.throws(() => listeningArgs(config, { url: SAMPLE, mode: 'submit' }))
  assert.ok(listeningArgs(config, { url: SAMPLE, mode: 'inspect', export: true }).argv.includes('--inspect'))
})

test('本地后端目录用 editable 安装，改动立即生效', () => {
  assert.equal(isLocalBackend('D:/DSH/zhs-backend'), true)
  assert.equal(isLocalBackend('./zhs'), true)
  assert.equal(isLocalBackend('git+https://github.com/My-Likes/zhs.git@abc'), false)
  assert.deepEqual(backendArgs('D:/DSH/zhs-backend', 'listen'), [
    'run', '--python', '3.13', '--no-project', '--with-editable', 'D:/DSH/zhs-backend', 'zhs', 'listen',
  ])
  assert.deepEqual(backendArgs('git+https://x/y.git@1', 'listen'), [
    'tool', 'run', '--python', '3.13', '--from', 'git+https://x/y.git@1', 'zhs', 'listen',
  ])
  assert.deepEqual(backendDependencyArgs('D:/DSH/zhs-backend'), ['--with-editable', 'D:/DSH/zhs-backend'])
  assert.deepEqual(backendDependencyArgs('git+https://x/y.git@1'), ['--with', 'git+https://x/y.git@1'])
})

test('uses literal argv, preserves UTF-8 and stops when cancelled', async () => {
  const literal = '测试 ; echo unexpected'
  const result = await runProcess(process.execPath, ['-e', 'console.log(process.argv[1])', literal])
  assert.equal(result.exitCode, 0)
  assert.equal(result.stdout.trim(), literal)

  const controller = new AbortController()
  const pending = runProcess(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { signal: controller.signal })
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
})

test('publishes session-owned jobs and requires DSH approval for a draft', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'dsh-zhs-test-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  // Node serves as a fake uv, with "tool" as the script and the remaining CLI arguments unchanged.
  await writeFile(join(dataDir, 'tool'), 'console.log(JSON.stringify(process.argv.slice(2)))')

  const tools = new Map()
  const jobs = []
  let approval = 'rejected'
  const approvalRequests = []
  const ctx = {
    tools: { register: definition => tools.set(definition.name, definition) },
    effect(callback) { callback() },
    approval: {
      request(request) {
        approvalRequests.push(request)
        return Promise.resolve(approval)
      },
    },
    jobs: {
      start(spec) {
        const id = `zhs-listening-${jobs.length}`
        const chunks = []
        const hooks = spec.run({
          id,
          append: text => chunks.push(text),
          updateProgress() {},
        })
        jobs.push({ spec, chunks, hooks })
        return id
      },
    },
  }
  apply(ctx, { dataDir, uvPath: process.execPath })
  assert.deepEqual(inject, ['tools', 'jobs', 'approval'])
  const execute = tools.get('zhs_listening_run').execute
  const exec = { agent: { id: 'test-session' }, callId: 'test-call', signal: new AbortController().signal }

  const preview = await execute({ url: SAMPLE }, exec)
  assert.equal(preview.jobId, 'zhs-listening-0')
  assert.equal(jobs[0].spec.owner, 'test-session')
  assert.equal((await jobs[0].hooks.done).status, 'completed')
  assert.ok(!JSON.parse(jobs[0].chunks.join('')).includes('--save'))
  assert.equal(approvalRequests.length, 0)

  const rejected = await execute({ url: SAMPLE, mode: 'draft' }, exec)
  assert.equal(rejected.status, 'not-approved')
  assert.equal(jobs.length, 1)
  assert.equal(approvalRequests[0].callId, exec.callId)

  approval = 'allowed-once'
  const draft = await execute({ url: SAMPLE, mode: 'draft', export: true }, exec)
  assert.match(draft.exportDirectory, /exports/u)
  assert.equal((await jobs[1].hooks.done).status, 'completed')
  const argv = JSON.parse(jobs[1].chunks.join(''))
  assert.ok(argv.includes('--save'))
  assert.ok(argv.includes(draft.exportDirectory))
  assert.ok(!argv.includes('--submit'))
})

test('平台写操作须先明确范围并通过审批，拒绝时不启动 job', async () => {
  const tools = new Map()
  const reasons = []
  let started = 0
  let decision = 'rejected'
  apply({
    tools: { register: t => tools.set(t.name, t) },
    effect() {},
    approval: { request({ reason }) { reasons.push(reason); return decision } },
    jobs: { start() { return ++started } },
  })
  const exec = { agent: { id: 'test' }, callId: 'test', signal: new AbortController().signal }
  const call = (name, args) => tools.get(name).execute(args, exec)
  for (const args of [{ courses: [1] }, { courses: [1], allowSubmit: false }, { threshold: 85, allowSubmit: true }]) {
    await assert.rejects(call('zhs_homework', args))
  }
  assert.equal(reasons.length, 0)
  for (const [name, args, expected] of [
    ['zhs_homework', { courses: [123], allowSubmit: true }, /123.*提交/],
    ['zhs_play', { courses: [1] }, /进度/],
    ['zhs_exam', { courses: [1] }, /不交卷/],
    ['zhs_exam', { courses: [1], allowSubmit: true }, /不可撤销/],
    ['zhs_paper', { action: 'save', answers: 'a.json' }, /写入答案/],
    ['zhs_paper', { action: 'save', answers: 'a.json', name: '单测', redo: true, submit: true }, /单测.*重置.*提交/],
  ]) {
    assert.equal((await call(name, args)).status, 'not-approved')
    assert.match(reasons.at(-1), expected)
  }
  assert.equal(started, 0)
  decision = 'allowed-once'
  assert.equal((await call('zhs_homework', { courses: [123], allowSubmit: true })).status, 'started')
  assert.equal(started, 1)
})

test('判分入口完整解析长 JSON，并且仅在 verbose 时附上所有题目', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), '知到 测试-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  const tools = new Map()
  apply({ tools: { register: t => tools.set(t.name, t) }, effect() {} }, { dataDir, uvPath: process.execPath })
  await writeFile(join(dataDir, 'run'), `
    const questions = [{ label:'1', full:1, got:1, correct:true, options:['a'.repeat(60000)] }]
    console.log(JSON.stringify({status:'ok',total:1,got:1,questions}))
  `)
  const check = tools.get('zhs_listening_check').execute
  const compact = await check({ url: SAMPLE })
  assert.equal(compact.perfect, true)
  assert.equal(compact.questions, undefined)
  const verbose = await check({ url: SAMPLE, verbose: true })
  assert.equal(verbose.questions[0].options[0].length, 60000)
})

test('普通判分只取错题，提供 tried 或 verbose 时保留所有选项', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'zhs-check-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  const tools = new Map()
  apply({ tools: { register: t => tools.set(t.name, t) }, effect() {} }, { dataDir, uvPath: process.execPath })
  await writeFile(join(dataDir, 'run'), `
    const summary = process.argv.includes('--wrong-only')
    const questions = [{label:'2', correct:false, full:1, got:0, options:['one','two']}]
    if (!summary) questions.unshift({label:'1', correct:true, full:1, got:1, options:['a','b']})
    console.log(JSON.stringify({status:'ok',title:summary?'brief':'full',total:2,got:1,questions}))
  `)
  const check = tools.get('zhs_listening_check').execute
  const brief = await check({ url: SAMPLE })
  assert.equal(brief.title, 'brief')
  assert.equal(brief.got, 1)
  const tried = await check({ url: SAMPLE, tried: { 1: ['a'] } })
  assert.deepEqual(tried.candidates, { 1: ['b'] })
  const full = await check({ url: SAMPLE, verbose: true })
  assert.equal(full.questions.length, 2)
  assert.deepEqual(brief.wrongDetails, full.wrongDetails)
})

test('本地复用答案无需拉取后端和额外依赖', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'zhs-reuse-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  await writeFile(join(dataDir, 'run'), 'console.log(JSON.stringify(process.argv.slice(2)))')
  const tools = new Map()
  const chunks = []
  let done
  apply({
    tools: { register: t => tools.set(t.name, t) }, effect() {},
    jobs: { start(spec) {
      done = spec.run({ updateProgress() {}, append: chunk => chunks.push(chunk) }).done
      return 'reuse'
    } },
  }, { dataDir, uvPath: process.execPath })
  const result = await tools.get('zhs_paper').execute(
    { action: 'reuse', answers: 'old.json', papers: 'new.json' },
    { agent: { id: 'test' }, callId: 'test', signal: new AbortController().signal },
  )
  assert.equal((await done).status, 'completed')
  const args = JSON.parse(chunks.join(''))
  assert.equal(args.some(v => v.startsWith('--with')), false)
  assert.ok(args.some(v => v.endsWith('reuse_answers.py')))
  assert.equal(args.at(-1), result.out)
})
