import fs from 'fs'
import path from 'path'
import http from 'http'
import https from 'https'
import axios from 'axios'
import { BrowserWindow, session } from 'electron'
import type {
  ComicBypassResult,
  ComicHttpRequestPayload,
  ComicHttpResponsePayload
} from '../../shared/types'
import type { SystemProxyResolver } from './proxyDetector'
import type { LocalStore } from '../store/localStore'

interface StoredCookieEntry {
  name: string
  value: string
  domain: string
}

interface PersistedCookieStore {
  userAgent: string
  cookies: Record<string, StoredCookieEntry[]>
}

const DEFAULT_COMIC_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

const directHttpAgent = new http.Agent({ keepAlive: true, maxSockets: 32, timeout: 25000 })
const directHttpsAgent = new https.Agent({
  rejectUnauthorized: false,
  keepAlive: true,
  maxSockets: 32,
  timeout: 25000
})

/**
 * 持久化共享漫画 CookieJar：与 Electron 主进程请求器、可视过盾窗口、以及 LocalStreamProxy 共享同一份 Cookie 和 UA。
 */
export class ComicCookieJar {
  private readonly filePath: string
  private userAgent = DEFAULT_COMIC_UA
  private cookiesByDomain = new Map<string, Map<string, string>>()

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, 'comic-cookies.json')
    this.load()
  }

  private load(): void {
    try {
      if (!fs.existsSync(this.filePath)) return
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as PersistedCookieStore
      if (parsed.userAgent) this.userAgent = parsed.userAgent
      if (parsed.cookies && typeof parsed.cookies === 'object') {
        for (const [dom, list] of Object.entries(parsed.cookies)) {
          const map = new Map<string, string>()
          for (const c of list || []) {
            if (c?.name) map.set(c.name, String(c.value ?? ''))
          }
          if (map.size > 0) this.cookiesByDomain.set(dom.toLowerCase(), map)
        }
      }
    } catch {
      // ignore corrupted cookie file
    }
  }

  private save(): void {
    try {
      const obj: Record<string, StoredCookieEntry[]> = {}
      for (const [dom, map] of this.cookiesByDomain.entries()) {
        obj[dom] = Array.from(map.entries()).map(([name, value]) => ({ name, value, domain: dom }))
      }
      const payload: PersistedCookieStore = { userAgent: this.userAgent, cookies: obj }
      const tmp = `${this.filePath}.tmp`
      fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8')
      fs.renameSync(tmp, this.filePath)
    } catch {
      // ignore write error
    }
  }

  getUserAgent(): string {
    return this.userAgent || DEFAULT_COMIC_UA
  }

  setUserAgent(ua: string): void {
    const clean = String(ua || '').trim()
    if (!clean) return
    this.userAgent = clean
    this.save()
  }

  getCookieHeaderForUrl(rawUrl: string): string {
    let host = ''
    try {
      host = new URL(rawUrl).hostname.toLowerCase()
    } catch {
      return ''
    }
    const merged = new Map<string, string>()
    for (const [dom, map] of this.cookiesByDomain.entries()) {
      const cleanDom = dom.replace(/^\./, '')
      if (host === cleanDom || host.endsWith(`.${cleanDom}`)) {
        for (const [k, v] of map.entries()) {
          merged.set(k, v)
        }
      }
    }
    return Array.from(merged.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ')
  }

  getCookiesForUrl(rawUrl: string): StoredCookieEntry[] {
    let host = ''
    try {
      host = new URL(rawUrl).hostname.toLowerCase()
    } catch {
      return []
    }
    const out: StoredCookieEntry[] = []
    for (const [dom, map] of this.cookiesByDomain.entries()) {
      const cleanDom = dom.replace(/^\./, '')
      if (host === cleanDom || host.endsWith(`.${cleanDom}`)) {
        for (const [name, value] of map.entries()) {
          out.push({ name, value, domain: dom })
        }
      }
    }
    return out
  }

  setCookies(rawUrl: string, cookies: Array<{ name: string; value: string; domain?: string }>): void {
    let host = ''
    try {
      host = new URL(rawUrl).hostname.toLowerCase()
    } catch {
      host = ''
    }
    let changed = false
    for (const c of cookies || []) {
      if (!c?.name) continue
      const dom = String(c.domain || host || '').toLowerCase()
      if (!dom) continue
      let map = this.cookiesByDomain.get(dom)
      if (!map) {
        map = new Map()
        this.cookiesByDomain.set(dom, map)
      }
      map.set(c.name, String(c.value ?? ''))
      changed = true
    }
    if (changed) this.save()
  }

  deleteCookies(rawUrl: string): void {
    let host = ''
    try {
      host = new URL(rawUrl).hostname.toLowerCase()
    } catch {
      return
    }
    let changed = false
    for (const dom of Array.from(this.cookiesByDomain.keys())) {
      const cleanDom = dom.replace(/^\./, '')
      if (host === cleanDom || host.endsWith(`.${cleanDom}`)) {
        this.cookiesByDomain.delete(dom)
        changed = true
      }
    }
    if (changed) this.save()
  }

  absorbSetCookieHeaders(rawUrl: string, setCookie: string | string[] | undefined): void {
    if (!setCookie) return
    const list = Array.isArray(setCookie) ? setCookie : [setCookie]
    let host = ''
    try {
      host = new URL(rawUrl).hostname.toLowerCase()
    } catch {
      return
    }
    const toStore: Array<{ name: string; value: string; domain: string }> = []
    for (const raw of list) {
      const parts = String(raw).split(';')
      const first = parts[0] || ''
      const eq = first.indexOf('=')
      if (eq <= 0) continue
      const name = first.slice(0, eq).trim()
      const value = first.slice(eq + 1).trim()
      let domain = host
      for (const attr of parts.slice(1)) {
        const m = attr.trim().match(/^domain=(.+)$/i)
        if (m) domain = m[1].trim().toLowerCase()
      }
      if (name) toStore.push({ name, value, domain })
    }
    if (toStore.length > 0) this.setCookies(rawUrl, toStore)
  }
}

