// 进度输出过滤：loguru 的 DEBUG 行不带有效信息，只占 token。
const NOISE = /\|\s*DEBUG\s*\|/u

export function debugFilter() {
  let buffer = ''

  return {
    /** 按行切分，丢弃 DEBUG 行后输出完整行。 */
    feed(chunk, emit) {
      buffer += String(chunk ?? '')
      const lines = buffer.split(/\r?\n/u)
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        if (line.trim() && !NOISE.test(line)) emit(line + '\n')
      }
    },

    /** 输出最后一段未以换行结尾的内容。 */
    flush(emit) {
      if (buffer.trim() && !NOISE.test(buffer)) emit(buffer)
      buffer = ''
    },
  }
}
