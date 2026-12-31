<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { exitMediaView } from '../router'
import Artplayer from 'artplayer'
import artplayerPluginDanmuku, {
  type Danmu,
  type Result as DanmukuPluginResult
} from 'artplayer-plugin-danmuku'
import Hls from 'hls.js'
import {
  ArrowLeft,
  Bookmark,
  BookmarkCheck,
  Download,
  ExternalLink,
  FastForward,
  FileUp,
  Gauge,
  Globe,
  Info,
  Link2,
  ListVideo,
  Loader2,
  MessageSquare,
  MonitorPlay,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  Zap
} from 'lucide-vue-next'
import type {
  DanmakuCandidate,
  DanmakuChannelBrief,
  DanmakuItem,
  SkipConfig,
  SourceLine,
  StreamProbeCandidate
} from '@shared/types'
import OfflineSelectModal from '../components/OfflineSelectModal.vue'
import { useAppStore } from '../stores/appStore'
import { useOfflineStore } from '../stores/offlineStore'
import { usePlayerStore } from '../stores/playerStore'
import { isNativeAndroid } from '../bridge/env'
import { convertChinese } from '@shared/zhConvert'
import {
  matchEpisodeIndexInLine,
  orderLinesForDisplay,
  pickBestAutoSwitchTarget,
  pickFallbackLineForError
} from '@shared/episodeMatch'
import {
  StallWindowDetector,
  formatSpeedLabel,
  scoreLineFluencyFirst,
  sharedLineHealth,
  type StallTriggerReason
} from '@shared/lineHealth'
import {
  buildCleanLineNames,
  formatLatencyLabel,
  formatQualityRowLabel,
  isLongEpisodeTitleList
} from '@shared/lineDisplay'
import { heightToResolutionLabel, resolveLineQualityText } from '@shared/videoResolution'

const router = useRouter()
const appStore = useAppStore()
const offlineStore = useOfflineStore()
const playerStore = usePlayerStore()
const showOfflineModal = ref(false)
const playingOfflineLocal = ref(false)

const playerContainer = ref<HTMLDivElement | null>(null)
const rightTab = ref<'episodes' | 'danmaku' | 'info'>('episodes')
const episodeSubTab = ref<'episodes' | 'lines'>('episodes')
const episodesDescending = ref(false)
const episodeGroupIdx = ref(0)

// 线路与选集状态
const resolvingLines = ref(false)
const backgroundResolving = ref(false)
const autoSwitchingText = ref('')
const sniffingStream = ref(false)
const activeLineIdx = ref(0)
const activeEpIdx = ref(0)
const adFilterOn = ref(true)
const adStats = ref<{ removedSegments: number; removedDurationSec: number } | null>(null)
const playError = ref('')
const skipConfig = ref<SkipConfig>({ introSec: 0, outroSec: 0 })

// 倍速与双层智能清晰度状态
const speedOptions = [0.5, 0.75, 1, 1.25, 1.5, 2, 3]
const currentSpeed = ref(1)
const detectedResolution = ref('检测中')
const hlsLevels = ref<Array<{ index: number; label: string; height: number }>>([])
const activeHlsLevel = ref(-1) // -1 表示自动

// 快捷操控 OSD 提示（点按 ±15s / 长按右方向键 2.0x 临时加速）& 持续卡顿建议切源浮条
const osdText = ref('')
const isLongPressBoosting = ref(false)
const slowBufferSuggestion = ref<{
  lineIndex: number
  episodeIndex: number
  sourceName: string
  latencyMs?: number
  measuredKbps?: number
  reasonText?: string
} | null>(null)
let osdTimer: ReturnType<typeof setTimeout> | null = null
let stallPollTimer: ReturnType<typeof setInterval> | null = null
let rightKeyDownAt = 0
let rightHoldTimer: ReturnType<typeof setTimeout> | null = null
let speedBeforeBoost = 1
const stallDetector = new StallWindowDetector()
let stalledLineIndices = new Set<number>()
let lastThroughputSeq = -1
let probeRunId = 0

// 弹幕状态
const danmakuLoading = ref(false)
const danmakuVisible = ref(true)
const danmakuProviderLabel = ref('待加载')
const danmakuMatchedTitle = ref('')
const activeDanmakuCandidateId = ref('')
const rawDanmaku = ref<DanmakuItem[]>([])
const localDanmaku = ref<DanmakuItem[]>([])
const danmakuChannels = ref<DanmakuChannelBrief[]>([])
const danmakuCandidates = ref<DanmakuCandidate[]>([])
const danmakuOffsetSec = ref(0)
const danmakuOpacity = ref(0.85)
const danmakuFontSize = ref(22)
const danmakuSearchInput = ref('')
const officialUrlInput = ref('')
const sendText = ref('')
const sendColor = ref('#ffffff')
const sendMode = ref<0 | 1 | 2>(0)

let art: Artplayer | null = null
let hls: Hls | null = null
let danmukuPlugin: DanmukuPluginResult | null = null
let historyTimer: ReturnType<typeof setInterval> | null = null
let pendingSeekSec = 0
let skipIntroAppliedForCurrentEp = false
let skipOutroTriggered = false
let failedLineIndices = new Set<number>()
let currentResolvedRawUrl = ''
let userManuallySwitchedLine = false
let hasRenderedCurrentSessionFrame = false
let desiredEpisodeName = ''
let pendingResumeSecForMissingEp = 0
let activeStreamRequestId = ''
let activeDanmakuRequestId = ''
let unsubscribeLinesChunk: (() => void) | null = null
let unsubscribeDanmakuStream: (() => void) | null = null

const session = computed(() => playerStore.session)
const lines = computed<SourceLine[]>(() => session.value?.lines || [])
const currentLine = computed<SourceLine | null>(() => lines.value[activeLineIdx.value] || null)
const episodes = computed(() => currentLine.value?.episodes || [])
const currentEpisode = computed(() => episodes.value[activeEpIdx.value] || null)
const orderedDisplayLines = computed(() =>
  orderLinesForDisplay(lines.value, currentEpisode.value, episodes.value.length)
)
const cleanLineNames = computed(() => buildCleanLineNames(lines.value))
function getCleanLineName(idx: number): string {
  return cleanLineNames.value[idx] || lines.value[idx]?.sourceName || ''
}
const currentCleanLineName = computed(() => getCleanLineName(activeLineIdx.value))
const currentQualitySummary = computed(() => {
  const cur = currentLine.value
  if (!cur) return '高清'
  if (cur.detectedHeight && cur.detectedHeight > 0) {
    return heightToResolutionLabel(cur.detectedHeight) || '高清'
  }
  return detectedResolution.value && detectedResolution.value !== '检测中'
    ? detectedResolution.value
    : resolveLineQualityText(cur)
})
const isLongEpisodes = computed(() => isLongEpisodeTitleList(episodes.value))
const EP_PAGE_SIZE = 30
const orderedEpisodeEntries = computed(() => {
  const list = episodes.value.map((ep, index) => ({ ep, index }))
  return episodesDescending.value ? [...list].reverse() : list
})
const episodeGroupLabels = computed(() => {
  const list = orderedEpisodeEntries.value
  if (list.length <= EP_PAGE_SIZE) return [] as string[]
  const groups: string[] = []
  for (let i = 0; i < list.length; i += EP_PAGE_SIZE) {
    const startNum = list[i].index + 1
    const endNum = list[Math.min(list.length - 1, i + EP_PAGE_SIZE - 1)].index + 1
    groups.push(`${startNum}-${endNum}`)
  }
  return groups
})
const visibleEpisodeEntries = computed(() => {
  const list = orderedEpisodeEntries.value
  if (list.length <= EP_PAGE_SIZE) return list
  const safeGroup = Math.min(Math.max(0, episodeGroupIdx.value), Math.max(0, episodeGroupLabels.value.length - 1))
  const start = safeGroup * EP_PAGE_SIZE
  return list.slice(start, start + EP_PAGE_SIZE)
})
const isFavorited = computed(() => (session.value ? appStore.isFavorited(session.value.key) : false))
const totalDanmakuCount = computed(() => rawDanmaku.value.length + localDanmaku.value.length)

function formatResolutionLabel(height: number): string {
  return heightToResolutionLabel(height) || '高清'
}

function showOsd(text: string, ms = 1200) {
  osdText.value = text
  if (osdTimer) clearTimeout(osdTimer)
  osdTimer = setTimeout(() => {
    if (!isLongPressBoosting.value) {
      osdText.value = ''
    }
  }, ms)
}

function currentEpisodeStorageKey(): string {
  if (!session.value) return ''
  return `${session.value.key}::ep${activeEpIdx.value + 1}`
}

function applyDanmakuCssVars() {
  const s = appStore.settings
  const root = document.documentElement
  const weight = s?.danmakuFontWeight ?? 600
  const lineHeight = s?.danmakuLineHeight ?? 1.4
  const strokeOn = s?.danmakuStroke ?? true
  const w = s?.danmakuStrokeWidth ?? 1.5
  root.style.setProperty('--cb-dm-weight', String(weight))
  root.style.setProperty('--cb-dm-line-height', String(lineHeight))
  root.style.setProperty(
    '--cb-dm-stroke',
    strokeOn
      ? `0 ${w}px ${w * 1.6}px rgba(0,0,0,0.92), 0 0 ${w}px rgba(0,0,0,0.92)`
      : 'none'
  )
}

function buildFilteredArtDanmu(): Danmu[] {
  const s = appStore.settings
  const blockWords = (s?.danmakuBlockWords || []).map((w) => w.toLowerCase())
  const showScroll = s?.danmakuShowScroll ?? true
  const showTop = s?.danmakuShowTop ?? true
  const showBottom = s?.danmakuShowBottom ?? true
  const colorOn = s?.danmakuColorEnabled ?? true
  const convertMode = s?.danmakuConvertMode || 'none'
  const dedup = s?.danmakuDedup ?? true
  const combined = [...rawDanmaku.value, ...localDanmaku.value]
  const offset = danmakuOffsetSec.value

  const lastSeenAt = new Map<string, number>()
  const out: Danmu[] = []
  for (const d of combined) {
    if (d.source !== 'local') {
      if (d.mode === 0 && !showScroll) continue
      if (d.mode === 1 && !showTop) continue
      if (d.mode === 2 && !showBottom) continue
    }
    const text = convertChinese(d.text, convertMode)
    if (blockWords.length > 0) {
      const lower = text.toLowerCase()
      if (blockWords.some((bw) => bw && lower.includes(bw))) continue
    }
    const shifted = Math.max(0, d.time + offset)
    if (dedup && d.source !== 'local') {
      const key = text.trim().toLowerCase()
      const prevTime = lastSeenAt.get(key)
      if (prevTime !== undefined && Math.abs(shifted - prevTime) < 6) continue
      lastSeenAt.set(key, shifted)
    }
    out.push({
      text,
      time: shifted,
      mode: d.mode,
      color: colorOn ? d.color || '#ffffff' : '#ffffff',
      border: d.source === 'local'
    })
  }
  return out
}

