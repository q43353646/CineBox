import dns from 'dns'
import http from 'http'
import https from 'https'
import net from 'net'

export interface EdgeRaceEntry {
  ip: string
  rttMs: number
  expiresAt: number
  failures: number
}

export interface DohEdgeRacerOptions {
  ttlMs?: number
  tcpTimeoutMs?: number
  dohTimeoutMs?: number
  maxCandidates?: number
  customDohFetcher?: (hostname: string) => Promise<string[]>
  customTcpProbe?: (ip: string, port: number, timeoutMs: number) => Promise<number>
}

const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/

export function isPublicIpv4(ip: string): boolean {
  const m = IPV4_RE.exec(String(ip || '').trim())
  if (!m) return false
  const a = Number(m[1])
  const b = Number(m[2])
  const c = Number(m[3])
  const d = Number(m[4])
  if (a > 255 || b > 255 || c > 255 || d > 255) return false
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false
  if (a === 169 && b === 254) return false
  if (a === 172 && b >= 16 && b <= 31) return false
  if (a === 192 && b === 168) return false
  if (a === 100 && b >= 64 && b <= 127) return false
  // 排除常见代理软件 Fake-IP 段 (198.18.0.0/15)
  if (a === 198 && (b === 18 || b === 19)) return false
  return true
}

export function isPublicRaceableHost(hostname: string): boolean {
  const h = String(hostname || '').trim().toLowerCase()
  if (!h || h === 'localhost' || !h.includes('.')) return false
  if (net.isIP(h) !== 0) return false
  if (
    h.endsWith('.local') ||
    h.endsWith('.lan') ||
    h.endsWith('.internal') ||
    h.endsWith('.home') ||
    h.endsWith('.localhost')
  ) {
    return false
  }
  return true
}

function queryDohJson(url: string, timeoutMs: number): Promise<string[]> {
  return new Promise((resolve) => {
    const req = https.get(
      url,
      {
        headers: {
          Accept: 'application/dns-json',
          'User-Agent': 'CineBox/1.3'
        },
        timeout: timeoutMs,
        rejectUnauthorized: false
      },
      (res) => {
        if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
          res.resume()
          resolve([])
          return
        }
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.once('end', () => {
          try {
            const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
              Answer?: Array<{ type?: number; data?: string }>
            }
            const ips = (parsed.Answer || [])
              .filter((ans) => ans && ans.type === 1 && typeof ans.data === 'string')
              .map((ans) => String(ans.data).trim())
              .filter(isPublicIpv4)
            resolve(ips)
          } catch {
            resolve([])
          }
        })
        res.once('error', () => resolve([]))
      }
    )
    req.once('timeout', () => {
      req.destroy()
      resolve([])
    })
    req.once('error', () => resolve([]))
  })
}

function defaultTcpProbe(ip: string, port: number, timeoutMs: number): Promise<number> {
  return new Promise((resolve) => {
    const start = Date.now()
    let settled = false
    const sock = net.createConnection({ host: ip, port })
    const finish = (rtt: number) => {
      if (settled) return
      settled = true
      try {
        sock.destroy()
      } catch {
        // ignore
      }
      resolve(rtt)
    }
    const timer = setTimeout(() => finish(-1), timeoutMs)
    timer.unref?.()
    sock.once('connect', () => {
      clearTimeout(timer)
      finish(Math.max(1, Date.now() - start))
    })
    sock.once('error', () => {
      clearTimeout(timer)
      finish(-1)
    })
  })
}

/**
 * 异步零阻塞 DoH 多边缘 IP 竞速器：
 * - 首包绝不阻塞，直接走系统 IPv4-first DNS 秒发；
 * - 后台并发查阿里 DoH + 腾讯 DoH + 系统 DNS 聚合多公网 IPv4 边缘节点，并发 TCP 竞速锁定最快 IP 缓存 10 分钟；
 * - 自动跳过私网/回环/纯 IP/Fake-IP，失败节点自动剔除重竞速。
 */
export class DohEdgeRacer {
  private readonly ttlMs: number
  private readonly tcpTimeoutMs: number
  private readonly dohTimeoutMs: number
  private readonly maxCandidates: number
  private readonly customDohFetcher?: (hostname: string) => Promise<string[]>
  private readonly tcpProbe: (ip: string, port: number, timeoutMs: number) => Promise<number>

  private cache = new Map<string, EdgeRaceEntry>()
  private inflight = new Set<string>()
  private lastAttemptAt = new Map<string, number>()

  constructor(options: DohEdgeRacerOptions = {}) {
    this.ttlMs = options.ttlMs ?? 10 * 60 * 1000
    this.tcpTimeoutMs = options.tcpTimeoutMs ?? 1500
    this.dohTimeoutMs = options.dohTimeoutMs ?? 2200
    this.maxCandidates = options.maxCandidates ?? 8
    this.customDohFetcher = options.customDohFetcher
    this.tcpProbe = options.customTcpProbe ?? defaultTcpProbe
  }

  getCachedBestIp(hostname: string, now = Date.now()): string | null {
    const key = String(hostname || '').trim().toLowerCase()
    const entry = this.cache.get(key)
    if (!entry) return null
    if (entry.expiresAt <= now) {
      this.cache.delete(key)
      return null
    }
    return entry.ip
  }

