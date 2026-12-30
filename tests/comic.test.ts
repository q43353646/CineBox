import crypto from 'crypto'
import { describe, expect, it } from 'vitest'
import {
  VeneraConvert,
  bytesToHex,
  decodeBase64Bytes,
  decodeObfuscatedImageArray,
  encodeBase64Bytes,
  unpackDeanEdwardsPacker
} from '../src/core/comic/cryptoCompat'
import {
  buildComicSearchKeywords,
  findMatchedComicChapterIndex,
  normalizeComicTitle,
  parseComicChapterIdentity,
  scoreComicTitleMatch
} from '../src/shared/comicChapterMatch'
import {
  buildComicImageProxyUrl,
  mergeComicSourcesWithPrefs
} from '../src/core/comic/comicService'
import { BUILTIN_COMIC_ADAPTERS } from '../src/core/comic/builtinSources'
import {
  mergeComicBookshelfLists,
  mergeComicHistoryLists,
  mergeComicSourcePrefs,
  performWebDavSync
} from '../src/core/webdavSync'
import type { ComicChapter, ComicSourceUserPref } from '../src/shared/types'
import type { HttpRequestOptions } from '../src/core/httpClient'

function encodeObfuscatedForTest(
  items: unknown,
  prefix: string,
  suffix: string,
  m1: string,
  m2: string
): string {
  const STD = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
  const ENC = '_-9876543210abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'
  const b64 = encodeBase64Bytes(new TextEncoder().encode(JSON.stringify(items)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '')
  let u = ''
  for (let i = 0; i < b64.length; i++) {
    u += ENC[STD.indexOf(b64[i])]
  }
  let r = ''
  for (let i = 0, k = 0; i < u.length; i += 7, k++) {
    const chunk = u.slice(i, i + 7)
    r += k % 2 === 1 ? chunk.split('').reverse().join('') : chunk
  }
  const tot = r.length
  const p3l = Math.floor(tot / 3)
  const p1l = Math.floor((tot - p3l) / 2)
  const p3 = r.slice(0, p3l)
  const p1 = r.slice(p3l, p3l + p1l)
  const p2 = r.slice(p3l + p1l)
  return `${prefix}${p1}${m1}${p2}${m2}${p3}${suffix}`
}

describe('comic cryptoCompat', () => {
  it('computes MD5 / SHA256 / HMAC matching Node crypto', () => {
    const md5 = bytesToHex(new Uint8Array(VeneraConvert.md5('CineBoxComic')))
    const expectedMd5 = crypto.createHash('md5').update('CineBoxComic').digest('hex')
    expect(md5).toBe(expectedMd5)

    const sha256 = bytesToHex(new Uint8Array(VeneraConvert.sha256('baozimh')))
    const expectedSha = crypto.createHash('sha256').update('baozimh').digest('hex')
    expect(sha256).toBe(expectedSha)

    const hmac = VeneraConvert.hmacString('secret-key', 'payload-123', 'sha256')
    const expectedHmac = crypto.createHmac('sha256', 'secret-key').update('payload-123').digest('hex')
    expect(hmac).toBe(expectedHmac)
  })

  it('decrypts AES-128-CBC (ZSCimoc & CopyManga compatible) synchronously', () => {
    const keyStr = 'zscomic_ping____'
    const ivStr = '2023052310150811'
    const plain = JSON.stringify({ site: 'hipmh', count: 12 })

    const cipher = crypto.createCipheriv('aes-128-cbc', Buffer.from(keyStr, 'utf8'), Buffer.from(ivStr, 'utf8'))
    const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])

    const decryptedBuf = VeneraConvert.decryptAesCbc(
      new Uint8Array(encrypted),
      new TextEncoder().encode(keyStr),
      new TextEncoder().encode(ivStr)
    )
    expect(VeneraConvert.decodeUtf8(decryptedBuf)).toBe(plain)

    const b64 = VeneraConvert.encodeBase64(new Uint8Array(encrypted))
    expect(decodeBase64Bytes(b64).length).toBe(encrypted.length)
  })

  it('decodes GoDa / Hipmh obfuscated image arrays and Dean Edwards packer scripts', () => {
    const sample = ['https://img.example.com/1.webp', 'https://img.example.com/2.webp']
    const encoded = encodeObfuscatedForTest(sample, 'J7r', 'nQ', 'x1', 'k9p')
    expect(decodeObfuscatedImageArray(encoded, 'J7r', 'nQ', 'x1', 'k9p')).toEqual(sample)
    expect(decodeObfuscatedImageArray(encoded, 'J7r', 'nQ', 'bad', 'k9p')).toEqual([])

    const packed = `eval(function(p,a,c,k,e,d){e=function(c){return c};if(!''.replace(/^/,String)){while(c--){d[c]=k[c]||c}k=[function(e){return d[e]}];e=function(){return'\\\\w+'};c=1};while(c--){if(k[c]){p=p.replace(new RegExp('\\\\b'+e(c)+'\\\\b','g'),k[c])}}return p}('0 1=["2.3"];',4,4,'var|imgs|p1|jpg'.split('|'),0,{}))`
    expect(unpackDeanEdwardsPacker(packed)).toBe('var imgs=["p1.jpg"];')
  })
})