async function applyDanmakuToPlayer() {
  applyDanmakuCssVars()
  const list = buildFilteredArtDanmu()
  if (isAndroidNative) {
    if (nativePlayerActive.value && list.length > 0) {
      window.cinebox
        .pushNativeDanmaku(
          list.map((d) => ({
            time: d.time,
            text: d.text,
            mode: (d.mode || 0) as 0 | 1 | 2,
            color: d.color || '#ffffff'
          }))
        )
        .catch(() => {})
    }
    return
  }
  if (!danmukuPlugin) return
  const s = appStore.settings
  const areaPct = Math.max(25, Math.min(100, s?.danmakuAreaPercent ?? 80))
  const marginBottom = `${100 - areaPct}%` as `${number}%`
  danmukuPlugin.config({
    danmuku: list,
    opacity: danmakuOpacity.value,
    fontSize: danmakuFontSize.value,
    speed: s?.danmakuDurationSec || s?.danmakuSpeed || 8,
    margin: [10, marginBottom],
    antiOverlap: !(s?.danmakuMassiveMode ?? false),
    synchronousPlayback: s?.danmakuFollowSpeed ?? true,
    visible: danmakuVisible.value,
    heatmap: false,
    emitter: false
  })
  await danmukuPlugin.load(list)
  if (danmakuVisible.value) danmukuPlugin.show()
  else danmukuPlugin.hide()
}

function toggleDanmakuVisible() {
  danmakuVisible.value = !danmakuVisible.value
  if (danmukuPlugin) {
    if (danmakuVisible.value) danmukuPlugin.show()
    else danmukuPlugin.hide()
  }
  appStore.updateSettings({ danmakuEnabled: danmakuVisible.value })
}

function adjustDanmakuOffset(delta: number) {
  danmakuOffsetSec.value = Math.max(-60, Math.min(60, Math.round((danmakuOffsetSec.value + delta) * 10) / 10))
  applyDanmakuToPlayer()
}

function resetDanmakuOffset() {
  danmakuOffsetSec.value = 0
  applyDanmakuToPlayer()
}

async function loadDanmakuForCurrentEpisode() {
  if (!session.value || !currentEpisode.value) return
  if (unsubscribeDanmakuStream) {
    unsubscribeDanmakuStream()
    unsubscribeDanmakuStream = null
  }

  danmakuLoading.value = true
  danmakuProviderLabel.value = '全通道并行匹配中...'
  danmakuChannels.value = []
  activeDanmakuCandidateId.value = ''

  const reqId = `dm_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
  activeDanmakuRequestId = reqId

  try {
    localDanmaku.value = await window.cinebox.getLocalDanmaku(currentEpisodeStorageKey())
  } catch {
    localDanmaku.value = []
  }

  unsubscribeDanmakuStream = window.cinebox.onDanmakuStreamUpdate(async (ev) => {
    if (ev.requestId !== activeDanmakuRequestId) return
    if (ev.channels && ev.channels.length > 0) {
      danmakuChannels.value = ev.channels
    }
    if (ev.activeResult) {
      rawDanmaku.value = ev.activeResult.items
      danmakuProviderLabel.value = ev.activeResult.providerName
      danmakuMatchedTitle.value = `${ev.activeResult.matchedTitle} · 第${ev.activeResult.episodeNumber}集`
      if (ev.activeResult.candidates.length > 0) {
        danmakuCandidates.value = ev.activeResult.candidates
      }
      const matchedBrief = ev.channels.find(
        (c) =>
          c.candidate.provider === ev.activeResult?.provider &&
          c.candidate.title === ev.activeResult?.matchedTitle
      )
      if (matchedBrief) {
        activeDanmakuCandidateId.value = matchedBrief.candidate.id
      }
      await applyDanmakuToPlayer()
    }
    if (ev.done) {
      danmakuLoading.value = false
    }
  })

  window.cinebox
    .fetchDanmakuStream({
      requestId: reqId,
      title: session.value.title,
      episode: activeEpIdx.value,
      episodeName: currentEpisode.value.name
    })
    .catch(() => {
      if (activeDanmakuRequestId === reqId) {
        danmakuProviderLabel.value = '弹幕加载失败'
        danmakuLoading.value = false
      }
    })
}

async function manualSearchDanmaku() {
  const kw = danmakuSearchInput.value.trim()
  if (!kw) return
  danmakuLoading.value = true
  try {
    danmakuCandidates.value = await window.cinebox.searchDanmakuCandidates(kw)
    if (danmakuCandidates.value.length === 0) {
      appStore.showToast('未找到匹配弹幕', 'error')
    }
  } finally {
    danmakuLoading.value = false
  }
}

async function selectDanmakuCandidate(cand: DanmakuCandidate) {
  danmakuLoading.value = true
  try {
    const res = await window.cinebox.fetchDanmakuByCandidate({
      candidate: cand,
      episode: activeEpIdx.value + 1
    })
    rawDanmaku.value = res.items
    danmakuProviderLabel.value = res.providerName
    danmakuMatchedTitle.value = `${res.matchedTitle} · 第${res.episodeNumber}集`
    activeDanmakuCandidateId.value = cand.id
    await applyDanmakuToPlayer()
    appStore.showToast(`已切换：${cand.providerName}`, 'success')
  } finally {
    danmakuLoading.value = false
  }
}

async function loadDanmakuFromOfficialUrl() {
  const u = officialUrlInput.value.trim()
  if (!/^https?:\/\//i.test(u)) {
    appStore.showToast('请输入有效链接', 'error')
    return
  }
  danmakuLoading.value = true
  try {
    const res = await window.cinebox.fetchDanmakuByUrl(u)
    if (res.items.length > 0) {
      rawDanmaku.value = res.items
      danmakuProviderLabel.value = res.providerName
      danmakuMatchedTitle.value = res.matchedTitle
      await applyDanmakuToPlayer()
      appStore.showToast(`已加载 ${res.items.length} 条弹幕`, 'success')
    } else {
      appStore.showToast('未提取到弹幕', 'error')
    }
  } finally {
    danmakuLoading.value = false
  }
}

async function importLocalXmlDanmaku() {
  const res = await window.cinebox.importDanmakuXmlFile()
  if (!res) return
  rawDanmaku.value = res.items
  danmakuProviderLabel.value = `本地 XML (${res.fileName})`
  danmakuMatchedTitle.value = res.fileName
  await applyDanmakuToPlayer()
  appStore.showToast(`已导入 ${res.items.length} 条弹幕`, 'success')
}

async function emitLocalDanmaku() {
  const txt = sendText.value.trim()
  if (!txt || !art) return
  const curTime = Math.max(0, Math.round(art.currentTime * 10) / 10)
  const item: DanmakuItem = {
    time: curTime,
    text: txt,
    mode: sendMode.value,
    color: sendColor.value,
    source: 'local'
  }
  if (danmukuPlugin) {
    danmukuPlugin.emit({
      text: txt,
      color: sendColor.value,
      mode: sendMode.value,
      border: true
    })
  }
  localDanmaku.value = await window.cinebox.addLocalDanmaku({
    episodeKey: currentEpisodeStorageKey(),
    item
  })
  sendText.value = ''
}

// ---- 倍速控制 ----
function setPlaybackSpeed(rate: number, persist = true) {
  currentSpeed.value = rate
  if (art) {
    art.playbackRate = rate
  }
  syncArtControlLabels()
  showOsd(`倍速 ${rate}x`)
  if (persist) {
    appStore.updateSettings({ defaultSpeed: rate })
  }
}

// ---- 双层智能清晰度控制 ----
function selectHlsLevel(levelIndex: number) {
  activeHlsLevel.value = levelIndex
  if (hls) {
    hls.currentLevel = levelIndex
    const found = hlsLevels.value.find((l) => l.index === levelIndex)
    detectedResolution.value = levelIndex === -1 ? '自动画质' : found?.label || '原画'
    syncArtControlLabels()
    showOsd(`清晰度：${detectedResolution.value}`)
  }
}

function buildQualitySelector() {
  const items: Array<{ html: string; default?: boolean; kind: 'hls' | 'line'; value: number }> = []
  if (hlsLevels.value.length > 1) {
    items.push({
      html: '自动适应画质',
      default: activeHlsLevel.value === -1,
      kind: 'hls',
      value: -1
    })
    for (const lvl of hlsLevels.value) {
      items.push({
        html: `${lvl.label}（流内切换）`,
        default: activeHlsLevel.value === lvl.index,
        kind: 'hls',
        value: lvl.index
      })
    }
  }
  lines.value.forEach((line, idx) => {
    // 清晰度菜单严格过滤：不显示没有当前集数的线路（当前正播线路始终保留）
    if (
      idx !== activeLineIdx.value &&
      currentEpisode.value &&
      matchEpisodeIndexInLine(line, currentEpisode.value, episodes.value.length) < 0
    ) {
      return
    }
    const label = formatQualityRowLabel({
      cleanName: getCleanLineName(idx),
      detectedHeight: line.detectedHeight,
      qualityLabel: idx === activeLineIdx.value ? detectedResolution.value : line.qualityLabel,
      remarks: line.remarks,
      measuredKbps: line.measuredKbps,
      latencyMs: line.latencyMs
    })
    items.push({
      html: label,
      default: hlsLevels.value.length <= 1 && idx === activeLineIdx.value,
      kind: 'line',
      value: idx
    })
  })
  return items
}

function buildSpeedSelector() {
  return [...speedOptions].reverse().map((rate) => ({
    html: rate === 1 ? '1.0x 正常' : `${rate}x`,
    default: currentSpeed.value === rate,
    rate
  }))
}

function syncArtControlLabels() {
  if (!art) return
  try {
    art.controls.update({
      name: 'cinebox-quality',
      position: 'right',
      index: 12,
      html: detectedResolution.value || '清晰度',
      style: {
        padding: '0 9px',
        fontSize: '12px',
        fontWeight: '600',
        cursor: 'pointer'
      },
      selector: buildQualitySelector(),
      onSelect: (item: { kind?: 'hls' | 'line'; value?: number }) => {
        if (item.kind === 'hls' && item.value !== undefined) {
          selectHlsLevel(item.value)
        } else if (item.kind === 'line' && item.value !== undefined) {
          if (item.value !== activeLineIdx.value) {
            switchLine(item.value)
          }
        }
        return detectedResolution.value || '清晰度'
      }
    })
    art.controls.update({
      name: 'cinebox-speed',
      position: 'right',
      index: 13,
      html: currentSpeed.value === 1 ? '倍速' : `${currentSpeed.value}x`,
      style: {
        padding: '0 9px',
        fontSize: '12px',
        fontWeight: '600',
        cursor: 'pointer'
      },
      selector: buildSpeedSelector(),
      onSelect: (item: { rate?: number }) => {
        if (item.rate) setPlaybackSpeed(item.rate)
        return currentSpeed.value === 1 ? '倍速' : `${currentSpeed.value}x`
      }
    })
  } catch {
    // ignore if player is destroying
  }
}

function getBufferedAheadSec(video?: HTMLVideoElement | null): number {
  if (!video || !video.buffered || video.buffered.length === 0) return 0
  const cur = video.currentTime || 0
  for (let i = 0; i < video.buffered.length; i++) {
    const start = video.buffered.start(i)
    const end = video.buffered.end(i)
    if (cur >= start - 0.5 && cur <= end) {
      return Math.max(0, end - cur)
    }
  }
  return 0
}

function formatStallReason(reason: StallTriggerReason): string {
  if (reason === 'sawtooth') return '反复卡顿'
  if (reason === 'low_speed') return '带宽过低'
  return '持续缓冲'
}

function clearStallWatcher(resetDetector = true, preserveCooldown = true) {
  if (stallPollTimer) {
    clearInterval(stallPollTimer)
    stallPollTimer = null
  }
  slowBufferSuggestion.value = null
  if (resetDetector) {
    stallDetector.resetForNewLine(preserveCooldown)
  }
}

function findFasterCompatibleLine(allowStalledFallback = false): {
  lineIndex: number
  episodeIndex: number
  sourceName: string
  latencyMs?: number
  measuredKbps?: number
} | null {
  const curLine = currentLine.value
  const curEp = currentEpisode.value
  if (!curLine || !curEp) return null
  const maxEp = lines.value.reduce((m, l) => Math.max(m, l.episodes.length), 0)

  const pickWithExcluded = (excluded: Set<number>) => {
    let best: {
      lineIndex: number
      episodeIndex: number
      sourceName: string
      latencyMs?: number
      measuredKbps?: number
      score: number
    } | null = null

    lines.value.forEach((line, idx) => {
      if (idx === activeLineIdx.value || excluded.has(idx)) return
      const matchedEpIdx = matchEpisodeIndexInLine(line, curEp, episodes.value.length)
      if (matchedEpIdx < 0) return
      const trackedKbps = sharedLineHealth.getMeasuredKbps(line) || 0
      const effectiveKbps = Math.max(line.measuredKbps || 0, trackedKbps)
      const effectiveLine = effectiveKbps > (line.measuredKbps || 0)
        ? { ...line, measuredKbps: effectiveKbps }
        : line
      const score = scoreLineFluencyFirst(effectiveLine, maxEp, sharedLineHealth)
      if (!best || score > best.score) {
        best = {
          lineIndex: idx,
          episodeIndex: matchedEpIdx,
          sourceName: getCleanLineName(idx),
          latencyMs: line.latencyMs,
          measuredKbps: effectiveKbps > 0 ? effectiveKbps : undefined,
          score
        }
      }
    })
    return best
  }

  const strictExcluded = new Set<number>([...failedLineIndices, ...stalledLineIndices])
  let chosen = pickWithExcluded(strictExcluded)
  if (!chosen && allowStalledFallback) {
    chosen = pickWithExcluded(failedLineIndices)
  }
  if (!chosen) return null
  const c = chosen as {
    lineIndex: number
    episodeIndex: number
    sourceName: string
    latencyMs?: number
    measuredKbps?: number
  }
  return {
    lineIndex: c.lineIndex,
    episodeIndex: c.episodeIndex,
    sourceName: c.sourceName,
    latencyMs: c.latencyMs,
    measuredKbps: c.measuredKbps
  }
}

async function scheduleBackgroundStreamProbe() {
  if (isAndroidNative) return
  const curLine = currentLine.value
  const curEp = currentEpisode.value
  if (!curLine || !curEp || lines.value.length <= 1) return

  const runId = ++probeRunId
  const candidates: StreamProbeCandidate[] = []
  const keyToIndex = new Map<string, number>()
  const lineKeyOf = (l: SourceLine) => `${l.sourceId}:${l.vodId}:${l.playFrom}`

  for (let i = 0; i < lines.value.length; i++) {
    if (candidates.length >= 12) break
    if (i === activeLineIdx.value || failedLineIndices.has(i)) continue
    const line = lines.value[i]
    if (line.needsSniff) continue
    if (line.measuredKbps && line.measuredKbps > 0 && line.detectedHeight && line.detectedHeight > 0) continue
    const matchedEpIdx = matchEpisodeIndexInLine(line, curEp, episodes.value.length)
    if (matchedEpIdx < 0) continue
    const ep = line.episodes[matchedEpIdx]
    if (!ep || ep.needsSniff || !/^https?:\/\//i.test(ep.url)) continue
    const key = lineKeyOf(line)
    keyToIndex.set(key, i)
    candidates.push({
      lineKey: key,
      sourceId: line.sourceId,
      url: ep.url,
      referer: ep.referer || line.referer || ''
    })
  }
  if (candidates.length === 0) return

  try {
    const results = await window.cinebox.probeStreamLines(candidates)
    if (runId !== probeRunId) return
    let updated = false
    for (const res of results) {
      if (!res.ok) continue
      const idx = keyToIndex.get(res.lineKey)
      if (idx === undefined) continue
      const line = lines.value[idx]
      if (!line) continue
      if (res.kbps > 0) {
        line.measuredKbps = Math.round(res.kbps)
        const hostUrl = res.sampleHost ? `https://${res.sampleHost}/` : undefined
        sharedLineHealth.recordMeasuredSpeed(line.sourceId, hostUrl, res.kbps)
        window.cinebox
          .recordLineSpeed({ sourceId: line.sourceId, url: hostUrl, kbps: res.kbps })
          .catch(() => {})
        updated = true
      }
      if (res.videoHeight && res.videoHeight > 0) {
        line.detectedHeight = res.videoHeight
        updated = true
      }
      if (res.ttfbMs > 0 && (!line.latencyMs || line.latencyMs >= 9000)) {
        line.latencyMs = Math.round(res.ttfbMs)
        updated = true
      }
    }
    if (updated) {
      syncArtControlLabels()
    }
  } catch {
    // 后台探针失败不影响当前播放
  }
}

