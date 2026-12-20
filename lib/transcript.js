// Offline diagnostics for exported or cached transcriptions. Never answers or changes a question.
// Warnings are local heuristics, not a statement about the audio or platform.
const WHITESPACE = /\s+/gu
const WORDS = /[A-Za-z]+(?:['’][A-Za-z]+)?/gu
// Observed garbling in small.en transcripts from this project; not an ASR rewriter.
const MARKERS = [
  'third drone library',
  'as big as a bin on the snow-white',
  'with one theory, i have never',
]
const MARKER_SEARCH = new RegExp(MARKERS.map(item => item.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join('|'), 'iu')
const RATE_MAX = 260
const RATE_MIN = 35

export function assessTranscript(text, duration) {
  const normalized = String(text ?? '').trim().replace(WHITESPACE, ' ')
  const lower = normalized.toLowerCase()
  const wordCount = normalized.match(WORDS)?.length ?? 0
  const warnings = []
  if (/third drone library|as big as a bin on the snow-white|with one theory, i have never/iu.test(lower)) {
    warnings.push('命中此前 small.en 已观察到的异常片段；请人工复听')
  }
  let wordsPerMinute = null
  if (!wordCount) {
    warnings.push('空转写或没有可识别的英文单词')
  } else if (!Number.isFinite(duration) || duration <= 0) {
    warnings.push('缺少可核验的正数音频时长')
  } else {
    wordsPerMinute = Math.round((wordCount / (duration / 60)) * 10) / 10
    if (duration >= 15 && wordsPerMinute < RATE_MIN) {
      warnings.push('词密度很低；请核对是否漏听或选错了音频')
    } else if (duration >= 8 && wordsPerMinute > RATE_MAX) {
      warnings.push('词密度偏高；请核对是否重复转写')
    }
  }
  return { text: normalized, wordCount, duration, wordsPerMinute, warnings }
}
