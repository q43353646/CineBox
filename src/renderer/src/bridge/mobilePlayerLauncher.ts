import { ref } from 'vue'
import type { DanmakuItem, MediaSummary, SourceLine } from '@shared/types'
import { convertChinese } from '@shared/zhConvert'
import { matchEpisodeIndexInLine } from '@shared/episodeMatch'
import { router } from '../router'
import { useAppStore } from '../stores/appStore'
import { useOfflineStore } from '../stores/offlineStore'

export const mobilePlaybackLoading = ref(false)
export const mobilePlaybackStatus = ref('')

let activeLaunchToken = 0

export function cancelMobilePlaybackLoading() {
  activeLaunchToken++
  mobilePlaybackLoading.value = false
  mobilePlaybackStatus.value = ''
}

function filterDanmakuForNative(raw: DanmakuItem[], appStore: ReturnType<typeof useAppStore>) {
  const s = appStore.settings
  const blockWords = (s?.danmakuBlockWords || []).map((w) => w.toLowerCase())
  const convertMode = s?.danmakuConvertMode || 'none'
  const dedup = s?.danmakuDedup ?? true
  const lastSeen = new Map<string, number>()
  const out: DanmakuItem[] = []

  // 类型（滚动/顶部/底部）与彩色开关交由原生 DanmakuCanvasView 实时过滤，视频内拨动开关可即时预览
  for (const d of raw) {
    const text = convertChinese(d.text, convertMode)
    if (blockWords.length > 0) {
      const lower = text.toLowerCase()
      if (blockWords.some((bw) => bw && lower.includes(bw))) continue
    }
    if (dedup && d.source !== 'local') {
      const key = text.trim().toLowerCase()
      const prev = lastSeen.get(key)
      if (prev !== undefined && Math.abs(d.time - prev) < 6) continue
      lastSeen.set(key, d.time)
    }
    out.push({
      time: Math.max(0, d.time),
      text,
      mode: d.mode,
      color: d.color || '#ffffff',
      source: d.source
    })
  }
  return out
}

/**
 * 移动端（Android 手机 + 平板）秒启腾讯视频风「竖屏一体化详情 + 原生 ExoPlayer 播放页」。
 * 后台并发流式聚合片源线路、豆瓣简介/吐槽、5平台弹幕并热推送给原生页；
 * 退出后自动同步回写播放进度、跳过配置与追剧收藏状态。
 */