  reportFailure(hostname: string, ip?: string): void {
    const key = String(hostname || '').trim().toLowerCase()
    const entry = this.cache.get(key)
    if (!entry) return
    if (ip && entry.ip !== ip) return
    entry.failures += 1
    if (entry.failures >= 2) {
      this.cache.delete(key)
      this.lastAttemptAt.delete(key)
    }
  }

  triggerBackgroundRace(hostname: string, port = 443): void {
    const key = String(hostname || '').trim().toLowerCase()
    if (!isPublicRaceableHost(key)) return
    const now = Date.now()
    if (this.getCachedBestIp(key, now)) return
    if (this.inflight.has(key)) return
    const prevAttempt = this.lastAttemptAt.get(key) || 0
    if (now - prevAttempt < 45_000) return

    this.lastAttemptAt.set(key, now)
    this.inflight.add(key)
    this.raceHost(key, port)
      .catch(() => {
        // 后台竞速失败静默回退系统 DNS
      })
      .finally(() => {
        this.inflight.delete(key)
      })
  }

  async raceHost(hostname: string, port = 443): Promise<EdgeRaceEntry | null> {
    const key = String(hostname || '').trim().toLowerCase()
    if (!isPublicRaceableHost(key)) return null

    const candidates = await this.collectCandidateIps(key)
    if (candidates.length === 0) return null

    if (candidates.length === 1) {
      const entry: EdgeRaceEntry = {
        ip: candidates[0],
        rttMs: 0,
        expiresAt: Date.now() + this.ttlMs,
        failures: 0
      }
      this.cache.set(key, entry)
      return entry
    }

    const picked = candidates.slice(0, this.maxCandidates)
    const probed = await Promise.all(
      picked.map(async (ip) => ({
        ip,
        rttMs: await this.tcpProbe(ip, port, this.tcpTimeoutMs)
      }))
    )
    const reachable = probed.filter((r) => r.rttMs > 0).sort((a, b) => a.rttMs - b.rttMs)
    if (reachable.length === 0) return null

    const winner = reachable[0]
    const entry: EdgeRaceEntry = {
      ip: winner.ip,
      rttMs: winner.rttMs,
      expiresAt: Date.now() + this.ttlMs,
      failures: 0
    }
    this.cache.set(key, entry)
    return entry
  }

  private async collectCandidateIps(hostname: string): Promise<string[]> {
    if (this.customDohFetcher) {
      const custom = await this.customDohFetcher(hostname).catch(() => [])
      return Array.from(new Set(custom.filter(isPublicIpv4)))
    }
    const enc = encodeURIComponent(hostname)
    const [ali, dnspod, sys] = await Promise.all([
      queryDohJson(`https://223.5.5.5/resolve?name=${enc}&type=A`, this.dohTimeoutMs),
      queryDohJson(`https://doh.pub/dns-query?name=${enc}&type=A`, this.dohTimeoutMs),
      new Promise<string[]>((resolve) => {
        dns.resolve4(hostname, (err, addrs) => {
          if (err || !Array.isArray(addrs)) resolve([])
          else resolve(addrs.filter(isPublicIpv4))
        })
      })
    ])
    return Array.from(new Set([...ali, ...dnspod, ...sys]))
  }

  createLookup(defaultPort = 443): NonNullable<http.AgentOptions['lookup']> {
    return (hostname, options, callback) => {
      const opts = typeof options === 'object' && options !== null ? options : {}
      const cb = typeof options === 'function' ? options : callback
      const cachedIp = this.getCachedBestIp(hostname)
      if (cachedIp) {
        if ((opts as { all?: boolean }).all) {
          ;(cb as (e: NodeJS.ErrnoException | null, a: dns.LookupAddress[]) => void)(null, [
            { address: cachedIp, family: 4 }
          ])
        } else {
          ;(cb as (e: NodeJS.ErrnoException | null, a: string, f: number) => void)(null, cachedIp, 4)
        }
        return
      }

      // 零阻塞首包：系统 IPv4-first DNS 立即发包，同时后台异步触发 DoH 边缘竞速
      if (isPublicRaceableHost(hostname)) {
        this.triggerBackgroundRace(hostname, defaultPort)
      }

      if ((opts as { all?: boolean }).all) {
        dns.lookup(hostname, { ...opts, all: true }, (err, addresses) => {
          if (err || !Array.isArray(addresses)) {
            ;(cb as (e: NodeJS.ErrnoException | null, a: dns.LookupAddress[]) => void)(err, [])
            return
          }
          const sorted = [...addresses].sort((a, b) => (a.family === 4 ? 0 : 1) - (b.family === 4 ? 0 : 1))
          ;(cb as (e: NodeJS.ErrnoException | null, a: dns.LookupAddress[]) => void)(null, sorted)
        })
        return
      }

      dns.lookup(hostname, { ...opts, all: false, family: 4 }, (err4, addr4, fam4) => {
        if (!err4 && addr4) {
          ;(cb as (e: NodeJS.ErrnoException | null, a: string, f: number) => void)(null, addr4, fam4)
          return
        }
        dns.lookup(
          hostname,
          { ...opts, all: false },
          cb as (e: NodeJS.ErrnoException | null, a: string, f: number) => void
        )
      })
    }
  }

  clear(): void {
    this.cache.clear()
    this.inflight.clear()
    this.lastAttemptAt.clear()
  }
}
