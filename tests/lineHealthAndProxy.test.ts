import http from 'http'
import { afterEach, describe, expect, it } from 'vitest'
import {
  LineHealthTracker,
  StallWindowDetector,
  formatSpeedLabel,
  rankLinesFluencyFirst,
  scoreLineFluencyFirst
} from '../src/shared/lineHealth'
import { LocalStreamProxy } from '../src/main/proxy/streamProxy'
import type { SourceLine } from '../src/shared/types'

function makeLine(overrides: Partial<SourceLine> & { sourceId: string; sourceName: string }): SourceLine {
  return {
    sourceId: overrides.sourceId,
    sourceName: overrides.sourceName,
    vodId: overrides.vodId ?? overrides.sourceId,
    playFrom: overrides.playFrom ?? 'm3u8',
    qualityLabel: overrides.qualityLabel ?? '高清',
    remarks: overrides.remarks ?? '全8集',
    latencyMs: overrides.latencyMs ?? 300,
    kind: overrides.kind ?? 'maccms',
    needsSniff: overrides.needsSniff ?? false,
    measuredKbps: overrides.measuredKbps,
    episodes:
      overrides.episodes ??
      Array.from({ length: 8 }, (_, i) => ({
        name: `第${String(i + 1).padStart(2, '0')}集`,
        url: `https://${overrides.sourceId}.cdn.test/ep${i + 1}.m3u8`,
        index: i
      }))
  }
}

describe('LineHealthTracker & fluency-first ranking', () => {
  it('ranks fast direct source above high-latency web source and honors 30-min slow penalty', () => {
    const tracker = new LineHealthTracker()
    const slowWeb = makeLine({
      sourceId: 'web_slow',
      sourceName: '高延迟网页源',
      kind: 'web',
      qualityLabel: '高清',
      latencyMs: 2800
    })
    const fastApi = makeLine({
      sourceId: 'api_fast',
      sourceName: '极速直连源',
      kind: 'maccms',
      qualityLabel: '高清',
      latencyMs: 140
    })

    const ranked = rankLinesFluencyFirst([slowWeb, fastApi], tracker, 100_000)
    expect(ranked[0].sourceId).toBe('api_fast')

    // 即使 fastApi 后续被报告为卡顿慢源，30 分钟内应被降权沉底
    tracker.reportSlow('api_fast', fastApi.episodes[0].url, 100_000)
    const afterPenalty = rankLinesFluencyFirst([fastApi, slowWeb], tracker, 110_000)
    expect(afterPenalty[0].sourceId).toBe('web_slow')

    // 超过 30 分钟后自动恢复
    const afterExpiry = rankLinesFluencyFirst([slowWeb, fastApi], tracker, 100_000 + 31 * 60 * 1000)
    expect(afterExpiry[0].sourceId).toBe('api_fast')
  })

  it('prefers higher real measured throughput over latency estimate', () => {
    const tracker = new LineHealthTracker()
    const slowMeasured = makeLine({
      sourceId: 'low_bw',
      sourceName: '低带宽源',
      latencyMs: 120,
      measuredKbps: 160
    })
    const fastMeasured = makeLine({
      sourceId: 'high_bw',
      sourceName: '高速CDN源',
      latencyMs: 550,
      measuredKbps: 2400
    })

    expect(scoreLineFluencyFirst(fastMeasured, 8, tracker)).toBeGreaterThan(
      scoreLineFluencyFirst(slowMeasured, 8, tracker)
    )
    expect(formatSpeedLabel(2458)).toBe('2.4 MB/s')
    expect(formatSpeedLabel(640)).toBe('640 KB/s')
  })
})