function handleStallTriggered(reason: StallTriggerReason) {
  if (!art || art.video?.paused || resolvingLines.value || sniffingStream.value) return
  const curLine = currentLine.value
  if (!curLine) return

  stallDetector.markTriggered()
  stalledLineIndices.add(activeLineIdx.value)
  sharedLineHealth.reportSlow(curLine.sourceId, currentResolvedRawUrl)
  window.cinebox
    .reportSlowLine({ sourceId: curLine.sourceId, url: currentResolvedRawUrl })
    .catch(() => {})

  const faster = findFasterCompatibleLine(true)
  if (!faster) return

  const reasonLabel = formatStallReason(reason)
  const speedText = faster.measuredKbps
    ? formatSpeedLabel(faster.measuredKbps)
    : faster.latencyMs && faster.latencyMs < 9000
      ? `${faster.latencyMs}ms`
      : ''
  const speedSuffix = speedText ? ` · ${speedText}` : ''

  // 统一通过顶部轻提示条由用户一键切换，严禁在播放中途未经同意静默切线
  slowBufferSuggestion.value = {
    ...faster,
    reasonText: reasonLabel
  }
}

function startStallPolling() {
  if (stallPollTimer) {
    clearInterval(stallPollTimer)
    stallPollTimer = null
  }
  stallPollTimer = setInterval(async () => {
    if (!art || art.video?.paused || resolvingLines.value || sniffingStream.value) return
    let trigger = stallDetector.evaluateSingleStall()
    try {
      const stats = await window.cinebox.getStreamStats()
      if (stats && stats.sampleSeq !== lastThroughputSeq && stats.recentKbps > 0) {
        lastThroughputSeq = stats.sampleSeq
        const curLine = currentLine.value
        if (curLine) {
          curLine.measuredKbps = Math.round(stats.recentKbps)
          sharedLineHealth.recordMeasuredSpeed(curLine.sourceId, currentResolvedRawUrl, stats.recentKbps)
        }
        if (!trigger) {
          const bufferedAhead = getBufferedAheadSec(art.video)
          trigger = stallDetector.onThroughputSample(stats.recentKbps, bufferedAhead)
        }
      }
    } catch {
      // ignore stats poll failure
    }
    if (trigger) {
      handleStallTriggered(trigger)
    }
  }, 1500)
}

function acceptSlowBufferSwitch() {
  const target = slowBufferSuggestion.value
  if (!target) return
  clearStallWatcher(true)
  const keepSec = art ? Math.floor(art.currentTime || 0) : 0
  switchLine(target.lineIndex, keepSec, false, target.episodeIndex)
}

function destroyPlayer() {
  clearStallWatcher()
  if (historyTimer) {
    clearInterval(historyTimer)
    historyTimer = null
  }
  if (hls) {
    hls.destroy()
    hls = null
  }
  if (art) {
    art.destroy(false)
    art = null
  }
  danmukuPlugin = null
}

async function saveCurrentProgress() {
  if (!session.value || !currentLine.value || !currentEpisode.value || !art) return
  const pos = art.currentTime || 0
  const dur = art.duration || 0
  if (pos < 2 && dur <= 0) return

  await appStore.upsertHistory({
    key: session.value.key,
    title: session.value.title,
    poster: session.value.poster,
    year: session.value.year,
    typeName: session.value.typeName,
    sourceId: currentLine.value.sourceId,
    sourceName: currentLine.value.sourceName,
    vodId: currentLine.value.vodId,
    episodeIndex: activeEpIdx.value,
    episodeName: currentEpisode.value.name,
    positionSec: Math.floor(pos),
    durationSec: Math.floor(dur),
    updatedAt: Date.now(),
    doubanId: session.value.doubanId
  })
}

const isAndroidNative = isNativeAndroid()
const nativePlayerActive = ref(false)

async function launchAndroidNativePlayer(
  playableUrl: string,
  isHls: boolean,
  seekSec: number
) {
  if (!session.value || !currentLine.value || !currentEpisode.value) return
  nativePlayerActive.value = true
  try {
    const filteredDm = buildFilteredArtDanmu().map((d) => ({
      time: d.time,
      text: d.text,
      mode: (d.mode || 0) as 0 | 1 | 2,
      color: d.color || '#ffffff'
    }))

    const result = await window.cinebox.openNativePlayer({
      mediaKey: session.value.key,
      title: session.value.title,
      poster: session.value.poster,
      lines: lines.value,
      lineIndex: activeLineIdx.value,
      episodeIndex: activeEpIdx.value,
      positionSec: seekSec,
      speed: currentSpeed.value,
      longPressSpeed: appStore.settings?.longPressSpeed || 2.0,
      seekStepSec: appStore.settings?.seekStepSec || 15,
      adFilter: adFilterOn.value,
      autoNextEpisode: appStore.settings?.autoNextEpisode ?? true,
      skipConfig: { ...skipConfig.value },
      danmakuEnabled: danmakuVisible.value,
      danmakuOpacity: danmakuOpacity.value,
      danmakuFontSize: danmakuFontSize.value,
      danmakuOffsetSec: danmakuOffsetSec.value,
      danmakuItems: filteredDm,
      playableUrl,
      referer: currentEpisode.value.referer || currentLine.value.referer,
      isHls,
      proxyBaseUrl: appStore.proxyBaseUrl
    })

    if (result) {
      activeLineIdx.value = Math.max(0, Math.min(lines.value.length - 1, result.lineIndex))
      const lineAfter = lines.value[activeLineIdx.value] || currentLine.value
      activeEpIdx.value = Math.max(
        0,
        Math.min((lineAfter?.episodes.length || 1) - 1, result.episodeIndex)
      )
      const epAfter = lineAfter?.episodes[activeEpIdx.value] || currentEpisode.value
      currentSpeed.value = result.speed || currentSpeed.value
      adFilterOn.value = result.adFilter
      danmakuVisible.value = result.danmakuEnabled
      danmakuOffsetSec.value = result.danmakuOffsetSec || 0

      if (
        result.skipConfig &&
        (result.skipConfig.introSec !== skipConfig.value.introSec ||
          result.skipConfig.outroSec !== skipConfig.value.outroSec)
      ) {
        skipConfig.value = result.skipConfig
        await window.cinebox.saveSkipConfig({
          mediaKey: session.value.key,
          config: result.skipConfig
        })
      }

      if (result.speed && result.speed !== appStore.settings?.defaultSpeed) {
        appStore.updateSettings({ defaultSpeed: result.speed }).catch(() => {})
      }

      if (result.positionSec > 1 && lineAfter && epAfter) {
        await appStore.upsertHistory({
          key: session.value.key,
          title: session.value.title,
          poster: session.value.poster,
          year: session.value.year,
          typeName: session.value.typeName,
          sourceId: lineAfter.sourceId,
          sourceName: lineAfter.sourceName,
          vodId: lineAfter.vodId,
          episodeIndex: activeEpIdx.value,
          episodeName: epAfter.name,
          positionSec: Math.floor(result.positionSec),
          durationSec: Math.floor(result.durationSec || 0),
          updatedAt: Date.now(),
          doubanId: session.value.doubanId
        })
      }
    }
  } catch (err) {
    playError.value = `原生播放器启动失败：${(err as Error).message}`
  } finally {
    nativePlayerActive.value = false
  }
}

