import { describe, expect, it, vi } from 'vitest'
import {
  heightToResolutionLabel,
  parseH264SpsHeight,
  parseHlsMasterResolution,
  parseVideoHeightFromBytes,
  resolveLineQualityText
} from '../src/shared/videoResolution'
import {
  buildCleanLineNames,
  extractCleanSourceBaseName,
  formatLineRowLabel,
  formatQualityRowLabel,
  isLongEpisodeTitleList
} from '../src/shared/lineDisplay'
import { PersistentSearchController, type SearchSessionState } from '../src/shared/searchController'
import type { AggregatedSearchResult, SearchChunkEvent } from '../src/shared/types'

// 真实编码字节：1280x720 Baseline H.264 SPS
const SPS_720P = Uint8Array.from([0x67, 0x42, 0xc0, 0x1f, 0xf4, 0x02, 0x80, 0x2d, 0xc8])
// 真实编码字节：1920x1080 (1088 cropBottom=4) Baseline H.264 SPS
const SPS_1080P = Uint8Array.from([0x67, 0x42, 0xc0, 0x28, 0xf4, 0x03, 0xc0, 0x11, 0x3f, 0x2a])

function wrapSpsInMpegTs(spsNalu: Uint8Array): Uint8Array {
  const pktCount = 4
  const ts = new Uint8Array(pktCount * 188)
  for (let p = 0; p < pktCount; p++) {
    const off = p * 188
    ts[off] = 0x47
    ts[off + 1] = p === 0 ? 0x41 : 0x01 // PID 0x100, PUSI on pkt 0
    ts[off + 2] = 0x00
    ts[off + 3] = 0x10 | (p & 0x0f) // payload only
    if (p === 0) {
      // Video PES header (stream_id = 0xE0, header_data_len = 0)
      ts.set([0x00, 0x00, 0x01, 0xe0, 0x00, 0x00, 0x80, 0x00, 0x00], off + 4)
      // Annex-B start code + SPS NALU
      ts.set([0x00, 0x00, 0x00, 0x01], off + 13)
      ts.set(spsNalu, off + 17)
    }
  }
  return ts
}

function buildFakeMp4Avc1(width: number, height: number): Uint8Array {
  const buf = new Uint8Array(64)
  // box size + 'avc1' at offset 8
  buf.set([0x00, 0x00, 0x00, 0x38, 0x61, 0x76, 0x63, 0x31], 4)
  // width at i+28 (8+28=36), height at i+30 (8+30=38)
  buf[36] = (width >> 8) & 0xff
  buf[37] = width & 0xff
  buf[38] = (height >> 8) & 0xff
  buf[39] = height & 0xff
  return buf
}

describe('VideoResolutionParser (TS)', () => {
  it('parses HLS master RESOLUTION, H.264 SPS, MPEG-TS packet, and MP4 avc1 dimensions', () => {
    const master = [
      '#EXTM3U',
      '#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=1280x720',
      '720p.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=3500000,RESOLUTION=1920x1080',
      '1080p.m3u8'
    ].join('\n')
    expect(parseHlsMasterResolution(master)).toBe(1080)

    expect(parseH264SpsHeight(SPS_720P)).toBe(720)
    expect(parseH264SpsHeight(SPS_1080P)).toBe(1080)

    const ts720 = wrapSpsInMpegTs(SPS_720P)
    expect(parseVideoHeightFromBytes(ts720)).toBe(720)

    const mp41080 = buildFakeMp4Avc1(1920, 1080)
    expect(parseVideoHeightFromBytes(mp41080)).toBe(1080)
    expect(heightToResolutionLabel(2160)).toBe('4K')
    expect(heightToResolutionLabel(1080)).toBe('1080P')
    expect(heightToResolutionLabel(720)).toBe('720P')
  })

  it('always falls back to 高清 instead of 标清/高清 or 高清网页源', () => {
    expect(resolveLineQualityText({ qualityLabel: '标清/高清' })).toBe('高清')
    expect(resolveLineQualityText({ qualityLabel: '高清网页源' })).toBe('高清')
    expect(resolveLineQualityText({ qualityLabel: '高速番剧源' })).toBe('高清')
    expect(resolveLineQualityText({ detectedHeight: 1080, qualityLabel: '标清/高清' })).toBe('1080P')
    expect(resolveLineQualityText({ qualityLabel: '1080P 蓝光网页源' })).toBe('1080P')
  })
})

