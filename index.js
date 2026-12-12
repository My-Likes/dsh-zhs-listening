import { listeningArgs, readConfig, runListening, status } from './runner.js'
import { buildRedoPlan, remainingCandidates } from './lib/grade.js'
import { parseAnswer, verifyAnswer } from './lib/answer.js'
import { toWav, transcribeWavs } from './lib/local-asr.js'

export const name = 'dsh-zhs-listening'
export const inject = ['tools', 'jobs', 'approval']

const STATUS_TOOL = 'zhs_listening_status'
const RUN_TOOL = 'zhs_listening_run'
const CHECK_TOOL = 'zhs_listening_check'
const TRANSCRIBE_TOOL = 'zhs_listening_transcribe'

const output = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
}

export function apply(ctx, rawConfig = {}) {
  const config = readConfig(rawConfig)
  let running = null

  ctx.effect(() => () => running?.abort(), 'zhs-listening-process')

  ctx.tools.register({
    name: STATUS_TOOL,
    description: '查看知到听力插件的运行目录、uv、配置、本地登录文件和本地转写环境状态。',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output,
    async execute() {
      return { ...(await status(config)), busy: Boolean(running) }
    },
  })

  ctx.tools.register({
    name: RUN_TOOL,
    description: '处理你指定的一份知到听力作业。inspect 读取题目和音频，preview 用已配置的接口转写并给出答案依据，draft 经你确认后暂存。返回可用 job_output 读取、job_kill 取消的后台任务。',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: '从已登录的知到网页版复制的作业答题页链接' },
        mode: { type: 'string', enum: ['inspect', 'preview', 'draft'], description: '默认为 preview' },
        export: { type: 'boolean', description: '导出 questions.json 和音频文件到本机运行目录' },
      },
      required: ['url'],
      additionalProperties: false,
    },
    output,
    async execute(args, exec) {
      const request = listeningArgs(config, args)
      const agent = exec.agent
      if (!agent) throw new Error('请从 DSH 会话发起这项任务。')
      exec.signal.throwIfAborted()
      if (running) throw new Error('已有知到听力任务在运行。请等待结束后再开始。')
      if (request.mode === 'draft') {
        const decision = await ctx.approval.request({
          agent,
          toolName: RUN_TOOL,
          callId: exec.callId,
          reason: '用有听力原文依据的答案更新这份知到作业草稿。',
          signal: exec.signal,
        })
        exec.signal.throwIfAborted()
        if (decision !== 'allowed-once') return { status: 'draft-not-approved' }
      }

      const jobId = await ctx.jobs.start({
        kind: 'zhs-listening',
        label: `知到听力练习 (${request.mode})`,
        owner: agent.id,
        toolCall: { callId: exec.callId, rootCallId: exec.rootCallId ?? exec.callId },
        outputLimitBytes: 24_000,
        run(job) {
          if (running) throw new Error('已有知到听力任务在运行。')
          const controller = new AbortController()
          running = controller
          job.updateProgress('正在读取知到作业')
          const done = runListening(config, request, controller.signal, chunk => {
            job.append(chunk, { channel: 'stdout' })
          }).catch(error => {
            if (controller.signal.aborted) return { status: 'killed', detail: '已取消知到听力任务。' }
            if (error.name === 'TimeoutError') return { status: 'failed', detail: '知到听力任务运行超时。' }
            if (error.code === 'ENOENT') return { status: 'failed', detail: '找不到 uv，请检查 DSH 的 PATH。' }
            return { status: 'failed', detail: '无法运行知到命令，请检查运行目录和依赖。' }
          }).finally(() => {
            if (running === controller) running = null
          })
          return { cancel: () => controller.abort(), done }
        },
      })
      return { status: 'started', jobId, mode: request.mode, exportDirectory: request.exportDir }
    },
  })

  ctx.tools.register({
    name: CHECK_TOOL,
    description: '用平台逐题判分核对一份作业：给出得分、错题号、剩余重做机会和重做建议。需要在本地已登录知到（zhs login）。',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: '作业答题页链接' },
        tried: {
          type: 'object',
          description: '可选：{ 题号: ["已试过的选项内容", ...] }，用于排除法给出剩余候选',
          additionalProperties: { type: 'array', items: { type: 'string' } },
        },
      },
      required: ['url'],
      additionalProperties: false,
    },
    output,
    async execute(args) {
      const url = args.url
      const result = await runCheck(config, url, args.tried ?? {})
      return result
    },
  })

  ctx.tools.register({
    name: TRANSCRIBE_TOOL,
    description: '用本地 faster-whisper 转写音频（云端转写不可用时的兜底）。先把音频转成 16kHz 单声道 WAV 再识别。',
    parameters: {
      type: 'object',
      properties: {
        files: { type: 'array', items: { type: 'string' }, description: '本机音频文件绝对路径列表' },
        model: { type: 'string', description: 'whisper 模型，默认 small.en' },
      },
      required: ['files'],
      additionalProperties: false,
    },
    output,
    async execute(args) {
      const wavs = []
      for (const file of args.files ?? []) {
        const base = file.replace(/\.[^.]+$/u, '')
        wavs.push(await toWav(config, config.ffmpegPath, file, `${base}.16k.wav`))
      }
      const texts = await transcribeWavs(config, wavs, { model: args.model || config.asrModel })
      return { wavs, texts }
    },
  })
}

/**
 * 判分核对：跑 scripts/check_homework.py 读取平台逐题得分，再整理成重做计划。
 */
async function runCheck(config, url, tried) {
  const { runProcess } = await import('./runner.js')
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