async function initPlayerForCurrentEpisode(seekSec = 0) {
  if (!currentEpisode.value || !currentLine.value) return
  if (!isAndroidNative && !playerContainer.value) return
  playError.value = ''
  adStats.value = null
  hlsLevels.value = []
  activeHlsLevel.value = -1
  detectedResolution.value = resolveLineQualityText(currentLine.value)
  pendingSeekSec = seekSec
  skipIntroAppliedForCurrentEp = false
  skipOutroTriggered = false

  destroyPlayer()
  await nextTick()

  const ep = currentEpisode.value
  const line = currentLine.value
  const needsSniff = Boolean(ep.needsSniff || line.needsSniff)
  let playableUrl = ''
  let isHls = false
  playingOfflineLocal.value = false

  // 全局离线优先：若该集本身是本地离线地址或本地已有完整离线缓存，零流量秒播并优先加载本地弹幕
  await offlineStore.init()
  const offlineHit = session.value
    ? offlineStore.findCompletedVideo(session.value.key, activeEpIdx.value)
    : null
  const directIsOffline = ep.url.includes('/offline/')

  if (directIsOffline || offlineHit) {
    playableUrl = directIsOffline ? ep.url : offlineHit!.localPlayUrl
    currentResolvedRawUrl = playableUrl
    isHls = directIsOffline ? ep.url.toLowerCase().includes('.m3u8') : offlineHit!.isHls
    playingOfflineLocal.value = true
    if (offlineHit) {
      void offlineStore.loadOfflineVideoDanmaku(offlineHit.task).then(async (dm) => {
        if (dm.length > 0 && playingOfflineLocal.value) {
          rawDanmaku.value = dm
          danmakuProviderLabel.value = '本地离线弹幕'
          await applyDanmakuToPlayer()
        }
      })
    }
  } else {
    try {
      if (needsSniff) sniffingStream.value = true
      const resolved = await window.cinebox.getPlayableUrl({
        url: ep.url,
        adFilter: adFilterOn.value,
        referer: ep.referer || line.referer,
        needsSniff,
        requiresProxy: Boolean(line.requiresProxy)
      })
      playableUrl = resolved.playableUrl
      currentResolvedRawUrl = resolved.resolvedRawUrl
      isHls = resolved.isHls
    } catch (err) {
      sniffingStream.value = false
      handleFatalPlaybackError((err as Error).message || '网页流嗅探失败')
      return
    } finally {
      sniffingStream.value = false
    }
  }

  // Android 移动端走原生 Media3 ExoPlayer Activity（支持手势/2x长按/画中画/60fps Canvas 弹幕）
  if (isAndroidNative) {
    await launchAndroidNativePlayer(playableUrl, isHls, seekSec)
    return
  }

  applyDanmakuCssVars()
  const areaPct = Math.max(25, Math.min(100, appStore.settings?.danmakuAreaPercent ?? 80))
  const pluginInstance = artplayerPluginDanmuku({
    danmuku: buildFilteredArtDanmu(),
    speed: appStore.settings?.danmakuDurationSec || appStore.settings?.danmakuSpeed || 8,
    opacity: danmakuOpacity.value,
    fontSize: danmakuFontSize.value,
    margin: [10, `${100 - areaPct}%` as `${number}%`],
    antiOverlap: !(appStore.settings?.danmakuMassiveMode ?? false),
    synchronousPlayback: appStore.settings?.danmakuFollowSpeed ?? true,
    visible: danmakuVisible.value,
    heatmap: false,
    emitter: false
  })

  art = new Artplayer({
    container: playerContainer.value,
    url: playableUrl,
    type: isHls ? 'm3u8' : '',
    volume: 0.85,
    autoplay: true,
    pip: true,
    autoSize: false,
    autoMini: false,
    screenshot: true,
    setting: true,
    playbackRate: true,
    aspectRatio: true,
    fullscreen: true,
    fullscreenWeb: true,
    miniProgressBar: true,
    mutex: true,
    backdrop: true,
    playsInline: true,
    hotkey: false,
    theme: '#16a34a',
    lang: 'zh-cn',
    icons: {
      state:
        '<svg xmlns="http://www.w3.org/2000/svg" width="68" height="68" viewBox="0 0 68 68"><circle cx="34" cy="34" r="32" fill="rgba(16,18,22,0.72)" stroke="rgba(255,255,255,0.42)" stroke-width="2"/><polygon points="27,21 27,47 49,34" fill="#ffffff"/></svg>'
    },
    plugins: [pluginInstance],
    controls: [
      {
        name: 'cinebox-quality',
        position: 'right',
        index: 12,
        html: detectedResolution.value || '清晰度',
        style: {
          padding: '0 9px',
          fontSize: '12px',
          fontWeight: '600',
          cursor: 'pointer'
        },
        selector: buildQualitySelector(),
        onSelect: (item: { kind?: 'hls' | 'line'; value?: number }) => {
          if (item.kind === 'hls' && item.value !== undefined) {
            selectHlsLevel(item.value)
          } else if (item.kind === 'line' && item.value !== undefined) {
            if (item.value !== activeLineIdx.value) {
              switchLine(item.value)
            }
          }
          return detectedResolution.value || '清晰度'
        }
      },
      {
        name: 'cinebox-speed',
        position: 'right',
        index: 13,
        html: currentSpeed.value === 1 ? '倍速' : `${currentSpeed.value}x`,
        style: {
          padding: '0 9px',
          fontSize: '12px',
          fontWeight: '600',
          cursor: 'pointer'
        },
        selector: buildSpeedSelector(),
        onSelect: (item: { rate?: number }) => {
          if (item.rate) setPlaybackSpeed(item.rate)
          return currentSpeed.value === 1 ? '倍速' : `${currentSpeed.value}x`
        }
      }
    ],
    customType: {
      m3u8: (video: HTMLMediaElement, url: string) => {
        if (Hls.isSupported()) {
          if (hls) hls.destroy()
          hls = new Hls({
            enableWorker: true,
            lowLatencyMode: false,
            startFragPrefetch: true,
            maxBufferLength: 120,
            maxMaxBufferLength: 240,
            backBufferLength: 30,
            fragLoadingTimeOut: 15000,
            fragLoadingMaxRetry: 6,
            fragLoadingRetryDelay: 500,
            manifestLoadingTimeOut: 14000,
            manifestLoadingMaxRetry: 4,
            nudgeMaxRetry: 8,
            highBufferWatchdogPeriod: 2
          })
          hls.loadSource(url)
          hls.attachMedia(video)
          hls.on(Hls.Events.MANIFEST_PARSED, async (_ev, data) => {
            if (data.levels && data.levels.length > 1) {
              hlsLevels.value = data.levels
                .map((lvl, idx) => ({
                  index: idx,
                  height: lvl.height || 0,
                  label: lvl.height
                    ? formatResolutionLabel(lvl.height)
                    : `${Math.round((lvl.bitrate || 0) / 1000)}k`
                }))
                .sort((a, b) => b.height - a.height)
            }
            video.play().catch(() => {})
            const st = await window.cinebox.getAdStats(currentResolvedRawUrl)
            if (st && st.removedSegments > 0) {
              adStats.value = {
                removedSegments: st.removedSegments,
                removedDurationSec: st.removedDurationSec
              }
            }
          })
          hls.on(Hls.Events.LEVEL_SWITCHED, (_ev, data) => {
            const lvl = hls?.levels[data.level]
            if (lvl?.height) {
              if (currentLine.value) currentLine.value.detectedHeight = lvl.height
              detectedResolution.value = formatResolutionLabel(lvl.height)
              syncArtControlLabels()
            }
          })
          hls.on(Hls.Events.ERROR, (_ev, data) => {
            if (data.fatal) {
              handleFatalPlaybackError(`流加载失败（${data.details}）`)
            }
          })
        } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
          video.src = url
        }
      }
    }
  })

  danmukuPlugin = art.plugins.artplayerPluginDanmuku as unknown as DanmukuPluginResult

  // 严格同步底部高能波形图与控制条显隐，并修复播放中鼠标静止在视频区上方时控制栏不自动隐藏的问题
  const syncControlsVisibleAttr = (visible: boolean) => {
    const playerEl = art?.template?.$player
    if (playerEl) {
      playerEl.setAttribute('data-cb-controls-visible', visible ? 'true' : 'false')
    }
  }
  syncControlsVisibleAttr(true)
  art.on('control', (state: boolean) => {
    syncControlsVisibleAttr(Boolean(state))
  })
  const notifyProxyPauseSteal = (paused: boolean) => {
    const base = appStore.proxyBaseUrl
    if (!base) return
    fetch(`${base}/proxy/state?paused=${paused ? '1' : '0'}`).catch(() => {})
  }
  art.on('pause', () => {
    if (art) {
      art.controls.show = true
      syncControlsVisibleAttr(true)
    }
    notifyProxyPauseSteal(true)
  })
  art.on('play', () => {
    notifyProxyPauseSteal(false)
  })
  let lastMouseMoveAt = Date.now()
  let mouseInBottomControls = false
  art.on('mousemove', (ev: MouseEvent) => {
    lastMouseMoveAt = Date.now()
    const rect = art?.template?.$player?.getBoundingClientRect()
    mouseInBottomControls = Boolean(rect && rect.bottom - ev.clientY <= 86)
  })
  art.on('hover', (hovering: boolean) => {
    if (!hovering) {
      mouseInBottomControls = false
      if (art?.playing) {
        art.controls.show = false
        syncControlsVisibleAttr(false)
      }
    }
  })
  art.on('video:timeupdate', () => {
    if (!art) return
    if (
      art.playing &&
      art.controls.show &&
      !mouseInBottomControls &&
      !art.setting.show &&
      Date.now() - lastMouseMoveAt >= 3200
    ) {
      art.controls.show = false
      syncControlsVisibleAttr(false)
    }
  })

  art.on('video:loadedmetadata', () => {
    if (!art) return
    const vh = art.video?.videoHeight || 0
    if (vh > 0) {
      if (currentLine.value) currentLine.value.detectedHeight = vh
      detectedResolution.value = formatResolutionLabel(vh)
      syncArtControlLabels()
    }
    const effectiveIntro = skipConfig.value.introSec || appStore.settings?.defaultSkipIntroSec || 0
    if (pendingSeekSec > 3 && art.duration > pendingSeekSec + 5) {
      art.currentTime = pendingSeekSec
      pendingSeekSec = 0
      skipIntroAppliedForCurrentEp = true
    } else if (
      !skipIntroAppliedForCurrentEp &&
      effectiveIntro > 0 &&
      art.duration > effectiveIntro + 10
    ) {
      art.currentTime = effectiveIntro
      skipIntroAppliedForCurrentEp = true
    }
    if (currentSpeed.value !== 1) {
      art.playbackRate = currentSpeed.value
    }
    const ratio = appStore.settings?.defaultAspectRatio
    if (ratio && ratio !== 'default') {
      art.aspectRatio = ratio
    }
  })

  art.on('video:ratechange', () => {
    if (!art || isLongPressBoosting.value) return
    currentSpeed.value = art.playbackRate || 1
    syncArtControlLabels()
  })

  art.on('video:timeupdate', () => {
    if (!art || skipOutroTriggered) return
    const outro = skipConfig.value.outroSec
    if (
      outro > 0 &&
      art.duration > outro + 30 &&
      art.duration - art.currentTime <= outro &&
      appStore.settings?.autoNextEpisode &&
      activeEpIdx.value < episodes.value.length - 1
    ) {
      skipOutroTriggered = true
      switchEpisode(activeEpIdx.value + 1)
    }
  })

  art.on('video:ended', () => {
    if (appStore.settings?.autoNextEpisode && activeEpIdx.value < episodes.value.length - 1) {
      switchEpisode(activeEpIdx.value + 1)
    }
  })

  art.on('video:waiting', () => {
    const trigger = stallDetector.onBufferingStart()
    if (trigger) {
      handleStallTriggered(trigger)
    }
  })

  art.on('video:playing', () => {
    hasRenderedCurrentSessionFrame = true
    stallDetector.onPlaying()
    slowBufferSuggestion.value = null
  })

  art.on('video:pause', () => {
    stallDetector.onPaused()
    slowBufferSuggestion.value = null
  })

  art.on('error', () => {
    clearStallWatcher(true)
    handleFatalPlaybackError('视频解码或网络异常')
  })

  stallDetector.resetForNewLine(true)
  window.cinebox
    .getStreamStats()
    .then((st) => {
      if (st) lastThroughputSeq = st.sampleSeq
    })
    .catch(() => {})
  startStallPolling()
  scheduleBackgroundStreamProbe()

  historyTimer = setInterval(() => {
    saveCurrentProgress()
  }, 6000)
}

