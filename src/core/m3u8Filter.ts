export interface AdFilterStats {
  removedSegments: number
  totalSegments: number
  removedDurationSec: number
}

interface ParsedSegment {
  headerLines: string[]
  uriLine: string
  absUrl: string
  duration: number
  isDiscontinuity: boolean
  host: string
  dirPrefix: string
}

/**
 * 纯函数：解析并智能剥离 m3u8 播放列表中的插播广告切片（PC 端与移动端共享）
 */
export function filterM3u8Playlist(
  content: string,
  baseUrl: string,
  options: { adFilter: boolean; proxyBaseUrl?: string; referer?: string }
): { content: string; stats: AdFilterStats; isMaster: boolean; segmentUrls: string[] } {
  const lines = content.replace(/\r\n/g, '\n').split('\n')
  const isMaster = lines.some((l) => l.startsWith('#EXT-X-STREAM-INF'))

  const resolveUrl = (raw: string): string => {
    try {
      return new URL(raw, baseUrl).toString()
    } catch {
      return raw
    }
  }

  const wrapProxy = (targetUrl: string, kind: 'm3u8' | 'ts' | 'key'): string => {
    if (!options.proxyBaseUrl) return targetUrl
    const params = new URLSearchParams({
      url: targetUrl,
      adFilter: options.adFilter ? '1' : '0'
    })
    if (options.referer) params.set('referer', options.referer)
    return `${options.proxyBaseUrl}/proxy/${kind}?${params.toString()}`
  }

  if (isMaster) {
    const out: string[] = []
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim()
      if (!line) continue
      if (line.startsWith('#')) {
        if (line.includes('URI="')) {
          out.push(
            line.replace(/URI="([^"]+)"/g, (_, u) => `URI="${wrapProxy(resolveUrl(u), 'm3u8')}"`)
          )
        } else {
          out.push(line)
        }
      } else {
        out.push(wrapProxy(resolveUrl(line), 'm3u8'))
      }
    }
    return {
      content: out.join('\n') + '\n',
      stats: { removedSegments: 0, totalSegments: 0, removedDurationSec: 0 },
      isMaster: true,
      segmentUrls: []
    }
  }

  const preamble: string[] = []
  const trailer: string[] = []
  const segments: ParsedSegment[] = []

  let pendingHeaders: string[] = []
  let pendingDuration = 0
  let pendingDiscontinuity = false
  let seenFirstSegment = false

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line) continue

    if (line.startsWith('#EXT-X-ENDLIST')) {
      trailer.push(line)
      continue
    }

    if (line.startsWith('#EXT-X-DISCONTINUITY')) {
      pendingDiscontinuity = true
      pendingHeaders.push(line)
      continue
    }

    if (line.startsWith('#EXT-X-KEY')) {
      const rewritten = line.replace(/URI="([^"]+)"/g, (_, u) => {
        return `URI="${wrapProxy(resolveUrl(u), 'key')}"`
      })
      if (!seenFirstSegment) preamble.push(rewritten)
      else pendingHeaders.push(rewritten)
      continue
    }

    if (line.startsWith('#EXT-X-MAP')) {
      const rewritten = line.replace(/URI="([^"]+)"/g, (_, u) => {
        return `URI="${wrapProxy(resolveUrl(u), 'ts')}"`
      })
      if (!seenFirstSegment) preamble.push(rewritten)
      else pendingHeaders.push(rewritten)
      continue
    }

    if (line.startsWith('#EXTINF:')) {
      seenFirstSegment = true
      const m = line.match(/#EXTINF:([0-9.]+)/)
      pendingDuration = m ? parseFloat(m[1]) || 0 : 0
      pendingHeaders.push(line)
      continue
    }

    if (line.startsWith('#')) {
      if (!seenFirstSegment) preamble.push(line)
      else pendingHeaders.push(line)
      continue
    }

    seenFirstSegment = true
    const absUrl = resolveUrl(line)
    let host = ''
    let dirPrefix = ''
    try {
      const u = new URL(absUrl)
      host = u.host
      const idx = u.pathname.lastIndexOf('/')
      dirPrefix = idx >= 0 ? u.pathname.slice(0, idx) : ''
    } catch {
      // ignore
    }

    segments.push({
      headerLines: pendingHeaders,
      uriLine: line,
      absUrl,
      duration: pendingDuration,
      isDiscontinuity: pendingDiscontinuity,
      host,
      dirPrefix
    })
    pendingHeaders = []
    pendingDuration = 0
    pendingDiscontinuity = false
  }

  interface Block {
    segments: ParsedSegment[]
    totalDuration: number
    hasDiscontinuityStart: boolean
    dominantKey: string
  }

  const buildBlock = (segs: ParsedSegment[]): Block => ({
    segments: segs,
    totalDuration: segs.reduce((acc, s) => acc + s.duration, 0),
    hasDiscontinuityStart: segs[0].isDiscontinuity,
    dominantKey: `${segs[0].host}|${segs[0].dirPrefix}`
  })

  const blocks: Block[] = []
  let current: ParsedSegment[] = []
  for (const seg of segments) {
    if (seg.isDiscontinuity && current.length > 0) {
      blocks.push(buildBlock(current))
      current = []
    }
    current.push(seg)
  }
  if (current.length > 0) blocks.push(buildBlock(current))

  const keyDurations = new Map<string, number>()
  let totalVideoDuration = 0
  for (const b of blocks) {
    totalVideoDuration += b.totalDuration
    keyDurations.set(b.dominantKey, (keyDurations.get(b.dominantKey) || 0) + b.totalDuration)
  }
  let mainKey = ''
  let maxKeyDur = -1
  for (const [k, dur] of keyDurations.entries()) {
    if (dur > maxKeyDur) {
      maxKeyDur = dur
      mainKey = k
    }
  }

  const AD_URL_PATTERN = /(\/ad\/|\/ads\/|\/advert|\/commercial|\/promo\/|guanggao|ad_ts|_ad\.ts)/i

  const isAdBlock = (block: Block, idx: number): boolean => {
    if (!options.adFilter) return false
    if (blocks.length <= 1) {
      return block.segments.every((s) => AD_URL_PATTERN.test(s.absUrl))
    }
    if (block.segments.some((s) => AD_URL_PATTERN.test(s.absUrl)) && block.totalDuration <= 90) {
      return true
    }
    if (
      block.dominantKey !== mainKey &&
      block.totalDuration > 0 &&
      block.totalDuration <= 60 &&
      totalVideoDuration > 180
    ) {
      return true
    }
    const prevIsMain = idx > 0 && blocks[idx - 1].dominantKey === mainKey
    const nextIsMain = idx < blocks.length - 1 && blocks[idx + 1].dominantKey === mainKey
    if (
      prevIsMain &&
      nextIsMain &&
      block.hasDiscontinuityStart &&
      block.totalDuration > 0 &&
      block.totalDuration <= 40 &&
      block.segments.length <= 15
    ) {
      const mainSeg = blocks[idx - 1].segments[0]?.uriLine || ''
      const curSeg = block.segments[0]?.uriLine || ''
      if (Math.abs(mainSeg.length - curSeg.length) >= 6) {
        return true
      }
    }
    return false
  }

  let removedSegments = 0
  let removedDurationSec = 0
  const keptBlocks: Block[] = []

  blocks.forEach((b, idx) => {
    if (isAdBlock(b, idx)) {
      removedSegments += b.segments.length
      removedDurationSec += b.totalDuration
    } else {
      keptBlocks.push(b)
    }
  })

  if (totalVideoDuration > 0 && removedDurationSec > totalVideoDuration * 0.5) {
    keptBlocks.length = 0
    keptBlocks.push(...blocks)
    removedSegments = 0
    removedDurationSec = 0
  }

  const outLines: string[] = [...preamble]
  const segmentUrls: string[] = []
  keptBlocks.forEach((b, bIdx) => {
    b.segments.forEach((seg, sIdx) => {
      for (const h of seg.headerLines) {
        if (bIdx === 0 && sIdx === 0 && h.startsWith('#EXT-X-DISCONTINUITY')) continue
        outLines.push(h)
      }
      segmentUrls.push(seg.absUrl)
      const segUrl = options.proxyBaseUrl ? wrapProxy(seg.absUrl, 'ts') : seg.absUrl
      outLines.push(segUrl)
    })
  })
  outLines.push(...trailer)

  return {
    content: outLines.join('\n') + '\n',
    stats: {
      removedSegments,
      totalSegments: segments.length,
      removedDurationSec: Math.round(removedDurationSec)
    },
    isMaster: false,
    segmentUrls
  }
}
