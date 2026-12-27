import { describe, expect, it } from 'vitest'
import {
  HlsPrefetchManager,
  type CachedSegment,
  type PrefetchFetchError
} from '../src/main/proxy/hlsPrefetchCache'

function makeSeg(byteSize: number, tag = 'ts'): CachedSegment {
  const buf = Buffer.alloc(byteSize, tag)
  return { data: buf, contentType: 'video/mp2t', status: 200, byteLength: buf.length }
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('HlsPrefetchManager', () => {
  it('prefetches upcoming segments concurrently and serves them from cache with zero duplicate fetches', async () => {
    const mgr = new HlsPrefetchManager({
      maxBytes: 1024 * 1024,
      prefetchAhead: 4,
      maxConcurrency: 3
    })
    const urls = Array.from({ length: 8 }, (_, i) => `https://cdn.example.com/seg_${i}.ts`)
    mgr.registerPlaylist(urls)

    const fetchCounts = new Map<string, number>()
    let activeNow = 0
    let peakConcurrency = 0

    const fetcher = async (url: string) => {
      fetchCounts.set(url, (fetchCounts.get(url) || 0) + 1)
      activeNow++
      peakConcurrency = Math.max(peakConcurrency, activeNow)
      await wait(25)
      activeNow--
      return makeSeg(1024)
    }

    const r0 = await mgr.getOrFetchSegment(urls[0], '', fetcher)
    expect(r0.fromCache).toBe(false)

    // 等待后台预取完成
    await wait(90)
    expect(peakConcurrency).toBeGreaterThanOrEqual(2)
    expect(peakConcurrency).toBeLessThanOrEqual(4) // 1 前台 + 3 后台并发

    // 紧接着请求 seg_1 与 seg_2 应直接命中内存缓存，不重新发请求
    const r1 = await mgr.getOrFetchSegment(urls[1], '', fetcher)
    const r2 = await mgr.getOrFetchSegment(urls[2], '', fetcher)
    expect(r1.fromCache).toBe(true)
    expect(r2.fromCache).toBe(true)
    expect(fetchCounts.get(urls[1])).toBe(1)
    expect(fetchCounts.get(urls[2])).toBe(1)
  })

  it('coalesces in-flight prefetch requests without double-fetching', async () => {
    const mgr = new HlsPrefetchManager({ maxBytes: 1024 * 1024, prefetchAhead: 2, maxConcurrency: 2 })
    const urls = ['https://cdn.example.com/a.ts', 'https://cdn.example.com/b.ts']
    mgr.registerPlaylist(urls)

    let callsForB = 0
    const fetcher = async (url: string) => {
      if (url.endsWith('b.ts')) callsForB++
      await wait(40)
      return makeSeg(512)
    }

    await mgr.getOrFetchSegment(urls[0], '', fetcher)
    // b.ts 正在后台预取中，此时前台立即请求 b.ts 应直接合流
    const rB = await mgr.getOrFetchSegment(urls[1], '', fetcher)
    expect(rB.fromCache).toBe(true)
    expect(callsForB).toBe(1)
  })

  it('evicts oldest cached segments when exceeding LRU byte budget', async () => {
    const mgr = new HlsPrefetchManager({ maxBytes: 2500, prefetchAhead: 0, maxConcurrency: 1 })
    const urls = ['https://a.com/1.ts', 'https://a.com/2.ts', 'https://a.com/3.ts']
    mgr.registerPlaylist(urls)

    const fetcher = async () => makeSeg(1000)
    await mgr.getOrFetchSegment(urls[0], '', fetcher)
    await mgr.getOrFetchSegment(urls[1], '', fetcher)
    await mgr.getOrFetchSegment(urls[2], '', fetcher)

    expect(mgr.getStats().totalBytes).toBeLessThanOrEqual(2500)
    expect(mgr.getCached(urls[0])).toBeNull()
    expect(mgr.getCached(urls[2])).not.toBeNull()
  })

  it('backs off host concurrency to 1 after HTTP 429 throttle response', async () => {
    const mgr = new HlsPrefetchManager({
      maxBytes: 1024 * 1024,
      prefetchAhead: 4,
      maxConcurrency: 3,
      cooldownMs: 60_000
    })
    const url = 'https://strict-cdn.example.com/seg_0.ts'
    expect(mgr.getHostEffectiveConcurrency(url)).toBe(3)

    const throttledFetcher = async () => {
      const err: PrefetchFetchError = new Error('Too Many Requests')
      err.statusCode = 429
      throw err
    }

    await expect(mgr.getOrFetchSegment(url, '', throttledFetcher)).rejects.toThrow('Too Many Requests')
    expect(mgr.getHostEffectiveConcurrency(url)).toBe(1)
  })
})