function handleFatalPlaybackError(reason: string) {
  playError.value = reason
  failedLineIndices.add(activeLineIdx.value)
  if (currentLine.value) {
    sharedLineHealth.reportSlow(currentLine.value.sourceId, currentResolvedRawUrl)
    window.cinebox
      .reportSlowLine({ sourceId: currentLine.value.sourceId, url: currentResolvedRawUrl })
      .catch(() => {})
  }
  const fastFallback = findFasterCompatibleLine(true)
  const fallback = fastFallback
    ? {
        lineIndex: fastFallback.lineIndex,
        episodeIndex: fastFallback.episodeIndex,
        line: lines.value[fastFallback.lineIndex]
      }
    : pickFallbackLineForError({
        lines: lines.value,
        currentLineIdx: activeLineIdx.value,
        currentEp: currentEpisode.value,
        currentLineLength: episodes.value.length,
        failedIndices: failedLineIndices
      })

  const canSilentInitialFallback =
    Boolean(appStore.settings?.autoSwitchOnError) &&
    !userManuallySwitchedLine &&
    !hasRenderedCurrentSessionFrame

  if (fallback && fallback.line) {
    if (canSilentInitialFallback) {
      const keepSec = art ? Math.floor(art.currentTime || pendingSeekSec) : pendingSeekSec
      switchLine(fallback.lineIndex, keepSec, true, fallback.episodeIndex)
    } else {
      slowBufferSuggestion.value = {
        lineIndex: fallback.lineIndex,
        episodeIndex: fallback.episodeIndex,
        sourceName: getCleanLineName(fallback.lineIndex),
        latencyMs: fallback.line.latencyMs || 0,
        measuredKbps: fallback.line.measuredKbps || 0,
        reasonText: '播放失败'
      }
      appStore.showToast('当前线路播放失败，可点击提示条切至备选线路', 'error')
    }
  } else {
    appStore.showToast('线路异常，请手动切源', 'error')
  }
}

async function switchLine(
  lineIndex: number,
  keepPositionSec?: number,
  isAuto = false,
  explicitEpisodeIdx?: number
) {
  if (lineIndex < 0 || lineIndex >= lines.value.length) return
  if (!isAuto) {
    userManuallySwitchedLine = true
  }
  const prevEp = currentEpisode.value
  const prevLen = episodes.value.length
  const targetLine = lines.value[lineIndex]
  if (!targetLine || targetLine.episodes.length === 0) return

  let nextEpIdx =
    explicitEpisodeIdx !== undefined && explicitEpisodeIdx >= 0 && explicitEpisodeIdx < targetLine.episodes.length
      ? explicitEpisodeIdx
      : matchEpisodeIndexInLine(targetLine, prevEp, prevLen)

  let preserveSec =
    keepPositionSec !== undefined ? keepPositionSec : art ? Math.floor(art.currentTime || 0) : 0

  if (nextEpIdx < 0) {
    // 自动切源严格禁止降级切集（例如绝不把第 8 集切到第 7 集）
    if (isAuto) return
    nextEpIdx = targetLine.episodes.length - 1
    preserveSec = 0
    const fallbackEp = targetLine.episodes[nextEpIdx]
    appStore.showToast(
      `「${getCleanLineName(lineIndex)}」暂缺 ${prevEp?.name || '当前集'}，已切换至该源最新集（${fallbackEp.name}）`
    )
    desiredEpisodeName = fallbackEp.name
  } else if (!isAuto) {
    desiredEpisodeName = targetLine.episodes[nextEpIdx]?.name || desiredEpisodeName
  }

  activeLineIdx.value = lineIndex
  activeEpIdx.value = nextEpIdx
  pendingResumeSecForMissingEp = 0

  await initPlayerForCurrentEpisode(preserveSec)
  syncArtControlLabels()
}

async function switchEpisode(epIndex: number, seekSec = 0) {
  if (epIndex < 0 || epIndex >= episodes.value.length) return
  await saveCurrentProgress()
  stalledLineIndices.clear()
  failedLineIndices.clear()
  activeEpIdx.value = epIndex
  desiredEpisodeName = episodes.value[epIndex]?.name || ''
  pendingResumeSecForMissingEp = 0
  await initPlayerForCurrentEpisode(seekSec)
  syncArtControlLabels()
  loadDanmakuForCurrentEpisode()
}

async function toggleAdFilterAndReload() {
  adFilterOn.value = !adFilterOn.value
  const keepSec = art ? Math.floor(art.currentTime || 0) : 0
  appStore.showToast(adFilterOn.value ? '去广告：开' : '去广告：关')
  await initPlayerForCurrentEpisode(keepSec)
}

async function saveSkipSettings() {
  if (!session.value) return
  skipConfig.value = await window.cinebox.saveSkipConfig({
    mediaKey: session.value.key,
    config: { ...skipConfig.value }
  })
  appStore.showToast('已保存', 'success')
}

function setCurrentTimeAsIntro() {
  if (!art) return
  skipConfig.value.introSec = Math.floor(art.currentTime || 0)
  saveSkipSettings()
}

async function openInExternalPlayer() {
  const targetUrl = currentResolvedRawUrl || currentEpisode.value?.url
  if (!targetUrl) return
  const res = await window.cinebox.launchExternalPlayer({
    url: targetUrl,
    title: `${session.value?.title} - ${currentEpisode.value?.name || ''}`
  })
  if (!res.ok) {
    appStore.showToast(res.error || '外部播放失败', 'error')
  }
}

async function toggleFavorite() {
  if (!session.value) return
  await appStore.toggleFavorite({
    key: session.value.key,
    title: session.value.title,
    poster: session.value.poster,
    year: session.value.year,
    rating: session.value.rating,
    typeName: session.value.typeName,
    doubanId: session.value.doubanId
  })
}

function exitToOrigin() {
  exitMediaView(router)
}

function backToDetail() {
  if (!session.value) {
    exitMediaView(router)
    return
  }
  playerStore.openDetail({
    id: session.value.key,
    title: session.value.title,
    poster: session.value.poster,
    year: session.value.year,
    area: session.value.area,
    rating: session.value.rating,
    typeName: session.value.typeName,
    actors: session.value.actors,
    director: session.value.director,
    description: session.value.description,
    doubanId: session.value.doubanId,
    matchedLines: session.value.lines
  })
  router.replace('/detail')
}

async function bootstrapSession() {
  const s = session.value
  if (!s) return

  if (unsubscribeLinesChunk) {
    unsubscribeLinesChunk()
    unsubscribeLinesChunk = null
  }

  failedLineIndices = new Set()
  stalledLineIndices = new Set()
  stallDetector.resetForNewLine(false)
  probeRunId += 1
  userManuallySwitchedLine = false
  hasRenderedCurrentSessionFrame = false
  desiredEpisodeName = ''
  pendingResumeSecForMissingEp = 0
  autoSwitchingText.value = ''
  backgroundResolving.value = false
  adFilterOn.value = appStore.settings?.adFilterEnabled ?? true
  currentSpeed.value = appStore.settings?.defaultSpeed || 1
  danmakuVisible.value = appStore.settings?.danmakuEnabled ?? true
  danmakuOpacity.value = appStore.settings?.danmakuOpacity ?? 0.85
  danmakuFontSize.value = appStore.settings?.danmakuFontSize ?? 22
  danmakuSearchInput.value = s.title
  danmakuOffsetSec.value = 0

  skipConfig.value = await window.cinebox.getSkipConfig(s.key)
  const hist = appStore.history.find((h) => h.key === s.key)

  const startPlaybackWithCurrentLines = async () => {
    if (lines.value.length === 0) return
    const wantEpName =
      s.initialEpisodeName ||
      (s.initialLineIndex === undefined ? hist?.episodeName : undefined) ||
      ''
    if (wantEpName) {
      desiredEpisodeName = wantEpName
    }

    if (s.initialLineIndex !== undefined && s.initialLineIndex >= 0 && s.initialLineIndex < lines.value.length) {
      activeLineIdx.value = s.initialLineIndex
    } else {
      const wantSourceId = s.initialSourceId || hist?.sourceId
      let foundLineIdx = wantSourceId
        ? lines.value.findIndex(
            (l) => l.sourceId === wantSourceId && (!wantEpName || matchEpisodeIndexInLine(l, wantEpName) >= 0)
          )
        : -1
      if (foundLineIdx < 0 && wantEpName) {
        foundLineIdx = lines.value.findIndex((l) => matchEpisodeIndexInLine(l, wantEpName) >= 0)
      }
      if (foundLineIdx < 0 && wantSourceId) {
        foundLineIdx = lines.value.findIndex((l) => l.sourceId === wantSourceId)
      }
      activeLineIdx.value = foundLineIdx >= 0 ? foundLineIdx : 0
    }

    const activeLineObj = lines.value[activeLineIdx.value]
    const matchedByNameIdx = wantEpName ? matchEpisodeIndexInLine(activeLineObj, wantEpName) : -1
    const wantEpIdx =
      matchedByNameIdx >= 0
        ? matchedByNameIdx
        : s.initialEpisodeIndex !== undefined && s.initialEpisodeIndex > 0
          ? s.initialEpisodeIndex
          : s.initialLineIndex !== undefined
            ? s.initialEpisodeIndex ?? 0
            : hist?.episodeIndex ?? 0
    activeEpIdx.value = Math.min(wantEpIdx, Math.max(0, episodes.value.length - 1))

    if (!desiredEpisodeName) {
      desiredEpisodeName = episodes.value[activeEpIdx.value]?.name || ''
    }

    const canAutoResume = appStore.settings?.autoResume ?? true
    const matchedDesired =
      !wantEpName || matchEpisodeIndexInLine(activeLineObj, wantEpName) === activeEpIdx.value
    const intendedResumeSec =
      s.initialPositionSec && s.initialPositionSec > 0
        ? s.initialPositionSec
        : canAutoResume && s.initialLineIndex === undefined && hist && matchedDesired
          ? hist.positionSec
          : 0
    const startSec = matchedDesired ? intendedResumeSec : 0
    pendingResumeSecForMissingEp = matchedDesired ? 0 : intendedResumeSec

    await initPlayerForCurrentEpisode(startSec)
    loadDanmakuForCurrentEpisode()
  }

  if (s.lines.length > 0) {
    await startPlaybackWithCurrentLines()
    return
  }

  // 流式竞速秒播：首个可用源到达立刻起播，后台继续聚合，全量完毕自动切换最优源并提示
  resolvingLines.value = true
  backgroundResolving.value = true
  const reqId = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
  activeStreamRequestId = reqId
  let playbackStarted = false
  const lineKeyOf = (l: SourceLine) => `${l.sourceId}:${l.vodId}:${l.playFrom}`

  unsubscribeLinesChunk = window.cinebox.onLinesChunk(async (ev) => {
    if (ev.requestId !== activeStreamRequestId) return
    if (!session.value) return

    if (!ev.done) {
      if (ev.lines.length > 0) {
        const existing = session.value.lines
        const seen = new Set(existing.map(lineKeyOf))
        const fresh = ev.lines.filter((l) => !seen.has(lineKeyOf(l)))
        if (fresh.length > 0) {
          playerStore.setLines([...existing, ...fresh], ev.meta)
        }
        if (!playbackStarted && lines.value.length > 0) {
          playbackStarted = true
          resolvingLines.value = false
          await startPlaybackWithCurrentLines()
        } else if (art) {
          syncArtControlLabels()
        }
      }
      return
    }

    // 全量源加载解析完毕
    resolvingLines.value = false
    backgroundResolving.value = false
    if (ev.lines.length === 0 && lines.value.length === 0) {
      playError.value = '暂未匹配到可播放线路，可返回搜索页手动筛选'
      return
    }

    const currentPlayingKey = currentLine.value ? lineKeyOf(currentLine.value) : ''
    playerStore.setLines(ev.lines, ev.meta)

    if (!playbackStarted) {
      playbackStarted = true
      await startPlaybackWithCurrentLines()
      return
    }

    // 同步当前播放线路在重排后列表中的最新索引
    const newCurrentIdx = lines.value.findIndex((l) => lineKeyOf(l) === currentPlayingKey)
    if (newCurrentIdx >= 0) {
      activeLineIdx.value = newCurrentIdx
    }
    syncArtControlLabels()

    // 仅在首次未手动选线、尚未正常出图且当前源缺目标集时才自动升级，严禁播放中途静默乱切
    if (!userManuallySwitchedLine && !hasRenderedCurrentSessionFrame) {
      const targetEpForAuto = desiredEpisodeName || currentEpisode.value?.name || ''
      const currentHasDesired =
        !targetEpForAuto ||
        (currentLine.value &&
          matchEpisodeIndexInLine(currentLine.value, targetEpForAuto, episodes.value.length) >= 0)
      if (!currentHasDesired) {
        const decision = pickBestAutoSwitchTarget({
          lines: lines.value,
          currentLineKey: currentPlayingKey,
          currentEp: targetEpForAuto,
          currentLineLength: episodes.value.length,
          failedIndices: failedLineIndices,
          lineKeyOf
        })
        if (decision) {
          await switchLine(decision.lineIndex, pendingResumeSecForMissingEp, true, decision.episodeIndex)
          loadDanmakuForCurrentEpisode()
        }
      }
    }
    scheduleBackgroundStreamProbe()
  })

  window.cinebox
    .resolveLinesStream({
      requestId: reqId,
      title: s.title,
      year: s.year,
      typeName: s.typeName,
      area: s.area
    })
    .catch(() => {
      if (activeStreamRequestId === reqId) {
        resolvingLines.value = false
        backgroundResolving.value = false
        if (!playbackStarted) {
          playError.value = '线路解析失败，请稍后重试或返回搜索页手动筛选'
        }
      }
    })
}

