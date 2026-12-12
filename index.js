import { backendArgs, listeningArgs, readConfig, runListening, runProcess, status } from './runner.js'
import { buildRedoPlan, remainingCandidates } from './lib/grade.js'
import { parseAnswer, verifyAnswer } from './lib/answer.js'
import { toWav, transcribeWavs } from './lib/local-asr.js'
import {
  cacheExportArgs,
  cacheImportArgs,
  examArgs,
  fetchArgs,
  homeworkArgs,
  needsApproval,
  playArgs,
} from './lib/tasks.js'

export const name = 'dsh-zhs-listening'
export const inject = ['tools', 'jobs', 'approval']

const TOOL = {
  status: 'zhs_listening_status',
  run: 'zhs_listening_run',
  check: 'zhs_listening_check',
  transcribe: 'zhs_listening_transcribe',
  play: 'zhs_play',
  homework: 'zhs_homework',
  exam: 'zhs_exam',
  fetch: 'zhs_fetch',
  cache: 'zhs_cache',
}

const output = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
}

export function apply(ctx, rawConfig = {}) {
  const config = readConfig(rawConfig)
  let running = null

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
      outputLimitBytes: 24_000,
      run(job) {
        if (running) throw new Error('已有知到任务在运行。')
        const controller = new AbortController()
        running = controller
        job.updateProgress('正在准备知到任务')
        const done = runListening(config, { argv }, controller.signal, chunk => {
          job.append(chunk, { channel: 'stdout' })
        }).catch(error => {
          if (controller.signal.aborted) return { status: 'killed', detail: '已取消知到任务。' }
          if (error.name === 'TimeoutError') return { status: 'failed', detail: '知到任务运行超时。' }
          if (error.code === 'ENOENT') return { status: 'failed', detail: '找不到 uv，请检查 DSH 的 PATH。' }
          return { status: 'failed', detail: '无法运行知到命令，请检查运行目录和依赖。' }
        }).finally(() => {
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
    description: '查看知到工具的运行目录、uv、配置、本地登录文件、本地转写环境和当前任务状态。',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output,
    async execute() {
      return { ...(await status(config)), busy: Boolean(running) }
    },
  })

  // ---------- 听力作业 ----------

  ctx.tools.register({
    name: TOOL.run,
    description: '处理一份知到听力作业。inspect 读取题目和音频，preview 转写并给出答案依据，draft 经确认后暂存草稿（不提交）。返回 jobId，用 job_output 读取进度。',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: '从已登录的知到网页版复制的作业答题页链接' },
        mode: { type: 'string', enum: ['inspect', 'preview', 'draft'], description: '默认为 preview' },
        export: { type: 'boolean', description: '导出 questions.json 和音频文件到运行目录' },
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
    description: '读取平台逐题判分：给出得分、错题号、剩余重做机会。传入 tried 可让插件用排除法列出还没试过的选项。',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: '作业答题页链接' },
        tried: {
          type: 'object',
          description: '可选：{ 题号: ["已试过的选项内容", ...] }',
          additionalProperties: { type: 'array', items: { type: 'string' } },
        },
      },
      required: ['url'],
      additionalProperties: false,
    },
    output,
    async execute(args) {
      return runCheck(config, args.url, args.tried ?? {})
    },
  })

  ctx.tools.register({
    name: TOOL.transcribe,
    description: '用本地 faster-whisper 转写音频（云端转写不可用时的兜底）。自动先转成 16kHz 单声道 WAV。',
    parameters: {
      type: 'object',
      properties: {
        files: { type: 'array', items: { type: 'string' }, description: '本机音频文件绝对路径列表' },
        model: { type: 'string', description: 'whisper 模型规格，默认用配置里的 asrModel' },
      },
      required: ['files'],
      additionalProperties: false,
    },
    output,
    async execute(args) {
      const wavs = []
      for (const file of args.files ?? []) {
        const base = String(file).replace(/\.[^.]+$/u, '')
        wavs.push(await toWav(config, config.ffmpegPath, file, `${base}.16k.wav`))
      }
      const texts = await transcribeWavs(config, wavs, { model: args.model || config.asrModel })
      return { wavs, texts }
    },
  })

  // ---------- 刷课 ----------

  ctx.tools.register({
    name: TOOL.play,
    description: '刷知到/Hike/AI 课程视频。可用 courses（课程 ID 列表）、url（课程页链接）或 aiCourse + aiClass 指定课程。返回 jobId。',
    parameters: {
      type: 'object',
      properties: {
        courses: { type: 'array', items: { type: 'integer' }, description: '课程 ID 列表' },
        url: { type: 'string', description: '课程页链接，自动解析课程 ID' },
        type: { type: 'string', enum: ['zhidao', 'hike', 'ai', 'auto'], description: '课程类型，默认 auto' },
        aiCourse: { type: 'integer', description: 'AI 课程的 courseId' },
        aiClass: { type: 'integer', description: 'AI 课程的 classId' },
        speed: { type: 'number', description: '播放倍速，1 到 2' },
        limit: { type: 'integer', description: '每门课程时间限制（分钟，0 为不限）' },
        learnOptional: { type: 'boolean', description: 'AI 课程是否学习选学资源' },
        proxy: { type: 'string', description: '代理地址' },
      },
      additionalProperties: false,
    },
    output,
    async execute(args, exec) {
      return startJob({
        exec,
        argv: backendArgs(...playArgs(args)),
        label: '知到刷课',
        kind: 'zhs-play',
      })
    },
  })

  // ---------- 作业 ----------

  ctx.tools.register({
    name: TOOL.homework,
    description: '自动做知到/AI 课程作业。默认只答题不主动提交，allowSubmit 为 true 时才会按阈值重做并提交（需审批）。',
    parameters: {
      type: 'object',
      properties: {
        courses: { type: 'array', items: { type: 'integer' }, description: '课程 ID 列表' },
        url: { type: 'string', description: '作业链接，自动解析' },
        type: { type: 'string', enum: ['zhidao', 'ai', 'auto'], description: '课程类型' },
        aiCourse: { type: 'integer', description: 'AI 课程 courseId' },
        aiClass: { type: 'integer', description: 'AI 课程 classId' },
        noAi: { type: 'boolean', description: '不使用 AI 模型（随机作答）' },
        noQuestionBank: { type: 'boolean', description: '不查询题库' },
        threshold: { type: 'integer', description: '满分阈值百分比 0-100' },
        maxSubmit: { type: 'integer', description: '最大提交次数' },
        allowSubmit: { type: 'boolean', description: '允许提交与重做（写操作，需审批）' },
        proxy: { type: 'string', description: '代理地址' },
      },
      additionalProperties: false,
    },
    output,
    async execute(args, exec) {
      return startJob({
        exec,
        argv: backendArgs(...homeworkArgs(args)),
        label: '知到作业',
        kind: 'zhs-homework',
        approvalReason: needsApproval('homework', args)
          ? '自动答题后会按阈值重做并提交这份作业。'
          : undefined,
      })
    },
  })

  // ---------- 考试 ----------

  ctx.tools.register({
    name: TOOL.exam,
    description: '处理知到/AI 课程考试。默认只答题不交卷，allowSubmit 为 true 时才会提交（需审批，交卷不可撤销）。',
    parameters: {
      type: 'object',
      properties: {
        courses: { type: 'array', items: { type: 'integer' }, description: '课程 ID 列表' },
        url: { type: 'string', description: '考试链接，自动解析' },
        type: { type: 'string', enum: ['zhidao', 'ai', 'auto'], description: '课程类型' },
        aiCourse: { type: 'integer', description: 'AI 课程 courseId' },
        aiClass: { type: 'integer', description: 'AI 课程 classId' },
        noQuestionBank: { type: 'boolean', description: '不查询题库' },
        allowSubmit: { type: 'boolean', description: '答题后交卷（写操作，需审批）' },
        proxy: { type: 'string', description: '代理地址' },
      },
      additionalProperties: false,
    },
    output,
    async execute(args, exec) {
      return startJob({
        exec,
        argv: backendArgs(...examArgs(args)),
        label: '知到考试',
        kind: 'zhs-exam',
        approvalReason: needsApproval('exam', args) ? '答题后会直接交卷，交卷不可撤销。' : undefined,
      })
    },
  })

  // ---------- 数据与缓存 ----------

  ctx.tools.register({
    name: TOOL.fetch,
    description: '获取课程数据（课程列表 / 作业列表），用于查看当前账号有哪些课和待办作业。',
    parameters: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ['all', 'course', 'homework'], description: '数据类型，默认 all' },
        proxy: { type: 'string', description: '代理地址' },
      },
      additionalProperties: false,
    },
    output,
    async execute(args, exec) {
      return startJob({
        exec,
        argv: backendArgs(...fetchArgs(args)),
        label: '获取知到课程数据',
        kind: 'zhs-fetch',
      })
    },
  })

  ctx.tools.register({
    name: TOOL.cache,
    description: '题库缓存管理：export 把某门课的题目缓存导出为 JSON，import 导入 JSON 文件。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['export', 'import'], description: '操作类型' },
        course: { type: 'integer', description: 'export 时的课程 ID' },
        type: { type: 'string', enum: ['zhidao', 'ai', 'auto'], description: 'export 时的课程类型' },
        output: { type: 'string', description: 'export 的输出目录' },
        files: { type: 'array', items: { type: 'string' }, description: 'import 的 JSON 文件路径' },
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
        argv: backendArgs(...argv),
        label: `题库缓存 ${args.action}`,
        kind: 'zhs-cache',
      })
    },
  })
}