describe('comicChapterMatch', () => {
  it('normalizes Trad/Simp titles and builds search variants', () => {
    expect(normalizeComicTitle('鬼滅之刃（全彩）')).toBe('鬼灭之刃全彩')
    expect(scoreComicTitleMatch('鬼灭之刃', '鬼滅之刃')).toBe(100)
    const kws = buildComicSearchKeywords('鬼灭之刃')
    expect(kws).toContain('鬼灭之刃')
    expect(kws.some((k) => k.includes('滅'))).toBe(true)
  })

  it('aligns chapter numbers across sources with different naming formats', () => {
    expect(parseComicChapterIdentity('第123話 决战')).toMatchObject({ kind: 'chapter', num: 123 })
    expect(parseComicChapterIdentity('第十二话')).toMatchObject({ kind: 'chapter', num: 12 })
    expect(parseComicChapterIdentity('番外篇 01')).toMatchObject({ kind: 'extra', num: 1 })

    const targetChapters: ComicChapter[] = [
      { id: 'c1', title: 'Ch.1 序幕', index: 0 },
      { id: 'c2', title: 'Ch.122 激战', index: 1 },
      { id: 'c3', title: '123话 真相', index: 2 },
      { id: 'c4', title: '124话 尾声', index: 3 }
    ]
    const matched = findMatchedComicChapterIndex('第 123 話 决战', 50, 200, targetChapters)
    expect(matched).toBe(2)
  })
})

describe('comicService & builtin sources policy', () => {
  it('ships 12 verified clean non-18+ sources (8 direct enabled, 4 proxy disabled by default)', () => {
    const merged = mergeComicSourcesWithPrefs([])
    expect(merged).toHaveLength(12)
    expect(BUILTIN_COMIC_ADAPTERS).toHaveLength(12)

    const direct = merged.filter((s) => !s.requiresProxy)
    const proxy = merged.filter((s) => s.requiresProxy)
    expect(direct).toHaveLength(8)
    expect(proxy).toHaveLength(4)
    expect(direct.every((s) => s.enabled)).toBe(true)
    expect(proxy.every((s) => !s.enabled)).toBe(true)

    const nsfwPattern = /18\+|hentai|jmcomic|nhentai|ehentai|hitomi|wnacg|禁漫|绅士|成人|里番/i
    for (const src of merged) {
      expect(nsfwPattern.test(`${src.id} ${src.name} ${src.description}`)).toBe(false)
    }
  })

  it('builds /proxy/comic-image URLs honoring useProxy and referer=none', () => {
    const directUrl = buildComicImageProxyUrl('https://cdn.example.com/1.jpg', 'http://127.0.0.1:41234', {
      referer: 'none',
      requiresProxy: false
    })
    expect(directUrl).toContain('http://127.0.0.1:41234/proxy/comic-image?')
    expect(directUrl).toContain('referer=none')
    expect(directUrl).not.toContain('useProxy=1')

    const proxyUrl = buildComicImageProxyUrl('https://cdn.copy.com/2.webp', 'http://127.0.0.1:41234', {
      referer: 'https://www.copy4000.com/',
      requiresProxy: true,
      manualProxyUrl: 'http://127.0.0.1:7897'
    })
    expect(proxyUrl).toContain('useProxy=1')
    expect(proxyUrl).toContain('proxy=http%3A%2F%2F127.0.0.1%3A7897')
  })
})

