<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import {
  AlertTriangle,
  BookOpen,
  Download,
  Film,
  FolderCog,
  FolderOpen,
  HardDrive,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Repeat2,
  Trash2,
  Wifi,
  WifiOff
} from 'lucide-vue-next'
import type { MediaSummary, OfflineDownloadTask } from '@shared/types'
import { isSniffTimeoutError } from '@shared/offlineSourceMatch'
import { resolveRenderablePosterUrl } from '@shared/posterUrl'
import { isMobileApp } from '../bridge/env'
import { useAppStore } from '../stores/appStore'
import { useComicStore } from '../stores/comicStore'
import { useOfflineStore } from '../stores/offlineStore'
import { usePlayerStore } from '../stores/playerStore'
import OfflineSourceSwitchModal from './OfflineSourceSwitchModal.vue'

type OfflineTab = 'queue' | 'video' | 'comic'

const props = withDefaults(
  defineProps<{
    embedded?: boolean
    filterKeyword?: string
  }>(),
  {
    embedded: false,
    filterKeyword: ''
  }
)

const router = useRouter()
const appStore = useAppStore()
const comicStore = useComicStore()
const offlineStore = useOfflineStore()
const playerStore = usePlayerStore()

function resolveTaskCover(task: OfflineDownloadTask): string {
  if (task.coverRelPath) return offlineStore.buildOfflineUrl(task.coverRelPath)
  if (!task.cover) return ''
  if (task.kind === 'comic') {
    return comicStore.resolveCoverUrl(task.cover, task.sourceId, task.coverReferer)
  }
  return resolveRenderablePosterUrl(task.cover, appStore.proxyBaseUrl)
}

const activeTab = ref<OfflineTab>('queue')
const expandedGroups = ref<Record<string, boolean>>({})
const switchTargetTask = ref<OfflineDownloadTask | null>(null)

const allowCellular = computed(() => Boolean(appStore.settings?.allowCellularDownload))
const cleanKw = computed(() => props.filterKeyword.trim().toLowerCase())

const queueTasks = computed(() =>
  offlineStore.activeQueueTasks.filter(
    (t) =>
      !cleanKw.value ||
      t.title.toLowerCase().includes(cleanKw.value) ||
      t.subTitle.toLowerCase().includes(cleanKw.value)
  )
)

interface OfflineGroup {
  groupKey: string
  kind: 'video' | 'comic'
  title: string
  cover: string
  sourceName: string
  totalBytes: number
  tasks: OfflineDownloadTask[]
}

function buildGroups(list: OfflineDownloadTask[]): OfflineGroup[] {
  const map = new Map<string, OfflineGroup>()
  for (const t of list) {
    if (
      cleanKw.value &&
      !t.title.toLowerCase().includes(cleanKw.value) &&
      !t.subTitle.toLowerCase().includes(cleanKw.value)
    ) {
      continue
    }
    let g = map.get(t.groupKey)
    if (!g) {
      const coverUrl = resolveTaskCover(t)
      g = {
        groupKey: t.groupKey,
        kind: t.kind,
        title: t.title,
        cover: coverUrl,
        sourceName: t.sourceName,
        totalBytes: 0,
        tasks: []
      }
      map.set(t.groupKey, g)
    }
    g.totalBytes += t.downloadedBytes || 0
    g.tasks.push(t)
  }
  for (const g of map.values()) {
    g.tasks.sort((a, b) => {
      const ai = a.kind === 'video' ? (a.meta.episodeIndex ?? 0) : (a.meta.chapterIndex ?? 0)
      const bi = b.kind === 'video' ? (b.meta.episodeIndex ?? 0) : (b.meta.chapterIndex ?? 0)
      return ai - bi
    })
  }
  return Array.from(map.values())
}

const videoGroups = computed(() => buildGroups(offlineStore.completedVideoTasks))
const comicGroups = computed(() => buildGroups(offlineStore.completedComicTasks))

