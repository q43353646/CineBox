import { describe, expect, it } from 'vitest'
import { isNoisyCandidateTitle, scoreCandidate } from '../src/main/danmaku/manager'
import { convertChinese } from '../src/shared/zhConvert'
import type { DanmakuCandidate } from '../src/shared/types'

describe('Danmaku candidate filtering & ranking', () => {
  it('filters out UGC commentary and recap clips', () => {
    expect(
      isNoisyCandidateTitle('2000万血本无归母亲跳楼，女儿仍沉迷外汇 #fx战士久留美', 'FX战士久留美')
    ).toBe(true)
    expect(isNoisyCandidateTitle('一口气看完：《FX战士久留美》1-5集深度解说', 'FX战士久留美')).toBe(true)
    expect(isNoisyCandidateTitle('FX战士久留美', 'FX战士久留美')).toBe(false)
  })

  it('ranks official multi-episode Bilibili/Dandan candidates far above noisy clips', () => {
    const noisyIqiyi: DanmakuCandidate = {
      id: 'iqiyi:1',
      provider: 'iqiyi',
      providerName: '爱奇艺弹幕',
      title: '2000万血本无归母亲跳楼，女儿仍沉迷外汇 #fx战士久留美',
      episodeCount: 1,
      extra: {}
    }
    const officialBili: DanmakuCandidate = {
      id: 'bili:2',
      provider: 'bilibili',
      providerName: '哔哩哔哩弹幕',
      title: 'FX战士久留美',
      episodeCount: 12,
      extra: {}
    }
    expect(scoreCandidate(officialBili, 'FX战士久留美', 1)).toBeGreaterThan(
      scoreCandidate(noisyIqiyi, 'FX战士久留美', 1)
    )
  })
})

describe('Chinese traditional/simplified conversion', () => {
  it('converts traditional to simplified and vice versa', () => {
    expect(convertChinese('這是一個測試彈幕', 't2s')).toBe('这是一个测试弹幕')
    expect(convertChinese('这是一个测试弹幕', 's2t')).toBe('這是一個測試彈幕')
    expect(convertChinese('原樣保留', 'none')).toBe('原樣保留')
  })
})
