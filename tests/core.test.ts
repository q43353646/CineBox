import { describe, expect, it } from 'vitest'
import { filterM3u8Playlist } from '../src/main/proxy/streamProxy'
import {
  normalizeTitle,
  parseImportedSources,
  parseMacCmsResponse,
  parsePlayGroups
} from '../src/main/services/sourceEngine'
import {
  extractEpisodeNumber,
  parseBilibiliXmlDanmaku,
  parseIqiyiXmlDanmaku
} from '../src/main/danmaku/types'
import {
  parseImportedWebRules,
  selectRulesForMedia,
  WebRuleEngine
} from '../src/main/services/webRuleEngine'

describe('m3u8 intelligent ad filter', () => {
  it('strips mid-roll discontinuity ad block from different host/path while keeping main video', () => {
    const playlist = [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      '#EXT-X-TARGETDURATION:10',
      '#EXTINF:10.0,',
      'https://cdn-main.example.com/v1/001.ts',
      '#EXTINF:10.0,',
      'https://cdn-main.example.com/v1/002.ts',
      '#EXTINF:100.0,',
      'https://cdn-main.example.com/v1/003.ts',
      '#EXTINF:100.0,',
      'https://cdn-main.example.com/v1/004.ts',
      '#EXT-X-DISCONTINUITY',
      '#EXTINF:8.0,',
      'https://ad-cdn.other.net/promo/ad1.ts',
      '#EXTINF:7.0,',
      'https://ad-cdn.other.net/promo/ad2.ts',
      '#EXT-X-DISCONTINUITY',
      '#EXTINF:10.0,',
      'https://cdn-main.example.com/v1/005.ts',
      '#EXT-X-ENDLIST'
    ].join('\n')

    const res = filterM3u8Playlist(playlist, 'https://cdn-main.example.com/v1/index.m3u8', {
      adFilter: true
    })

    expect(res.isMaster).toBe(false)
    expect(res.stats.removedSegments).toBe(2)
    expect(res.stats.removedDurationSec).toBe(15)
    expect(res.content).not.toContain('ad-cdn.other.net')
    expect(res.content).toContain('https://cdn-main.example.com/v1/001.ts')
    expect(res.content).toContain('https://cdn-main.example.com/v1/005.ts')
  })

  it('keeps all segments intact when adFilter is disabled', () => {
    const playlist = [
      '#EXTM3U',
      '#EXTINF:10.0,',
      'https://cdn-main.example.com/v1/001.ts',
      '#EXT-X-DISCONTINUITY',
      '#EXTINF:10.0,',
      'https://cdn-main.example.com/ad/01.ts',
      '#EXT-X-ENDLIST'
    ].join('\n')

    const res = filterM3u8Playlist(playlist, 'https://cdn-main.example.com/v1/index.m3u8', {
      adFilter: false
    })
    expect(res.stats.removedSegments).toBe(0)
    expect(res.content).toContain('/ad/01.ts')
  })
})

describe('MacCMS source parsing and multi-format import', () => {
  it('parses play groups and prioritizes m3u8 lines', () => {
    const groups = parsePlayGroups(
      'yun$$$ffm3u8',
      '第01集$https://example.com/play/1.html#第02集$https://example.com/play/2.html$$$第01集$https://cdn.example.com/1.m3u8#第02集$https://cdn.example.com/2.m3u8'
    )
    expect(groups.length).toBe(2)
    expect(groups[0].playFrom).toBe('ffm3u8')
    expect(groups[0].hasM3u8).toBe(true)
    expect(groups[0].episodes[1].url).toBe('https://cdn.example.com/2.m3u8')
  })

  it('parses XML MacCMS responses properly', () => {
    const xml = `<?xml version="1.0" encoding="utf-8"?>
    <rss version="5.1">
      <list page="1" pagecount="5">
        <video>
          <id>101</id>
          <name><![CDATA[庆余年]]></name>
          <type>国产剧</type>
          <pic>https://img.example.com/1.jpg</pic>
          <year>2024</year>
          <dl><dd flag="m3u8"><![CDATA[第01集$https://cdn.example.com/ep1.m3u8]]></dd></dl>
        </video>
      </list>
      <class><ty id="13">国产剧</ty></class>
    </rss>`

    const parsed = parseMacCmsResponse(xml)
    expect(parsed.categories).toEqual([{ id: '13', name: '国产剧' }])
    expect(parsed.list.length).toBe(1)
    expect(parsed.list[0].vod_name).toBe('庆余年')
    expect(parsed.list[0].vod_play_url).toContain('ep1.m3u8')
  })

  it('imports CineBox array, LibreTV api_site object, and ZyPlayer sites formats', () => {
    const libre = parseImportedSources({
      api_site: {
        ff: { name: '非凡', api: 'https://api.ffzyapi.com/api.php/provide/vod/' }
      }
    })
    expect(libre.length).toBe(1)
    expect(libre[0].name).toBe('非凡')

    const zy = parseImportedSources({
      sites: [{ key: 'hh', name: '豪华', api: 'https://hhzyapi.com/api.php/provide/vod/' }]
    })
    expect(zy.length).toBe(1)
    expect(zy[0].id).toBe('hh')

    expect(normalizeTitle('《庆余年》 HD中字')).toBe('庆余年')
  })
})