const isLowDisk = computed(
  () =>
    offlineStore.stats.freeDiskBytes > 0 &&
    offlineStore.stats.freeDiskBytes < offlineStore.stats.lowDiskThresholdBytes
)

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let val = bytes
  let idx = 0
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024
    idx++
  }
  return `${val >= 100 || idx <= 1 ? Math.round(val) : val.toFixed(1)} ${units[idx]}`
}

function formatSpeed(bps: number): string {
  if (!bps || bps <= 0) return ''
  return `${formatBytes(bps)}/s`
}

function statusLabel(task: OfflineDownloadTask): string {
  if (task.status === 'queued') return '排队等待中'
  if (task.status === 'resolving') return '正在嗅探视频流...'
  if (task.status === 'downloading') {
    const spd = formatSpeed(task.speedBytesPerSec)
    return spd ? `下载中 · ${spd}` : '连接下载中...'
  }
  if (task.status === 'paused') {
    if (task.pausedReason === 'cellular') return '已暂停（切换为移动网络）'
    if (task.pausedReason === 'low-disk') return '已暂停（空间不足 500 MB）'
    return '已暂停'
  }
  if (task.status === 'error') {
    if (task.kind === 'video' && isSniffTimeoutError(task.error)) {
      return '网页嗅探超时，可点击下方「换源重下」'
    }
    return task.error || '下载失败'
  }
  return '已缓存'
}

function toggleGroup(key: string) {
  expandedGroups.value[key] = !expandedGroups.value[key]
}

async function toggleAllowCellular() {
  const next = !allowCellular.value
  await offlineStore.setAllowCellular(next)
  appStore.showToast(next ? '已开启移动流量下载许可' : '已开启仅 Wi-Fi 下载保护', 'info')
}

async function playOfflineVideo(task: OfflineDownloadTask) {
  const localPlayUrl = offlineStore.buildOfflineUrl(task.localRelPath)
  if (!localPlayUrl) {
    appStore.showToast('本地离线文件不可用', 'error')
    return
  }
  const coverUrl = task.coverRelPath ? offlineStore.buildOfflineUrl(task.coverRelPath) : task.cover
  const media: MediaSummary = {
    id: task.groupKey,
    title: task.title,
    poster: coverUrl,
    sourceId: task.sourceId,
    sourceName: task.sourceName
  }

  const siblings = offlineStore.completedVideoTasks
    .filter((t) => t.groupKey === task.groupKey && t.localRelPath)
    .sort((a, b) => (a.meta.episodeIndex ?? 0) - (b.meta.episodeIndex ?? 0))
  const episodes = siblings.map((t, idx) => ({
    name: t.subTitle,
    url: offlineStore.buildOfflineUrl(t.localRelPath),
    index: idx,
    needsSniff: false
  }))
  const targetIdx = Math.max(0, siblings.findIndex((t) => t.id === task.id))

  if (isMobileApp) {
    const danmakuItems = await offlineStore.loadOfflineVideoDanmaku(task)
    await window.cinebox.openNativePlayer({
      mediaKey: task.groupKey,
      title: task.title,
      poster: coverUrl,
      mode: 'portrait-detail',
      darkMode: appStore.themeMode === 'dark',
      isFavorited: appStore.favorites.some((f) => f.key === task.groupKey),
      loadingLines: false,
      lines: [
        {
          sourceId: task.sourceId || 'offline',
          sourceName: `${task.sourceName || '本地'} · 已离线`,
          vodId: task.groupKey,
          playFrom: 'offline',
          qualityLabel: '离线缓存',
          episodes,
          kind: 'maccms',
          needsSniff: false
        }
      ],
      lineIndex: 0,
      episodeIndex: targetIdx,
      positionSec: 0,
      speed: appStore.settings?.defaultSpeed ?? 1,
      longPressSpeed: appStore.settings?.longPressSpeed ?? 2,
      seekStepSec: appStore.settings?.seekStepSec ?? 15,
      adFilter: false,
      autoNextEpisode: appStore.settings?.autoNextEpisode ?? true,
      skipConfig: { introSec: 0, outroSec: 0 },
      danmakuEnabled: appStore.settings?.danmakuEnabled ?? true,
      danmakuOpacity: appStore.settings?.danmakuOpacity ?? 0.85,
      danmakuFontSize: appStore.settings?.danmakuFontSize ?? 20,
      danmakuOffsetSec: 0,
      danmakuItems,
      playableUrl: localPlayUrl,
      isHls: task.isHls ?? localPlayUrl.endsWith('.m3u8'),
      proxyBaseUrl: appStore.proxyBaseUrl
    })
    return
  }

  playerStore.openFromMedia(media, {
    initialSourceId: task.sourceId,
    initialEpisodeIndex: targetIdx,
    initialEpisodeName: task.subTitle,
    presetLines: [
      {
        sourceId: task.sourceId || 'offline',
        sourceName: `${task.sourceName || '本地'} · 已离线`,
        vodId: task.groupKey,
        playFrom: 'offline',
        qualityLabel: '离线缓存',
        episodes,
        kind: 'maccms',
        needsSniff: false
      }
    ]
  })
  router.push('/player')
}

