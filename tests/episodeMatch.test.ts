import { describe, expect, it } from 'vitest'
import type { SourceLine } from '../src/shared/types'
import {
  extractEpisodeShortLabel,
  lineHasEpisode,
  matchEpisodeIndexInLine,
  orderLinesForDisplay,
  parseEpisodeIdentity,
  pickBestAutoSwitchTarget,
  pickFallbackLineForError
} from '../src/shared/episodeMatch'

function makeLine(id: string, name: string, epNames: string[]): SourceLine {
  return {
    sourceId: id,
    sourceName: name,
    vodId: id,
    playFrom: 'm3u8',
    episodes: epNames.map((n, index) => ({ name: n, url: `https://example.com/${id}/${index}.m3u8`, index }))
  }
}

const lineKey = (l: SourceLine) => `${l.sourceId}:${l.vodId}:${l.playFrom}`

describe('parseEpisodeIdentity', () => {
  it('normalizes common episode naming variants', () => {
    expect(parseEpisodeIdentity('第08集')).toMatchObject({ kind: 'numbered', num: 8, isTrailer: false })
    expect(parseEpisodeIdentity('第8集')).toMatchObject({ kind: 'numbered', num: 8, isTrailer: false })
    expect(parseEpisodeIdentity('EP08')).toMatchObject({ kind: 'numbered', num: 8, isTrailer: false })
    expect(parseEpisodeIdentity('S01E08')).toMatchObject({ kind: 'numbered', num: 8, isTrailer: false })
    expect(parseEpisodeIdentity('08')).toMatchObject({ kind: 'numbered', num: 8, isTrailer: false })
    expect(parseEpisodeIdentity('第八集')).toMatchObject({ kind: 'numbered', num: 8, isTrailer: false })
    expect(parseEpisodeIdentity('第08集预告')).toMatchObject({ kind: 'numbered', num: 8, isTrailer: true })
  })

  it('does not confuse movie resolution labels with episode numbers', () => {
    expect(parseEpisodeIdentity('HD1080P国语')).toMatchObject({ kind: 'movie', num: null, isTrailer: false })
    expect(parseEpisodeIdentity('4K超清中字')).toMatchObject({ kind: 'movie', num: null, isTrailer: false })
    expect(parseEpisodeIdentity('正片')).toMatchObject({ kind: 'movie', num: null, isTrailer: false })
  })
})

describe('matchEpisodeIndexInLine', () => {
  it('never downgrades Episode 8 to Episode 7 when target line only has 7 episodes', () => {
    const sevenEpLine = makeLine('s7', '只有7集的源', [
      '第01集',
      '第02集',
      '第03集',
      '第04集',
      '第05集',
      '第06集',
      '第07集'
    ])
    expect(matchEpisodeIndexInLine(sevenEpLine, '第08集', 8)).toBe(-1)
    expect(lineHasEpisode(sevenEpLine, '第08集', 8)).toBe(false)
  })

  it('does not mistake Episode 8 trailer for Episode 8 full episode', () => {
    const trailerLine = makeLine('st', '预告混入源', [
      '第01集',
      '第02集',
      '第03集',
      '第04集',
      '第05集',
      '第06集',
      '第07集',
      '第08集预告'
    ])
    expect(matchEpisodeIndexInLine(trailerLine, '第08集', 8)).toBe(-1)
    expect(matchEpisodeIndexInLine(trailerLine, '第08集预告', 8)).toBe(7)
  })

  it('matches across different naming formats and reverse ordering', () => {
    const reversedLine = makeLine('rev', '倒序源', ['EP08', 'EP07', 'EP06', 'EP05', 'EP04', 'EP03', 'EP02', 'EP01'])
    expect(matchEpisodeIndexInLine(reversedLine, '第08集', 8)).toBe(0)
    expect(matchEpisodeIndexInLine(reversedLine, '第1集', 8)).toBe(7)
  })

  it('matches single-episode movies with varying quality names', () => {
    const movieLine = makeLine('m2', '高清电影源', ['BD超清中字'])
    expect(matchEpisodeIndexInLine(movieLine, 'HD1080P国语', 1)).toBe(0)
  })
})

