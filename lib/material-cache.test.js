import assert from 'node:assert/strict'
import test from 'node:test'
import { safeAudioName, materialData, addWholeMaterial } from './material-cache.js'

test('只有明确父题录音（type 10）的 HTTPS URL 才归为材料', () => {
  const record = {
    questionType: 10,
    listenData: { url: 'https://video.zhihuishu.com/zhs/exam/audio.mp3', name: '材料.MP3', id: 47 },
  }
  assert.deepEqual(materialData(record), {
    url: record.listenData.url, name: '材料.MP3', id: 47,
  })
  assert.equal(materialData({ ...record, questionType: 1 }), null)
  assert.equal(materialData({ ...record, listenData: { url: 'https://example.com/a.mp3' } }), null)
  assert.equal(materialData({ ...record, listenData: { url: '/video/changeVideoLine' } }), null)
})

test('材料文件名拒绝路径与 HTML，大小写后缀均保留', () => {
  assert.equal(safeAudioName('../m.mp3'), null)
  assert.equal(safeAudioName('<audio src=x>'), null)
  assert.equal(safeAudioName('材料.MP3'), '材料.MP3')
  assert.equal(safeAudioName('[无附件]'), null)
})

test('正文只能绑定已匹配的文件；缺项的组不借用别的材料', () => {
  const library = {}
  addWholeMaterial(library, ['材料.mp3'], { '材料.mp3': { text: 'First exact match.' } })
  addWholeMaterial(library, ['other.mp3'], { '材料.mp3': { text: 'First exact match.' } })
  assert.deepEqual(library, { '材料.mp3': 'First exact match.' })
})