function openOfflineComic(task: OfflineDownloadTask) {
  router.push({
    path: '/comic/reader',
    query: {
      sourceId: task.sourceId,
      comicId: task.meta.comicId || '',
      chapterIndex: String(task.meta.chapterIndex ?? 0),
      offlineTaskId: task.id
    }
  })
}

async function openDir() {
  await window.cinebox.offlineOpenDir().catch(() => {})
}

async function changeDir() {
  await offlineStore.pickAndChangeDir()
}

onMounted(async () => {
  await offlineStore.init()
  await offlineStore.refresh()
  if (offlineStore.activeQueueTasks.length === 0) {
    if (offlineStore.completedVideoTasks.length > 0) activeTab.value = 'video'
    else if (offlineStore.completedComicTasks.length > 0) activeTab.value = 'comic'
  }
})
</script>

<template>
  <div class="space-y-4">
    <!-- 存储与状态概览卡（PC 端显示保存目录选择与打开，彻底移除 Wi-Fi/流量控件；移动端保留 Wi-Fi/流量保护） -->
    <div class="rounded-2xl bg-surface-panel border border-surface-border p-4 space-y-3">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="flex items-center gap-3 min-w-0">
          <div class="w-10 h-10 rounded-xl bg-brand-soft text-brand flex items-center justify-center shrink-0">
            <HardDrive class="w-5 h-5" />
          </div>
          <div class="min-w-0">
            <div class="flex items-center flex-wrap gap-x-2 gap-y-0.5">
              <span class="text-sm font-bold text-ink">
                已缓存 {{ formatBytes(offlineStore.stats.totalUsedBytes) }}
              </span>
              <span class="text-[11px] text-ink-muted">
                （影视 {{ formatBytes(offlineStore.stats.videoUsedBytes) }} · 漫画 {{ formatBytes(offlineStore.stats.comicUsedBytes) }}）
              </span>
            </div>
            <p class="text-[11px] mt-0.5" :class="isLowDisk ? 'text-rose-500 font-semibold' : 'text-ink-muted'">
              <span v-if="offlineStore.stats.freeDiskBytes > 0">
                {{ isMobileApp ? '设备剩余可用空间' : '所在磁盘剩余空间' }}：{{ formatBytes(offlineStore.stats.freeDiskBytes) }}
                {{ isLowDisk ? '（已低于 500 MB 安全红线，新任务将暂停）' : '' }}
              </span>
              <span v-else>私有离线缓存目录就绪</span>
            </p>
          </div>
        </div>

        <!-- 移动端专属：Wi-Fi 状态 + 移动流量下载开关 -->
        <div v-if="isMobileApp" class="flex items-center gap-3 flex-wrap">
          <span
            class="px-2.5 py-1 rounded-full text-[11px] font-medium inline-flex items-center gap-1"
            :class="
              offlineStore.network.isWifi
                ? 'bg-emerald-500/10 text-emerald-600'
                : offlineStore.network.type === 'cellular'
                  ? 'bg-amber-500/15 text-amber-600'
                  : 'bg-surface-subtle text-ink-muted'
            "
          >
            <Wifi v-if="offlineStore.network.isWifi" class="w-3 h-3" />
            <WifiOff v-else class="w-3 h-3" />
            <span>
              {{
                offlineStore.network.isWifi
                  ? 'Wi-Fi 已连接'
                  : offlineStore.network.type === 'cellular'
                    ? '移动流量'
                    : '离线状态'
              }}
            </span>
          </span>

          <button
            type="button"
            class="inline-flex items-center gap-2 text-xs text-ink cursor-pointer"
            @click="toggleAllowCellular"
          >
            <span class="text-ink-muted">允许流量下载</span>
            <span
              class="w-9 h-5 rounded-full transition-colors relative inline-flex items-center px-0.5"
              :class="allowCellular ? 'bg-brand' : 'bg-surface-border'"
            >
              <span
                class="w-4 h-4 rounded-full bg-white shadow transition-transform"
                :class="allowCellular ? 'translate-x-4' : 'translate-x-0'"
              />
            </span>
          </button>
        </div>

        <!-- PC 端专属：目录管理与刷新（无任何 Wi-Fi / 流量概念） -->
        <div v-else class="flex items-center gap-2 shrink-0 flex-wrap">
          <button
            type="button"
            :disabled="offlineStore.migratingDir"
            class="px-3 py-1.5 rounded-xl bg-brand-soft hover:bg-brand text-brand hover:text-white text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer disabled:opacity-55"
            @click="changeDir"
          >
            <Loader2 v-if="offlineStore.migratingDir" class="w-3.5 h-3.5 animate-spin" />
            <FolderCog v-else class="w-3.5 h-3.5" />
            <span>{{ offlineStore.migratingDir ? '正在迁移缓存...' : '更改保存目录' }}</span>
          </button>
          <button
            type="button"
            class="px-3 py-1.5 rounded-xl bg-surface-subtle hover:bg-surface-hover text-xs text-ink-muted hover:text-ink inline-flex items-center gap-1.5 transition cursor-pointer"
            @click="openDir"
          >
            <FolderOpen class="w-3.5 h-3.5" />
            <span>打开文件夹</span>
          </button>
          <button
            type="button"
            title="刷新状态"
            class="w-8 h-8 rounded-xl bg-surface-subtle hover:bg-surface-hover flex items-center justify-center text-ink-muted hover:text-ink transition cursor-pointer"
            @click="offlineStore.refresh()"
          >
            <RefreshCw class="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <!-- PC 端当前保存路径展示 -->
      <div
        v-if="!isMobileApp && offlineStore.stats.offlineRootDir"
        class="pt-2.5 border-t border-surface-border/70 flex items-center justify-between gap-2 text-[11.5px] text-ink-muted"
      >
        <span class="truncate">
          当前保存路径：<code class="text-ink font-mono">{{ offlineStore.stats.offlineRootDir }}</code>
        </span>
        <span class="shrink-0 text-[11px] opacity-80">切换目录将自动安全迁移旧缓存</span>
      </div>

      <div
        v-if="isLowDisk"
        class="rounded-xl bg-rose-500/10 border border-rose-500/25 px-3 py-2 flex items-center gap-2 text-xs text-rose-500"
      >
        <AlertTriangle class="w-4 h-4 shrink-0" />
        <span>可用存储空间低于 500 MB，已自动保护暂停下载，请先清理空间或更换磁盘后再续传。</span>
      </div>
    </div>

    <!-- 三栏切换（移动端等分单行绝不换行，PC 端清爽紧凑单行） -->
    <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
      <div
        class="p-1 rounded-2xl bg-surface-panel border border-surface-border gap-1"
        :class="isMobileApp ? 'grid grid-cols-3 w-full' : 'inline-flex'"
      >
        <button
          type="button"
          class="rounded-xl font-semibold transition cursor-pointer whitespace-nowrap inline-flex items-center justify-center gap-1"
          :class="[
            isMobileApp ? 'px-1.5 py-2 text-[12px]' : 'px-4 py-1.5 text-xs gap-1.5',
            activeTab === 'queue' ? 'bg-brand text-white shadow-sm' : 'text-ink-muted hover:text-ink'
          ]"
          @click="activeTab = 'queue'"
        >
          <Download class="w-3.5 h-3.5 shrink-0" />
          <span>下载队列</span>
          <span
            class="px-1.5 py-[1px] rounded-full text-[10px] tabular-nums leading-tight"
            :class="activeTab === 'queue' ? 'bg-white/25 text-white' : 'bg-surface-subtle text-ink-faint'"
          >
            {{ queueTasks.length }}
          </span>
        </button>

        <button
          type="button"
          class="rounded-xl font-semibold transition cursor-pointer whitespace-nowrap inline-flex items-center justify-center gap-1"
          :class="[
            isMobileApp ? 'px-1.5 py-2 text-[12px]' : 'px-4 py-1.5 text-xs gap-1.5',
            activeTab === 'video' ? 'bg-brand text-white shadow-sm' : 'text-ink-muted hover:text-ink'
          ]"
          @click="activeTab = 'video'"
        >
          <Film class="w-3.5 h-3.5 shrink-0" />
          <span>影视缓存</span>
          <span
            class="px-1.5 py-[1px] rounded-full text-[10px] tabular-nums leading-tight"
            :class="activeTab === 'video' ? 'bg-white/25 text-white' : 'bg-surface-subtle text-ink-faint'"
          >
            {{ offlineStore.completedVideoTasks.length }}
          </span>
        </button>

        <button
          type="button"
          class="rounded-xl font-semibold transition cursor-pointer whitespace-nowrap inline-flex items-center justify-center gap-1"
          :class="[
            isMobileApp ? 'px-1.5 py-2 text-[12px]' : 'px-4 py-1.5 text-xs gap-1.5',
            activeTab === 'comic' ? 'bg-brand text-white shadow-sm' : 'text-ink-muted hover:text-ink'
          ]"
          @click="activeTab = 'comic'"
        >
          <BookOpen class="w-3.5 h-3.5 shrink-0" />
          <span>漫画缓存</span>
          <span
            class="px-1.5 py-[1px] rounded-full text-[10px] tabular-nums leading-tight"
            :class="activeTab === 'comic' ? 'bg-white/25 text-white' : 'bg-surface-subtle text-ink-faint'"
          >
            {{ offlineStore.completedComicTasks.length }}
          </span>
        </button>
      </div>

      <!-- 队列快捷操作 -->
      <div v-if="activeTab === 'queue' && queueTasks.length > 0" class="flex items-center gap-2 shrink-0">
        <button
          type="button"
          class="px-3 py-1.5 rounded-xl bg-surface-panel border border-surface-border text-xs font-medium text-ink hover:border-brand/50 cursor-pointer"
          @click="offlineStore.resumeAllWithGuard()"
        >
          全部继续
        </button>
        <button
          type="button"
          class="px-3 py-1.5 rounded-xl bg-surface-panel border border-surface-border text-xs text-ink-muted hover:text-ink cursor-pointer"
          @click="offlineStore.pauseAll('user')"
        >
          全部暂停
        </button>
      </div>
    </div>

    <!-- Tab 1: 下载队列（清晰四层信息：标题 / 集数与源 / 进度条 / 实时下载速度与分片大小） -->
    <section v-if="activeTab === 'queue'" class="space-y-2.5">
      <div
        v-if="queueTasks.length === 0"
        class="py-16 px-6 text-center rounded-2xl bg-surface-panel border border-surface-border text-xs text-ink-muted space-y-2"
      >
        <Download class="w-8 h-8 mx-auto opacity-35" />
        <p>当前没有进行中的下载任务</p>
        <p class="opacity-75">可在影视播放页/详情页或漫画详情页点击「缓存」批量加入离线队列</p>
      </div>

      <div
        v-for="task in queueTasks"
        :key="task.id"
        class="rounded-2xl bg-surface-panel border border-surface-border p-3.5 space-y-2.5"
      >
        <div class="flex items-start gap-3">
          <div class="w-12 h-[66px] rounded-xl bg-surface-subtle overflow-hidden shrink-0 flex items-center justify-center">
            <img
              v-if="resolveTaskCover(task)"
              :src="resolveTaskCover(task)"
              :alt="task.title"
              class="w-full h-full object-cover"
            />
            <Film v-else-if="task.kind === 'video'" class="w-5 h-5 text-ink-faint" />
            <BookOpen v-else class="w-5 h-5 text-ink-faint" />
          </div>

          <div class="flex-1 min-w-0 space-y-1.5">
            <!-- 第 1 行：类型徽章 + 完整作品名 + 百分比 -->
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-1.5 min-w-0">
                <span
                  class="px-1.5 py-0.5 rounded text-[10px] font-semibold shrink-0"
                  :class="task.kind === 'video' ? 'bg-brand-soft text-brand' : 'bg-emerald-500/15 text-emerald-600'"
                >
                  {{ task.kind === 'video' ? '影视' : '漫画' }}
                </span>
                <h4 class="text-[13px] sm:text-sm font-bold text-ink truncate">
                  {{ task.title }}
                </h4>
              </div>
              <span class="text-xs font-mono font-semibold text-ink-muted shrink-0 tabular-nums">
                {{ task.progress }}%
              </span>
            </div>

            <!-- 第 2 行：独立完整显示缓存第几集 / 章节名 + 来源 -->
            <div class="flex items-center justify-between gap-2 text-[11.5px]">
              <span class="text-ink font-medium truncate">
                {{ task.subTitle }}
              </span>
              <span v-if="task.sourceName" class="text-[10.5px] text-ink-faint shrink-0 max-w-[110px] truncate">
                {{ task.sourceName }}
              </span>
            </div>

            <!-- 第 3 行：进度条 -->
            <div class="w-full h-1.5 rounded-full bg-surface-subtle overflow-hidden">
              <div
                class="h-full rounded-full transition-all duration-300"
                :class="
                  task.status === 'error'
                    ? 'bg-rose-500'
                    : task.status === 'paused'
                      ? 'bg-amber-500'
                      : 'bg-brand'
                "
                :style="{ width: `${Math.max(2, task.progress)}%` }"
              />
            </div>

            <!-- 第 4 行：状态 + 实时下载速度（左侧清晰突出）与 已下大小 / 分片进度（右侧） -->
            <div class="flex items-center justify-between gap-2 text-[11px] flex-wrap">
              <span
                class="font-medium tabular-nums"
                :class="
                  task.status === 'error'
                    ? 'text-rose-500'
                    : task.status === 'downloading'
                      ? 'text-brand font-semibold'
                      : task.status === 'resolving'
                        ? 'text-amber-600'
                        : 'text-ink-muted'
                "
              >
                {{ statusLabel(task) }}
              </span>
              <span class="text-ink-muted shrink-0 tabular-nums text-[10.5px]">
                {{ formatBytes(task.downloadedBytes) }}<template v-if="task.totalItems > 0 && (task.kind === 'comic' || task.isHls)"> · {{ task.doneItems }}/{{ task.totalItems }}</template>
              </span>
            </div>
          </div>

          <!-- 右侧操作按钮 -->
          <div class="flex flex-col sm:flex-row items-center gap-1.5 shrink-0 pt-0.5">
            <button
              v-if="task.status === 'downloading' || task.status === 'queued' || task.status === 'resolving'"
              type="button"
              title="暂停"
              class="w-8 h-8 rounded-full bg-surface-subtle hover:bg-surface-hover flex items-center justify-center text-ink cursor-pointer"
              @click="offlineStore.pauseTask(task.id, 'user')"
            >
              <Pause class="w-3.5 h-3.5" />
            </button>
            <button
              v-else
              type="button"
              title="继续 / 重试"
              class="w-8 h-8 rounded-full bg-brand-soft hover:bg-brand text-brand hover:text-white flex items-center justify-center transition cursor-pointer"
              @click="offlineStore.resumeTaskWithGuard(task.id)"
            >
              <Play class="w-3.5 h-3.5 ml-0.5" />
            </button>
            <button
              type="button"
              title="删除任务"
              class="w-8 h-8 rounded-full bg-surface-subtle hover:bg-rose-500/15 text-ink-muted hover:text-rose-500 flex items-center justify-center transition cursor-pointer"
              @click="offlineStore.removeTask(task.id)"
            >
              <Trash2 class="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <!-- 失败视频任务页内快捷换源栏（流量采样超时或任何线路失败，无需返回详情页） -->
        <div
          v-if="task.kind === 'video' && task.status === 'error'"
          class="pt-2 border-t border-surface-border/70 flex items-center justify-between gap-2 flex-wrap"
        >
          <span class="text-[11px] text-amber-600 dark:text-amber-300 truncate">
            {{
              isSniffTimeoutError(task.error)
                ? '网页源嗅探超时，推荐切换直连源继续缓存'
                : '当前线路下载异常，可直接更换其他片源重试'
            }}
          </span>
          <button
            type="button"
            class="px-3 py-1 rounded-full bg-brand hover:bg-brand-hover text-white text-[11px] font-semibold inline-flex items-center gap-1 transition cursor-pointer shrink-0"
            @click="switchTargetTask = task"
          >
            <Repeat2 class="w-3.5 h-3.5" />
            <span>换源重下</span>
          </button>
        </div>
      </div>
    </section>

    <!-- Tab 2: 已缓存影视 -->
    <section v-else-if="activeTab === 'video'" class="space-y-3">
      <div
        v-if="videoGroups.length === 0"
        class="py-16 text-center rounded-2xl bg-surface-panel border border-surface-border text-xs text-ink-muted space-y-2"
      >
        <Film class="w-8 h-8 mx-auto opacity-35" />
        <p>暂无已完成的影视离线缓存</p>
      </div>

      <div
        v-for="g in videoGroups"
        :key="g.groupKey"
        class="rounded-2xl bg-surface-panel border border-surface-border overflow-hidden"
      >
        <div
          class="p-3.5 flex items-center gap-3.5 cursor-pointer hover:bg-surface-subtle/50 transition"
          @click="toggleGroup(`v:${g.groupKey}`)"
        >
          <div class="w-14 h-20 rounded-xl bg-surface-subtle overflow-hidden shrink-0">
            <img v-if="g.cover" :src="g.cover" :alt="g.title" class="w-full h-full object-cover" />
          </div>
          <div class="flex-1 min-w-0">
            <h3 class="text-sm font-bold text-ink truncate">{{ g.title }}</h3>
            <p class="text-xs text-ink-muted mt-1">
              已离线 {{ g.tasks.length }} 集 · 共 {{ formatBytes(g.totalBytes) }}
            </p>
            <p class="text-[11px] text-emerald-600 mt-0.5">断网可直接播放（含本地弹幕）</p>
          </div>
          <div class="flex items-center gap-2 shrink-0">
            <button
              type="button"
              class="px-3.5 py-1.5 rounded-full bg-brand text-white text-xs font-semibold cursor-pointer"
              @click.stop="playOfflineVideo(g.tasks[0])"
            >
              离线播放
            </button>
            <button
              type="button"
              title="删除整部缓存"
              class="w-8 h-8 rounded-full bg-surface-subtle hover:bg-rose-500/15 text-ink-muted hover:text-rose-500 flex items-center justify-center cursor-pointer"
              @click.stop="offlineStore.removeGroup('video', g.groupKey)"
            >
              <Trash2 class="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <div
          v-if="expandedGroups[`v:${g.groupKey}`] !== false"
          class="px-3.5 pb-3.5 pt-1 border-t border-surface-border/60 grid grid-cols-2 sm:grid-cols-4 gap-2"
        >
          <div
            v-for="ep in g.tasks"
            :key="ep.id"
            class="flex items-center justify-between gap-1.5 px-3 py-2 rounded-xl bg-surface-subtle hover:bg-brand-soft/60 transition group"
          >
            <button
              type="button"
              class="flex-1 min-w-0 text-left cursor-pointer"
              @click="playOfflineVideo(ep)"
            >
              <p class="text-xs font-medium text-ink truncate group-hover:text-brand">{{ ep.subTitle }}</p>
              <p class="text-[10px] text-ink-faint">{{ formatBytes(ep.downloadedBytes) }}</p>
            </button>
            <button
              type="button"
              title="删除本集"
              class="p-1 text-ink-faint hover:text-rose-500 cursor-pointer shrink-0"
              @click.stop="offlineStore.removeTask(ep.id)"
            >
              <Trash2 class="w-3 h-3" />
            </button>
          </div>
        </div>
      </div>
    </section>

    <!-- Tab 3: 已缓存漫画 -->
    <section v-else class="space-y-3">
      <div
        v-if="comicGroups.length === 0"
        class="py-16 text-center rounded-2xl bg-surface-panel border border-surface-border text-xs text-ink-muted space-y-2"
      >
        <BookOpen class="w-8 h-8 mx-auto opacity-35" />
        <p>暂无已完成的漫画离线缓存</p>
      </div>

      <div
        v-for="g in comicGroups"
        :key="g.groupKey"
        class="rounded-2xl bg-surface-panel border border-surface-border overflow-hidden"
      >
        <div
          class="p-3.5 flex items-center gap-3.5 cursor-pointer hover:bg-surface-subtle/50 transition"
          @click="toggleGroup(`c:${g.groupKey}`)"
        >
          <div class="w-14 h-20 rounded-xl bg-surface-subtle overflow-hidden shrink-0">
            <img v-if="g.cover" :src="g.cover" :alt="g.title" class="w-full h-full object-cover" />
          </div>
          <div class="flex-1 min-w-0">
            <h3 class="text-sm font-bold text-ink truncate">{{ g.title }}</h3>
            <p class="text-xs text-ink-muted mt-1">
              已离线 {{ g.tasks.length }} 话 · 共 {{ formatBytes(g.totalBytes) }} · {{ g.sourceName }}
            </p>
            <p class="text-[11px] text-emerald-600 mt-0.5">断网零等待秒开原图</p>
          </div>
          <div class="flex items-center gap-2 shrink-0">
            <button
              type="button"
              class="px-3.5 py-1.5 rounded-full bg-brand text-white text-xs font-semibold cursor-pointer"
              @click.stop="openOfflineComic(g.tasks[0])"
            >
              离线阅读
            </button>
            <button
              type="button"
              title="删除整本缓存"
              class="w-8 h-8 rounded-full bg-surface-subtle hover:bg-rose-500/15 text-ink-muted hover:text-rose-500 flex items-center justify-center cursor-pointer"
              @click.stop="offlineStore.removeGroup('comic', g.groupKey)"
            >
              <Trash2 class="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <div
          v-if="expandedGroups[`c:${g.groupKey}`] !== false"
          class="px-3.5 pb-3.5 pt-1 border-t border-surface-border/60 grid grid-cols-2 sm:grid-cols-3 gap-2"
        >
          <div
            v-for="ch in g.tasks"
            :key="ch.id"
            class="flex items-center justify-between gap-1.5 px-3 py-2 rounded-xl bg-surface-subtle hover:bg-brand-soft/60 transition group"
          >
            <button
              type="button"
              class="flex-1 min-w-0 text-left cursor-pointer"
              @click="openOfflineComic(ch)"
            >
              <p class="text-xs font-medium text-ink truncate group-hover:text-brand">{{ ch.subTitle }}</p>
              <p class="text-[10px] text-ink-faint">
                {{ ch.meta.pageCount || ch.totalItems }} 页 · {{ formatBytes(ch.downloadedBytes) }}
              </p>
            </button>
            <button
              type="button"
              title="删除本话"
              class="p-1 text-ink-faint hover:text-rose-500 cursor-pointer shrink-0"
              @click.stop="offlineStore.removeTask(ch.id)"
            >
              <Trash2 class="w-3 h-3" />
            </button>
          </div>
        </div>
      </div>
    </section>

    <!-- 失败视频任务页内换源弹窗 -->
    <OfflineSourceSwitchModal
      :visible="Boolean(switchTargetTask)"
      :task="switchTargetTask"
      @close="switchTargetTask = null"
    />
  </div>
</template>