export class ComicHostBridge {
  readonly cookieJar: ComicCookieJar
  private activeBypassWindow: BrowserWindow | null = null

  constructor(
    private readonly store: LocalStore,
    private readonly proxyResolver: SystemProxyResolver
  ) {
    this.cookieJar = new ComicCookieJar(store.getDataDir())
  }

  async resolveProxyUrlForComic(requiresProxy?: boolean): Promise<string> {
    if (!requiresProxy) return ''
    const s = this.store.getSettings()
    const resolved = await this.proxyResolver.resolve(s.proxyMode, s.manualProxyUrl)
    return resolved.enabled ? resolved.proxyUrl : ''
  }

  async request(payload: ComicHttpRequestPayload): Promise<ComicHttpResponsePayload> {
    const method = (payload.method || 'GET').toUpperCase()
    const timeoutMs = Math.max(3000, Math.min(30000, payload.timeoutMs || 12000))
    const headers: Record<string, string> = {
      'User-Agent': this.cookieJar.getUserAgent(),
      ...(payload.headers || {})
    }

    const hasCookieHeader = Object.keys(headers).some((k) => k.toLowerCase() === 'cookie')
    if (!hasCookieHeader) {
      const ck = this.cookieJar.getCookieHeaderForUrl(payload.url)
      if (ck) headers['Cookie'] = ck
    }

    const proxyUrl = await this.resolveProxyUrlForComic(payload.requiresProxy)
    const proxyAgent = proxyUrl ? this.proxyResolver.getAgent(proxyUrl) : undefined

    const res = await axios.request<ArrayBuffer>({
      method,
      url: payload.url,
      headers,
      data: payload.body !== undefined ? payload.body : undefined,
      responseType: 'arraybuffer',
      timeout: timeoutMs,
      maxRedirects: 5,
      validateStatus: () => true,
      proxy: false,
      httpAgent: proxyAgent || directHttpAgent,
      httpsAgent: proxyAgent || directHttpsAgent
    })

    const finalUrl =
      (res.request as { res?: { responseUrl?: string } } | undefined)?.res?.responseUrl || payload.url
    this.cookieJar.absorbSetCookieHeaders(finalUrl, res.headers?.['set-cookie'])

    const flatHeaders: Record<string, string> = {}
    for (const [k, v] of Object.entries(res.headers || {})) {
      flatHeaders[k.toLowerCase()] = Array.isArray(v) ? v.join('; ') : String(v)
    }

    const buf = Buffer.from(res.data || [])
    if (payload.responseType === 'base64') {
      return {
        status: res.status,
        headers: flatHeaders,
        text: '',
        base64: buf.toString('base64'),
        finalUrl
      }
    }
    return {
      status: res.status,
      headers: flatHeaders,
      text: buf.toString('utf8'),
      finalUrl
    }
  }

