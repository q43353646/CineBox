#!/usr/bin/env node
/**
 * CineBox 通用网页片源本地自动探测脚本（无预置第三方网址）
 *
 * 用法示例：
 *   1) 从文本文件批量探测（每行 "名称：网址" 或纯网址）：
 *      node scripts/probe-web-rules.mjs sites.txt --category anime --out probed-rules.json
 *
 *   2) 直接传命令行参数并自动合入 resources/default-web-rules.json：
 *      node scripts/probe-web-rules.mjs "示例站：https://example.com/" --category anime --write-defaults
 */

import crypto from 'crypto'
import fs from 'fs'
import https from 'https'
import path from 'path'
import axios from 'axios'
import * as cheerio from 'cheerio'

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const looseAgent = new https.Agent({ rejectUnauthorized: false, keepAlive: true })

const SEARCH_PRESETS = [
  {
    searchItemSelector: '.module-card-item',
    searchTitleSelector: '.module-card-item-title a',
    searchLinkSelector: '.module-card-item-title a',
    searchPosterSelector: '.module-item-pic img',
    searchRemarksSelector: '.module-item-note'
  },
  {
    searchItemSelector: '.hl-list-item, .hl-item-div',
    searchTitleSelector: '.hl-item-title a, a[title]',
    searchLinkSelector: '.hl-item-title a, a[href]',
    searchPosterSelector: '.hl-item-thumb',
    searchRemarksSelector: '.hl-pic-text'
  },
  {
    searchItemSelector: '.stui-vodlist__media li',
    searchTitleSelector: '.title a, h3 a',
    searchLinkSelector: '.title a, h3 a',
    searchPosterSelector: '.stui-vodlist__thumb',
    searchRemarksSelector: '.pic-text'
  },
  {
    searchItemSelector: '.myui-vodlist__media li',
    searchTitleSelector: '.title a, h4 a',
    searchLinkSelector: '.title a, h4 a',
    searchPosterSelector: '.myui-vodlist__thumb',
    searchRemarksSelector: '.pic-text'
  },
  {
    searchItemSelector:
      '.searchlist_item, .vodlist_item, .pack-ykpack, .movie-item, .video-img-box, .list-item, .item',
    searchTitleSelector: 'h4 a, h3 a, .title a, .name a, a[title]',
    searchLinkSelector: 'h4 a, h3 a, .title a, .name a, a[href]',
    searchPosterSelector: 'img',
    searchRemarksSelector: '.pic_text, .pack-prb, .remarks, .note'
  }
]

const DETAIL_PRESETS = [
  {
    episodeGroupSelector: '.module-play-list',
    episodeGroupNameSelector: '.module-tab-item',
    episodeItemSelector: 'a.module-play-list-link'
  },
  {
    episodeGroupSelector: '.hl-plays-list',
    episodeGroupNameSelector: '.hl-plays-from a',
    episodeItemSelector: 'li a'
  },
  {
    episodeGroupSelector: '.stui-content__playlist',
    episodeGroupNameSelector: '.stui-pannel__head h3, .nav-tabs li a',
    episodeItemSelector: 'li a'
  },
  {
    episodeGroupSelector: '.content_playlist',
    episodeGroupNameSelector: '.play_source_tab a',
    episodeItemSelector: 'li a'
  },
  {
    episodeGroupSelector: '.myui-content__list',
    episodeGroupNameSelector: '.nav-tabs li a',
    episodeItemSelector: 'li a'
  },
  {
    episodeItemSelector:
      'a[href*="/vodplay/"], a[href*="/play/"], a[href*="/watch/"], a[href*="/ep/"], a[href*="play-"]'
  }
]

function parseInputLines(text) {
  const out = []
  const seen = new Set()
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const m = line.match(/https?:\/\/[^\s,，]+/i)
    if (!m) continue
    const url = m[0].replace(/[。；;，,]+$/, '')
    const name = line
      .slice(0, m.index)
      .replace(/[:：,，=\-—\s]+$/, '')
      .replace(/^[-*•\d.\s]+/, '')
      .trim()
    const key = url.replace(/\/+$/, '').toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ name, url })
  }
  return out
}

async function fetchHtml(url, referer, timeout = 8500) {
  const res = await axios.get(url, {
    timeout,
    maxRedirects: 5,
    httpsAgent: looseAgent,
    responseType: 'text',
    headers: {
      'User-Agent': UA,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9',
      Referer: referer
    }
  })
  const finalUrl = res.request?.res?.responseUrl || url
  return { html: typeof res.data === 'string' ? res.data : '', finalUrl }
}