describe('webdavSync comic fields backward compatibility', () => {
  it('merges comic bookshelf, history, and source prefs without breaking legacy bundles', async () => {
    const mergedShelf = mergeComicBookshelfLists(
      [
        {
          key: 'onepiece',
          sourceId: 'baozimh',
          sourceName: '包子漫画',
          comicId: 'op',
          title: '海贼王',
          cover: 'https://img.example.com/op.jpg',
          addedAt: 100,
          updatedAt: 200
        }
      ],
      [
        {
          key: 'onepiece',
          sourceId: 'zaimanhua',
          sourceName: '再漫画',
          comicId: 'op2',
          title: '海贼王',
          cover: 'https://img.example.com/op2.jpg',
          addedAt: 100,
          updatedAt: 150
        },
        {
          key: 'sl',
          sourceId: 'hipmh',
          sourceName: '嗨皮漫画',
          comicId: 'sl',
          title: '我独自升级',
          cover: 'https://img.example.com/sl.jpg',
          addedAt: 300,
          updatedAt: 300
        }
      ]
    )
    expect(mergedShelf).toHaveLength(2)
    expect(mergedShelf.find((b) => b.key === 'onepiece')?.sourceId).toBe('baozimh')

    const mergedHist = mergeComicHistoryLists(
      [
        {
          key: 'onepiece',
          sourceId: 'baozimh',
          sourceName: '包子漫画',
          comicId: 'op',
          title: '海贼王',
          cover: 'https://img.example.com/op.jpg',
          chapterId: 'ch1100',
          chapterTitle: '第1100话',
          chapterIndex: 1099,
          pageIndex: 5,
          updatedAt: 500
        }
      ],
      [
        {
          key: 'onepiece',
          sourceId: 'baozimh',
          sourceName: '包子漫画',
          comicId: 'op',
          title: '海贼王',
          cover: 'https://img.example.com/op.jpg',
          chapterId: 'ch1090',
          chapterTitle: '第1090话',
          chapterIndex: 1089,
          pageIndex: 2,
          updatedAt: 400
        }
      ]
    )
    expect(mergedHist[0].chapterIndex).toBe(1099)

    const localPrefs: ComicSourceUserPref[] = [
      { id: 'baozimh', enabled: true, order: 0, customBaseUrl: 'https://mirror.bz.com' }
    ]
    const remotePrefs: ComicSourceUserPref[] = [
      { id: 'baozimh', enabled: true, order: 0 },
      { id: 'copymanga', enabled: true, order: 8 }
    ]
    const mergedPrefs = mergeComicSourcePrefs(localPrefs, remotePrefs)
    expect(mergedPrefs).toHaveLength(2)
    expect(mergedPrefs.find((p) => p.id === 'baozimh')?.customBaseUrl).toBe('https://mirror.bz.com')

    // 模拟远端是旧版 CineBox（不含任何 comic* 字段）的 sync.json
    let uploadedBody = ''
    const syncOut = await performWebDavSync(
      {
        enabled: true,
        serverUrl: 'https://dav.example.com',
        username: 'u',
        password: 'p',
        syncHistory: true,
        syncFavorites: true,
        syncDanmakuBlockWords: true,
        syncSources: true
      },
      {
        history: [],
        favorites: [],
        danmakuBlockWords: [],
        sources: [],
        webRules: [],
        comicBookshelf: mergedShelf,
        comicHistory: mergedHist,
        comicSourcePrefs: mergedPrefs
      },
      'all',
      {
        async request(req: HttpRequestOptions) {
          if (req.method === 'GET') {
            return {
              status: 200,
              headers: {},
              text: JSON.stringify({
                version: 1,
                updatedAt: 500,
                history: [],
                favorites: [],
                danmakuBlockWords: ['旧屏蔽词'],
                sources: [],
                webRules: []
              })
            }
          }
          if (req.method === 'PUT') {
            uploadedBody = String(req.body || '')
            return { status: 201, headers: {}, text: '' }
          }
          return { status: 201, headers: {}, text: '' }
        }
      }
    )

    expect(syncOut.result.ok).toBe(true)
    expect(syncOut.merged.danmakuBlockWords).toContain('旧屏蔽词')
    expect(syncOut.merged.comicBookshelf).toHaveLength(2)
    expect(syncOut.merged.comicHistory).toHaveLength(1)
    expect(JSON.parse(uploadedBody).comicBookshelf).toHaveLength(2)
  })
})