// ---- 键盘精准控制：自定义方向键跳转秒数 & 长按右方向键临时加速 ----
function handleKeydown(e: KeyboardEvent) {
  const tag = (e.target as HTMLElement)?.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || !art) return
  const stepSec = appStore.settings?.seekStepSec || 10
  const boostRate = appStore.settings?.longPressSpeed || 2.0

  if (e.code === 'Space') {
    e.preventDefault()
    art.toggle()
    showOsd(art.playing ? '继续播放' : '已暂停')
  } else if (e.code === 'ArrowLeft') {
    e.preventDefault()
    art.currentTime = Math.max(0, art.currentTime - stepSec)
    showOsd(`后退 ${stepSec} 秒`)
  } else if (e.code === 'ArrowRight') {
    e.preventDefault()
    if (e.repeat) return
    rightKeyDownAt = Date.now()
    if (rightHoldTimer) clearTimeout(rightHoldTimer)
    rightHoldTimer = setTimeout(() => {
      if (!art) return
      speedBeforeBoost = currentSpeed.value
      isLongPressBoosting.value = true
      art.playbackRate = boostRate
      osdText.value = `${boostRate.toFixed(1)}x 倍速播放中 >>`
    }, 280)
  } else if (e.code === 'ArrowUp') {
    e.preventDefault()
    art.volume = Math.min(1, Math.round((art.volume + 0.08) * 100) / 100)
    showOsd(`音量 ${Math.round(art.volume * 100)}%`)
  } else if (e.code === 'ArrowDown') {
    e.preventDefault()
    art.volume = Math.max(0, Math.round((art.volume - 0.08) * 100) / 100)
    showOsd(`音量 ${Math.round(art.volume * 100)}%`)
  } else if (e.key === 'f' || e.key === 'F') {
    art.fullscreen = !art.fullscreen
  }
}

function handleKeyup(e: KeyboardEvent) {
  if (e.code !== 'ArrowRight' || !art) return
  const stepSec = appStore.settings?.seekStepSec || 10
  if (rightHoldTimer) {
    clearTimeout(rightHoldTimer)
    rightHoldTimer = null
  }
  if (isLongPressBoosting.value) {
    isLongPressBoosting.value = false
    art.playbackRate = speedBeforeBoost
    osdText.value = ''
  } else if (rightKeyDownAt > 0 && Date.now() - rightKeyDownAt < 280) {
    art.currentTime = Math.min(art.duration || art.currentTime + stepSec, art.currentTime + stepSec)
    showOsd(`快进 ${stepSec} 秒`)
  }
  rightKeyDownAt = 0
}

watch(
  () => playerStore.session,
  () => {
    bootstrapSession()
  }
)

onMounted(() => {
  window.addEventListener('keydown', handleKeydown)
  window.addEventListener('keyup', handleKeyup)
  bootstrapSession()
})

onBeforeUnmount(async () => {
  probeRunId += 1
  window.removeEventListener('keydown', handleKeydown)
  window.removeEventListener('keyup', handleKeyup)
  if (unsubscribeLinesChunk) {
    unsubscribeLinesChunk()
    unsubscribeLinesChunk = null
  }
  if (unsubscribeDanmakuStream) {
    unsubscribeDanmakuStream()
    unsubscribeDanmakuStream = null
  }
  if (rightHoldTimer) clearTimeout(rightHoldTimer)
  if (osdTimer) clearTimeout(osdTimer)
  if (appStore.proxyBaseUrl) {
    fetch(`${appStore.proxyBaseUrl}/proxy/state?paused=0`, { keepalive: true }).catch(() => {})
    fetch(`${appStore.proxyBaseUrl}/proxy/clear`, { keepalive: true }).catch(() => {})
  }
  await saveCurrentProgress()
  destroyPlayer()
})
</script>