  /**
   * 弹出可视 Electron 窗口让用户完成 Cloudflare / 人机验证，关闭或过盾后将全部 Cookie 与 UA 同步进共享 CookieJar。
   */
  async openBypassWindow(targetUrl: string, parentWin: BrowserWindow | null): Promise<ComicBypassResult> {
    if (this.activeBypassWindow && !this.activeBypassWindow.isDestroyed()) {
      this.activeBypassWindow.close()
    }

    const partitionName = 'persist:cinebox-comic-bypass'
    const ses = session.fromPartition(partitionName)

    const s = this.store.getSettings()
    const resolved = await this.proxyResolver.resolve(s.proxyMode, s.manualProxyUrl)
    if (resolved.enabled && resolved.proxyUrl) {
      await ses.setProxy({ proxyRules: resolved.proxyUrl }).catch(() => {})
    } else {
      await ses.setProxy({ mode: 'direct' }).catch(() => {})
    }

    return new Promise<ComicBypassResult>((resolve) => {
      let settled = false
      const win = new BrowserWindow({
        width: 960,
        height: 700,
        parent: parentWin || undefined,
        title: '漫画源验证（完成人机验证后关闭窗口即可自动同步 Cookie）',
        autoHideMenuBar: true,
        webPreferences: {
          partition: partitionName,
          nodeIntegration: false,
          contextIsolation: true
        }
      })
      this.activeBypassWindow = win

      const collectAndFinish = async () => {
        if (settled) return
        settled = true
        try {
          const ua = win.isDestroyed()
            ? this.cookieJar.getUserAgent()
            : win.webContents.getUserAgent()
          const host = new URL(targetUrl).hostname.toLowerCase()
          const rootDom = host.split('.').slice(-2).join('.')
          const allCookies = await ses.cookies.get({})
          const matched = allCookies.filter((c) => {
            const d = String(c.domain || '')
              .replace(/^\./, '')
              .toLowerCase()
            return d === host || host.endsWith(`.${d}`) || d.endsWith(rootDom)
          })
          this.cookieJar.setUserAgent(ua)
          this.cookieJar.setCookies(
            targetUrl,
            matched.map((c) => ({ name: c.name, value: c.value, domain: c.domain || host }))
          )
          const cookieStr = matched.map((c) => `${c.name}=${c.value}`).join('; ')
          resolve({ ok: true, cookies: cookieStr, userAgent: ua })
        } catch (err) {
          resolve({
            ok: false,
            cookies: '',
            userAgent: this.cookieJar.getUserAgent(),
            error: (err as Error).message
          })
        }
      }

      win.on('closed', () => {
        if (this.activeBypassWindow === win) this.activeBypassWindow = null
        void collectAndFinish()
      })

      win.loadURL(targetUrl).catch(() => {})
    })
  }

  destroy(): void {
    try {
      if (this.activeBypassWindow && !this.activeBypassWindow.isDestroyed()) {
        this.activeBypassWindow.destroy()
      }
    } catch {
      // ignore
    }
    this.activeBypassWindow = null
    directHttpAgent.destroy()
    directHttpsAgent.destroy()
  }
}
