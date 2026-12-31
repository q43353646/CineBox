import { describe, expect, it } from 'vitest'
import {
  computeScrollAnchorDelta,
  estimateDefaultPageHeight,
  evaluateTailChapterGuard,
  pickStableCurrentPage,
  shouldKeepPageMounted,
  type ComicPageLoadStatus
} from '../src/shared/comicReaderGuard'
import {
  buildComicOfflineTaskId,
  buildOfflineM3u8Manifest,
  buildVideoOfflineTaskId,
  pickBestVariantFromMaster
} from '../src/shared/offlineHls'
import {
  buildFallbackSourcesForEpisode,
  clonePlainData,
  isSniffTimeoutError,
  matchEpisodeInLine,
  resolveIsolatedCacheRootDir
} from '../src/shared/offlineSourceMatch'
import type { SourceLine } from '../src/shared/types'

describe('comicReaderGuard - 条漫防塌陷、锚点补偿与末页护栏', () => {
  it('为手机与桌面容器估算合理非零占位高度', () => {
    expect(estimateDefaultPageHeight(390)).toBeGreaterThanOrEqual(540)
    expect(estimateDefaultPageHeight(780)).toBeGreaterThanOrEqual(1000)
    expect(estimateDefaultPageHeight(0)).toBeGreaterThanOrEqual(540)
  })

  it('未测出真实高度的下方页面在宽容半径内不轻易卸载，上方远端页不触发多余加载防顶跑', () => {
    expect(shouldKeepPageMounted(15, 2, false, 10)).toBe(true)
    expect(shouldKeepPageMounted(15, 2, true, 10)).toBe(false)
    expect(shouldKeepPageMounted(30, 2, false, 10)).toBe(false)
    // 视口上方：仅近 2 页挂载，避免上方未读远页加载撑高顶跑当前视口
    expect(shouldKeepPageMounted(73, 75, false, 10)).toBe(true)
    expect(shouldKeepPageMounted(68, 75, false, 10)).toBe(false)
    expect(shouldKeepPageMounted(71, 75, true, 10)).toBe(true)
  })

  it('上方图片加载撑高时返回精确 scrollTop 锚点补偿，下方撑高返回 0', () => {
    expect(computeScrollAnchorDelta(4, 8, 2000, 5000, 600, 1250)).toBe(650)
    expect(computeScrollAnchorDelta(4, 8, 2000, 5000, 900, 500)).toBe(-400)
    expect(computeScrollAnchorDelta(10, 8, 6200, 5000, 600, 1200)).toBe(0)
  })

  it('pickStableCurrentPage 按视口阅读焦点线单调稳定定位页码', () => {
    const rects = Array.from({ length: 10 }, (_, i) => ({
      idx: i,
      top: i * 800,
      height: 800
    }))
    expect(pickStableCurrentPage(rects, 0, 700, 0)).toBe(0)
    expect(pickStableCurrentPage(rects, 1500, 700, 1)).toBe(2)
    expect(pickStableCurrentPage(rects, 7200, 700, 8)).toBe(9)
  })

  it('总24页且第23、24页未加载完成时，章末护栏拦截下一章与自动跳章', () => {
    const statuses: ComicPageLoadStatus[] = Array.from({ length: 24 }, (_, i) =>
      i <= 21 ? 'loaded' : 'loading'
    )
    const guard = evaluateTailChapterGuard(statuses, 3)
    expect(guard.ready).toBe(false)
    expect(guard.blockAutoNext).toBe(true)
    expect(guard.pendingPages).toEqual([23, 24])
    expect(guard.errorPages).toEqual([])
  })

  it('末页存在加载失败时同样阻止自动跳章并准确报出失败页码', () => {
    const statuses: ComicPageLoadStatus[] = ['loaded', 'loaded', 'loaded', 'error']
    const guard = evaluateTailChapterGuard(statuses, 3)
    expect(guard.ready).toBe(false)
    expect(guard.blockAutoNext).toBe(true)
    expect(guard.errorPages).toEqual([4])
  })

  it('最后3页全部加载完成后放行下一章主按钮', () => {
    const statuses: ComicPageLoadStatus[] = Array.from({ length: 24 }, () => 'loaded')
    const guard = evaluateTailChapterGuard(statuses, 3)
    expect(guard.ready).toBe(true)
    expect(guard.blockAutoNext).toBe(false)
    expect(guard.pendingPages).toEqual([])
    expect(guard.errorPages).toEqual([])
  })
})

