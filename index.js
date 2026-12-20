import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { backendArgs, backendDependencyArgs, listeningArgs, readConfig, runListening, runProcess, status } from './runner.js'
import { compactCheckResult } from './lib/grade.js'
import { debugFilter } from './lib/logs.js'
import { LOGIN_METHODS, runLogin } from './lib/login.js'
import { parseAnswer, verifyAnswer } from './lib/answer.js'
import { toWav, transcribeWavs } from './lib/local-asr.js'
import {
  CACHE_TYPES,
  COURSE_TYPES,
  FETCH_TYPES,
  HOMEWORK_TYPES,
  cacheExportArgs,
  cacheImportArgs,
  examArgs,
  fetchArgs,
  homeworkArgs,
  playArgs,
  positiveInt,
  targetLabel,
} from './lib/tasks.js'

const scripts = fileURLToPath(new URL('./scripts/', import.meta.url))

export const name = 'dsh-zhs-listening'
export const inject = ['tools', 'jobs', 'approval']

const TOOL = {
  status: 'zhs_listening_status',
  login: 'zhs_login',
  run: 'zhs_listening_run',
  check: 'zhs_listening_check',
  transcribe: 'zhs_listening_transcribe',
  play: 'zhs_play',
  homework: 'zhs_homework',
  exam: 'zhs_exam',
  fetch: 'zhs_fetch',
  cache: 'zhs_cache',
  captcha: 'zhs_captcha',
  paper: 'zhs_paper',
}

// 保持插件参数和命令行校验使用同一组枚举。
function targetProperties(urlDescription, types = HOMEWORK_TYPES) {
  return {
    courses: { type: 'array', items: { type: 'integer' }, description: '课程ID' },
    url: { type: 'string', description: urlDescription },
    type: { type: 'string', enum: [...types] },
    aiCourse: { type: 'integer', description: '与aiClass同传' },
    aiClass: { type: 'integer' },
  }
}

const output = {
  schema: { type: 'object', additionalProperties: true },
  // 紧凑 JSON：省掉缩进和换行，模型上下文的 token 更少
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
}

