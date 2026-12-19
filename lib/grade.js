// 判分核对：读取平台逐题得分，定位错题并给出重做计划。
//
// 知到没有「提交前取标准答案」的接口（见 docs/答案接口探测.md），
// 但 getStuAnswerInfo 会逐题返回得分。配合每份作业的重做额度，
// 可以用「原文作答 -> 判分定位 -> 排除法」闭环逼近满分。

export const REDO_ENDPOINT = '/studentExam/gateway/t/v1/student/saveCourseTran'
export const SUBMIT_ENDPOINT = '/studentExam/gateway/t/v1/answer/submit'
export const ANSWER_INFO_ENDPOINT = '/studentExam/gateway/t/v1/answer/getStuAnswerInfo'

/** 归一化选项文本，用于跨轮比较（平台会打乱顺序）。 */
export function normalizeOption(text) {
  return String(text ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

/** 把题目树摊平成「题号 -> 题目」，复合题按 1.1 / 1.2 编号。 */
export function flattenQuestions(parts = []) {
  const out = []
  let index = 0
  for (const part of parts) {
    for (const group of part?.questionDtos ?? []) {
      index += 1
      const children = group?.questionChildrens ?? []
      if (children.length) {
        children.forEach((child, i) => out.push({ label: `${index}.${i + 1}`, node: child, parent: group }))
      } else {
        out.push({ label: String(index), node: group, parent: null })
      }
    }
  }
  return out
}

/** 从 getStuAnswerInfo 的返回里解析出逐题结果。 */
export function readGrades(questions, answerInfo = {}) {
  return questions.map(({ label, node }) => {
    const record = answerInfo[String(node?.id ?? '')] ?? {}
    const full = Number(node?.questionScore ?? 0)
    const got = Number(record.score ?? 0)
    return {
      label,
      full,
      got,
      correct: full > 0 && got >= full,
      submittedOptionId: record.answer == null ? null : String(record.answer),
    }
  })
}

/** 汇总一份作业的对错情况。 */
export function summarizeGrades(grades) {
  const total = grades.reduce((sum, g) => sum + g.full, 0)
  const got = grades.reduce((sum, g) => sum + g.got, 0)
  return {
    total,
    got,
    perfect: total > 0 && got >= total,
    wrong: grades.filter(g => !g.correct).map(g => g.label),
  }
}

/**
 * 排除法：已知试错过的选项文本，返回还没试过的选项。
 * 用于重做次数有限时缩小候选范围。
 */
export function remainingCandidates(options, triedTexts) {
  const tried = new Set((triedTexts ?? []).map(normalizeOption))
  return (options ?? []).filter(option => !tried.has(normalizeOption(option.text)))
}

/** 生成一份可读的重做计划。 */
export function buildRedoPlan(grades, { remainingRedos }) {
  const summary = summarizeGrades(grades)
  const lines = [
    `得分 ${summary.got}/${summary.total}${summary.perfect ? '（满分）' : ''}`,
    `剩余重做机会 ${remainingRedos}`,
  ]
  if (!summary.perfect) {
    lines.push(`错题：${summary.wrong.join('、')}`)
    if (remainingRedos <= 0) lines.push('重做机会已用完，无法再修改。')
    else if (summary.wrong.length > remainingRedos) lines.push('错题数多于剩余次数，需优先保证高价值题。')
  }
  return { summary, text: lines.join('\n') }
}

/**
 * 把 check_homework.py 的 payload 压成给模型看的摘要。
 * 满分时只回几个数字；只有错题才带选项明细。
 */
export function compactCheckResult(payload, tried = {}, verbose = false) {
  const all = payload.questions ?? []
  const remainingRedos = payload.remainingRedos ?? 0
  // 仅在调用方提供 tried 时建立题号索引，避免每道题都从头扫描。
  const entries = Object.entries(tried ?? {})
  const candidates = {}
  if (entries.length) {
    const byLabel = new Map()
    for (const question of all) {
      if (!byLabel.has(question.label)) byLabel.set(question.label, question)
    }
    for (const [label, texts] of entries) {
      const question = byLabel.get(label)
      if (!question) continue
      const options = (question.options ?? []).map(text => ({ text }))
      candidates[label] = remainingCandidates(options, texts).map(o => o.text)
    }
  }
  const wrongDetails = all
    .filter(q => !q.correct)
    .map(q => ({
      label: q.label,
      full: q.full,
      got: q.got ?? q.score,
      submitted: q.submitted,
      options: q.options,
    }))
  const result = {
    status: 'ok',
    title: payload.title,
    total: payload.total,
    got: payload.got,
    perfect: payload.total > 0 && payload.got >= payload.total,
    remainingRedos,
    wrong: wrongDetails.map(q => q.label),
    wrongDetails,
    candidates,
  }
  if (verbose) {
    const grades = all.map(q => ({ label: q.label, full: q.full, got: q.got ?? q.score, correct: q.correct }))
    result.plan = buildRedoPlan(grades, { remainingRedos }).text
    result.questions = payload.questions
  }
  return result
}