export async function launchMobileNativePlayback(
  media: MediaSummary,
  options?: {
    initialSourceId?: string
    initialLineIndex?: number
    initialEpisodeIndex?: number
    initialEpisodeName?: string
    initialPositionSec?: number
    continueStreamLines?: boolean
  }
): Promise<void> {
  const appStore = useAppStore()
  const myToken = ++activeLaunchToken
  const mediaKey = media.doubanId ? `douban:${media.doubanId}` : media.title

  const hist = appStore.history.find((h) => h.key === mediaKey || h.title === media.title)
  const skipConfig = await window.cinebox.getSkipConfig(mediaKey).catch(() => ({ introSec: 0, outroSec: 0 }))
  if (myToken !== activeLaunchToken) return

  let liveLines: SourceLine[] = Array.isArray(media.matchedLines) ? [...media.matchedLines] : []
  const wantEpName =
    options?.initialEpisodeName ||
    (options?.initialLineIndex === undefined ? hist?.episodeName : undefined) ||
    ''

  // 计算初始选中的线路与集数（若有预带线路）
  let lineIdx = 0
  let epIdx = 0
  let startSec = 0

  if (liveLines.length > 0) {
    if (
      options?.initialLineIndex !== undefined &&
      options.initialLineIndex >= 0 &&
      options.initialLineIndex < liveLines.length
    ) {
      lineIdx = options.initialLineIndex
    } else {
      const wantSourceId = options?.initialSourceId || hist?.sourceId
      let found = wantSourceId
        ? liveLines.findIndex(
            (l) => l.sourceId === wantSourceId && (!wantEpName || matchEpisodeIndexInLine(l, wantEpName) >= 0)
          )
        : -1
      if (found < 0 && wantEpName) {
        found = liveLines.findIndex((l) => matchEpisodeIndexInLine(l, wantEpName) >= 0)
      }
      if (found < 0 && wantSourceId) {
        found = liveLines.findIndex((l) => l.sourceId === wantSourceId)
      }
      lineIdx = found >= 0 ? found : 0
    }

    const line = liveLines[lineIdx] || liveLines[0]
    const matchedByName = wantEpName ? matchEpisodeIndexInLine(line, wantEpName) : -1
    const wantEpIdx =
      matchedByName >= 0
        ? matchedByName
        : options?.initialEpisodeIndex !== undefined && options.initialEpisodeIndex > 0
          ? options.initialEpisodeIndex
          : options?.initialLineIndex !== undefined
            ? options.initialEpisodeIndex ?? 0
            : hist?.episodeIndex ?? 0
    epIdx = Math.min(Math.max(0, wantEpIdx), Math.max(0, line.episodes.length - 1))

    const canAutoResume = appStore.settings?.autoResume ?? true
    const matchedDesired = !wantEpName || matchEpisodeIndexInLine(line, wantEpName) === epIdx
    startSec =
      options?.initialPositionSec && options.initialPositionSec > 0
        ? options.initialPositionSec
        : canAutoResume && options?.initialLineIndex === undefined && hist && matchedDesired
          ? hist.positionSec
          : 0
  } else {
    epIdx =
      options?.initialEpisodeIndex !== undefined
        ? options.initialEpisodeIndex
        : hist?.episodeIndex ?? 0
    const canAutoResume = appStore.settings?.autoResume ?? true
    startSec =
      options?.initialPositionSec && options.initialPositionSec > 0
        ? options.initialPositionSec
        : canAutoResume && hist
          ? hist.positionSec
          : 0
  }

  const adFilter = appStore.settings?.adFilterEnabled ?? true
  const initialLine = liveLines[lineIdx]
  const initialEp = initialLine?.episodes[epIdx]

  // 不需嗅探且已有线路时直接同步拼好代理播放 URL；若已存在本地离线缓存则直接零流量秒播本地流与弹幕
  const offlineStore = useOfflineStore()
  await offlineStore.init().catch(() => {})
  const offlineHit = offlineStore.findCompletedVideo(mediaKey, epIdx)
  let playableUrl = ''
  let isHls = false
  let initialOfflineDanmaku: DanmakuItem[] = []
  if (offlineHit) {
    playableUrl = offlineHit.localPlayUrl
    isHls = offlineHit.isHls
    initialOfflineDanmaku = await offlineStore.loadOfflineVideoDanmaku(offlineHit.task).catch(() => [])
  } else if (initialLine && initialEp && !initialEp.needsSniff && !initialLine.needsSniff) {
    try {
      const res = await window.cinebox.getPlayableUrl({
        url: initialEp.url,
        adFilter,
        referer: initialEp.referer || initialLine.referer,
        needsSniff: false,
        requiresProxy: Boolean(initialLine.requiresProxy)
      })
      playableUrl = res.playableUrl
      isHls = res.isHls
    } catch {
      playableUrl = ''
    }
  }
  if (myToken !== activeLaunchToken) return

  let activeDmReqId = ''
  const unsubDanmakuRef: { fn: (() => void) | null } = { fn: null }
  let unsubLines: (() => void) | null = null
  let unsubEpChange: (() => void) | null = null
  let unsubDmSettings: (() => void) | null = null
  let sessionClosed = false

  const triggerDanmakuFetch = (episodeNumber: number, episodeName?: string) => {
    if (sessionClosed || myToken !== activeLaunchToken) return
    unsubDanmakuRef.fn?.()
    const dmReqId = `dm_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
    activeDmReqId = dmReqId
    unsubDanmakuRef.fn = window.cinebox.onDanmakuStreamUpdate((ev) => {
      if (sessionClosed || ev.requestId !== activeDmReqId) return
      if (ev.activeResult?.items?.length) {
        const filtered = filterDanmakuForNative(ev.activeResult.items, appStore)
        window.cinebox.pushNativeDanmaku(filtered).catch(() => {})
      }
    })
    window.cinebox
      .fetchDanmakuStream({
        requestId: dmReqId,
        title: media.title,
        episode: Math.max(1, episodeNumber),
        episodeName
      })
      .catch(() => {})
  }

  // 监听原生页切集事件，实时重拉对应单集的 5 平台弹幕
  unsubEpChange = window.cinebox.onNativePlayerEpisodeChange((ev) => {
    if (sessionClosed || myToken !== activeLaunchToken) return
    triggerDanmakuFetch(ev.episodeIndex + 1, ev.episodeName)
  })

  // 监听原生页弹幕设置面板实时改动，立即持久化回写全局设置
  unsubDmSettings = window.cinebox.onNativePlayerDanmakuSettingsChange((patch) => {
    if (sessionClosed || myToken !== activeLaunchToken) return
    appStore.updateSettings(patch).catch(() => {})
  })

  // 如果已有首播剧集，立刻后台拉弹幕
  if (initialEp) {
    triggerDanmakuFetch(epIdx + 1, initialEp.name)
  }

  // 后台并发流式拉取全网线路（若初始无线路，或用户趁搜索未结束就抢先点开，均继续在后台补齐全部可用源）
  const shouldStreamLines = liveLines.length === 0 || Boolean(options?.continueStreamLines)
  if (shouldStreamLines) {
    const reqId = `mob_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
    const lineKeyOf = (l: SourceLine) => `${l.sourceId}:${l.vodId}:${l.playFrom}`
    const seen = new Set<string>(liveLines.map(lineKeyOf))
    const collected: SourceLine[] = [...liveLines]

    unsubLines = window.cinebox.onLinesChunk((ev) => {
      if (sessionClosed || ev.requestId !== reqId) return
      if (!ev.done) {
        const fresh = ev.lines.filter((l) => !seen.has(lineKeyOf(l)))
        if (fresh.length > 0) {
          fresh.forEach((l) => {
            seen.add(lineKeyOf(l))
            collected.push(l)
          })
          liveLines = [...collected]
          window.cinebox
            .pushNativeLines({
              lines: liveLines,
              done: false
            })
            .catch(() => {})
        }
      } else {
        const mergedFinal = [...ev.lines]
        const finalSeen = new Set(mergedFinal.map(lineKeyOf))
        for (const oldLine of collected) {
          if (!finalSeen.has(lineKeyOf(oldLine))) {
            finalSeen.add(lineKeyOf(oldLine))
            mergedFinal.push(oldLine)
          }
        }
        liveLines = mergedFinal.length > 0 ? mergedFinal : collected
        window.cinebox
          .pushNativeLines({
            lines: liveLines,
            done: true,
            bestLineKey: ev.bestLineKey
          })
          .catch(() => {})
      }
    })

    window.cinebox
      .resolveLinesStream({
        requestId: reqId,
        title: media.title,
        year: media.year,
        typeName: media.typeName,
        area: media.area
      })
      .catch(() => {
        if (!sessionClosed) {
          window.cinebox.pushNativeLines({ lines: liveLines, done: true }).catch(() => {})
        }
      })
  }

  // 后台并发拉取完整豆瓣简介、标签、演职员与热门吐槽，并热推至原生竖屏详情区
  const plainMedia: MediaSummary = {
    id: media.id || mediaKey,
    title: media.title,
    poster: media.poster,
    year: media.year,
    area: media.area,
    rating: media.rating,
    typeName: media.typeName,
    actors: media.actors,
    director: media.director,
    description: media.description,
    remarks: media.remarks,
    doubanId: media.doubanId,
    doubanUrl: media.doubanUrl
  }
  window.cinebox
    .getMediaDetail(plainMedia)
    .then(async (detail) => {
      if (sessionClosed || myToken !== activeLaunchToken) return
      const key = detail.doubanId ? `douban:${detail.doubanId}` : mediaKey
      const localRevs = await window.cinebox.getLocalReviews(key).catch(() => [])
      if (sessionClosed || myToken !== activeLaunchToken) return
      const mergedDetail = {
        ...detail,
        reviews: [...localRevs, ...(detail.reviews || [])]
      }
      window.cinebox.pushNativeDetail(mergedDetail).catch(() => {})
    })
    .catch(() => {})

  const initialFavorited = appStore.isFavorited(mediaKey)

  try {
    const result = await window.cinebox.openNativePlayer({
      mediaKey,
      title: media.title,
      poster: media.poster,
      mode: 'portrait-detail',
      darkMode: appStore.settings?.themeMode === 'dark',
      year: media.year,
      area: media.area,
      rating: media.rating,
      typeName: media.typeName,
      description: media.description,
      actors: media.actors,
      director: media.director,
      isFavorited: initialFavorited,
      loadingLines: shouldStreamLines,
      targetEpisodeName: wantEpName || undefined,
      autoSwitchOnError: appStore.settings?.autoSwitchOnError ?? true,
      lines: liveLines,
      lineIndex: lineIdx,
      episodeIndex: epIdx,
      positionSec: startSec,
      speed: appStore.settings?.defaultSpeed || 1,
      longPressSpeed: appStore.settings?.longPressSpeed || 2.0,
      seekStepSec: appStore.settings?.seekStepSec || 15,
      adFilter,
      autoNextEpisode: appStore.settings?.autoNextEpisode ?? true,
      skipConfig,
      danmakuEnabled: appStore.settings?.danmakuEnabled ?? true,
      danmakuOpacity: appStore.settings?.danmakuOpacity ?? 0.85,
      danmakuFontSize: appStore.settings?.danmakuFontSize ?? 20,
      danmakuAreaPercent: appStore.settings?.danmakuAreaPercent ?? 75,
      danmakuLineHeight: appStore.settings?.danmakuLineHeight ?? 1.35,
      danmakuSpeed: appStore.settings?.danmakuSpeed ?? 1,
      danmakuShowTop: appStore.settings?.danmakuShowTop ?? true,
      danmakuShowBottom: appStore.settings?.danmakuShowBottom ?? true,
      danmakuShowScroll: appStore.settings?.danmakuShowScroll ?? true,
      danmakuColorEnabled: appStore.settings?.danmakuColorEnabled ?? true,
      danmakuOffsetSec: 0,
      danmakuItems: initialOfflineDanmaku,
      playableUrl,
      referer: initialEp?.referer || initialLine?.referer,
      isHls,
      proxyBaseUrl: appStore.proxyBaseUrl,
      githubProxyPrefix: appStore.settings?.githubProxyPrefix || ''
    })

    if (result) {
      // 1. 回写追剧/收藏状态
      if (typeof result.isFavorited === 'boolean' && result.isFavorited !== appStore.isFavorited(mediaKey)) {
        await appStore.toggleFavorite({
          key: mediaKey,
          title: media.title,
          poster: media.poster,
          year: media.year,
          rating: media.rating,
          typeName: media.typeName,
          doubanId: media.doubanId
        })
      }

      // 2. 回写跳过片头片尾配置
      if (
        result.skipConfig &&
        (result.skipConfig.introSec !== skipConfig.introSec ||
          result.skipConfig.outroSec !== skipConfig.outroSec)
      ) {
        await window.cinebox.saveSkipConfig({
          mediaKey,
          config: result.skipConfig
        })
      }

      // 3. 回写默认倍速与弹幕偏好设置（防中途事件丢失双保险）
      const settingsPatch: Record<string, unknown> = {}
      if (result.speed && result.speed !== appStore.settings?.defaultSpeed) {
        settingsPatch.defaultSpeed = result.speed
      }
      if (typeof result.danmakuEnabled === 'boolean' && result.danmakuEnabled !== appStore.settings?.danmakuEnabled) {
        settingsPatch.danmakuEnabled = result.danmakuEnabled
      }
      if (typeof result.danmakuOpacity === 'number') settingsPatch.danmakuOpacity = result.danmakuOpacity
      if (typeof result.danmakuFontSize === 'number') settingsPatch.danmakuFontSize = result.danmakuFontSize
      if (typeof result.danmakuAreaPercent === 'number') {
        settingsPatch.danmakuAreaPercent = result.danmakuAreaPercent
        settingsPatch.danmakuMarginBottom = `${Math.max(0, 100 - result.danmakuAreaPercent)}%`
      }
      if (typeof result.danmakuLineHeight === 'number') settingsPatch.danmakuLineHeight = result.danmakuLineHeight
      if (typeof result.danmakuSpeed === 'number') settingsPatch.danmakuSpeed = result.danmakuSpeed
      if (typeof result.danmakuShowTop === 'boolean') settingsPatch.danmakuShowTop = result.danmakuShowTop
      if (typeof result.danmakuShowBottom === 'boolean') settingsPatch.danmakuShowBottom = result.danmakuShowBottom
      if (typeof result.danmakuShowScroll === 'boolean') settingsPatch.danmakuShowScroll = result.danmakuShowScroll
      if (typeof result.danmakuColorEnabled === 'boolean') settingsPatch.danmakuColorEnabled = result.danmakuColorEnabled
      if (Object.keys(settingsPatch).length > 0) {
        appStore.updateSettings(settingsPatch).catch(() => {})
      }

      // 4. 精准定位最终线路与集数并保存播放历史
      const finalLineIdx =
        liveLines.length > 0 ? Math.max(0, Math.min(liveLines.length - 1, result.lineIndex)) : 0
      const finalLine = liveLines[finalLineIdx] || initialLine
      const finalEpIdx =
        finalLine && finalLine.episodes.length > 0
          ? Math.max(0, Math.min(finalLine.episodes.length - 1, result.episodeIndex))
          : Math.max(0, result.episodeIndex || 0)
      const finalEp = finalLine?.episodes[finalEpIdx] || initialEp

      const resolvedSourceId = result.sourceId || finalLine?.sourceId || ''
      const resolvedSourceName = result.sourceName || finalLine?.sourceName || ''
      const resolvedVodId = result.vodId || finalLine?.vodId || ''
      const resolvedEpName = result.episodeName || finalEp?.name || ''

      if (result.positionSec > 1 && resolvedSourceId && resolvedEpName) {
        await appStore.upsertHistory({
          key: mediaKey,
          title: media.title,
          poster: media.poster,
          year: media.year,
          typeName: media.typeName,
          sourceId: resolvedSourceId,
          sourceName: resolvedSourceName,
          vodId: resolvedVodId,
          episodeIndex: finalEpIdx,
          episodeName: resolvedEpName,
          positionSec: Math.floor(result.positionSec),
          durationSec: Math.floor(result.durationSec || 0),
          updatedAt: Date.now(),
          doubanId: media.doubanId
        })
      }

      // 播放器内可能刚刚新增了离线缓存任务，返回主界面后立即刷新快照以确保底栏「我的」角标实时更新
      void offlineStore.refresh().catch(() => {})
      if (result.openRoute && result.openRoute.startsWith('/')) {
        void router.push(result.openRoute)
      }
    }
  } catch (err) {
    if (myToken === activeLaunchToken) {
      appStore.showToast(`播放器启动失败：${(err as Error).message}`, 'error')
    }
  } finally {
    sessionClosed = true
    unsubDanmakuRef.fn?.()
    unsubLines?.()
    unsubEpChange?.()
    unsubDmSettings?.()
    if (myToken === activeLaunchToken) {
      mobilePlaybackLoading.value = false
      mobilePlaybackStatus.value = ''
    }
  }
}