describe('offlineHls - 离线 HLS 解析、去广告与本地化改写', () => {
  it('从 Master m3u8 正确挑选最高分辨率/最高码率子播放列表', () => {
    const master = [
      '#EXTM3U',
      '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=854x480',
      '480p/index.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=2800000,RESOLUTION=1920x1080',
      '1080p/index.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=1280x720',
      '720p/index.m3u8'
    ].join('\n')
    const best = pickBestVariantFromMaster(master, 'https://cdn.example.com/v/master.m3u8')
    expect(best).toBe('https://cdn.example.com/v/1080p/index.m3u8')
  })

  it('剥离广告切片并把 AES-128 Key、MAP 与分片改写为纯本地相对文件名', () => {
    const mediaM3u8 = [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      '#EXT-X-TARGETDURATION:10',
      '#EXT-X-KEY:METHOD=AES-128,URI="enc.key"',
      '#EXT-X-MAP:URI="init.mp4"',
      '#EXTINF:10.0,',
      'main_01.ts',
      '#EXTINF:10.0,',
      'main_02.ts',
      '#EXT-X-DISCONTINUITY',
      '#EXTINF:5.0,',
      'https://ads.bad.com/ads/guanggao_01.ts',
      '#EXT-X-DISCONTINUITY',
      '#EXTINF:10.0,',
      'main_03.ts',
      '#EXT-X-ENDLIST'
    ].join('\n')

    const res = buildOfflineM3u8Manifest(mediaM3u8, 'https://cdn.example.com/hls/index.m3u8', true)
    expect(res.isMaster).toBe(false)
    expect(res.adRemovedSegments).toBe(1)
    expect(res.keys).toEqual([
      { url: 'https://cdn.example.com/hls/enc.key', fileName: 'key_0.key' }
    ])
    expect(res.maps).toEqual([
      { url: 'https://cdn.example.com/hls/init.mp4', fileName: 'map_0.mp4' }
    ])
    expect(res.segments.map((s) => s.fileName)).toEqual([
      'seg_00000.ts',
      'seg_00001.ts',
      'seg_00002.ts'
    ])
    expect(res.localM3u8).toContain('URI="key_0.key"')
    expect(res.localM3u8).toContain('URI="map_0.mp4"')
    expect(res.localM3u8).not.toContain('guanggao_01.ts')
    expect(res.localM3u8).toContain('#EXT-X-ENDLIST')
  })

  it('生成确定性离线任务 ID', () => {
    expect(buildVideoOfflineTaskId('douban:12345', 4)).toBe('video:douban:12345:4')
    expect(buildComicOfflineTaskId('baozimh', 'comic-1', 'ch-9')).toBe('comic:baozimh:comic-1:ch-9')
  })
})

describe('offlineSourceMatch - 专属目录隔离、三级集名智能对齐与 Proxy 脱壳', () => {
  it('resolveIsolatedCacheRootDir 防止直接写入 D:\\ 或非空文件夹并避免 CineBoxCache 套娃', () => {
    expect(resolveIsolatedCacheRootDir('D:\\', () => false)).toBe('D:\\CineBoxCache')
    expect(resolveIsolatedCacheRootDir('D:\\Downloads\\', () => false)).toBe('D:\\Downloads\\CineBoxCache')
    expect(resolveIsolatedCacheRootDir('D:\\Media\\CineBoxCache', () => false)).toBe('D:\\Media\\CineBoxCache')
    expect(resolveIsolatedCacheRootDir('E:\\OldCache', () => true)).toBe('E:\\OldCache')
  })

  it('matchEpisodeInLine 避开先导片错位，精准对齐普通剧集集号与综艺日期期号', () => {
    // 源 B 开头多了一个先导片，index=0 是先导片，index=1 才是第01集
    const lineWithPreview = [
      { name: '先导片：幕后特辑', url: 'https://b/prev.m3u8', index: 0 },
      { name: '第01集', url: 'https://b/01.m3u8', index: 1 },
      { name: '第02集', url: 'https://b/02.m3u8', index: 2 }
    ]
    const m1 = matchEpisodeInLine('第1集', 0, lineWithPreview)
    expect(m1?.episodeIndex).toBe(1)
    expect(m1?.episode.url).toBe('https://b/01.m3u8')
    expect(m1?.matchQuality).toBe('token')

    // 综艺按日期期号 + 上下集匹配
    const varietyEps = [
      { name: '第20261106期上', url: 'https://v/1106a.m3u8', index: 0 },
      { name: '第20261106期下', url: 'https://v/1106b.m3u8', index: 1 },
      { name: '第20261113期', url: 'https://v/1113.m3u8', index: 2 }
    ]
    const m2 = matchEpisodeInLine('2026-11-06 下集', 5, varietyEps)
    expect(m2?.episodeIndex).toBe(1)
    expect(m2?.episode.name).toBe('第20261106期下')
  })

  it('buildFallbackSourcesForEpisode 自动排除当前源并将直连推荐源排在网页嗅探源之前', () => {
    const lines: SourceLine[] = [
      {
        sourceId: 'web_fail',
        sourceName: '奈菲特影视',
        vodId: '1',
        playFrom: 'web',
        kind: 'web',
        needsSniff: true,
        episodes: [{ name: '第01集', url: 'https://web/1', index: 0, needsSniff: true }]
      },
      {
        sourceId: 'web_alt',
        sourceName: '雪糕TV',
        vodId: '2',
        playFrom: 'web',
        kind: 'web',
        needsSniff: true,
        episodes: [{ name: '第01集', url: 'https://web2/1', index: 0, needsSniff: true }]
      },
      {
        sourceId: 'api_ff',
        sourceName: '非凡影视',
        vodId: '3',
        playFrom: 'ffm3u8',
        kind: 'maccms',
        episodes: [
          { name: '预告片', url: 'https://ff/prev.m3u8', index: 0 },
          { name: '第01集', url: 'https://ff/01.m3u8', index: 1 }
        ]
      }
    ]
    const fallbacks = buildFallbackSourcesForEpisode(lines, '第01集', 0, 'web_fail')
    expect(fallbacks.map((f) => f.sourceId)).toEqual(['api_ff', 'web_alt'])
    expect(fallbacks[0].episodeName).toBe('第01集')
    expect(fallbacks[0].episodeUrl).toBe('https://ff/01.m3u8')
    expect(fallbacks[0].sourceType).toBe('api')
  })

  it('isSniffTimeoutError 与 clonePlainData 正常工作', () => {
    expect(isSniffTimeoutError('网页源嗅探超时，请切换直连线路')).toBe(true)
    expect(isSniffTimeoutError('HTTP 404 Not Found')).toBe(false)

    const proxied = new Proxy({ a: 1, nested: { list: ['x'] } }, {})
    const cloned = clonePlainData(proxied)
    expect(cloned).toEqual({ a: 1, nested: { list: ['x'] } })
    expect(cloned).not.toBe(proxied)
  })
})
