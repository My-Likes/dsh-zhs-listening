// Parent-materials may have a direct URL; question-only captures still use their own attachments.
// Do not turn an unreadable standalone question into an answer from a different recording.
export const MATERIAL_TYPE = 10
export function canUseMaterialUrl(record) {
  const material = materialData(record)
  return Boolean(material) && !(record?.questionChildrens?.length)
}
export function materialKey(record) {
  const data = materialData(record)
  return data ? `${data.id ?? ''}\0${data.url}\0${data.name}` : null
}
// A case-insensitive suffix is still an audio media file; HTML names are never cached.
const AUDIO_NAMES = /\.(?:mp3|m4a|mp4|wav|ogg|webm)$/iu
export const MAX_MATERIAL_CHARS = 100_000
export const MATERIAL_TYPE = 10

export function safeAudioName(value) {
  if (typeof value !== 'string') return null
  const name = value.trim()
  return name && !name.includes('/') && !name.includes('\\') && !name.includes('..') &&
      !/[<>]/u.test(name) && AUDIO_NAMES.test(name) ? name : null
}

export function materialData(record) {
  if (Number(record?.questionType) !== MATERIAL_TYPE) return null
  const data = record?.listenData
  const url = typeof data?.url === 'string' ? data.url.trim() : ''
  if (!url || /\s/u.test(url) || !/^https:\/\/(?:[^/]+\.)?zhihuishu\.com\//u.test(url)) return null
  const name = typeof data.name === 'string' ? data.name.trim() : ''
  return { url, name, id: data.id ?? data.interfaceDataId ?? null }
}

export function addWholeMaterial(library, names, checked) {
  const files = Array.isArray(names) ? names.map(safeAudioName) : []
  if (!files.length || files.some(name => !name)) return library
  for (const file of new Set(files)) {
    const text = checked?.[file]?.text
    if (typeof text === 'string' && text.trim() && text.length <= MAX_MATERIAL_CHARS) {
      library[file] = text.trim()
    }
  }
  return library
}