describe('Line display formatting & long episode detection', () => {
  it('strips noisy suffixes and numbers duplicate source names cleanly', () => {
    expect(extractCleanSourceBaseName('达达兔影院 · 国内线路3')).toBe('达达兔影院')
    expect(extractCleanSourceBaseName('雪糕TV · 无尽无水印')).toBe('雪糕TV')
    expect(extractCleanSourceBaseName('稀饭影视 · 排序')).toBe('稀饭影视')
    expect(extractCleanSourceBaseName('乐片电影网 · 剧情简介')).toBe('乐片电影网')

    const cleanNames = buildCleanLineNames([
      { sourceName: '雪糕TV · 量子' },
      { sourceName: '雪糕TV · 无尽无水印' },
      { sourceName: 'U酷资源' },
      { sourceName: '达达兔影院 · 国内线路3' }
    ])
    expect(cleanNames).toEqual(['雪糕TV 1', '雪糕TV 2', 'U酷资源', '达达兔影院'])
  })

  it('formats quality panel and line panel rows strictly as specified', () => {
    expect(
      formatQualityRowLabel({
        cleanName: '达达兔影院 1',
        detectedHeight: 1080,
        measuredKbps: 2048,
        latencyMs: 65
      })
    ).toBe('达达兔影院 1 · 1080P · 2.0 MB/s · 65ms')

    expect(
      formatLineRowLabel({
        cleanName: '雪糕TV 1',
        episodeCount: 9,
        measuredKbps: 1536,
        latencyMs: 120
      })
    ).toBe('雪糕TV 1 · 9集 · 1.5 MB/s · 120ms')

    expect(
      formatLineRowLabel({
        cleanName: 'U酷资源',
        episodeCount: 7,
        missingCurrentEp: true
      })
    ).toBe('U酷资源 · 7集 · 缺当前集')
  })

  it('detects long variety-show titles vs standard short episode numbers', () => {
    expect(
      isLongEpisodeTitleList([
        { name: '第01集' },
        { name: '第02集' },
        { name: '第03集' },
        { name: '第04集' }
      ])
    ).toBe(false)

    expect(
      isLongEpisodeTitleList([
        { name: '20261022沉浸版' },
        { name: '20261023上期' },
        { name: '20261023下期' },
        { name: '20261029加更版' }
      ])
    ).toBe(true)
  })
})

describe('Global PersistentSearchController', () => {
  it('keeps accumulating streamed search chunks across navigation and avoids false completion', async () => {
    const hooks: { emitChunk: ((ev: SearchChunkEvent) => void) | null } = { emitChunk: null }
    let resolveSearchAll!: (list: AggregatedSearchResult[]) => void

    const firstBatch: AggregatedSearchResult[] = [
      { key: 'a', title: '后会友期', poster: '', lines: [] }
    ]
    const fullBatch: AggregatedSearchResult[] = [
      { key: 'a', title: '后会友期', poster: '', lines: [] },
      { key: 'b', title: '后会友期 特别篇', poster: '', lines: [] }
    ]

    const state: SearchSessionState = {
      queryInput: '',
      activeQuery: '',
      results: [],
      searching: false,
      searchedOnce: false,
      progress: { done: 0, total: 0 },
      searchHistory: []
    }

    const ctrl = new PersistentSearchController(
      () => state,
      () => ({
        onSearchProgress: vi.fn(() => () => {}),
        onSearchChunk: vi.fn((cb: (ev: SearchChunkEvent) => void) => {
          hooks.emitChunk = cb
          return () => {}
        }),
        searchAll: vi.fn(
          () =>
            new Promise<AggregatedSearchResult[]>((res) => {
              resolveSearchAll = res
            })
        ),
        addSearchHistory: vi.fn(async (kw: string) => [kw]),
        getSearchHistory: vi.fn(async () => []),
        removeSearchHistory: vi.fn(async () => []),
        clearSearchHistory: vi.fn(async () => [])
      })
    )

    const searchPromise = ctrl.runSearch('后会友期')

    expect(state.searching).toBe(true)
    hooks.emitChunk?.({ query: '后会友期', results: firstBatch, done: false })
    expect(state.results).toHaveLength(1)
    expect(state.searching).toBe(true)

    // 模拟用户中途离开搜索页后再次进入同关键词不打断原搜索
    await ctrl.runSearch('后会友期')
    expect(state.searching).toBe(true)

    // 后台流式归并剩余源并完成
    hooks.emitChunk?.({ query: '后会友期', results: fullBatch, done: true })
    resolveSearchAll(fullBatch)
    await searchPromise

    expect(state.searching).toBe(false)
    expect(state.results).toHaveLength(2)
  })
})