function parseSearchHits(html, origin, preset) {
  const $ = cheerio.load(html)
  const hits = []
  const seen = new Set()
  $(preset.searchItemSelector).each((_, el) => {
    const $el = $(el)
    const linkEl = $el.find(preset.searchLinkSelector).first()
    const href = (linkEl.attr('href') || '').trim()
    const title = (
      $el.find(preset.searchTitleSelector).first().attr('title') ||
      $el.find(preset.searchTitleSelector).first().text() ||
      linkEl.attr('title') ||
      linkEl.text() ||
      ''
    ).trim()
    if (!href || !title || href.startsWith('#') || href.startsWith('javascript')) return
    let detailUrl = ''
    try {
      detailUrl = new URL(href, `${origin}/`).href
    } catch {
      return
    }
    if (seen.has(detailUrl)) return
    seen.add(detailUrl)
    hits.push({ title, detailUrl })
  })
  return hits
}

function countEpisodes(html, origin, preset) {
  const $ = cheerio.load(html)
  const seen = new Set()
  const scope = preset.episodeGroupSelector ? $(preset.episodeGroupSelector) : $.root()
  scope.find(preset.episodeItemSelector).each((_, a) => {
    const href = ($(a).attr('href') || '').trim()
    const text = $(a).text().trim()
    if (!href || !text || href.startsWith('#') || href.startsWith('javascript')) return
    try {
      seen.add(new URL(href, `${origin}/`).href)
    } catch {
      // ignore
    }
  })
  return seen.size
}