<template>
  <div v-if="!session" class="h-full flex flex-col items-center justify-center gap-3 text-ink-muted">
    <p class="text-sm">当前没有正在播放的影片</p>
    <button
      class="px-5 py-2 rounded-full bg-brand hover:bg-brand-hover text-xs font-medium text-white transition"
      @click="router.push('/')"
    >
      返回首页
    </button>
  </div>

  <div v-else class="h-full flex flex-col lg:flex-row overflow-hidden">
    <!-- 左侧：视频播放画布 + 底部弹幕发射/快捷倍速清晰度控制条 -->
    <div class="flex-1 min-w-0 flex flex-col bg-black overflow-hidden">
      <!-- 顶部影片信息条 -->
      <div
        class="h-11 shrink-0 px-4 flex items-center justify-between gap-3 bg-surface-panel border-b border-surface-border"
      >
        <div class="flex items-center gap-2.5 min-w-0">
          <button
            title="返回"
            class="p-1.5 rounded-lg text-ink-muted hover:text-ink hover:bg-surface-subtle transition"
            @click="exitToOrigin"
          >
            <ArrowLeft class="w-4 h-4" />
          </button>
          <h2 class="text-sm font-bold text-ink truncate cursor-pointer hover:text-brand" @click="backToDetail">
            {{ session.title }}
          </h2>
          <span
            v-if="currentEpisode"
            class="px-2.5 py-0.5 rounded-full bg-brand-soft text-brand-softText text-[11px] font-medium shrink-0"
          >
            {{ currentEpisode.name }}
          </span>
        </div>

        <div class="flex items-center gap-1.5 shrink-0">
          <button
            class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-surface-subtle hover:bg-surface-hover text-[11px] text-ink transition"
            @click="backToDetail"
          >
            <Info class="w-3.5 h-3.5" />
            详情/吐槽
          </button>

          <button
            class="px-2.5 py-1 rounded-full border text-[11px] transition"
            :class="
              adFilterOn
                ? 'bg-brand-soft/80 border-brand/30 text-brand-softText font-medium'
                : 'bg-surface-subtle border-surface-border text-ink-muted'
            "
            @click="toggleAdFilterAndReload"
          >
            去广告：{{ adFilterOn ? '开' : '关' }}
          </button>

          <button
            class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full border text-[11px] transition"
            :class="
              isFavorited
                ? 'bg-brand text-white border-brand'
                : 'bg-surface-subtle border-surface-border text-ink hover:border-brand'
            "
            @click="toggleFavorite"
          >
            <BookmarkCheck v-if="isFavorited" class="w-3.5 h-3.5" />
            <Bookmark v-else class="w-3.5 h-3.5" />
            {{ isFavorited ? '已追剧' : '收藏追剧' }}
          </button>

          <button
            v-if="session && session.lines.length > 0"
            type="button"
            title="离线缓存选集"
            class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-surface-subtle border border-surface-border hover:border-brand text-[11px] text-ink transition cursor-pointer"
            @click="showOfflineModal = true"
          >
            <Download class="w-3.5 h-3.5" />
            <span>{{ playingOfflineLocal ? '已离线 · 缓存' : '缓存' }}</span>
          </button>

          <button
            title="调用本地 PotPlayer/MPV/VLC 播放"
            class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-surface-subtle border border-surface-border hover:border-brand text-[11px] text-ink transition"
            @click="openInExternalPlayer"
          >
            <ExternalLink class="w-3.5 h-3.5" />
            外部播放
          </button>
        </div>
      </div>

      <!-- 视频画布容器（恒定深黑沉浸感，清晰度与倍速统一由 ArtPlayer 控制栏原生弹出，窗口/全屏一致） -->
      <div class="relative flex-1 min-h-0 bg-black">
        <div ref="playerContainer" class="w-full h-full" />

        <!-- 中央顶部快捷键 / 倍速 / 自动切源 OSD 浮层 -->
        <transition
          enter-active-class="transition duration-150"
          enter-from-class="opacity-0 -translate-y-2"
          enter-to-class="opacity-100 translate-y-0"
          leave-active-class="transition duration-150"
          leave-from-class="opacity-100"
          leave-to-class="opacity-0"
        >
          <div
            v-if="osdText"
            class="pointer-events-none absolute top-5 left-1/2 -translate-x-1/2 z-30 px-4 py-1.5 rounded-full bg-black/80 backdrop-blur-md border border-white/15 text-xs font-semibold text-white shadow-xl"
          >
            {{ osdText }}
          </div>
        </transition>

        <!-- 连续缓冲超 10 秒：轻提示一键无缝切源（不擅自切走高画质源） -->
        <transition
          enter-active-class="transition duration-150"
          enter-from-class="opacity-0 -translate-y-2"
          enter-to-class="opacity-100 translate-y-0"
          leave-active-class="transition duration-150"
          leave-from-class="opacity-100"
          leave-to-class="opacity-0"
        >
          <div
            v-if="slowBufferSuggestion && !resolvingLines && !sniffingStream"
            class="absolute top-14 left-1/2 -translate-x-1/2 z-30 flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-black/82 backdrop-blur-md border border-emerald-400/40 text-xs text-white shadow-xl"
          >
            <span>当前源{{ slowBufferSuggestion.reasonText || '缓冲较慢' }}</span>
            <button
              class="px-2.5 py-0.5 rounded-full bg-brand hover:bg-brand-hover text-[11px] font-semibold text-white transition"
              @click="acceptSlowBufferSwitch"
            >
              切至 {{ slowBufferSuggestion.sourceName
              }}{{
                slowBufferSuggestion.measuredKbps
                  ? ` · 实测 ${formatSpeedLabel(slowBufferSuggestion.measuredKbps)}`
                  : slowBufferSuggestion.latencyMs && slowBufferSuggestion.latencyMs < 9000
                    ? ` (${slowBufferSuggestion.latencyMs}ms)`
                    : ''
              }}
            </button>
            <button
              class="px-1 text-white/60 hover:text-white text-xs"
              title="关闭提示"
              @click="slowBufferSuggestion = null"
            >
              ×
            </button>
          </div>
        </transition>

        <!-- 聚合或嗅探加载蒙层 -->
        <div
          v-if="resolvingLines || sniffingStream"
          class="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-black/85 backdrop-blur-sm"
        >
          <Loader2 class="w-8 h-8 animate-spin text-emerald-400" />
          <p class="text-sm text-white">
            {{ sniffingStream ? '正在解析视频流...' : '正在加载线路...' }}
          </p>
        </div>

        <!-- 无源报错提示 -->
        <div
          v-else-if="playError && lines.length === 0"
          class="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-black/90 p-6 text-center"
        >
          <p class="text-sm text-rose-300">{{ playError }}</p>
          <button
            class="px-4 py-2 rounded-full bg-brand hover:bg-brand-hover text-xs text-white"
            @click="router.push({ path: '/search', query: { q: session.title } })"
          >
            去搜索页
          </button>
        </div>
      </div>

      <!-- 底部弹幕发射条 + 清晰度/倍速快捷按钮 -->
      <div
        class="shrink-0 bg-surface-panel border-t border-surface-border px-4 py-2.5 flex flex-wrap items-center justify-between gap-2.5"
      >
        <div class="flex items-center gap-2 flex-1 min-w-[260px]">
          <button
            class="px-3 py-1.5 rounded-full text-xs font-medium border transition shrink-0"
            :class="
              danmakuVisible
                ? 'bg-brand-soft border-brand/30 text-brand-softText'
                : 'bg-surface-subtle border-surface-border text-ink-muted'
            "
            @click="toggleDanmakuVisible"
          >
            弹幕 {{ danmakuVisible ? '开' : '关' }} ({{ totalDanmakuCount }})
          </button>

          <form class="flex items-center gap-1.5 flex-1" @submit.prevent="emitLocalDanmaku">
            <select
              v-model="sendMode"
              class="h-8 px-2 rounded-xl bg-surface-subtle border border-surface-border text-[11px] text-ink focus:outline-none"
            >
              <option :value="0">滚动</option>
              <option :value="1">顶部</option>
              <option :value="2">底部</option>
            </select>
            <input
              v-model="sendColor"
              type="color"
              class="w-7 h-7 rounded bg-transparent border-0 cursor-pointer"
              title="弹幕颜色"
            />
            <input
              v-model="sendText"
              type="text"
              placeholder="发一条本地弹幕..."
              class="flex-1 h-8 px-3 rounded-full bg-surface-subtle border border-surface-border text-xs text-ink placeholder-ink-faint focus:outline-none focus:border-brand"
            />
            <button
              type="submit"
              class="h-8 px-3.5 rounded-full bg-brand hover:bg-brand-hover text-xs text-white inline-flex items-center gap-1 transition"
            >
              <Send class="w-3 h-3" />
              发送
            </button>
          </form>
        </div>

        <div class="flex items-center gap-1.5 text-xs">
          <button
            title="跳到下一集"
            :disabled="activeEpIdx >= episodes.length - 1"
            class="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-full bg-brand-soft hover:brightness-95 text-brand-softText font-medium disabled:opacity-40 transition"
            @click="switchEpisode(activeEpIdx + 1)"
          >
            <FastForward class="w-3.5 h-3.5" />
            下一集
          </button>
        </div>
      </div>
    </div>

    <!-- 右侧边栏：选集换源 / 弹幕控制台 / 片头片尾 -->
    <aside
      class="w-[330px] shrink-0 bg-surface-panel border-l border-surface-border flex flex-col overflow-hidden"
    >
      <div class="grid grid-cols-3 border-b border-surface-border text-xs font-medium">
        <button
          class="py-3 flex items-center justify-center gap-1 border-b-2 transition"
          :class="
            rightTab === 'episodes'
              ? 'border-brand text-brand font-semibold'
              : 'border-transparent text-ink-muted hover:text-ink'
          "
          @click="rightTab = 'episodes'"
        >
          <ListVideo class="w-3.5 h-3.5" />
          选集换源
        </button>

        <button
          class="py-3 flex items-center justify-center gap-1 border-b-2 transition"
          :class="
            rightTab === 'danmaku'
              ? 'border-brand text-brand font-semibold'
              : 'border-transparent text-ink-muted hover:text-ink'
          "
          @click="rightTab = 'danmaku'"
        >
          <MessageSquare class="w-3.5 h-3.5" />
          弹幕控制
        </button>

        <button
          class="py-3 flex items-center justify-center gap-1 border-b-2 transition"
          :class="
            rightTab === 'info'
              ? 'border-brand text-brand font-semibold'
              : 'border-transparent text-ink-muted hover:text-ink'
          "
          @click="rightTab = 'info'"
        >
          <Sparkles class="w-3.5 h-3.5" />
          片头简介
        </button>
      </div>

      <!-- Tab 1: 选集优先 + 双子标签（默认直达选集，线路不挤压首屏） -->
      <div v-if="rightTab === 'episodes'" class="flex-1 overflow-y-auto p-3.5 space-y-3">
        <!-- 当前播放线路极简摘要条（点击切到全部线路） -->
        <button
          v-if="currentLine"
          type="button"
          class="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-surface-subtle/90 border border-surface-border hover:border-brand/50 transition text-left"
          @click="episodeSubTab = episodeSubTab === 'lines' ? 'episodes' : 'lines'"
        >
          <div class="min-w-0 flex items-center gap-1.5 text-[11px]">
            <Globe v-if="currentLine.kind === 'web'" class="w-3.5 h-3.5 text-brand shrink-0" />
            <Zap v-else class="w-3.5 h-3.5 text-brand shrink-0" />
            <span class="font-semibold text-ink truncate">{{ currentCleanLineName }}</span>
            <span class="px-1.5 py-0.5 rounded bg-brand-soft text-brand-softText font-mono text-[10px] shrink-0">
              {{ currentQualitySummary }}
            </span>
            <span
              v-if="currentLine.measuredKbps && currentLine.measuredKbps > 0"
              class="text-emerald-600 dark:text-emerald-400 font-mono text-[10px] shrink-0"
            >
              {{ formatSpeedLabel(currentLine.measuredKbps) }}
            </span>
            <span
              v-if="formatLatencyLabel(currentLine.latencyMs)"
              class="text-ink-faint font-mono text-[10px] shrink-0"
            >
              {{ formatLatencyLabel(currentLine.latencyMs) }}
            </span>
          </div>
          <span class="text-[11px] text-brand font-medium shrink-0">
            {{ episodeSubTab === 'lines' ? '看选集' : `换源(${lines.length})` }}
          </span>
        </button>

        <!-- 双子标签：选集 | 线路 -->
        <div class="grid grid-cols-2 gap-1 p-1 rounded-xl bg-surface-subtle border border-surface-border/80 text-xs">
          <button
            type="button"
            class="py-1.5 rounded-lg font-medium transition"
            :class="
              episodeSubTab === 'episodes'
                ? 'bg-brand text-white shadow-soft'
                : 'text-ink-muted hover:text-ink'
            "
            @click="episodeSubTab = 'episodes'"
          >
            选集（{{ episodes.length }}）
          </button>
          <button
            type="button"
            class="py-1.5 rounded-lg font-medium transition"
            :class="
              episodeSubTab === 'lines'
                ? 'bg-brand text-white shadow-soft'
                : 'text-ink-muted hover:text-ink'
            "
            @click="episodeSubTab = 'lines'"
          >
            线路（{{ lines.length }}）
          </button>
        </div>

        <!-- 子视图 1：选集列表（默认首屏直接呈现，长标题综艺自动切 2 列完整展示） -->
        <div v-if="episodeSubTab === 'episodes'" class="space-y-2.5">
          <div class="flex items-center justify-between text-xs">
            <span class="text-ink-muted">共 {{ episodes.length }} 集</span>
            <button
              type="button"
              class="px-2 py-0.5 rounded-lg bg-surface-subtle border border-surface-border text-[11px] text-ink-muted hover:text-ink transition"
              @click="
                episodesDescending = !episodesDescending;
                episodeGroupIdx = 0
              "
            >
              {{ episodesDescending ? '倒序' : '正序' }}
            </button>
          </div>

          <div v-if="episodeGroupLabels.length > 1" class="flex flex-wrap gap-1.5">
            <button
              v-for="(grpLabel, gIdx) in episodeGroupLabels"
              :key="grpLabel"
              type="button"
              class="px-2.5 py-1 rounded-lg text-[11px] font-mono border transition"
              :class="
                episodeGroupIdx === gIdx
                  ? 'bg-brand border-brand text-white font-semibold'
                  : 'bg-surface-subtle border-surface-border text-ink-muted hover:text-ink'
              "
              @click="episodeGroupIdx = gIdx"
            >
              {{ grpLabel }}
            </button>
          </div>

          <div
            class="grid gap-1.5"
            :class="isLongEpisodes ? 'grid-cols-2' : 'grid-cols-4'"
          >
            <button
              v-for="entry in visibleEpisodeEntries"
              :key="`${entry.ep.name}-${entry.index}`"
              type="button"
              class="px-2 py-2 rounded-xl text-xs border transition leading-snug"
              :class="[
                isLongEpisodes ? 'text-left line-clamp-2 min-h-[44px]' : 'text-center truncate',
                entry.index === activeEpIdx
                  ? 'bg-brand-soft border-brand/50 text-brand-softText font-semibold'
                  : 'bg-surface-subtle border-surface-border text-ink hover:border-brand/40'
              ]"
              :title="entry.ep.name"
              @click="switchEpisode(entry.index)"
            >
              {{ entry.ep.name }}
            </button>
          </div>
        </div>

        <!-- 子视图 2：全部播放线路（严格只展示：源 · 集数 · 下载速度 · 延迟） -->
        <div v-else class="space-y-1.5">
          <button
            v-for="item in orderedDisplayLines"
            :key="`${item.line.sourceId}-${item.line.vodId}-${item.line.playFrom}-${item.originalIndex}`"
            type="button"
            class="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-xs border transition text-left"
            :class="
              item.originalIndex === activeLineIdx
                ? 'bg-brand border-brand text-white font-medium shadow-soft'
                : item.hasCurrentEpisode
                  ? 'bg-surface-subtle border-surface-border text-ink hover:border-brand/50'
                  : 'bg-surface-subtle/60 border-surface-border/60 text-ink-faint opacity-60 hover:opacity-85'
            "
            @click="switchLine(item.originalIndex)"
          >
            <div class="min-w-0 flex items-center gap-1.5">
              <Globe v-if="item.line.kind === 'web'" class="w-3.5 h-3.5 opacity-80 shrink-0" />
              <Zap v-else class="w-3.5 h-3.5 opacity-80 shrink-0" />
              <span class="truncate">{{ getCleanLineName(item.originalIndex) }}</span>
              <span
                class="px-1.5 py-0.5 rounded text-[10px] font-mono shrink-0"
                :class="
                  item.originalIndex === activeLineIdx
                    ? 'bg-white/20 text-white'
                    : 'bg-surface-panel text-ink-muted'
                "
              >
                {{ item.line.episodes.length }}集
              </span>
            </div>
            <div class="flex items-center gap-1.5 shrink-0 font-mono text-[10px]">
              <span v-if="!item.hasCurrentEpisode" class="text-amber-600 dark:text-amber-400">
                缺当前集
              </span>
              <template v-else>
                <span
                  v-if="item.line.measuredKbps && item.line.measuredKbps > 0"
                  :class="item.originalIndex === activeLineIdx ? 'text-white/95' : 'text-emerald-600 dark:text-emerald-400'"
                >
                  {{ formatSpeedLabel(item.line.measuredKbps) }}
                </span>
                <span
                  v-if="formatLatencyLabel(item.line.latencyMs)"
                  :class="item.originalIndex === activeLineIdx ? 'text-white/80' : 'text-ink-faint'"
                >
                  {{ formatLatencyLabel(item.line.latencyMs) }}
                </span>
              </template>
            </div>
          </button>
        </div>
      </div>

      <!-- Tab 2: 多通道弹幕控制台 -->
      <div v-else-if="rightTab === 'danmaku'" class="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
        <div class="rounded-2xl bg-surface-subtle/80 border border-surface-border p-3 space-y-2">
          <div class="flex items-center justify-between">
            <span class="text-ink-muted font-medium">当前弹幕通道</span>
            <button
              class="inline-flex items-center gap-1 text-brand font-medium hover:underline cursor-pointer"
              @click="loadDanmakuForCurrentEpisode"
            >
              <RefreshCw class="w-3 h-3" :class="{ 'animate-spin': danmakuLoading }" />
              重新匹配
            </button>
          </div>
          <div>
            <p class="font-semibold text-ink">{{ danmakuProviderLabel }}</p>
            <p class="text-[11px] text-ink-muted truncate mt-0.5">
              {{ danmakuMatchedTitle || '匹配中' }} · 共 {{ totalDanmakuCount }} 条
            </p>
          </div>

          <!-- 全通道真实条数列表：仅展示 >0 条的有效通道，默认自动选中最多，点击走缓存秒切 -->
          <div v-if="danmakuChannels.filter((c) => c.count > 0).length > 0" class="pt-2 border-t border-surface-border/70 space-y-1.5">
            <p class="text-[11px] text-ink-faint">可用通道</p>
            <div class="grid grid-cols-1 gap-1.5">
              <button
                v-for="ch in danmakuChannels.filter((c) => c.count > 0)"
                :key="ch.candidate.id"
                type="button"
                class="w-full px-2.5 py-2 rounded-xl border text-left flex items-center justify-between gap-2 transition cursor-pointer"
                :class="
                  activeDanmakuCandidateId === ch.candidate.id
                    ? 'bg-brand-soft border-brand/50 text-brand-softText font-semibold'
                    : 'bg-surface-bg border-surface-border text-ink hover:border-brand/40'
                "
                @click="selectDanmakuCandidate(ch.candidate)"
              >
                <div class="min-w-0">
                  <p class="text-xs truncate">{{ ch.candidate.providerName }}</p>
                  <p class="text-[10px] opacity-75 truncate">{{ ch.candidate.title }}</p>
                </div>
                <span
                  class="shrink-0 px-2 py-0.5 rounded-full text-[10px] font-mono"
                  :class="
                    ch.count > 0
                      ? 'bg-brand/15 text-brand font-semibold'
                      : 'bg-surface-subtle text-ink-faint'
                  "
                >
                  {{ ch.count }} 条
                </span>
              </button>
            </div>
          </div>
        </div>

        <div class="rounded-2xl bg-surface-subtle/80 border border-surface-border p-3 space-y-2">
          <div class="flex items-center justify-between">
            <span class="font-semibold text-ink">时间轴偏移微调</span>
            <span class="font-mono text-brand font-semibold">
              {{ danmakuOffsetSec >= 0 ? `+${danmakuOffsetSec}s` : `${danmakuOffsetSec}s` }}
            </span>
          </div>
          <div class="grid grid-cols-5 gap-1">
            <button
              class="py-1 rounded-lg bg-surface-panel border border-surface-border hover:border-brand"
              @click="adjustDanmakuOffset(-5)"
            >
              -5s
            </button>
            <button
              class="py-1 rounded-lg bg-surface-panel border border-surface-border hover:border-brand"
              @click="adjustDanmakuOffset(-1)"
            >
              -1s
            </button>
            <button
              class="py-1 rounded-lg bg-brand-soft text-brand-softText font-medium"
              @click="resetDanmakuOffset"
            >
              归零
            </button>
            <button
              class="py-1 rounded-lg bg-surface-panel border border-surface-border hover:border-brand"
              @click="adjustDanmakuOffset(1)"
            >
              +1s
            </button>
            <button
              class="py-1 rounded-lg bg-surface-panel border border-surface-border hover:border-brand"
              @click="adjustDanmakuOffset(5)"
            >
              +5s
            </button>
          </div>
        </div>

        <div class="rounded-2xl bg-surface-subtle/80 border border-surface-border p-3 space-y-3">
          <label class="block space-y-1">
            <div class="flex justify-between text-[11px] text-ink-muted">
              <span>弹幕不透明度</span>
              <span class="font-mono">{{ Math.round(danmakuOpacity * 100) }}%</span>
            </div>
            <input
              v-model.number="danmakuOpacity"
              type="range"
              min="0.2"
              max="1"
              step="0.05"
              class="w-full accent-brand"
              @change="
                applyDanmakuToPlayer();
                appStore.updateSettings({ danmakuOpacity })
              "
            />
          </label>

          <label class="block space-y-1">
            <div class="flex justify-between text-[11px] text-ink-muted">
              <span>弹幕字号</span>
              <span class="font-mono">{{ danmakuFontSize }} px</span>
            </div>
            <input
              v-model.number="danmakuFontSize"
              type="range"
              min="14"
              max="34"
              step="1"
              class="w-full accent-brand"
              @change="
                applyDanmakuToPlayer();
                appStore.updateSettings({ danmakuFontSize })
              "
            />
          </label>
        </div>

        <div class="space-y-2">
          <p class="font-semibold text-ink">搜索弹幕源</p>
          <div class="flex gap-1.5">
            <input
              v-model="danmakuSearchInput"
              type="text"
              placeholder="输入剧名..."
              class="flex-1 h-8 px-2.5 rounded-xl bg-surface-subtle border border-surface-border text-xs text-ink focus:outline-none focus:border-brand"
              @keyup.enter="manualSearchDanmaku"
            />
            <button
              class="px-2.5 h-8 rounded-xl bg-brand hover:bg-brand-hover text-white"
              @click="manualSearchDanmaku"
            >
              <Search class="w-3.5 h-3.5" />
            </button>
          </div>

          <div v-if="danmakuCandidates.length > 0" class="space-y-1.5 max-h-40 overflow-y-auto">
            <button
              v-for="cand in danmakuCandidates"
              :key="cand.id"
              class="w-full p-2.5 rounded-xl bg-surface-subtle hover:bg-surface-hover border border-surface-border text-left transition"
              @click="selectDanmakuCandidate(cand)"
            >
              <p class="text-ink truncate font-medium">{{ cand.title }}</p>
              <p class="text-[11px] text-ink-muted mt-0.5">
                {{ cand.providerName }}
                <span v-if="cand.episodeCount"> · {{ cand.episodeCount }}集</span>
              </p>
            </button>
          </div>
        </div>

        <div class="space-y-2 pt-2 border-t border-surface-border/60">
          <p class="font-semibold text-ink">官网链接拉取</p>
          <div class="flex gap-1.5">
            <input
              v-model="officialUrlInput"
              type="text"
              placeholder="v.qq.com / iqiyi.com / bilibili.com"
              class="flex-1 h-8 px-2.5 rounded-xl bg-surface-subtle border border-surface-border text-xs text-ink focus:outline-none focus:border-brand"
            />
            <button
              class="px-2.5 h-8 rounded-xl bg-brand-soft text-brand-softText"
              @click="loadDanmakuFromOfficialUrl"
            >
              <Link2 class="w-3.5 h-3.5" />
            </button>
          </div>

          <button
            class="w-full py-2 rounded-xl bg-surface-subtle hover:bg-surface-hover border border-surface-border text-ink inline-flex items-center justify-center gap-1.5 transition"
            @click="importLocalXmlDanmaku"
          >
            <FileUp class="w-3.5 h-3.5" />
            导入本地 XML 弹幕文件
          </button>
        </div>
      </div>

      <!-- Tab 3: 跳过片头片尾 + 简介 -->
      <div v-else class="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
        <div class="rounded-2xl bg-surface-subtle/80 border border-surface-border p-3 space-y-3">
          <p class="font-semibold text-ink">跳过片头 / 片尾</p>
          <div class="grid grid-cols-2 gap-2">
            <label class="space-y-1">
              <span class="text-[11px] text-ink-muted">跳过片头（秒）</span>
              <input
                v-model.number="skipConfig.introSec"
                type="number"
                min="0"
                class="w-full h-8 px-2 rounded-xl bg-surface-panel border border-surface-border text-ink"
              />
            </label>
            <label class="space-y-1">
              <span class="text-[11px] text-ink-muted">跳过片尾（秒）</span>
              <input
                v-model.number="skipConfig.outroSec"
                type="number"
                min="0"
                class="w-full h-8 px-2 rounded-xl bg-surface-panel border border-surface-border text-ink"
              />
            </label>
          </div>
          <div class="flex gap-2">
            <button
              class="flex-1 py-1.5 rounded-xl bg-surface-panel border border-surface-border hover:border-brand text-ink"
              @click="setCurrentTimeAsIntro"
            >
              设当前点为片头
            </button>
            <button
              class="flex-1 py-1.5 rounded-xl bg-brand hover:bg-brand-hover text-white font-medium"
              @click="saveSkipSettings"
            >
              保存设置
            </button>
          </div>
        </div>

        <div class="space-y-2">
          <div class="flex gap-3">
            <img
              v-if="session.poster"
              :src="session.poster"
              :alt="session.title"
              class="w-20 aspect-[2/3] rounded-xl object-cover bg-surface-subtle shrink-0"
            />
            <div class="space-y-1 min-w-0">
              <h3 class="text-sm font-bold text-ink">{{ session.title }}</h3>
              <p v-if="session.rating" class="text-brand font-semibold">豆瓣评分：{{ session.rating }}</p>
              <p v-if="session.year || session.area" class="text-ink-muted">
                {{ session.year }} {{ session.area }} {{ session.typeName }}
              </p>
              <button class="text-brand font-medium hover:underline pt-1" @click="backToDetail">
                查看详情
              </button>
            </div>
          </div>

          <p v-if="session.description" class="text-ink-muted leading-relaxed">
            {{ session.description }}
          </p>
        </div>
      </div>
    </aside>

    <OfflineSelectModal
      :visible="showOfflineModal"
      mode="video"
      :media-key="session?.key || ''"
      :media-title="session?.title || ''"
      :media-poster="session?.poster || ''"
      :video-lines="session?.lines || []"
      :initial-line-index="activeLineIdx"
      @close="showOfflineModal = false"
    />
  </div>
</template>
