import { execFile } from 'child_process'
import { promisify } from 'util'
import { HttpsProxyAgent } from 'https-proxy-agent'
import type { ProxyMode } from '../../shared/types'

const execFileAsync = promisify(execFile)

export interface ResolvedProxyInfo {
  enabled: boolean
  proxyUrl: string
  source: 'system' | 'manual' | 'env' | 'none'
}

/**
 * 自动探测 Windows 系统代理（注册表 ProxyEnable + ProxyServer）并按设置提供分流代理 Agent
 */
export class SystemProxyResolver {
  private cachedSystemProxy: { at: number; url: string } | null = null
  private agentCache = new Map<string, HttpsProxyAgent<string>>()

  private normalizeProxyUrl(raw: string): string {
    const s = String(raw || '').trim()
    if (!s) return ''
    if (/^https?:\/\//i.test(s) || /^socks/i.test(s)) return s
    // 处理 Windows ProxyServer 形如 "http=127.0.0.1:7897;https=127.0.0.1:7897"
    if (s.includes('=')) {
      const parts = s.split(';')
      const httpsPart = parts.find((p) => p.toLowerCase().startsWith('https='))
      const httpPart = parts.find((p) => p.toLowerCase().startsWith('http='))
      const picked = (httpsPart || httpPart || parts[0]).split('=')[1]?.trim() || ''
      return picked ? (/^https?:\/\//i.test(picked) ? picked : `http://${picked}`) : ''
    }
    return `http://${s}`
  }

  async detectSystemProxy(forceRefresh = false): Promise<string> {
    if (!forceRefresh && this.cachedSystemProxy && Date.now() - this.cachedSystemProxy.at < 30000) {
      return this.cachedSystemProxy.url
    }

    let found = ''
    if (process.platform === 'win32') {
      try {
        const { stdout } = await execFileAsync(
          'reg',
          ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'],
          { timeout: 2500 }
        )
        const enableMatch = stdout.match(/ProxyEnable\s+REG_DWORD\s+0x([0-9a-fA-F]+)/i)
        const serverMatch = stdout.match(/ProxyServer\s+REG_SZ\s+([^\r\n]+)/i)
        const enabled = enableMatch ? parseInt(enableMatch[1], 16) === 1 : false
        if (enabled && serverMatch?.[1]) {
          found = this.normalizeProxyUrl(serverMatch[1])
        }
      } catch {
        // ignore reg query error
      }
    }

    if (!found) {
      const envProxy =
        process.env.HTTPS_PROXY ||
        process.env.https_proxy ||
        process.env.HTTP_PROXY ||
        process.env.http_proxy ||
        ''
      if (envProxy) found = this.normalizeProxyUrl(envProxy)
    }

    this.cachedSystemProxy = { at: Date.now(), url: found }
    return found
  }

  async resolve(mode: ProxyMode, manualProxyUrl?: string): Promise<ResolvedProxyInfo> {
    if (mode === 'off') {
      return { enabled: false, proxyUrl: '', source: 'none' }
    }
    if (mode === 'manual') {
      const url = this.normalizeProxyUrl(manualProxyUrl || '')
      return { enabled: Boolean(url), proxyUrl: url, source: url ? 'manual' : 'none' }
    }
    const sys = await this.detectSystemProxy()
    return {
      enabled: Boolean(sys),
      proxyUrl: sys,
      source: sys ? 'system' : 'none'
    }
  }

  getAgent(proxyUrl: string): HttpsProxyAgent<string> | undefined {
    if (!proxyUrl) return undefined
    let agent = this.agentCache.get(proxyUrl)
    if (!agent) {
      agent = new HttpsProxyAgent(proxyUrl, { rejectUnauthorized: false })
      this.agentCache.set(proxyUrl, agent)
    }
    return agent
  }
}
