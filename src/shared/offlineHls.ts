import { filterM3u8Playlist } from '../core/m3u8Filter'

export interface OfflineHlsAsset {
  url: string
  fileName: string
}

export interface OfflineHlsSegment extends OfflineHlsAsset {
  index: number
}

export interface OfflineHlsBuildResult {
  isMaster: boolean
  bestVariantUrl?: string
  localM3u8: string
  segments: OfflineHlsSegment[]
  keys: OfflineHlsAsset[]
  maps: OfflineHlsAsset[]
  adRemovedSegments: number
}

function resolveAbsUrl(raw: string, baseUrl: string): string {
  try {
    return new URL(raw, baseUrl).toString()
  } catch {
    return raw
  }
}

/**
 * 从 Master m3u8 中挑选最高码率 / 最高分辨率的子播放列表地址
 */
export function pickBestVariantFromMaster(content: string, baseUrl: string): string | null {
  const lines = content.replace(/\r\n/g, '\n').split('\n')
  let bestUrl: string | null = null
  let bestScore = -1
  let pendingScore = 0

  for (const raw of lines) {
    const line = raw.trim()
    if (!line) continue
    if (line.startsWith('#EXT-X-STREAM-INF')) {
      const bwMatch = line.match(/BANDWIDTH=(\d+)/i)
      const resMatch = line.match(/RESOLUTION=(\d+)x(\d+)/i)
      const bw = bwMatch ? parseInt(bwMatch[1], 10) : 0
      const height = resMatch ? parseInt(resMatch[2], 10) : 0
      pendingScore = height * 1_000_000 + bw
      continue
    }
    if (line.startsWith('#')) continue
    const abs = resolveAbsUrl(line, baseUrl)
    if (pendingScore >= bestScore) {
      bestScore = pendingScore
      bestUrl = abs
    }
    pendingScore = 0
  }
  return bestUrl
}

/**
 * 将上游 m3u8 经过去广告过滤后，改写为纯本地相对路径的离线 index.m3u8，
 * 并提取全部需下载的 .ts 切片、AES-128 .key 与 fMP4 #EXT-X-MAP 初始化分片。
 */
export function buildOfflineM3u8Manifest(
  rawM3u8: string,
  baseUrl: string,
  adFilter = true
): OfflineHlsBuildResult {
  const filtered = filterM3u8Playlist(rawM3u8, baseUrl, { adFilter })
  if (filtered.isMaster) {
    return {
      isMaster: true,
      bestVariantUrl: pickBestVariantFromMaster(rawM3u8, baseUrl) || undefined,
      localM3u8: '',
      segments: [],
      keys: [],
      maps: [],
      adRemovedSegments: 0
    }
  }

  const lines = filtered.content.replace(/\r\n/g, '\n').split('\n')
  const keyMap = new Map<string, string>()
  const mapAssetMap = new Map<string, string>()
  const keys: OfflineHlsAsset[] = []
  const maps: OfflineHlsAsset[] = []
  const segments: OfflineHlsSegment[] = []
  const outLines: string[] = []

  for (const raw of lines) {
    const line = raw.trim()
    if (!line) continue

    if (line.startsWith('#EXT-X-KEY')) {
      const rewritten = line.replace(/URI="([^"]+)"/g, (_, u: string) => {
        const abs = resolveAbsUrl(u, baseUrl)
        let localName = keyMap.get(abs)
        if (!localName) {
          localName = `key_${keys.length}.key`
          keyMap.set(abs, localName)
          keys.push({ url: abs, fileName: localName })
        }
        return `URI="${localName}"`
      })
      outLines.push(rewritten)
      continue
    }

    if (line.startsWith('#EXT-X-MAP')) {
      const rewritten = line.replace(/URI="([^"]+)"/g, (_, u: string) => {
        const abs = resolveAbsUrl(u, baseUrl)
        let localName = mapAssetMap.get(abs)
        if (!localName) {
          localName = `map_${maps.length}.mp4`
          mapAssetMap.set(abs, localName)
          maps.push({ url: abs, fileName: localName })
        }
        return `URI="${localName}"`
      })
      outLines.push(rewritten)
      continue
    }

    if (line.startsWith('#')) {
      outLines.push(line)
      continue
    }

    const abs = resolveAbsUrl(line, baseUrl)
    const idx = segments.length
    const fileName = `seg_${String(idx).padStart(5, '0')}.ts`
    segments.push({ index: idx, url: abs, fileName })
    outLines.push(fileName)
  }

  if (!outLines.some((l) => l.startsWith('#EXT-X-ENDLIST'))) {
    outLines.push('#EXT-X-ENDLIST')
  }

  return {
    isMaster: false,
    localM3u8: outLines.join('\n') + '\n',
    segments,
    keys,
    maps,
    adRemovedSegments: filtered.stats.removedSegments
  }
}

export function buildVideoOfflineTaskId(mediaKey: string, episodeIndex: number): string {
  return `video:${mediaKey}:${episodeIndex}`
}

export function buildComicOfflineTaskId(
  sourceId: string,
  comicId: string,
  chapterId: string
): string {
  return `comic:${sourceId}:${comicId}:${chapterId}`
}
