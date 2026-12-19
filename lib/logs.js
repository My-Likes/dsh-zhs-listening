// 进度输出过滤：loguru 的 DEBUG 行不带有效信息，只占 token。
const NOISE = /^(?:\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)? +\| +)?DEBUG *\|/u

// 只压缩已识别的 loguru INFO 前缀。警告、异常和普通业务行原样输出。
const INFO_PREFIX = /^(?:\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)? +\| +)?INFO +\| +zhs(?:\.\w+)*(?::\w+:\d+)? - (?=.)/u

export function debugFilter({ compact = true } = {}) {
  let buffer = ''

  function write(line, emit, ending) {
    if (!line.trim() || NOISE.test(line)) return
    emit((compact ? line.replace(INFO_PREFIX, 'INFO ') : line) + ending)
  }

  return {
    /** 按行切分，丢弃 DEBUG 行后输出完整行。 */
    feed(chunk, emit) {
      buffer += String(chunk ?? '')
      const lines = buffer.split(/\r?\n/u)
      buffer = lines.pop() ?? ''
      for (const line of lines) write(line, emit, '\n')
    },

    /** 输出最后一段未以换行结尾的内容。 */
    flush(emit) {
      write(buffer, emit, '')
      buffer = ''
    },
  }
}
