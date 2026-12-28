import { describe, expect, it } from 'vitest'
import type { HttpRequestOptions, HttpResponse, HttpTransport } from '../src/core/httpClient'
import {
  MobileMediaEngine,
  mergeDefaultWebRules,
  parseImportedWebRulesForMobile,
  selectWebRulesForMedia
} from '../src/core/mobileSourceCore'
import type { WebSiteRule } from '../src/shared/types'

function createMockTransport(handler: (req: HttpRequestOptions) => string): HttpTransport {
  return {
    async request(req: HttpRequestOptions): Promise<HttpResponse> {
      return {
        status: 200,
        headers: {},
        text: handler(req)
      }
    }
  }
}

describe('mobileSourceCore web rules parity', () => {
  it('tests anime rules with anime keywords instead of drama title', async () => {
    const requestedUrls: string[] = []
    const transport = createMockTransport((req) => {
      requestedUrls.push(req.url)
      if (req.url.includes(encodeURIComponent('海贼王'))) {
        return `<html><body><div class="list"><ul><li><h2><a href="/vod/101.html">海贼王</a></h2></li></ul></div></body></html>`
      }
      return '<html><body><div class="list"><ul></ul></div></body></html>'
    })
    const engine = new MobileMediaEngine(transport)
    const animeRule: WebSiteRule = {
      id: 'kazumi_baimao',
      name: 'baimao',
      category: 'anime',
      requiresProxy: false,
      baseUrl: 'https://www.baimaodm.com',
      enabled: true,
      ruleFormat: 'kazumi',
      searchMode: 'xpath',
      chapterMode: 'xpath',
      searchUrl: 'https://www.baimaodm.com/s_all?ex=1&kw={keyword}',
      searchItemSelector: '//div[@class="list"]/ul/li',
      searchTitleSelector: '//h2/a',
      searchLinkSelector: '//h2/a',
      episodeGroupSelector: '//ul[@class="eps"]',
      episodeItemSelector: '//li/a',
      needsSniff: true
    }

    const res = await engine.testWebRule(animeRule)
    expect(res.status).toBe('ok')
    expect(requestedUrls[0]).toContain(encodeURIComponent('海贼王'))
    expect(requestedUrls.some((u) => u.includes(encodeURIComponent('庆余年')))).toBe(false)
  })

  it('streams CSS, XPath and Kazumi API web rules in searchAllWebRules with posters and remarks', async () => {
    const transport = createMockTransport((req) => {
      if (req.url.includes('cinema.test/search')) {
        return `
          <div class="card">
            <a class="title" href="/v/1.html" title="东京喰种">东京喰种</a>
            <img data-original="/img/ghoul.jpg" />
            <span class="note">更新至12集</span>
          </div>
        `
      }
      if (req.url.includes('cinema.test/v/1.html')) {
        return `
          <div class="tabs"><span>蓝光线路</span></div>
          <div class="plist"><a href="/play/1-1.html">第01集</a><a href="/play/1-2.html">第02集</a></div>
        `
      }
      if (req.url.includes('api.sorani.test/video?')) {
        return JSON.stringify({
          data: {
            records: [{ id: '998', title: '东京喰种√A' }]
          }
        })
      }
      if (req.url.includes('api.sorani.test/video/998')) {
        return JSON.stringify({
          data: {
            episodes: [
              { episodeLabel: '第01集', episodeOrder: '1' },
              { episodeLabel: '第02集', episodeOrder: '2' }
            ]
          }
        })
      }
      return ''
    })

    const engine = new MobileMediaEngine(transport)
    const rules: WebSiteRule[] = [
      {
        id: 'css_1',
        name: '测试影院',
        category: 'cinema',
        requiresProxy: false,
        baseUrl: 'https://cinema.test',
        enabled: true,
        searchUrl: 'https://cinema.test/search?wd={keyword}',
        searchItemSelector: '.card',
        searchTitleSelector: '.title',
        searchLinkSelector: '.title',
        searchPosterSelector: 'img',
        searchRemarksSelector: '.note',
        episodeGroupSelector: '.plist',
        episodeGroupNameSelector: '.tabs span',
        episodeItemSelector: 'a',
        needsSniff: true
      },
      {
        id: 'api_1',
        name: 'sorani',
        category: 'anime',
        requiresProxy: false,
        baseUrl: 'https://www.sorani.test',
        enabled: true,
        ruleFormat: 'kazumi',
        searchMode: 'api',
        chapterMode: 'api',
        searchUrl: '',
        searchItemSelector: '',
        searchTitleSelector: './/a',
        searchLinkSelector: './/a',
        episodeItemSelector: '',
        searchApiConfig: {
          request: {
            method: 'GET',
            url: 'https://api.sorani.test/video',
            query: { keyword: '@keyword' }
          },
          listPath: '$.data.records[*]',
          namePath: '$.title',
          sourcePath: '$.id'
        },
        chapterApiConfig: {
          request: {
            method: 'GET',
            url: 'https://api.sorani.test/video/@source'
          },
          format: 'nested',
          roadsPath: '$.data',
          episodesPath: '$.episodes[*]',
          episodeNamePath: '$.episodeLabel',
          episodeUrlPath: '$.episodeOrder',
          episodePage: {
            url: 'https://www.sorani.test/anime/@source/ep/@episodeUrl'
          }
        },
        needsSniff: true
      }
    ]

    const hits: Array<{ title: string; poster: string; remarks?: string; epCount: number }> = []
    await engine.searchAllWebRules('东京喰种', rules, {
      showProxySources: false,
      onHit: (h) =>
        hits.push({
          title: h.title,
          poster: h.poster,
          remarks: h.remarks,
          epCount: h.lines[0]?.episodes.length || 0
        })
    })

    expect(hits.length).toBe(2)
    const cssHit = hits.find((h) => h.title === '东京喰种')
    expect(cssHit?.poster).toBe('https://cinema.test/img/ghoul.jpg')
    expect(cssHit?.remarks).toBe('更新至12集')
    expect(cssHit?.epCount).toBe(2)

    const apiHit = hits.find((h) => h.title === '东京喰种√A')
    expect(apiHit?.epCount).toBe(2)
  })

  it('aborts remaining searchAllWebRules requests when isCancelled flips true', async () => {
    let calls = 0
    let cancelled = false
    const transport = createMockTransport(() => {
      calls++
      cancelled = true
      return '<div class="card"><a href="/v/1.html">东京喰种</a></div>'
    })
    const engine = new MobileMediaEngine(transport)
    const rules: WebSiteRule[] = Array.from({ length: 10 }, (_, idx) => ({
      id: `r_${idx}`,
      name: `站${idx}`,
      category: 'anime',
      requiresProxy: false,
      baseUrl: `https://site${idx}.test`,
      enabled: true,
      searchUrl: `https://site${idx}.test/s?wd={keyword}`,
      searchItemSelector: '.card',
      searchTitleSelector: 'a',
      searchLinkSelector: 'a',
      episodeItemSelector: 'a',
      needsSniff: true
    }))

    const emitted: string[] = []
    await engine.searchAllWebRules('东京喰种', rules, {
      showProxySources: false,
      maxConcurrency: 1,
      isCancelled: () => cancelled,
      onHit: (h) => emitted.push(h.title)
    })

    expect(calls).toBe(1)
    expect(emitted.length).toBe(0)
  })

  it('selectWebRulesForMedia keeps all active rules without 14-item truncation and prioritizes anime', () => {
    const rules: WebSiteRule[] = Array.from({ length: 25 }, (_, idx) => ({
      id: `r_${idx}`,
      name: `Rule ${idx}`,
      category: idx >= 20 ? 'anime' : 'cinema',
      requiresProxy: false,
      baseUrl: `https://r${idx}.test`,
      enabled: true,
      searchUrl: `https://r${idx}.test/s?wd={keyword}`,
      searchItemSelector: '.a',
      searchTitleSelector: 'a',
      searchLinkSelector: 'a',
      episodeItemSelector: 'a',
      needsSniff: true
    }))

    const selectedAnime = selectWebRulesForMedia(rules, {
      typeName: '日韩动漫',
      area: '日本',
      showProxySources: false
    })
    expect(selectedAnime.length).toBe(25)
    expect(selectedAnime.slice(0, 5).every((r) => r.category === 'anime')).toBe(true)

    const selectedDrama = selectWebRulesForMedia(rules, {
      typeName: '剧情',
      area: '日本',
      showProxySources: false
    })
    expect(selectedDrama.length).toBe(25)
  })

  it('parses Kazumi JSON rules and merges newly added default rules on upgrade', () => {
    const imported = parseImportedWebRulesForMobile([
      {
        name: 'demoAnime',
        baseURL: 'https://demo-anime.test/',
        searchURL: 'https://demo-anime.test/search?wd=@keyword',
        searchList: '//ul/li',
        searchName: './/a',
        searchResult: './/a',
        chapterRoads: '//div[@class="road"]',
        chapterResult: './/a'
      }
    ])
    expect(imported.length).toBe(1)
    expect(imported[0].ruleFormat).toBe('kazumi')
    expect(imported[0].searchUrl).toContain('{keyword}')
    expect(imported[0].category).toBe('anime')

    const { rules, changed } = mergeDefaultWebRules(
      [
        { ...imported[0], enabled: false },
        {
          id: 'web_ncat_tpl',
          name: 'obsolete',
          category: 'cinema',
          requiresProxy: false,
          baseUrl: 'https://old.test',
          enabled: true,
          searchUrl: 'https://old.test',
          searchItemSelector: 'a',
          searchTitleSelector: 'a',
          searchLinkSelector: 'a',
          episodeItemSelector: 'a',
          needsSniff: true
        }
      ],
      [
        {
          id: 'new_default',
          name: '新预置源',
          category: 'anime',
          requiresProxy: false,
          baseUrl: 'https://new-default.test',
          enabled: true,
          searchUrl: 'https://new-default.test/s?wd={keyword}',
          searchItemSelector: 'a',
          searchTitleSelector: 'a',
          searchLinkSelector: 'a',
          episodeItemSelector: 'a',
          needsSniff: true
        }
      ]
    )

    expect(changed).toBe(true)
    expect(rules.some((r) => r.id === 'web_ncat_tpl')).toBe(false)
    expect(rules.find((r) => r.baseUrl === 'https://demo-anime.test')?.enabled).toBe(false)
    expect(rules.some((r) => r.baseUrl === 'https://new-default.test')).toBe(true)
  })
})