/** 跑判分核对脚本，整理成重做计划。 */
async function runCheck(config, url, tried) {
  const script = new URL('./scripts/check_homework.py', import.meta.url).pathname
  const local = script.replace(/^\/(?=[A-Za-z]:)/u, '')
  const argv = [
    'run', '--python', '3.13', '--no-project',
    '--with', 'httpx', '--with', 'pydantic', '--with', 'typer', '--with', 'loguru',
    '--with', 'pycryptodome', '--with', 'tomli-w', '--with', 'beautifulsoup4', '--with', 'lxml',
    'python', local, '--url', url,
  ]
  const result = await runProcess(config.uvPath, argv, {
    cwd: config.dataDir,
    signal: AbortSignal.timeout(config.timeoutSeconds * 1000),
  })
  let payload
  try {
    payload = JSON.parse(result.stdout)
  } catch {
    return {
      status: 'error',
      detail: '核对脚本未返回可解析的 JSON，请确认已登录且依赖可安装。',
      raw: result.stdout.slice(-800),
      diagnostic: result.diagnostic,
    }
  }
  if (payload.status !== 'ok') return payload

  const grades = (payload.questions ?? []).map(q => ({
    label: q.label,
    full: q.full,
    got: q.score,
    correct: q.correct,
  }))
  const plan = buildRedoPlan(grades, { remainingRedos: payload.remainingRedos ?? 0 })
  const candidates = {}
  for (const [label, texts] of Object.entries(tried)) {
    const question = (payload.questions ?? []).find(q => q.label === label)
    if (!question) continue
    const options = (question.options ?? []).map(text => ({ text }))
    candidates[label] = remainingCandidates(options, texts).map(o => o.text)
  }
  return {
    status: 'ok',
    title: payload.title,
    score: { total: payload.total, got: payload.got, perfect: payload.total > 0 && payload.got >= payload.total },
    plan: plan.text,
    wrong: plan.summary.wrong,
    questions: payload.questions,
    candidates,
  }
}

export { parseAnswer, verifyAnswer }
