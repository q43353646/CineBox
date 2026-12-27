import type { DanmakuCandidate, DanmakuItem } from '../../shared/types'

export interface DanmakuProvider {
  id: DanmakuCandidate['provider']
  name: string
  search(keyword: string): Promise<DanmakuCandidate[]>
  fetchByCandidate(candidate: DanmakuCandidate, episode: number): Promise<DanmakuItem[]>
  fetchByUrl?(officialUrl: string): Promise<{ items: DanmakuItem[]; title: string; episode: number } | null>
}

export function normalizeHexColor(val: unknown): string {
  if (val == null) return '#ffffff'
  const str = String(val).trim()
  if (/^#[0-9a-fA-F]{6}$/.test(str)) return str.toLowerCase()
  if (/^[0-9a-fA-F]{6}$/.test(str)) return `#${str.toLowerCase()}`
  const num = Number(str)
  if (!Number.isNaN(num) && num >= 0 && num <= 0xffffff) {
    return `#${Math.floor(num).toString(16).padStart(6, '0')}`
  }
  return '#ffffff'
}

export function extractEpisodeNumber(episodeName: string, fallbackIndex = 1): number {
  const s = String(episodeName || '').trim()
  // 匹配 "第01集", "第12话", "EP05", "E08", 或纯数字 "03"
  const patterns = [
    /第\s*0*(\d{1,4})\s*[集话期回]/,
    /(?:ep|e)\s*0*(\d{1,4})/i,
    /(?:^|[^\d])0*(\d{1,4})(?:\s*$|集|话|期)/
  ]
  for (const p of patterns) {
    const m = s.match(p)
    if (m) {
      const n = parseInt(m[1], 10)
      if (n > 0 && n < 2000) return n
    }
  }
  return Math.max(1, fallbackIndex)
}

export function parseBilibiliXmlDanmaku(xml: string, source = 'xml'): DanmakuItem[] {
  const items: DanmakuItem[] = []
  const regex = /<d\s+p="([^"]+)">([\s\S]*?)<\/d>/g
  let m: RegExpExecArray | null
  while ((m = regex.exec(xml)) !== null) {
    const attrs = m[1].split(',')
    const time = parseFloat(attrs[0])
    const rawMode = parseInt(attrs[1] || '1', 10)
    const color = normalizeHexColor(attrs[3])
    const text = m[2]
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .trim()

    if (!text || Number.isNaN(time) || time < 0) continue
    let mode: 0 | 1 | 2 = 0
    if (rawMode === 5) mode = 1
    else if (rawMode === 4) mode = 2

    items.push({ time, text, mode, color, source })
  }
  return items.sort((a, b) => a.time - b.time)
}

export function parseIqiyiXmlDanmaku(xml: string): DanmakuItem[] {
  const items: DanmakuItem[] = []
  const bulletRegex = /<bulletInfo>([\s\S]*?)<\/bulletInfo>/g
  let m: RegExpExecArray | null
  while ((m = bulletRegex.exec(xml)) !== null) {
    const block = m[1]
    const contentM = block.match(/<content>([\s\S]*?)<\/content>/)
    const timeM = block.match(/<showTime>([0-9.]+)<\/showTime>/)
    const colorM = block.match(/<color>([^<]+)<\/color>/)
    const posM = block.match(/<position>(\d+)<\/position>/)

    const text = (contentM?.[1] || '')
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .trim()
    const time = parseFloat(timeM?.[1] || '-1')
    if (!text || Number.isNaN(time) || time < 0) continue

    const pos = parseInt(posM?.[1] || '0', 10)
    const mode: 0 | 1 | 2 = pos === 1 ? 1 : pos === 2 ? 2 : 0
    const color = normalizeHexColor(colorM?.[1] || 'ffffff')
    items.push({ time, text, mode, color, source: 'iqiyi' })
  }
  return items
}
