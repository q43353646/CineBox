import fs from 'fs'
import path from 'path'
import axios from 'axios'
import { describe, expect, it } from 'vitest'
import { SourceEngine } from '../src/main/services/sourceEngine'
import { CatalogService } from '../src/main/services/catalogService'
import { DetailService } from '../src/main/services/detailService'
import { WebRuleEngine } from '../src/main/services/webRuleEngine'
import { DanmakuManager } from '../src/main/danmaku/manager'
import { LocalStreamProxy } from '../src/main/proxy/streamProxy'

describe('Live E2E Smoke v1.1.0 (opt-in via RUN_LIVE_SMOKE=1)', () => {
  const runner = process.env.RUN_LIVE_SMOKE === '1' ? it : it.skip

  runner(
    'verifies Douban catalog & full detail, web rules, multi-source search, m3u8 proxy, and danmaku',
    async () => {
      const proxy = new LocalStreamProxy()
      const port = await proxy.start()
      expect(port).toBeGreaterThan(0)

      try {
        // 1. 豆瓣分类与本地防盗链海报代理
        const catalog = new CatalogService()
        const douban = await catalog.fetchDoubanCatalog(
          { mode: 'douban', mediaType: 'tv', tag: '热门', page: 1, pageSize: 6 },
          (img) => proxy.buildImageProxyUrl(img)
        )
        expect(douban.items.length).toBeGreaterThan(0)

        // 2. 豆瓣全量详情（简介/评分透视柱状图/热门短评吐槽/演职员头像/关联推荐）
        const detailSvc = new DetailService()
        const detail = await detailSvc.fetchMediaDetail(douban.items[0], (img) =>
          proxy.buildImageProxyUrl(img)
        )
        expect(detail.intro.length).toBeGreaterThan(5)
        expect(detail.ratingStats.length).toBe(5)
        expect(detail.reviews.length).toBeGreaterThan(0)
        expect(detail.credits.length).toBeGreaterThan(0)

        // 3. 在线影视网页规则引擎实测（验证直连规则库 + 需代理默认隔离）
        const webRules = JSON.parse(
          fs.readFileSync(path.resolve(__dirname, '../resources/default-web-rules.json'), 'utf8')
        )
        const webEngine = new WebRuleEngine()
        const webLines = await webEngine.resolveLinesForTitle('狂飙', webRules.slice(0, 8), {
          typeName: '电视剧 犯罪',
          area: '中国大陆',
          showProxySources: false,
          maxConcurrency: 4
        })
        expect(webLines.length).toBeGreaterThan(0)
        expect(webLines.every((l) => !l.requiresProxy)).toBe(true)
        expect(webLines[0].episodes.length).toBeGreaterThan(0)

        // 4. 多源采集站并发聚合 + m3u8 本地智能去广告代理
        const sources = JSON.parse(
          fs.readFileSync(path.resolve(__dirname, '../resources/default-sources.json'), 'utf8')
        )
        const engine = new SourceEngine()
        const agg = await engine.searchAllSources('庆余年', sources.slice(0, 6), {
          pureFilter: true,
          blockedKeywords: ['伦理', '福利']
        })
        expect(agg.length).toBeGreaterThan(0)
        let m3u8Ok = false
        for (const line of agg[0].lines.slice(0, 4)) {
          try {
            const proxiedM3u8 = proxy.buildM3u8ProxyUrl(line.episodes[0].url, true)
            const m3u8Res = await axios.get<string>(proxiedM3u8, {
              responseType: 'text',
              timeout: 12000
            })
            if (m3u8Res.status === 200 && m3u8Res.data.includes('#EXTM3U')) {
              m3u8Ok = true
              break
            }
          } catch {
            // try next line as player fallback does
          }
        }
        expect(m3u8Ok).toBe(true)

        // 5. 三大平台原生弹幕引擎实网验证
        const dm = new DanmakuManager(() => '')
        const [qqDm, iqDm, biliDm] = await Promise.all([
          dm.fetchAuto('庆余年', 0, '第01集'),
          dm.fetchAuto('狂飙', 0, '第01集'),
          dm.fetchAuto('凡人修仙传', 0, '第01集')
        ])
        console.log('[LIVE SMOKE v1.1.0 SUMMARY]', {
          detailTitle: detail.title,
          detailRating: detail.rating,
          detailReviews: detail.reviews.length,
          detailCredits: detail.credits.length,
          detailRecs: detail.recommendations.length,
          webRuleLines: webLines.length,
          webRuleFirstLine: webLines[0]?.sourceName,
          webRuleEps: webLines[0]?.episodes.length,
          qqDanmaku: qqDm.items.length,
          iqiyiDanmaku: iqDm.items.length,
          biliDanmaku: biliDm.items.length
        })
        expect(qqDm.items.length).toBeGreaterThan(100)
        expect(iqDm.items.length).toBeGreaterThan(100)
        expect(biliDm.items.length).toBeGreaterThan(100)
      } finally {
        await proxy.stop()
      }
    },
    50000
  )
})