describe('pickBestAutoSwitchTarget & pickFallbackLineForError', () => {
  it('skips top-ranked 7-episode line and cascades to the best 8-episode line', () => {
    const lines = [
      makeLine('top7', '排第1但缺第8集', ['第01集', '第02集', '第03集', '第04集', '第05集', '第06集', '第07集']),
      makeLine('hd8', '排第2含第8集高清', ['08', '07', '06', '05', '04', '03', '02', '01']),
      makeLine('cur8', '当前正播源', ['第01集', '第02集', '第03集', '第04集', '第05集', '第06集', '第07集', '第08集'])
    ]

    const decision = pickBestAutoSwitchTarget({
      lines,
      currentLineKey: lineKey(lines[2]),
      currentEp: '第08集',
      currentLineLength: 8,
      failedIndices: new Set(),
      lineKeyOf: lineKey
    })

    expect(decision).not.toBeNull()
    expect(decision?.line.sourceId).toBe('hd8')
    expect(decision?.episodeIndex).toBe(0)
  })

  it('keeps current line when it is already the highest ranked line with Episode 8', () => {
    const lines = [
      makeLine('top7', '排第1但缺第8集', ['第01集', '第02集', '第03集', '第04集', '第05集', '第06集', '第07集']),
      makeLine('cur8', '当前正播源', ['第01集', '第02集', '第03集', '第04集', '第05集', '第06集', '第07集', '第08集']),
      makeLine('low8', '低优先源', ['第01集', '第02集', '第03集', '第04集', '第05集', '第06集', '第07集', '第08集'])
    ]

    const decision = pickBestAutoSwitchTarget({
      lines,
      currentLineKey: lineKey(lines[1]),
      currentEp: '第08集',
      currentLineLength: 8,
      failedIndices: new Set(),
      lineKeyOf: lineKey
    })

    expect(decision).toBeNull()
  })

  it('upgrades to an 8-episode line when user resumed Ep 8 on an initial 7-episode line', () => {
    const lines = [
      makeLine('fast7', '首发7集源', ['第01集', '第02集', '第03集', '第04集', '第05集', '第06集', '第07集']),
      makeLine('late8', '后到8集源', ['第01集', '第02集', '第03集', '第04集', '第05集', '第06集', '第07集', '第08集'])
    ]

    const decision = pickBestAutoSwitchTarget({
      lines,
      currentLineKey: lineKey(lines[0]),
      currentEp: '第08集',
      currentLineLength: 8,
      failedIndices: new Set(),
      lineKeyOf: lineKey
    })

    expect(decision?.line.sourceId).toBe('late8')
    expect(decision?.episodeIndex).toBe(7)
  })

  it('error fallback refuses to jump to lines lacking Episode 8', () => {
    const lines = [
      makeLine('cur8', '当前失败源', ['第01集', '第02集', '第03集', '第04集', '第05集', '第06集', '第07集', '第08集']),
      makeLine('only7', '只有7集', ['第01集', '第02集', '第03集', '第04集', '第05集', '第06集', '第07集'])
    ]

    const fallback = pickFallbackLineForError({
      lines,
      currentLineIdx: 0,
      currentEp: '第08集',
      currentLineLength: 8,
      failedIndices: new Set([0])
    })

    expect(fallback).toBeNull()
  })
})

describe('orderLinesForDisplay & extractEpisodeShortLabel', () => {
  it('places lines containing current episode first and missing lines at the end', () => {
    const lines = [
      makeLine('a7', 'A7', ['第01集', '第07集']),
      makeLine('b8', 'B8', ['第01集', '第08集']),
      makeLine('c7', 'C7', ['第01集', '第07集']),
      makeLine('d8', 'D8', ['EP8'])
    ]

    const ordered = orderLinesForDisplay(lines, '第08集', 8)
    expect(ordered.map((x) => `${x.line.sourceId}:${x.hasCurrentEpisode}`)).toEqual([
      'b8:true',
      'd8:true',
      'a7:false',
      'c7:false'
    ])
  })

  it('formats compact episode labels cleanly', () => {
    expect(extractEpisodeShortLabel('第8集', 7)).toBe('08')
    expect(extractEpisodeShortLabel('第12集', 11)).toBe('12')
    expect(extractEpisodeShortLabel('正片', 0)).toBe('正片')
  })
})