export function apply(ctx, rawConfig = {}) {
  const config = readConfig(rawConfig)
  let running = null
  let login = null

  ctx.effect(() => () => running?.abort(), 'zhs-process')

  /** 统一的后台任务入口：校验 -> 审批 -> 起 job。 */
  async function startJob({ exec, argv, label, kind, approvalReason }) {
    const agent = exec.agent
    if (!agent) throw new Error('请从 DSH 会话发起这项任务。')
    exec.signal.throwIfAborted()
    if (running) throw new Error('已有知到任务在运行。请等待结束后再开始。')

    if (approvalReason) {
      const decision = await ctx.approval.request({
        agent,
        toolName: label,
        callId: exec.callId,
        reason: approvalReason,
        signal: exec.signal,
      })
      exec.signal.throwIfAborted()
      if (decision !== 'allowed-once') return { status: 'not-approved' }
    }

    const jobId = await ctx.jobs.start({
      kind,
      label,
      owner: agent.id,
      toolCall: { callId: exec.callId, rootCallId: exec.rootCallId ?? exec.callId },
      outputLimitBytes: 10_000,
      run(job) {
        if (running) throw new Error('已有知到任务在运行。')
        const controller = new AbortController()
        running = controller
        job.updateProgress('正在准备知到任务')
        // 后端的答题进度主要走 stderr（loguru 控制台），必须一并接出来，
        // 否则宿主只能看到 stdout 的空行，表现为「看不到答题情况」。
        // DEBUG 行是噪声，不进 job 输出，省 token。
        const stderr = debugFilter({ compact: config.compactLogs })
        const done = runListening(config, { argv }, controller.signal, chunk => {
          job.append(chunk, { channel: 'stdout' })
        }, chunk => {
          stderr.feed(chunk, line => job.append(line, { channel: 'stderr' }))
        }).catch(error => {
          if (controller.signal.aborted) return { status: 'killed', detail: '已取消知到任务。' }
          if (error.name === 'TimeoutError') return { status: 'failed', detail: '知到任务运行超时。' }
          if (error.code === 'ENOENT') return { status: 'failed', detail: '找不到 uv，请检查 DSH 的 PATH。' }
          return { status: 'failed', detail: '无法运行知到命令，请检查运行目录和依赖。' }
        }).finally(() => {
          stderr.flush(line => job.append(line, { channel: 'stderr' }))
          if (running === controller) running = null
        })
        return { cancel: () => controller.abort(), done }
      },
    })
    return { status: 'started', jobId }
  }

  // ---------- 环境与登录 ----------

  ctx.tools.register({
    name: TOOL.status,
    description: '知到环境、登录及任务状态。',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output,
    async execute() {
      return { ...(await status(config)), busy: Boolean(running), login }
    },
  })

  ctx.tools.register({
    name: TOOL.login,
    description: '知到登录。勿在对话中传密码或Cookie。',
    parameters: {
      type: 'object',
      properties: {
        method: { type: 'string', enum: LOGIN_METHODS, description: '默认qr扫码，session验会话，auto失效转扫码，password用本机凭据' },
        timeoutSeconds: { type: 'integer', minimum: 30, maximum: 600, description: '默认180秒' },
      },
      additionalProperties: false,
    },
    output,
    async execute(args) {
      if (running) throw new Error('已有知到任务在运行。请等待结束后再开始。')
      const controller = new AbortController()
      const { ready, done } = runLogin(config, args, controller.signal, state => {
        login = state
      })
      running = controller
      done.finally(() => {
        if (running === controller) running = null
      })
      return ready
    },
  })

  // ---------- 听力作业 ----------

  ctx.tools.register({
    name: TOOL.run,
    description: '听力作业。inspect读题，preview转写并给依据（默认），draft审批后暂存。用job_output查进度。',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: '作业答题页链接' },
        mode: { type: 'string', enum: ['inspect', 'preview', 'draft'] },
        export: { type: 'boolean', description: '导出题目JSON和音频' },
      },
      required: ['url'],
      additionalProperties: false,
    },
    output,
    async execute(args, exec) {
      const request = listeningArgs(config, args)
      return startJob({
        exec,
        argv: request.argv,
        label: `知到听力练习 (${request.mode})`,
        kind: 'zhs-listening',
        approvalReason: request.mode === 'draft' ? '用有听力原文依据的答案更新这份知到作业草稿。' : undefined,
      }).then(result => ({ ...result, mode: request.mode, exportDirectory: request.exportDir }))
    },
  })

  ctx.tools.register({
    name: TOOL.check,
    description: '查得分、错题及剩余次数。传tried可查剩余选项。',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: '作业答题页链接' },
        tried: {
          type: 'object',
          description: '题号映射到已试选项文本列表',
          additionalProperties: { type: 'array', items: { type: 'string' } },
        },
        verbose: { type: 'boolean', description: '附全部题目明细' },
      },
      required: ['url'],
      additionalProperties: false,
    },
    output,
    async execute(args) {
      return runCheck(config, args.url, args.tried ?? {}, args.verbose === true)
    },
  })

  ctx.tools.register({
    name: TOOL.transcribe,
    description: '本地Whisper转写，自动转WAV。',
    parameters: {
      type: 'object',
      properties: {
        files: { type: 'array', items: { type: 'string' }, description: '音频绝对路径' },
        model: { type: 'string', description: '默认用asrModel' },
      },
      required: ['files'],
      additionalProperties: false,
    },
    output,
    async execute(args) {
      if (!args.files?.length) throw new Error('请提供音频文件。')
      const root = join(config.asrDir, 'wav')
      await mkdir(root, { recursive: true })
      const dir = await mkdtemp(join(root, 'batch-'))
      const wavs = []
      for (const file of args.files) {
        wavs.push(await toWav(config, config.ffmpegPath, file, join(dir, wavs.length + '.16k.wav')))
      }
      const texts = await transcribeWavs(config, wavs, { model: args.model || config.asrModel })
      return { wavs, texts }
    },
  })

  // ---------- 刷课 ----------

  ctx.tools.register({
    name: TOOL.play,
    description: '播放课程并上报进度，需审批。课程ID、链接或AI参数三选一。',
    parameters: {
      type: 'object',
      properties: {
        ...targetProperties('课程链接', COURSE_TYPES),
        speed: { type: 'number', description: '倍速1至2' },
        limit: { type: 'integer', description: '每课分钟数，0不限' },
        learnOptional: { type: 'boolean', description: '包含AI选学资源' },
        proxy: { type: 'string' },
      },
      additionalProperties: false,
    },
    output,
    async execute(args, exec) {
      return startJob({
        exec,
        argv: backendArgs(config.backend, ...playArgs(args)),
        label: '知到刷课',
        kind: 'zhs-play',
        approvalReason: targetLabel(args) + ' 将上报学习进度。',
      })
    },
  })

  // ---------- 作业 ----------

  ctx.tools.register({
    name: TOOL.homework,
    description: '作业会提交且可能重做，需allowSubmit=true及审批。预览用zhs_listening_run。',
    parameters: {
      type: 'object',
      properties: {
        ...targetProperties('作业链接'),
        noAi: { type: 'boolean', description: '禁用AI，随机作答' },
        noQuestionBank: { type: 'boolean', description: '不查询题库' },
        threshold: { type: 'integer', description: '阈值0至100%' },
        maxSubmit: { type: 'integer', description: '重做上限，0不限且仍提交' },
        allowSubmit: { type: 'boolean' },
        proxy: { type: 'string' },
      },
      additionalProperties: false,
    },
    output,
    async execute(args, exec) {
      return startJob({
        exec,
        argv: backendArgs(config.backend, ...homeworkArgs(args)),
        label: '知到作业',
        kind: 'zhs-homework',
        approvalReason: targetLabel(args) + ' 的作业会提交，可能重置已有成绩并按阈值反复重做。',
      })
    },
  })

  // ---------- 考试 ----------

  ctx.tools.register({
    name: TOOL.exam,
    description: '考试需审批，可能开考并保存。仅allowSubmit=true时交卷，不可撤销。',
    parameters: {
      type: 'object',
      properties: {
        ...targetProperties('考试链接'),
        noQuestionBank: { type: 'boolean', description: '不查询题库' },
        materialCache: { type: 'string', description: '可选：已核对的材料转写JSON，按父题文件名匹配' },
        allowSubmit: { type: 'boolean' },
        proxy: { type: 'string' },
      },
      additionalProperties: false,
    },
    output,
    async execute(args, exec) {
      const argv = examArgs(args)
      if (config.transcriptionModel) argv.push('--transcription-model', config.transcriptionModel)
      return startJob({
        exec,
        argv: backendArgs(config.backend, ...argv),
        label: '知到考试',
        kind: 'zhs-exam',
        approvalReason: targetLabel(args) + ' 可能开考并保存答案。' +
          (args.allowSubmit === true ? '答题后将直接交卷，交卷不可撤销。' : '本次不交卷。'),
      })
    },
  })

  ctx.tools.register({
    name: TOOL.captcha,
    description: '配置验证码处理。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['enable', 'disable'] },
        fp: { type: 'string', description: '设备指纹，默认读本地Cookie' },
        apiKey: { type: 'string', description: '点选识图密钥' },
        baseUrl: { type: 'string', description: '识图接口' },
        model: { type: 'string', description: '识图模型' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output,
    async execute(args) {
      const local = join(scripts, 'enable_captcha.py')
      const argv = ['run', '--python', '3.13', '--no-project', 'python', local,
        '--workdir', config.dataDir]
      if (args.action === 'disable') {
        argv.push('--disable')
      } else {
        if (args.fp) argv.push('--fp', args.fp)
        else argv.push('--from-cookies', join(config.dataDir, '.zhs', 'cookies.json'))
        if (args.apiKey) argv.push('--api-key', args.apiKey)
        if (args.baseUrl) argv.push('--base-url', args.baseUrl)
        if (args.model) argv.push('--model', args.model)
      }
      const result = await runProcess(config.uvPath, argv, {
        cwd: config.dataDir,
        signal: AbortSignal.timeout(120_000),
      })
      try {
        return JSON.parse(result.stdout)
      } catch {
        return { status: 'error', detail: '配置脚本未返回 JSON。', raw: result.stdout.slice(-500) }
      }
    },
  })

  // ---------- 作业流水线 ----------

  ctx.tools.register({
    name: TOOL.paper,
    description: '作业dump导出题目，save审批后按文本保存，reuse复用答案。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['dump', 'save', 'reuse'] },
        course: { type: 'integer', description: 'dump/save课程ID' },
        examId: { type: 'string', description: '作业ID，需name' },
        name: { type: 'string', description: '作业名，dump必填，save省略则处理全部' },
        answers: { type: 'string', description: 'save/reuse答案JSON路径' },
        papers: { type: 'string', description: 'reuse题目JSON路径' },
        out: { type: 'string', description: '输出目录或文件' },
        download: { type: 'boolean', description: 'dump下载音频' },
        submit: { type: 'boolean', description: 'save后提交' },
        redo: { type: 'boolean', description: 'save前重置' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output,
    async execute(args, exec) {
      const scope = []
      if (args.course !== undefined) scope.push('--course', String(positiveInt(args.course, 'course')))
      if (args.examId !== undefined) {
        if (!args.examId.trim() || !args.name?.trim()) throw new Error('指定 examId 时请同时提供作业名。')
        scope.push('--exam-id', args.examId)
      }
      // reuse 只读本地 JSON，仅需 Python 标准库，不下载后端及其依赖。
      const dependencies = args.action === 'reuse' ? [] : [
        ...backendDependencyArgs(config.backend), '--with', 'httpx', '--with', 'opencv-python-headless', '--with', 'numpy',
      ]
      const py = (name, extra) => ['run', '--python', '3.13', '--no-project',
        ...dependencies, 'python', join(scripts, name), ...extra]

      let argv
      let out = args.out
      if (args.name !== undefined && !args.name.trim()) throw new Error('作业名称不能为空。')
      if (args.action === 'dump') {
        if (!args.name) throw new Error('dump 需要 name。')
        argv = py('dump_paper.py', ['--name', args.name, ...scope, ...(args.out ? ['--out', args.out] : []),
          ...(args.download ? ['--download'] : [])])
      } else if (args.action === 'save') {
        if (!args.answers) throw new Error('save 需要 answers 路径。')
        argv = py('save_answers.py', ['--answers', args.answers, ...scope,
          ...(args.name ? ['--only', args.name] : []),
          ...(args.submit ? ['--submit'] : []), ...(args.redo ? ['--redo'] : [])])
      } else {
        if (!args.answers || !args.papers) throw new Error('reuse 需要 answers 与 papers。')
        // 结果写到文件，不把整份答案 JSON 打到 stdout（那会进模型上下文）
        out = args.out || join(config.dataDir, 'exports', `reuse-${randomUUID()}.json`)
        argv = py('reuse_answers.py', ['--answers', args.answers, '--papers', args.papers, '--out', out])
      }

      const scopeLabel = [args.course && '课程 ' + args.course, args.name || '文件中的全部作业', args.examId]
        .filter(Boolean).join(' / ')
      const actions = [args.redo && '重置', '写入答案', args.submit && '提交'].filter(Boolean).join('、')
      const started = await startJob({
        exec,
        argv,
        label: `作业流水线 ${args.action}`,
        kind: 'zhs-paper',
        approvalReason: args.action === 'save' ? scopeLabel + ' 将执行以下操作：' + actions + '。' : undefined,
      })
      return out ? { ...started, out } : started
    },
  })

  // ---------- 数据与缓存 ----------

  ctx.tools.register({
    name: TOOL.fetch,
    description: '列出课程或作业，默认全部。',
    parameters: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: [...FETCH_TYPES] },
        proxy: { type: 'string' },
      },
      additionalProperties: false,
    },
    output,
    async execute(args, exec) {
      return startJob({
        exec,
        argv: backendArgs(config.backend, ...fetchArgs(args)),
        label: '获取知到课程数据',
        kind: 'zhs-fetch',
      })
    },
  })

  ctx.tools.register({
    name: TOOL.cache,
    description: '导入或导出题库JSON。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['export', 'import'] },
        course: { type: 'integer', description: '导出课程ID' },
        type: { type: 'string', enum: [...CACHE_TYPES] },
        output: { type: 'string', description: '导出目录' },
        files: { type: 'array', items: { type: 'string' }, description: '导入文件路径' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output,
    async execute(args, exec) {
      const argv = args.action === 'export'
        ? cacheExportArgs(args)
        : cacheImportArgs(args)
      return startJob({
        exec,
        argv: backendArgs(config.backend, ...argv),
        label: `题库缓存 ${args.action}`,
        kind: 'zhs-cache',
      })
    },
  })
}

/** 跑判分核对脚本，整理成重做计划。 */
async function runCheck(config, url, tried, verbose = false) {
  const local = join(scripts, 'check_homework.py')
  await mkdir(config.dataDir, { recursive: true, mode: 0o700 })
  const argv = [
    'run', '--python', '3.13', '--no-project',
    ...backendDependencyArgs(config.backend),
    'python', local, '--url', url,
  ]
  // 只有详细模式和排除法可能需要答对题目的选项。
  if (!verbose && !Object.keys(tried).length) argv.push('--wrong-only')
  const result = await runProcess(config.uvPath, argv, {
    cwd: config.dataDir,
    signal: AbortSignal.timeout(config.timeoutSeconds * 1000),
    fullOutput: true,
  })
  let payload
  try {
    payload = JSON.parse(result.stdout)
  } catch {
    return {
      status: 'error',
      detail: '核对脚本未返回可解析的 JSON，请确认已登录且依赖可安装。',
      diagnostic: result.diagnostic,
    }
  }
  if (payload.status !== 'ok') return payload

  return compactCheckResult(payload, tried, verbose)
}

export { parseAnswer, verifyAnswer }
