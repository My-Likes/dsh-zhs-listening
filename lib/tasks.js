// 任务执行器：把 zhs 后端的各个子命令包装成可校验的参数 + 后台任务。
//
// 设计原则：
// 1. 所有会写平台数据的操作（提交作业、交卷）默认关闭，需显式开启并走审批
// 2. 参数在这里集中校验，避免把用户输入直接拼进 argv
// 3. 命令一律用 argv 数组传递，不经过 shell

export const COURSE_TYPES = ['zhidao', 'hike', 'ai', 'auto']
export const HOMEWORK_TYPES = ['zhidao', 'ai', 'auto']
export const FETCH_TYPES = ['all', 'course', 'homework']
export const CACHE_TYPES = ['zhidao', 'ai', 'auto']

const ZHS_COURSE_URL = /^https?:\/\/[^/\s]+\.[^/\s]+/u

/** 校验正整数（课程 ID 之类）。 */
export function positiveInt(value, field) {
  const number = Number(value)
  if (!Number.isSafeInteger(number) || number <= 0) {
    throw new Error(`${field} 必须是正整数。`)
  }
  return number
}

/** 校验取值范围。 */
export function oneOf(value, allowed, field) {
  if (value === undefined || value === null) return undefined
  if (!allowed.includes(value)) {
    throw new Error(`${field} 必须是 ${allowed.join('、')} 之一。`)
  }
  return value
}

/** 校验 0-100 的整数。 */
export function percent(value, field) {
  if (value === undefined || value === null) return undefined
  const number = Number(value)
  if (!Number.isInteger(number) || number < 0 || number > 100) {
    throw new Error(`${field} 必须是 0 到 100 之间的整数。`)
  }
  return number
}

/** 校验非负整数。 */
export function nonNegativeInt(value, field) {
  if (value === undefined || value === null) return undefined
  const number = Number(value)
  if (!Number.isSafeInteger(number) || number < 0) {
    throw new Error(`${field} 必须是非负整数。`)
  }
  return number
}

/** 校验播放速度。 */
export function speed(value) {
  if (value === undefined || value === null) return undefined
  const number = Number(value)
  if (!Number.isFinite(number) || number < 1 || number > 2) {
    throw new Error('speed 必须是 1 到 2 之间的数字。')
  }
  return number
}

/** 校验课程 URL，拒绝换行等可注入字符。 */
export function courseUrl(value) {
  if (value === undefined || value === null) return undefined
  const input = String(value).trim()
  if (/[\r\n\t\0]/u.test(input) || !ZHS_COURSE_URL.test(input)) {
    throw new Error('课程链接格式不正确，请粘贴浏览器地址栏的完整链接。')
  }
  return input
}

function pushFlag(argv, flag, value) {
  if (value === undefined || value === null || value === false) return
  if (value === true) {
    argv.push(flag)
    return
  }
  argv.push(flag, String(value))
}

/** 组装 play 命令。 */
export function playArgs(args = {}) {
  const argv = ['play']
  for (const course of args.courses ?? []) {
    argv.push('--course', String(positiveInt(course, 'courses')))
  }
  pushFlag(argv, '--url', courseUrl(args.url))
  pushFlag(argv, '--type', oneOf(args.type, COURSE_TYPES, 'type'))
  if (args.aiCourse !== undefined) argv.push('--ai-course', String(positiveInt(args.aiCourse, 'aiCourse')))
  if (args.aiClass !== undefined) argv.push('--ai-class', String(positiveInt(args.aiClass, 'aiClass')))
  pushFlag(argv, '--speed', speed(args.speed))
  pushFlag(argv, '--limit', nonNegativeInt(args.limit, 'limit'))
  pushFlag(argv, '--learn-optional', args.learnOptional === true ? true : undefined)
  pushFlag(argv, '--proxy', args.proxy)
  if (argv.length === 1) throw new Error('请提供 courses、url 或 aiCourse + aiClass。')
  return argv
}

/**
 * 组装 homework 命令。
 * submit 与 maxSubmit 属于写操作，必须显式 allowSubmit 才生效。
 */
export function homeworkArgs(args = {}) {
  const argv = ['homework']
  for (const course of args.courses ?? []) {
    argv.push('--course', String(positiveInt(course, 'courses')))
  }
  pushFlag(argv, '--type', oneOf(args.type, HOMEWORK_TYPES, 'type'))
  pushFlag(argv, '--url', courseUrl(args.url))
  if (args.aiCourse !== undefined) argv.push('--ai-course', String(positiveInt(args.aiCourse, 'aiCourse')))
  if (args.aiClass !== undefined) argv.push('--ai-class', String(positiveInt(args.aiClass, 'aiClass')))
  pushFlag(argv, '--no-ai', args.noAi === true ? true : undefined)
  pushFlag(argv, '--no-question-bank', args.noQuestionBank === true ? true : undefined)
  pushFlag(argv, '--homework-threshold', percent(args.threshold, 'threshold'))
  pushFlag(argv, '--max-submit', nonNegativeInt(args.maxSubmit, 'maxSubmit'))
  pushFlag(argv, '--proxy', args.proxy)
  if (argv.length === 1) throw new Error('请提供 courses、url 或 aiCourse + aiClass。')
  return argv
}

/**
 * 组装 exam 命令。
 * 后端默认不交卷；只有 allowSubmit 为 true 时才带 --submit。
 */
export function examArgs(args = {}) {
  const argv = ['exam']
  for (const course of args.courses ?? []) {
    argv.push('--course', String(positiveInt(course, 'courses')))
  }
  pushFlag(argv, '--url', courseUrl(args.url))
  pushFlag(argv, '--type', oneOf(args.type, HOMEWORK_TYPES, 'type'))
  if (args.aiCourse !== undefined) argv.push('--ai-course', String(positiveInt(args.aiCourse, 'aiCourse')))
  if (args.aiClass !== undefined) argv.push('--ai-class', String(positiveInt(args.aiClass, 'aiClass')))
  pushFlag(argv, '--submit', args.allowSubmit === true ? true : undefined)
  pushFlag(argv, '--no-question-bank', args.noQuestionBank === true ? true : undefined)
  pushFlag(argv, '--proxy', args.proxy)
  if (argv.length === 1) throw new Error('请提供 courses、url 或 aiCourse + aiClass。')
  return argv
}

/** 组装 fetch 命令。 */
export function fetchArgs(args = {}) {
  const argv = ['fetch']
  pushFlag(argv, '--type', oneOf(args.type, FETCH_TYPES, 'type'))
  pushFlag(argv, '--proxy', args.proxy)
  return argv
}

/** 组装 cache export 命令。 */
export function cacheExportArgs(args = {}) {
  const argv = ['cache', 'export']
  argv.push('--course', String(positiveInt(args.course, 'course')))
  pushFlag(argv, '--type', oneOf(args.type, CACHE_TYPES, 'type'))
  pushFlag(argv, '--output', args.output)
  return argv
}

/** 组装 cache import 命令。 */
export function cacheImportArgs(args = {}) {
  const files = args.files ?? []
  if (!files.length) throw new Error('请提供至少一个 JSON 文件路径。')
  return ['cache', 'import', ...files.map(String)]
}

/** 判断某个操作是否会写入平台数据（需要审批）。 */
export function needsApproval(tool, args = {}) {
  if (tool === 'homework') return args.allowSubmit === true
  if (tool === 'exam') return args.allowSubmit === true
  if (tool === 'draft') return true
  return false
}
