import assert from 'node:assert/strict'
import test from 'node:test'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assessTranscript } from './transcript.js'
import { transcribeWavs } from './local-asr.js'

test('转写诊断对空正文、时长、低频与异常片段保留证据并继续返回', () => {
  const empty = assessTranscript('   ', 23)
  assert.equal(empty.wordCount, 0)
  assert.match(empty.warnings.join(' '), /空转写/u)
  assert.equal(empty.wordsPerMinute, null)
  assert.match(assessTranscript('Five words are in this test.', 0).warnings.join(' '), /时长/u)
  assert.match(assessTranscript(Array(12).fill('word').join(' '), 23).warnings.join(' '), /密度很低/u)
  const suspicious = assessTranscript('Very hesitantly, the wife of third drone library, the celebrated painter soon stepped in.', 9)
  assert.match(suspicious.warnings.join(' '), /异常片段.*复听/u)
  assert.match(assessTranscript(Array(45).fill('word').join(' '), 9).warnings.join(' '), /密度偏高/u)
  assert.equal(assessTranscript('A short but unknown phrase for this test.', 3).warnings.length, 0)
})

test('无 WAV 时不启动本地模型', async () => {
  let modelRuns = 0
  const result = await transcribeWavs({
    asrDir: join(tmpdir(), 'zhs-diagnostic-unused'), uvPath: process.execPath,
  }, [], {})
  assert.deepEqual(result, {})
  assert.equal(modelRuns, 0)
})