describe('Danmaku XML parsing and episode extraction', () => {
  it('parses Bilibili and iQIYI XML payloads', () => {
    const biliXml = `<i><d p="12.5,1,25,16777215,1700000000,0,abc,1">高能预警</d><d p="30.0,5,25,16711680,1700000001,0,def,2">顶部红字</d></i>`
    const bili = parseBilibiliXmlDanmaku(biliXml, 'bilibili')
    expect(bili.length).toBe(2)
    expect(bili[0]).toMatchObject({ time: 12.5, text: '高能预警', mode: 0, color: '#ffffff' })
    expect(bili[1]).toMatchObject({ time: 30, text: '顶部红字', mode: 1, color: '#ff0000' })

    const iqiyiXml = `<danmu><data><entry><list><bulletInfo><content>京海不大，创造神话</content><showTime>5.2</showTime><color>00ff00</color><position>0</position></bulletInfo></list></entry></data></danmu>`
    const iq = parseIqiyiXmlDanmaku(iqiyiXml)
    expect(iq.length).toBe(1)
    expect(iq[0]).toMatchObject({ time: 5.2, text: '京海不大，创造神话', color: '#00ff00' })
  })

  it('extracts episode numbers accurately from Chinese and English labels', () => {
    expect(extractEpisodeNumber('第08集')).toBe(8)
    expect(extractEpisodeNumber('EP12 导演剪辑版')).toBe(12)
    expect(extractEpisodeNumber('HD中字', 1)).toBe(1)
  })
})

describe('WebRuleEngine parsing for 549.tv / Kazumi-style online video sites', () => {
  it('parses search and multi-group episode HTML and imports rule JSON', () => {
    const rules = parseImportedWebRules([
      {
        name: '示例高清影院',
        baseUrl: 'https://demo-cinema.example',
        searchUrl: 'https://demo-cinema.example/search?wd={keyword}',
        searchItemSelector: '.module-card-item',
        searchTitleSelector: '.module-card-item-title a',
        searchLinkSelector: '.module-card-item-title a',
        episodeGroupSelector: '.module-play-list',
        episodeGroupNameSelector: '.module-tab-item',
        episodeItemSelector: 'a.module-play-list-link',
        needsSniff: true,
        qualityHint: '1080P 蓝光网页源'
      }
    ])
    expect(rules.length).toBe(1)

    const engine = new WebRuleEngine()
    const searchHtml = `<div class="module-card-item"><div class="module-card-item-title"><a href="/voddetail/88.html">狂飙</a></div></div>`
    const hits = engine.parseSearchHtml(searchHtml, rules[0], 120)
    expect(hits.length).toBe(1)
    expect(hits[0].detailUrl).toBe('https://demo-cinema.example/voddetail/88.html')

    const detailHtml = `
      <div class="module-tab-item">极速蓝光</div>
      <div class="module-play-list">
        <a class="module-play-list-link" href="/vodplay/88-1-1.html">第01集</a>
        <a class="module-play-list-link" href="/vodplay/88-1-2.html">第02集</a>
      </div>`
    const lines = engine.parseDetailHtml(detailHtml, rules[0], hits[0].detailUrl, 120)
    expect(lines.length).toBe(1)
    expect(lines[0].kind).toBe('web')
    expect(lines[0].needsSniff).toBe(true)
    expect(lines[0].episodes.length).toBe(2)
    expect(lines[0].episodes[0].url).toBe('https://demo-cinema.example/vodplay/88-1-1.html')
  })

  it('strictly hides proxy rules when showProxySources is false and routes by media category', () => {
    const sampleRules = parseImportedWebRules([
      {
        id: 'r_cinema',
        name: '在线影院A',
        category: 'cinema',
        requiresProxy: false,
        baseUrl: 'https://a.example',
        searchUrl: 'https://a.example/s?wd={keyword}',
        searchItemSelector: '.a',
        episodeItemSelector: 'a'
      },
      {
        id: 'r_anime',
        name: '番剧B',
        category: 'anime',
        requiresProxy: false,
        baseUrl: 'https://b.example',
        searchUrl: 'https://b.example/s?wd={keyword}',
        searchItemSelector: '.a',
        episodeItemSelector: 'a'
      },
      {
        id: 'r_featured',
        name: '韩剧C',
        category: 'featured',
        requiresProxy: false,
        baseUrl: 'https://c.example',
        searchUrl: 'https://c.example/s?wd={keyword}',
        searchItemSelector: '.a',
        episodeItemSelector: 'a'
      },
      {
        id: 'r_proxy',
        name: '海外D',
        category: 'proxy',
        requiresProxy: true,
        baseUrl: 'https://d.example',
        searchUrl: 'https://d.example/s?wd={keyword}',
        searchItemSelector: '.a',
        episodeItemSelector: 'a'
      }
    ])

    // 1. 默认关闭 showProxySources 时，即使存在代理地址，需代理规则也绝不被选中
    const hidden = selectRulesForMedia(sampleRules, {
      typeName: '剧情',
      area: '中国大陆',
      showProxySources: false,
      proxyUrl: 'http://127.0.0.1:7897'
    })
    expect(hidden.some((r) => r.requiresProxy)).toBe(false)
    expect(hidden.some((r) => r.category === 'anime')).toBe(false)

    // 2. 动漫类型自动优先匹配 anime 分组
    const animeSelected = selectRulesForMedia(sampleRules, {
      typeName: '动漫 动画',
      area: '日本',
      showProxySources: false,
      proxyUrl: ''
    })
    expect(animeSelected[0].id).toBe('r_anime')

    // 3. 开启 showProxySources 且检测到代理时，纳入 proxy 规则
    const withProxy = selectRulesForMedia(sampleRules, {
      typeName: '剧情',
      area: '韩国',
      showProxySources: true,
      proxyUrl: 'http://127.0.0.1:7897'
    })
    expect(withProxy[0].id).toBe('r_featured')
    expect(withProxy.some((r) => r.id === 'r_proxy')).toBe(true)
  })
})
