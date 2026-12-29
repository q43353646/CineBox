import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  isMediaViewPath,
  resolveMediaExitTarget,
  resolveNextMediaOrigin
} from '../src/shared/navigationHistory'
import {
  DohEdgeRacer,
  isPublicIpv4,
  isPublicRaceableHost
} from '../src/main/proxy/dohEdgeRacer'
import { HlsPrefetchManager } from '../src/main/proxy/hlsPrefetchCache'

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // ignore cleanup error
    }
  }
})

describe('navigationHistory — PC back-navigation loop prevention', () => {
  it('preserves real browse origin across detail <-> player jumps', () => {
    let origin = '/'
    origin = resolveNextMediaOrigin('/search?q=哈利波特', '/detail', origin)
    expect(origin).toBe('/search?q=哈利波特')

    // detail -> player keeps original /search
    origin = resolveNextMediaOrigin('/detail', '/player', origin)
    expect(origin).toBe('/search?q=哈利波特')

    // player -> detail keeps original /search
    origin = resolveNextMediaOrigin('/player', '/detail', origin)
    expect(origin).toBe('/search?q=哈利波特')

    expect(resolveMediaExitTarget(origin)).toBe('/search?q=哈利波特')
  })

  it('falls back to home if origin is missing or a media view', () => {
    expect(isMediaViewPath('/detail')).toBe(true)
    expect(isMediaViewPath('/player?from=1')).toBe(true)
    expect(isMediaViewPath('/library')).toBe(false)
    expect(resolveMediaExitTarget('/detail')).toBe('/')
    expect(resolveMediaExitTarget('/player')).toBe('/')
    expect(resolveMediaExitTarget('')).toBe('/')
  })
})

describe('DohEdgeRacer — zero-blocking DoH multi-edge racing', () => {
  it('filters private, loopback, CGNAT and proxy Fake-IP ranges', () => {
    expect(isPublicIpv4('1.1.1.1')).toBe(true)
    expect(isPublicIpv4('223.5.5.5')).toBe(true)
    expect(isPublicIpv4('127.0.0.1')).toBe(false)
    expect(isPublicIpv4('10.0.2.15')).toBe(false)
    expect(isPublicIpv4('192.168.1.10')).toBe(false)
    expect(isPublicIpv4('172.16.0.5')).toBe(false)
    expect(isPublicIpv4('100.64.1.2')).toBe(false)
    expect(isPublicIpv4('198.18.0.1')).toBe(false)
    expect(isPublicIpv4('198.19.255.1')).toBe(false)
    expect(isPublicIpv4('224.0.0.1')).toBe(false)

    expect(isPublicRaceableHost('cdn.video-edge.example.com')).toBe(true)
    expect(isPublicRaceableHost('localhost')).toBe(false)
    expect(isPublicRaceableHost('192.168.1.8')).toBe(false)
    expect(isPublicRaceableHost('tv.local')).toBe(false)
    expect(isPublicRaceableHost('nas.lan')).toBe(false)
  })

  it('picks the fastest reachable public IPv4 and evicts after 2 failures', async () => {
    const racer = new DohEdgeRacer({
      ttlMs: 60_000,
      customDohFetcher: async () => ['192.168.1.1', '198.18.0.5', '114.114.114.114', '223.5.5.5', '119.29.29.29'],
      customTcpProbe: async (ip) => {
        if (ip === '114.114.114.114') return 85
        if (ip === '223.5.5.5') return 22
        if (ip === '119.29.29.29') return -1
        return -1
      }
    })

    const res = await racer.raceHost('stream.cdn.test', 443)
    expect(res).not.toBeNull()
    expect(res!.ip).toBe('223.5.5.5')
    expect(res!.rttMs).toBe(22)
    expect(racer.getCachedBestIp('stream.cdn.test')).toBe('223.5.5.5')

    // 1st failure retains entry; 2nd failure evicts it
    racer.reportFailure('stream.cdn.test', '223.5.5.5')
    expect(racer.getCachedBestIp('stream.cdn.test')).toBe('223.5.5.5')
    racer.reportFailure('stream.cdn.test', '223.5.5.5')
    expect(racer.getCachedBestIp('stream.cdn.test')).toBeNull()
  })
})

describe('HlsPrefetchManager — disk ring cache & foreground pause-steal guardrails', () => {
  it('cleans leftover .seg files on cold start and serves RAM-evicted segments from disk ring', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cinebox-ring-'))
    tempDirs.push(dir)
    const staleFile = path.join(dir, 'stale-crash.seg')
    fs.writeFileSync(staleFile, Buffer.alloc(64, 1))
    expect(fs.existsSync(staleFile)).toBe(true)

    const mgr = new HlsPrefetchManager({
      maxBytes: 1500, // RAM holds only ~1 segment
      diskCacheDir: dir,
      maxDiskBytes: 20_000,
      prefetchAhead: 0
    })

    // Cold-start cleanup must have deleted stale .seg file
    expect(fs.existsSync(staleFile)).toBe(false)

    const payloadA = Buffer.alloc(1024, 0x41)
    const payloadB = Buffer.alloc(1024, 0x42)
    mgr.putExternalSegment('https://cdn.test/seg0.ts', {
      data: payloadA,
      contentType: 'video/mp2t',
      status: 200,
      byteLength: payloadA.length
    })
    mgr.putExternalSegment('https://cdn.test/seg1.ts', {
      data: payloadB,
      contentType: 'video/mp2t',
      status: 200,
      byteLength: payloadB.length
    })

    // seg0 was evicted from RAM (1024+1024 > 1500), must still hit from disk ring
    const statsBefore = mgr.getStats()
    expect(statsBefore.cachedSegments).toBe(1)
    expect(statsBefore.diskSegments).toBe(2)

    const recovered = mgr.getCached('https://cdn.test/seg0.ts')
    expect(recovered).not.toBeNull()
    expect(recovered!.data.equals(payloadA)).toBe(true)

    // clear() removes all disk files immediately
    mgr.clear()
    expect(mgr.getStats().diskSegments).toBe(0)
    expect(fs.readdirSync(dir).filter((f) => f.endsWith('.seg'))).toHaveLength(0)
  })

  it('caps foreground pause-steal ahead count and stops cleanly when unpaused or switched', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cinebox-steal-'))
    tempDirs.push(dir)

    const mgr = new HlsPrefetchManager({
      maxBytes: 64 * 1024,
      diskCacheDir: dir,
      maxDiskBytes: 256 * 1024,
      prefetchAhead: 0,
      pauseBurstMaxAhead: 4,
      pauseBurstConcurrency: 2
    })

    const segs = Array.from({ length: 12 }, (_, i) => `https://cdn.test/p${i}.ts`)
    mgr.registerPlaylist(segs)

    const fetched: string[] = []
    const fetcher = async (url: string) => {
      fetched.push(url)
      const data = Buffer.alloc(128, 7)
      return { data, contentType: 'video/mp2t', status: 200, byteLength: data.length }
    }

    await mgr.getOrFetchSegment(segs[0], '', fetcher)
    mgr.setPausedStealMode(true, '', fetcher)

    await new Promise((r) => setTimeout(r, 60))
    // seg0 + at most 4 ahead segments (p1..p4)
    expect(fetched).toEqual([segs[0], segs[1], segs[2], segs[3], segs[4]])

    // Switching playlist wipes disk ring & cancels pause-steal
    mgr.registerPlaylist(['https://cdn.test/other0.ts', 'https://cdn.test/other1.ts'])
    expect(mgr.getStats().pausedStealActive).toBe(false)
    expect(mgr.getStats().diskSegments).toBe(0)
  })
})
