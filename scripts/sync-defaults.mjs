import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'

/**
 * 将本机 CineBox 已测通（绿色 status === 'ok'）且已启用的网页/番剧规则，
 * 自动清洗文案后合并写入 resources/default-web-rules.json。
 * 执行后点击「恢复预置」或打包 .exe 分享给他人时，都会默认自带这些可用源。
 */
function sanitizeHint(hint, isApi) {
  const raw = String(hint || '').trim()
  if (!raw) return isApi ? '高速番剧源' : '高清番剧源'
  if (/kazumi/i.test(raw)) {
    return /api/i.test(raw) || isApi ? '高速番剧源' : '高清番剧源'
  }
  return raw
}

function findUserWebRulesPath() {
  const argIdx = process.argv.indexOf('--from')
  if (argIdx !== -1 && process.argv[argIdx + 1]) {
    const custom = path.resolve(process.argv[argIdx + 1])
    if (fs.existsSync(custom)) return custom
    throw new Error(`指定的规则文件不存在: ${custom}`)
  }

  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
  const candidates = [
    path.join(appData, 'CineBox', 'cinebox-data', 'web-rules.json'),
    path.join(appData, 'cinebox', 'cinebox-data', 'web-rules.json')
  ]
  for (const fp of candidates) {
    if (fs.existsSync(fp)) return fp
  }
  return null
}

function normalizeUrl(u) {
  return String(u || '').trim().replace(/\/+$/, '')
}

function main() {
  const defaultPath = path.resolve(process.cwd(), 'resources', 'default-web-rules.json')
  if (!fs.existsSync(defaultPath)) {
    throw new Error(`未找到预置规则文件: ${defaultPath}`)
  }

  const userRulesPath = findUserWebRulesPath()
  if (!userRulesPath) {
    console.log('未在 %APPDATA%\\CineBox\\cinebox-data 下找到本机 web-rules.json。')
    console.log('请先运行一次 CineBox 并对番剧/网页源执行「测活」，或使用：')
    console.log('  npm run sync:defaults -- --from "<你的 web-rules.json 路径>"')
    process.exit(1)
  }

  const existingDefaults = JSON.parse(fs.readFileSync(defaultPath, 'utf8'))
  const userRules = JSON.parse(fs.readFileSync(userRulesPath, 'utf8'))

  const greenUserRules = userRules.filter(
    (r) => r && r.enabled === true && r.status === 'ok' && normalizeUrl(r.baseUrl)
  )

  const mergedByUrl = new Map()
  const usedIds = new Set()

  const normalizeRule = (rule) => {
    const baseUrl = normalizeUrl(rule.baseUrl)
    const isApi = rule.searchMode === 'api' || Boolean(rule.searchApiConfig)
    let id = String(rule.id || '').trim()
    if (!id || id === 'web_aHR0cHM6Ly' || usedIds.has(id)) {
      const hash = crypto
        .createHash('sha1')
        .update(`${rule.ruleFormat || 'web'}:${rule.name}:${baseUrl}`)
        .digest('hex')
        .slice(0, 10)
      id = `web_${hash}`
    }
    usedIds.add(id)

    const copy = { ...rule, id, baseUrl }
    copy.qualityHint = sanitizeHint(copy.qualityHint, isApi)
    // 清除本机瞬时测活时间戳，保留干净预置结构
    delete copy.latencyMs
    delete copy.lastCheckedAt
    delete copy.status
    return copy
  }

  for (const def of existingDefaults) {
    const norm = normalizeUrl(def.baseUrl)
    if (!norm) continue
    mergedByUrl.set(norm.toLowerCase(), normalizeRule(def))
  }

  let added = 0
  let updated = 0
  for (const r of greenUserRules) {
    const norm = normalizeUrl(r.baseUrl)
    const key = norm.toLowerCase()
    const clean = normalizeRule(r)
    if (mergedByUrl.has(key)) {
      // 保留原有稳定 id，更新最新可用规则字段
      const prev = mergedByUrl.get(key)
      mergedByUrl.set(key, { ...clean, id: prev.id })
      updated++
    } else {
      mergedByUrl.set(key, clean)
      added++
    }
  }

  const finalList = Array.from(mergedByUrl.values())
  fs.writeFileSync(defaultPath, JSON.stringify(finalList, null, 2) + '\n', 'utf8')
  console.log(`已读取本机规则: ${userRulesPath}`)
  console.log(
    `同步完成：识别到 ${greenUserRules.length} 条绿灯启用规则，新增 ${added} 条、更新 ${updated} 条，当前预置总数 ${finalList.length} 条。`
  )
}

main()