async function probeSite({ name, url }, category) {
  const t0 = Date.now()
  let parsed
  try {
    parsed = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`)
  } catch {
    return { name: name || url, url, ok: false, reason: '网址格式无效', ms: 0 }
  }

  let homeHtml = ''
  let origin = parsed.origin
  try {
    const home = await fetchHtml(parsed.href, `${parsed.origin}/`, 9000)
    homeHtml = home.html
    origin = new URL(home.finalUrl).origin
  } catch (err) {
    return {
      name: name || parsed.hostname,
      url,
      ok: false,
      reason: `无法直连 (${err?.message?.slice(0, 40) || '超时'})`,
      ms: Date.now() - t0
    }
  }

  const homeMs = Date.now() - t0
  if (/cloudflare|cf-browser-verification|Just a moment|Attention Required/i.test(homeHtml)) {
    return { name: name || parsed.hostname, url: origin, ok: false, reason: 'Cloudflare 人机盾拦截', ms: homeMs }
  }

  const $home = cheerio.load(homeHtml)
  const siteName = name || $home('title').text().trim().split(/[-_|—–]/)[0]?.trim() || parsed.hostname

  const templates = []
  $home('form').each((_, el) => {
    const action = ($home(el).attr('action') || '').trim()
    const inputs = []
    $home(el)
      .find('input[name]')
      .each((__, inp) => {
        const n = ($home(inp).attr('name') || '').trim()
        const t = ($home(inp).attr('type') || 'text').toLowerCase()
        if (n && t !== 'hidden' && t !== 'submit') inputs.push(n)
      })
    const param = inputs.find((n) => /wd|q|key|search|s|kw/i.test(n)) || inputs[0]
    if (action && param) {
      try {
        const full = new URL(action, `${origin}/`).href
        templates.push(full.includes('?') ? `${full}&${param}={keyword}` : `${full}?${param}={keyword}`)
      } catch {
        // ignore
      }
    }
  })

  templates.push(
    `${origin}/vodsearch/-------------.html?wd={keyword}`,
    `${origin}/search/-------------.html?wd={keyword}`,
    `${origin}/index.php/vod/search.html?wd={keyword}`,
    `${origin}/search.html?wd={keyword}`,
    `${origin}/search?wd={keyword}`,
    `${origin}/vch/.html?wd={keyword}`,
    `${origin}/search/{keyword}----------1---.html`
  )

  const sampleKws = category === 'anime' ? ['凡人修仙传', '海贼王'] : ['狂飙', '庆余年']
  let sawCaptcha = false
  let matchedUrl = ''
  let matchedPreset = null
  let matchedHits = []

  for (const tpl of [...new Set(templates)]) {
    for (const kw of sampleKws) {
      try {
        const { html } = await fetchHtml(tpl.replace('{keyword}', encodeURIComponent(kw)), `${origin}/`, 7500)
        for (const preset of SEARCH_PRESETS) {
          const hits = parseSearchHits(html, origin, preset)
          if (hits.length > 0) {
            matchedUrl = tpl
            matchedPreset = preset
            matchedHits = hits
            break
          }
        }
        if (matchedHits.length > 0) break
        if (/请输入验证码|安全验证|滑块验证|人机验证|verify_code|mac_verify/i.test(html)) {
          sawCaptcha = true
        }
      } catch {
        // try next
      }
    }
    if (matchedHits.length > 0) break
  }

  if (!matchedPreset || matchedHits.length === 0) {
    return {
      name: siteName,
      url: origin,
      ok: false,
      reason: sawCaptcha ? '搜索触发验证码/人机验证' : '未匹配到有效搜索结构',
      ms: Date.now() - t0
    }
  }

  let detailHtml = ''
  try {
    const dr = await fetchHtml(matchedHits[0].detailUrl, `${origin}/`, 8000)
    detailHtml = dr.html
  } catch {
    return { name: siteName, url: origin, ok: false, reason: '详情页无法打开', ms: Date.now() - t0 }
  }

  let bestDetail = null
  let bestEps = 0
  for (const dp of DETAIL_PRESETS) {
    const cnt = countEpisodes(detailHtml, origin, dp)
    if (cnt > bestEps) {
      bestEps = cnt
      bestDetail = dp
    }
  }

  if (!bestDetail || bestEps === 0) {
    return { name: siteName, url: origin, ok: false, reason: '详情页未提取到选集链接', ms: Date.now() - t0 }
  }

  const idHash = crypto.createHash('sha1').update(origin).digest('hex').slice(0, 10)
  const rule = {
    id: `web_${idHash}`,
    name: siteName,
    category,
    requiresProxy: false,
    baseUrl: origin,
    enabled: true,
    searchUrl: matchedUrl,
    ...matchedPreset,
    ...bestDetail,
    needsSniff: true,
    qualityHint: category === 'anime' ? '高清番剧源' : category === 'featured' ? '高清特色源' : '高清网页源',
    latencyMs: homeMs,
    status: 'ok'
  }

  return {
    name: siteName,
    url: origin,
    ok: true,
    reason: `直连通过（搜索 ${matchedHits.length} 条 · 选集 ${bestEps} 集）`,
    ms: homeMs,
    rule
  }
}

async function main() {
  const args = process.argv.slice(2)
  let category = 'anime'
  let outFile = ''
  let writeDefaults = false
  const rawInputs = []

  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--category' && args[i + 1]) {
      category = args[++i]
    } else if (a === '--out' && args[i + 1]) {
      outFile = args[++i]
    } else if (a === '--write-defaults') {
      writeDefaults = true
    } else if (fs.existsSync(a) && fs.statSync(a).isFile()) {
      rawInputs.push(fs.readFileSync(a, 'utf8'))
    } else {
      rawInputs.push(a)
    }
  }

  const entries = parseInputLines(rawInputs.join('\n'))
  if (entries.length === 0) {
    console.log('用法: node scripts/probe-web-rules.mjs <sites.txt | "名称：网址"> [--category anime] [--out rules.json] [--write-defaults]')
    process.exit(1)
  }

  console.log(`开始无代理直连探测，共 ${entries.length} 个站点（分类: ${category}）...\n`)
  const results = await Promise.all(entries.map((e) => probeSite(e, category)))

  for (const r of results) {
    const tag = r.ok ? '[通过]' : '[跳过]'
    console.log(`${tag} ${r.name} (${r.url}) - ${r.reason} [${r.ms}ms]`)
  }

  const passedRules = results.filter((r) => r.ok && r.rule).map((r) => r.rule)
  console.log(`\n汇总：${passedRules.length} / ${results.length} 个站点通过全链路直连验证。`)

  if (outFile && passedRules.length > 0) {
    fs.writeFileSync(outFile, JSON.stringify(passedRules, null, 2), 'utf8')
    console.log(`已导出可导入规则文件: ${path.resolve(outFile)}`)
  }

  if (writeDefaults && passedRules.length > 0) {
    const defaultsPath = path.resolve(process.cwd(), 'resources', 'default-web-rules.json')
    const existing = JSON.parse(fs.readFileSync(defaultsPath, 'utf8'))
    const existingUrls = new Set(existing.map((r) => String(r.baseUrl || '').replace(/\/+$/, '')))
    const toAdd = passedRules.filter((r) => !existingUrls.has(r.baseUrl.replace(/\/+$/, '')))
    if (toAdd.length > 0) {
      fs.writeFileSync(defaultsPath, JSON.stringify([...existing, ...toAdd], null, 2), 'utf8')
      console.log(`已合入 ${toAdd.length} 条新规则到 ${defaultsPath}`)
    } else {
      console.log('通过的站点均已存在于 resources/default-web-rules.json，无需重复写入。')
    }
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
