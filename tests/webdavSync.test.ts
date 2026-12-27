import crypto from 'crypto'
import { describe, expect, it } from 'vitest'
import type { HttpRequestOptions, HttpResponse, HttpTransport } from '../src/core/httpClient'
import { md5Hex } from '../src/core/md5'
import {
  mergeBlockWords,
  mergeFavoriteLists,
  mergeHistoryLists,
  performWebDavSync,
  testWebDavConnection
} from '../src/core/webdavSync'

function createMockTransport(handler: (req: HttpRequestOptions) => HttpResponse): HttpTransport {
  return {
    async request(req) {
      return handler(req)
    }
  }
}

describe('md5Hex', () => {
  it('matches standard MD5 test vectors', () => {
    expect(md5Hex('')).toBe('d41d8cd98f00b204e9800998ecf8427e')
    expect(md5Hex('hello')).toBe('5d41402abc4b2a76b9719d911017c592')
    const expectedUtf8 = crypto.createHash('md5').update('CineBox弹幕', 'utf8').digest('hex')
    expect(md5Hex('CineBox弹幕')).toBe(expectedUtf8)
  })
})

describe('webdavSync', () => {
  it('passes PROPFIND connection test and creates CineBox dir', async () => {
    const methods: string[] = []
    const transport = createMockTransport((req) => {
      methods.push(`${req.method}:${req.url}`)
      return { status: req.method === 'PROPFIND' ? 207 : 201, headers: {}, text: '' }
    })

    const res = await testWebDavConnection(
      { serverUrl: 'https://dav.example.com/dav/', username: 'u', password: 'p' },
      transport
    )
    expect(res.ok).toBe(true)
    expect(methods[0]).toBe('PROPFIND:https://dav.example.com/dav/')
    expect(methods[1]).toBe('MKCOL:https://dav.example.com/dav/CineBox/')
  })

  it('reports 401 auth error clearly', async () => {
    const transport = createMockTransport(() => ({ status: 401, headers: {}, text: '' }))
    const res = await testWebDavConnection(
      { serverUrl: 'https://dav.example.com/dav/', username: 'bad', password: 'bad' },
      transport
    )
    expect(res.ok).toBe(false)
    expect(res.status).toBe(401)
  })

  it('merges history by latest updatedAt and deduplicates favorites and block words', () => {
    const mergedHist = mergeHistoryLists(
      [
        {
          key: 'a',
          title: 'A',
          poster: '',
          sourceId: 's1',
          sourceName: 'S1',
          vodId: '1',
          episodeIndex: 1,
          episodeName: '第2集',
          positionSec: 120,
          durationSec: 2400,
          updatedAt: 200
        }
      ],
      [
        {
          key: 'a',
          title: 'A',
          poster: '',
          sourceId: 's1',
          sourceName: 'S1',
          vodId: '1',
          episodeIndex: 0,
          episodeName: '第1集',
          positionSec: 50,
          durationSec: 2400,
          updatedAt: 100
        },
        {
          key: 'b',
          title: 'B',
          poster: '',
          sourceId: 's2',
          sourceName: 'S2',
          vodId: '2',
          episodeIndex: 3,
          episodeName: '第4集',
          positionSec: 300,
          durationSec: 2400,
          updatedAt: 300
        }
      ]
    )
    expect(mergedHist).toHaveLength(2)
    expect(mergedHist[0].key).toBe('b')
    expect(mergedHist[1].episodeIndex).toBe(1)

    const mergedFav = mergeFavoriteLists(
      [{ key: 'k1', title: '剧1', poster: '', addedAt: 10 }],
      [
        { key: 'k1', title: '剧1', poster: '', addedAt: 20 },
        { key: 'k2', title: '剧2', poster: '', addedAt: 15 }
      ]
    )
    expect(mergedFav.map((f) => f.key)).toEqual(['k1', 'k2'])

    expect(mergeBlockWords(['剧透', '广告'], ['广告', '引战'])).toEqual(['剧透', '广告', '引战'])
  })

  it('performs full round-trip WebDAV GET + merge + PUT', async () => {
    let uploaded = ''
    const remoteJson = JSON.stringify({
      version: 1,
      updatedAt: 100,
      history: [],
      favorites: [{ key: 'remote_1', title: '远端收藏', poster: '', addedAt: 50 }],
      danmakuBlockWords: ['远端屏蔽'],
      sources: [],
      webRules: []
    })

    const transport = createMockTransport((req) => {
      if (req.method === 'GET') return { status: 200, headers: {}, text: remoteJson }
      if (req.method === 'MKCOL') return { status: 405, headers: {}, text: '' }
      if (req.method === 'PUT') {
        uploaded = req.body || ''
        return { status: 201, headers: {}, text: '' }
      }
      return { status: 200, headers: {}, text: '' }
    })

    const { result, merged } = await performWebDavSync(
      {
        enabled: true,
        serverUrl: 'https://dav.example.com/dav',
        username: 'u',
        password: 'p',
        syncHistory: true,
        syncFavorites: true,
        syncDanmakuBlockWords: true,
        syncSources: false
      },
      {
        history: [],
        favorites: [{ key: 'local_1', title: '本地收藏', poster: '', addedAt: 80 }],
        danmakuBlockWords: ['本地屏蔽'],
        sources: [],
        webRules: []
      },
      'all',
      transport
    )

    expect(result.ok).toBe(true)
    expect(merged.favorites).toHaveLength(2)
    expect(merged.danmakuBlockWords).toEqual(['本地屏蔽', '远端屏蔽'])
    expect(uploaded).toContain('remote_1')
    expect(uploaded).toContain('local_1')
  })
})