describe('StallWindowDetector', () => {
  it('detects 5-second periodic sawtooth stalls within 30s window and enforces 25s cooldown', () => {
    const det = new StallWindowDetector()
    let t = 10_000
    det.onPlaying(t)

    // 第 1 次短卡顿不立即触发
    t += 5_000
    expect(det.onBufferingStart(t)).toBeNull()
    t += 2_000
    det.onPlaying(t)

    // 5 秒后第 2 次卡顿：30 秒滑窗内达到 2 次 -> 立即触发 sawtooth
    t += 5_000
    expect(det.onBufferingStart(t)).toBe('sawtooth')
    det.markTriggered(t)

    // 25 秒冷却期内再次卡顿不会乒乓触发
    t += 5_000
    det.onPlaying(t)
    t += 4_000
    expect(det.onBufferingStart(t)).toBeNull()
    t += 4_000
    expect(det.onBufferingStart(t)).toBeNull()

    // 超过 25 秒冷却期后恢复触发能力
    t += 20_000
    det.onPlaying(t)
    t += 3_000
    expect(det.onBufferingStart(t)).toBeNull()
    t += 3_000
    expect(det.onBufferingStart(t)).toBe('sawtooth')
  })

  it('triggers long_stall at 6s and low_speed after 2 consecutive <180KB/s samples with <5s buffer', () => {
    const det = new StallWindowDetector()
    let t = 1_000
    expect(det.onBufferingStart(t)).toBeNull()
    expect(det.evaluateSingleStall(t + 5_500)).toBeNull()
    expect(det.evaluateSingleStall(t + 6_000)).toBe('long_stall')
    det.markTriggered(t + 6_000)

    // 冷却过后测连续低速 + 低缓冲
    t += 35_000
    det.onPlaying(t)
    expect(det.onThroughputSample(120, 3.2, t)).toBeNull()
    // 缓冲充足 (>= 5s) 时不误切
    expect(det.onThroughputSample(110, 12.0, t + 1000)).toBeNull()
    // 连续低速且缓冲 < 5s 立即触发
    expect(det.onThroughputSample(100, 2.5, t + 2000)).toBe('low_speed')
  })
})

