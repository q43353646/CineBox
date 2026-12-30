import { convertChinese } from './zhConvert'
import type { ComicChapter } from './types'

export interface ComicChapterIdentity {
  kind: 'chapter' | 'volume' | 'extra' | 'other'
  num: number | null
  normalized: string
}

const EXTRA_RE = /番外|特别篇|特別篇|外传|外傳|特典|彩蛋|预告|預告|序章|序幕|楔子|后记|後記|单行本|單行本|短篇|\b(?:sp|ex|extra|omake|ova|special|prologue)\b/i
const VOLUME_RE = /(?:第\s*0*(\d+(?:\.\d+)?)\s*[卷冊册]|vol\.?\s*0*(\d+(?:\.\d+)?))/i

function parseCnNum(raw: string): number | null {
  const s = raw.trim()
  if (!s) return null
  const d: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
  if (/^[零〇一二两兩三四五六七八九]+$/.test(s)) {
    let v = 0
    for (const c of s) v = v * 10 + (d[c] ?? 0)
    return v
  }
  const mB = s.match(/^([一二两兩三四五六七八九])?百(?:零|〇)?([一二两兩三四五六七八九])?十?([一二两兩三四五六七八九])?$/)
  if (mB) return (mB[1] ? d[mB[1]] : 1) * 100 + (mB[2] ? d[mB[2]] : 0) * 10 + (mB[3] ? d[mB[3]] : 0)
  const mT = s.match(/^([一二两兩三四五六七八九])?十([一二两兩三四五六七八九])?$/)
  if (mT) return (mT[1] ? d[mT[1]] : 1) * 10 + (mT[2] ? d[mT[2]] : 0)
  return null
}

/**
 * 统一简繁与标点，用于多源同名聚合与跨源换源匹配
 */
export function normalizeComicTitle(raw: string): string {
  const simp = convertChinese(String(raw || ''), 't2s')
  return simp
    .toLowerCase()
    .replace(/[\s\-_—–·•:：,，.。!！?？()（）\[\]【】《》<>'"“”‘’~～/\\|]+/g, '')
    .trim()
}

/**
 * 给出简繁双变体，方便港台繁体源搜索简体剧名（反之亦然）
 */
export function buildComicSearchKeywords(raw: string): string[] {
  const base = String(raw || '').trim()
  if (!base) return []
  const simp = convertChinese(base, 't2s')
  const trad = convertChinese(base, 's2t')
  return [...new Set([base, simp, trad].filter(Boolean))]
}

export function scoreComicTitleMatch(queryTitle: string, candidateTitle: string): number {
  const q = normalizeComicTitle(queryTitle)
  const c = normalizeComicTitle(candidateTitle)
  if (!q || !c) return 0
  if (q === c) return 100
  if (c.startsWith(q) || q.startsWith(c)) {
    const ratio = Math.min(q.length, c.length) / Math.max(q.length, c.length)
    return Math.round(75 + ratio * 20)
  }
  if (c.includes(q) || q.includes(c)) {
    const ratio = Math.min(q.length, c.length) / Math.max(q.length, c.length)
    return Math.round(50 + ratio * 25)
  }
  return 0
}

export function parseComicChapterIdentity(title: string): ComicChapterIdentity {
  const raw = convertChinese(String(title || '').trim(), 't2s')
  const normalized = raw.toLowerCase().replace(/[\s\-_—–·•()（）\[\]【】]+/g, '')
  if (!raw) return { kind: 'other', num: null, normalized: '' }

  const isExtra = EXTRA_RE.test(raw)
  const volM = raw.match(VOLUME_RE)
  if (volM && !/第\s*\d+\s*[话回章集节]/.test(raw)) {
    const num = parseFloat(volM[1] || volM[2])
    return { kind: isExtra ? 'extra' : 'volume', num: Number.isFinite(num) ? num : null, normalized }
  }

  // 第 123 话 / 第 123.5 话 / 第123回 / 第123章
  const m1 = raw.match(/第\s*0*(\d+(?:\.\d+)?)\s*[话回章集节期]/)
  if (m1) return { kind: isExtra ? 'extra' : 'chapter', num: parseFloat(m1[1]), normalized }

  // 中文数字：第十二话
  const mCn = raw.match(/第\s*([零〇一二两三四五六七八九十百]+)\s*[话回章集节期]/)
  if (mCn) {
    const n = parseCnNum(mCn[1])
    if (n !== null) return { kind: isExtra ? 'extra' : 'chapter', num: n, normalized }
  }

  // Ch.12 / Chapter 12 / EP 12 / #12
  const mEn = raw.match(/(?:ch(?:apter)?|ep(?:isode)?|#)\s*\.?\s*0*(\d+(?:\.\d+)?)/i)
  if (mEn) return { kind: isExtra ? 'extra' : 'chapter', num: parseFloat(mEn[1]), normalized }

  // 123话 / 123回 / 开头纯数字 "012 标题" 或纯数字 "12"
  const mLead = raw.match(/^\s*0*(\d+(?:\.\d+)?)(?:\s*[话回章集节期]|\s|$|[\-_：:])/)
  if (mLead) return { kind: isExtra ? 'extra' : 'chapter', num: parseFloat(mLead[1]), normalized }

  // 任意数字兜底
  const mAny = raw.match(/0*(\d+(?:\.\d+)?)/)
  if (mAny) return { kind: isExtra ? 'extra' : 'chapter', num: parseFloat(mAny[1]), normalized }

  return { kind: isExtra ? 'extra' : 'other', num: null, normalized }
}

/**
 * 跨源换源时，按章节号语义精准对齐目标源中的对应章节下标；找不到精准匹配时按同比例兜底，绝不轻易扔回第 1 话。
 */
export function findMatchedComicChapterIndex(
  currentChapterTitle: string,
  currentIndex: number,
  currentTotal: number,
  targetChapters: ComicChapter[]
): number {
  if (!targetChapters.length) return -1
  const curId = parseComicChapterIdentity(currentChapterTitle)

  // 1. 精确规范化标题命中
  if (curId.normalized) {
    const exactIdx = targetChapters.findIndex(
      (c) => parseComicChapterIdentity(c.title).normalized === curId.normalized
    )
    if (exactIdx >= 0) return exactIdx
  }

  // 2. 同类型 + 精确话号命中（如 123 话 -> 第123话）
  if (curId.num !== null) {
    const sameKindNum = targetChapters.findIndex((c) => {
      const tid = parseComicChapterIdentity(c.title)
      return tid.kind === curId.kind && tid.num !== null && Math.abs(tid.num - curId.num!) < 0.001
    })
    if (sameKindNum >= 0) return sameKindNum

    // 放宽 kind，找数值最接近且差值 <= 1 的章节
    let bestIdx = -1
    let bestDiff = Infinity
    for (let i = 0; i < targetChapters.length; i++) {
      const tid = parseComicChapterIdentity(targetChapters[i].title)
      if (tid.num === null) continue
      const diff = Math.abs(tid.num - curId.num)
      if (diff < bestDiff) {
        bestDiff = diff
        bestIdx = i
      }
    }
    if (bestIdx >= 0 && bestDiff <= 1) return bestIdx
  }

  // 3. 序号兜底：保持相对进度接近
  if (currentIndex >= 0 && currentIndex < targetChapters.length) {
    return currentIndex
  }
  if (currentTotal > 1) {
    const ratio = Math.max(0, Math.min(1, currentIndex / (currentTotal - 1)))
    return Math.round(ratio * (targetChapters.length - 1))
  }
  return 0
}
