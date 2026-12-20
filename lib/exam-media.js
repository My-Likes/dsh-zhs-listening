// Source records carry listenData for parent materials and questionDatas for captured questions.
// This helper is purely descriptive: never fetch a player or mark an unreadable question answered.
export const EXAM_MATERIAL = 10
const MEDIA = '<audio'

export function materialUrl(record) {
  if (Number(record?.questionType) !== EXAM_MATERIAL) return null
  const data = record?.listenData
  const url = typeof data?.url === 'string' ? data.url.trim() : ''
  if (!url || /\s/u.test(url) || !/^https:\/\/(?:[^/]+\.)?zhihuishu\.com\//u.test(url) || MEDIA.test(url)) return null
  const name = typeof data.name === 'string' ? data.name.trim() : ''
  return { url, name, id: data.id ?? data.interfaceDataId ?? null }
}

export function examMaterialKey(record) {
  const media = materialUrl(record)
  return media ? `${media.id ?? ''}\0${media.url}\0${media.name}` : null
}