describe('LocalStreamProxy streaming pass-through, real-stream probe, and MP4 range prefetch', () => {
  const servers: http.Server[] = []
  const proxies: LocalStreamProxy[] = []

  afterEach(async () => {
    for (const p of proxies.splice(0)) {
      p.forceStop()
    }
    for (const s of servers.splice(0)) {
      await new Promise<void>((resolve) => s.close(() => resolve()))
    }
  })

  async function startMockServer(
    handler: (req: http.IncomingMessage, res: http.ServerResponse) => void
  ): Promise<number> {
    const server = http.createServer(handler)
    servers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw new Error('bad server addr')
    return addr.port
  }

  it('streams Cache-MISS TS chunks immediately before upstream completes and populates LRU cache', async () => {
    const chunkA = Buffer.alloc(64 * 1024, 0x41)
    const chunkB = Buffer.alloc(64 * 1024, 0x42)
    let upstreamHits = 0
    let secondChunkSentAt = 0

    const upstreamPort = await startMockServer((req, res) => {
      if (req.url === '/slow-seg.ts') {
        upstreamHits++
        res.writeHead(200, {
          'Content-Type': 'video/mp2t',
          'Content-Length': String(chunkA.length + chunkB.length)
        })
        res.write(chunkA)
        setTimeout(() => {
          secondChunkSentAt = Date.now()
          res.end(chunkB)
        }, 180)
        return
      }
      res.writeHead(404)
      res.end()
    })

    const proxy = new LocalStreamProxy()
    proxies.push(proxy)
    const proxyPort = await proxy.start()

    const segUrl = `http://127.0.0.1:${upstreamPort}/slow-seg.ts`
    const proxyUrl = `http://127.0.0.1:${proxyPort}/proxy/ts?url=${encodeURIComponent(segUrl)}`

    const firstRes = await new Promise<{
      header: string | undefined
      firstByteAt: number
      bodyLen: number
    }>((resolve, reject) => {
      http.get(proxyUrl, (res) => {
        let firstByteAt = 0
        let bodyLen = 0
        res.on('data', (d: Buffer) => {
          if (!firstByteAt) firstByteAt = Date.now()
          bodyLen += d.length
        })
        res.on('end', () =>
          resolve({
            header: String(res.headers['x-cinebox-prefetch'] || ''),
            firstByteAt,
            bodyLen
          })
        )
        res.on('error', reject)
      }).on('error', reject)
    })

    expect(firstRes.header).toBe('STREAM-MISS')
    expect(firstRes.bodyLen).toBe(chunkA.length + chunkB.length)
    // 首包必须在上游发送第二块之前就已经送达播放器（证明零首包阻塞直通）
    expect(firstRes.firstByteAt).toBeLessThan(secondChunkSentAt)
    expect(upstreamHits).toBe(1)

    // 第二次请求同一切片应直接命中内存缓存，不回源
    const secondHeader = await new Promise<string>((resolve, reject) => {
      http.get(proxyUrl, (res) => {
        res.resume()
        res.on('end', () => resolve(String(res.headers['x-cinebox-prefetch'] || '')))
      }).on('error', reject)
    })
    expect(secondHeader).toBe('HIT')
    expect(upstreamHits).toBe(1)
  })

  it('distinguishes a fast CDN stream from a throttled slow stream via probeCandidates', async () => {
    const payload = Buffer.alloc(256 * 1024, 0x5a)
    const mockPort = await startMockServer((req, res) => {
      if (req.url === '/fast.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' })
        res.end('#EXTM3U\n#EXTINF:5.0,\n/fast-seg.ts\n#EXT-X-ENDLIST\n')
        return
      }
      if (req.url === '/fast-seg.ts') {
        res.writeHead(200, { 'Content-Type': 'video/mp2t', 'Content-Length': String(payload.length) })
        res.end(payload)
        return
      }
      if (req.url === '/slow.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' })
        res.end('#EXTM3U\n#EXTINF:5.0,\n/slow-seg.ts\n#EXT-X-ENDLIST\n')
        return
      }
      if (req.url === '/slow-seg.ts') {
        // 模拟每 100ms 只吐 12KB (~120 KB/s) 的卡顿限速源
        res.writeHead(200, { 'Content-Type': 'video/mp2t', 'Content-Length': String(payload.length) })
        let offset = 0
        const timer = setInterval(() => {
          if (res.writableEnded || res.destroyed) {
            clearInterval(timer)
            return
          }
          const slice = payload.subarray(offset, offset + 12 * 1024)
          offset += slice.length
          if (slice.length > 0) res.write(slice)
          if (offset >= payload.length) {
            clearInterval(timer)
            res.end()
          }
        }, 100)
        res.on('close', () => clearInterval(timer))
        return
      }
      res.writeHead(404)
      res.end()
    })

    const proxy = new LocalStreamProxy()
    proxies.push(proxy)
    await proxy.start()

    const results = await proxy.probeCandidates([
      { lineKey: 'slow:1:m3u8', sourceId: 'slow', url: `http://127.0.0.1:${mockPort}/slow.m3u8` },
      { lineKey: 'fast:1:m3u8', sourceId: 'fast', url: `http://127.0.0.1:${mockPort}/fast.m3u8` }
    ])

    const fastRes = results.find((r) => r.sourceId === 'fast')!
    const slowRes = results.find((r) => r.sourceId === 'slow')!
    expect(fastRes.ok).toBe(true)
    expect(fastRes.kbps).toBeGreaterThan(2000)
    expect(slowRes.kbps).toBeLessThan(400)
    expect(fastRes.kbps).toBeGreaterThan(slowRes.kbps * 5)
  })

  it('prefetches next 1MB Range chunk for /proxy/media MP4 playback', async () => {
    const totalSize = 3 * 1024 * 1024
    const fileBuf = Buffer.alloc(totalSize, 0x33)
    const rangeRequests: string[] = []

    const mockPort = await startMockServer((req, res) => {
      if (req.url === '/movie.mp4') {
        const range = String(req.headers.range || '')
        rangeRequests.push(range)
        const m = range.match(/bytes=(\d+)-(\d*)/)
        const start = m ? Number(m[1]) : 0
        const end = m && m[2] ? Math.min(Number(m[2]), totalSize - 1) : totalSize - 1
        const slice = fileBuf.subarray(start, end + 1)
        res.writeHead(206, {
          'Content-Type': 'video/mp4',
          'Accept-Ranges': 'bytes',
          'Content-Range': `bytes ${start}-${end}/${totalSize}`,
          'Content-Length': String(slice.length)
        })
        res.end(slice)
        return
      }
      res.writeHead(404)
      res.end()
    })

    const proxy = new LocalStreamProxy()
    proxies.push(proxy)
    await proxy.start()
    const mediaUrl = proxy.buildMediaProxyUrl(`http://127.0.0.1:${mockPort}/movie.mp4`)

    const fetchRange = (range: string) =>
      new Promise<{ status: number; header: string; len: number }>((resolve, reject) => {
        http.get(mediaUrl, { headers: { Range: range } }, (res) => {
          let len = 0
          res.on('data', (d: Buffer) => (len += d.length))
          res.on('end', () =>
            resolve({
              status: res.statusCode || 0,
              header: String(res.headers['x-cinebox-prefetch'] || ''),
              len
            })
          )
        }).on('error', reject)
      })

    const r1 = await fetchRange('bytes=0-1048575')
    expect(r1.status).toBe(206)
    expect(r1.len).toBe(1024 * 1024)

    // 等待后台 1MB Range 预取下一块落入缓存
    await new Promise((r) => setTimeout(r, 120))
    const r2 = await fetchRange('bytes=1048576-2097151')
    expect(r2.status).toBe(206)
    expect(r2.len).toBe(1024 * 1024)
    expect(r2.header).toBe('MEDIA-HIT')
  })
})
