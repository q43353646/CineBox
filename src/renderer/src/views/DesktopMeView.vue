<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  BookMarked,
  BookOpen,
  Bookmark,
  ChevronRight,
  Clock,
  Cloud,
  Download,
  Film,
  Play,
  RefreshCw,
  Search,
  Trash2,
  X
} from 'lucide-vue-next'
import type {
  ComicBookshelfItem,
  ComicHistoryItem,
  FavoriteItem,
  WatchHistoryItem
} from '@shared/types'
import logoImg from '../assets/logo.png'
import { useAppStore } from '../stores/appStore'
import { useComicStore } from '../stores/comicStore'
import { useOfflineStore } from '../stores/offlineStore'
import { usePlayerStore } from '../stores/playerStore'
import OfflineCachePanel from '../components/OfflineCachePanel.vue'

const route = useRoute()
const router = useRouter()
const appStore = useAppStore()
const comicStore = useComicStore()
const offlineStore = useOfflineStore()
const playerStore = usePlayerStore()

type DesktopMeTab = 'videoHistory' | 'comicHistory' | 'videoFavorites' | 'comicBookshelf' | 'offline'
const validTabs: DesktopMeTab[] = ['videoHistory', 'comicHistory', 'videoFavorites', 'comicBookshelf', 'offline']
function resolveTabFromQuery(raw: unknown): DesktopMeTab {
  const s = String(raw || '') as DesktopMeTab
  return validTabs.includes(s) ? s : 'videoHistory'
}
const activeTab = ref<DesktopMeTab>(resolveTabFromQuery(route.query.tab))
const filterKeyword = ref('')
const syncing = ref(false)
const failedPosters = ref<Record<string, boolean>>({})

const tabs: Array<{ id: DesktopMeTab; label: string; count: () => number; badgeActive?: () => boolean }> = [
  { id: 'videoHistory', label: '影视历史', count: () => appStore.history.length },
  { id: 'comicHistory', label: '漫画历史', count: () => comicStore.history.length },
  { id: 'videoFavorites', label: '影视片单', count: () => appStore.favorites.length },
  { id: 'comicBookshelf', label: '漫画书架', count: () => comicStore.bookshelf.length },
  {
    id: 'offline',
    label: '离线缓存',
    count: () => offlineStore.completedCount + offlineStore.activeQueueTasks.length,
    badgeActive: () => offlineStore.runningCount > 0
  }
]

watch(
  () => route.query.tab,
  (tab) => {
    if (tab) {
      activeTab.value = resolveTabFromQuery(tab)
    }
  }
)

const totalVideoSources = computed(
  () =>
    appStore.sources.filter((s) => s.enabled).length +
    appStore.webRules.filter((r) => r.enabled).length
)

const webdavEnabled = computed(
  () => Boolean(appStore.settings?.webdav?.enabled && appStore.settings?.webdav?.serverUrl)
)

const formattedLastSync = computed(() => {
  const ts = appStore.settings?.webdav?.lastSyncedAt
  if (!ts) return '尚未同步'
  try {
    return new Date(ts).toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit'
    })
  } catch {
    return '已同步'
  }
})

function dayBucketLabel(ts: number): '今天' | '昨天' | '更早' {
  const d = new Date(ts || 0)
  const now = new Date()
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const startYesterday = startToday - 86400 * 1000
  const t = d.getTime()
  if (t >= startToday) return '今天'
  if (t >= startYesterday) return '昨天'
  return '更早'
}

function formatClock(ts: number): string {
  try {
    const d = new Date(ts || 0)
    const bucket = dayBucketLabel(ts)
    const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
    if (bucket === '今天') return `今天 ${hm}`
    if (bucket === '昨天') return `昨天 ${hm}`
    return `${d.getMonth() + 1}-${d.getDate()} ${hm}`
  } catch {
    return ''
  }
}

function formatDuration(sec?: number): string {
  const s = Math.max(0, Math.floor(sec || 0))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const r = s % 60
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
}

const cleanKw = computed(() => filterKeyword.value.trim().toLowerCase())

const groupedVideoHistory = computed(() => {
  const filtered = appStore.history.filter(
    (h) => !cleanKw.value || h.title.toLowerCase().includes(cleanKw.value)
  )
  const buckets: Record<'今天' | '昨天' | '更早', WatchHistoryItem[]> = {
    今天: [],
    昨天: [],
    更早: []
  }
  for (const h of filtered) {
    buckets[dayBucketLabel(h.updatedAt)].push(h)
  }
  return (['今天', '昨天', '更早'] as const)
    .map((label) => ({ label, items: buckets[label] }))
    .filter((g) => g.items.length > 0)
})

const groupedComicHistory = computed(() => {
  const filtered = comicStore.history.filter(
    (h) => !cleanKw.value || h.title.toLowerCase().includes(cleanKw.value)
  )
  const buckets: Record<'今天' | '昨天' | '更早', ComicHistoryItem[]> = {
    今天: [],
    昨天: [],
    更早: []
  }
  for (const h of filtered) {
    buckets[dayBucketLabel(h.updatedAt)].push(h)
  }
  return (['今天', '昨天', '更早'] as const)
    .map((label) => ({ label, items: buckets[label] }))
    .filter((g) => g.items.length > 0)
})

const filteredVideoFavorites = computed(() =>
  appStore.favorites.filter(
    (f) => !cleanKw.value || f.title.toLowerCase().includes(cleanKw.value)
  )
)

const filteredComicBookshelf = computed(() =>
  comicStore.bookshelf.filter(
    (b) => !cleanKw.value || b.title.toLowerCase().includes(cleanKw.value)
  )
)

function resolveComicCover(item: { cover: string; sourceId: string; coverReferer?: string }): string {
  return comicStore.resolveCoverUrl(item.cover, item.sourceId, item.coverReferer)
}

function findComicHistoryForShelf(item: ComicBookshelfItem): ComicHistoryItem | undefined {
  return comicStore.history.find(
    (h) => (h.sourceId === item.sourceId && h.comicId === item.comicId) || h.key === item.key
  )
}

function formatComicPageBadge(h: ComicHistoryItem): string {
  const p = (h.pageIndex || 0) + 1
  if (h.totalPages && h.totalPages > 0) {
    return `第 ${Math.min(p, h.totalPages)}/${h.totalPages} 页`
  }
  return `第 ${p} 页`
}

async function handleSyncAction() {
  if (!webdavEnabled.value) {
    router.push({ path: '/settings', query: { section: 'sync', open: 'server' } })
    return
  }
  syncing.value = true
  try {
    const res = await window.cinebox.syncWebDav('all')
    if (res.ok) {
      await Promise.all([appStore.reloadAfterSync(), comicStore.reloadAfterSync()])
      appStore.showToast('云盘双向同步完成（影视 + 漫画）', 'success')
    } else {
      appStore.showToast(res.message || '同步失败', 'error')
    }
  } finally {
    syncing.value = false
  }
}

function resumeVideo(h: WatchHistoryItem) {
  playerStore.openFromMedia(
    {
      id: h.key,
      title: h.title,
      poster: h.poster,
      year: h.year,
      typeName: h.typeName,
      doubanId: h.doubanId
    },
    {
      initialSourceId: h.sourceId,
      initialEpisodeIndex: h.episodeIndex,
      initialEpisodeName: h.episodeName,
      initialPositionSec: h.positionSec
    }
  )
  router.push('/player')
}

function openVideoFavorite(f: FavoriteItem) {
  playerStore.openDetail({
    id: f.key,
    title: f.title,
    poster: f.poster,
    year: f.year,
    rating: f.rating,
    typeName: f.typeName,
    remarks: f.remarks,
    doubanId: f.doubanId
  })
  router.push('/detail')
}

function resumeComic(h: ComicHistoryItem) {
  router.push({
    path: '/comic/reader',
    query: {
      sourceId: h.sourceId,
      comicId: h.comicId,
      chapterIndex: String(h.chapterIndex),
      pageIndex: String(h.pageIndex || 0)
    }
  })
}

function openComicDetailFromShelf(item: ComicBookshelfItem) {
  router.push({
    path: '/comic/detail',
    query: {
      sourceId: item.sourceId,
      comicId: item.comicId,
      title: item.title,
      cover: item.cover,
      coverReferer: item.coverReferer || ''
    }
  })
}

function resumeComicFromShelf(item: ComicBookshelfItem) {
  const hit = findComicHistoryForShelf(item)
  if (hit) {
    resumeComic(hit)
    return
  }
  openComicDetailFromShelf(item)
}

async function clearCurrentHistory() {
  if (activeTab.value === 'videoHistory') {
    await appStore.clearHistory()
    appStore.showToast('已清空影视观看历史', 'success')
  } else if (activeTab.value === 'comicHistory') {
    await comicStore.clearHistory()
    appStore.showToast('已清空漫画阅读历史', 'success')
  }
}

onMounted(() => {
  comicStore.init()
  void offlineStore.init()
  void offlineStore.refresh()
})
</script>

<template>
  <div class="h-full overflow-y-auto bg-surface-bg px-6 lg:px-9 py-6">
    <div class="max-w-6xl mx-auto space-y-6 pb-12">
      <!-- 顶部 B 站 PC 端同款左右双卡：左个人概览与统计 + 右多设备同步卡 -->
      <section class="flex flex-col md:flex-row items-stretch gap-4">
        <!-- 左侧宽卡 -->
        <div
          class="flex-1 min-w-0 rounded-2xl bg-surface-panel border border-surface-border/80 px-6 py-5 flex items-center justify-between gap-6 shadow-soft"
        >
          <div class="flex items-center gap-4 min-w-0">
            <div class="relative shrink-0">
              <img
                :src="logoImg"
                alt="CineBox"
                class="w-14 h-14 rounded-2xl object-cover ring-2 ring-brand/25 shadow-soft"
              />
              <span
                class="absolute -bottom-1 -right-1 px-1.5 py-[1px] rounded-md bg-brand text-white text-[9px] font-bold"
              >
                PRO
              </span>
            </div>
            <div class="min-w-0">
              <div class="flex items-center gap-2.5">
                <h1 class="text-lg font-bold text-ink truncate">CineBox 个人空间</h1>
                <span class="px-2 py-0.5 rounded-full bg-brand-soft text-brand text-[11px] font-mono font-semibold">
                  v{{ appStore.version }}
                </span>
              </div>
              <p class="text-xs text-ink-muted mt-1 truncate">
                已启用影视 {{ totalVideoSources }} 源 · 漫画 {{ comicStore.enabledSources.length }} / {{ comicStore.sources.length }} 图源
              </p>
            </div>
          </div>

          <!-- 四栏统计数字（含离线缓存快捷直达） -->
          <div class="flex items-center gap-6 shrink-0">
            <button
              type="button"
              class="text-center group cursor-pointer relative"
              @click="activeTab = 'offline'"
            >
              <p class="text-lg font-bold text-ink group-hover:text-brand transition tabular-nums inline-flex items-center gap-1">
                <Download class="w-4 h-4 text-brand" />
                <span>{{ offlineStore.completedCount }}</span>
              </p>
              <p class="text-xs text-ink-muted mt-0.5">
                离线缓存{{ offlineStore.runningCount > 0 ? ` · ${offlineStore.runningCount}进行` : '' }}
              </p>
            </button>
            <button
              type="button"
              class="text-center group cursor-pointer"
              @click="activeTab = 'videoFavorites'"
            >
              <p class="text-lg font-bold text-ink group-hover:text-brand transition tabular-nums">
                {{ appStore.favorites.length }}
              </p>
              <p class="text-xs text-ink-muted mt-0.5">影视片单</p>
            </button>
            <button
              type="button"
              class="text-center group cursor-pointer"
              @click="activeTab = 'comicBookshelf'"
            >
              <p class="text-lg font-bold text-ink group-hover:text-brand transition tabular-nums">
                {{ comicStore.bookshelf.length }}
              </p>
              <p class="text-xs text-ink-muted mt-0.5">漫画书架</p>
            </button>
            <button
              type="button"
              class="text-center group cursor-pointer"
              @click="activeTab = 'videoHistory'"
            >
              <p class="text-lg font-bold text-ink group-hover:text-brand transition tabular-nums">
                {{ appStore.history.length + comicStore.history.length }}
              </p>
              <p class="text-xs text-ink-muted mt-0.5">总历史</p>
            </button>
          </div>
        </div>

        <!-- 右侧窄卡：多设备云盘同步（替代 B 站右侧大会员卡位置） -->
        <div
          class="w-full md:w-[270px] lg:w-[300px] shrink-0 rounded-2xl bg-gradient-to-br from-brand-soft/95 via-brand-soft/55 to-surface-panel border border-brand/25 px-5 py-4 flex flex-col justify-between gap-2.5 shadow-soft cursor-pointer hover:border-brand/55 transition"
          @click="router.push({ path: '/settings', query: { section: 'sync', open: 'server' } })"
        >
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2 text-brand font-bold text-sm">
              <Cloud class="w-4 h-4" />
              <span>多设备云盘同步</span>
            </div>
            <ChevronRight class="w-4 h-4 text-brand/70" />
          </div>
          <p class="text-xs text-ink-muted leading-relaxed">
            {{
              webdavEnabled
                ? `已连接云盘 · 上次同步 ${formattedLastSync}`
                : '配置个人云盘，在 PC 与手机间同步片单、书架与阅读页码'
            }}
          </p>
          <div class="flex items-center justify-end">
            <button
              type="button"
              :disabled="syncing"
              class="px-3.5 py-1 rounded-full bg-brand hover:bg-brand-hover text-white text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer"
              @click.stop="handleSyncAction"
            >
              <RefreshCw v-if="syncing" class="w-3 h-3 animate-spin" />
              <span>{{ webdavEnabled ? '立即同步' : '去配置' }}</span>
            </button>
          </div>
        </div>
      </section>

      <!-- B 站风水平 4-Tab 栏 + 右侧局部搜索框 & 清空按钮 -->
      <section class="flex flex-wrap items-center justify-between gap-4 border-b border-surface-border pb-3">
        <nav class="flex items-center gap-6">
          <button
            v-for="t in tabs"
            :key="t.id"
            type="button"
            class="relative pb-2 text-[15px] transition cursor-pointer inline-flex items-center gap-1.5"
            :class="
              activeTab === t.id
                ? 'text-brand font-bold'
                : 'text-ink-muted hover:text-ink font-medium'
            "
            @click="activeTab = t.id"
          >
            <span>{{ t.label }}</span>
            <span
              class="text-[11px] px-1.5 py-0.5 rounded-full tabular-nums"
              :class="
                t.badgeActive?.()
                  ? 'bg-brand text-white font-semibold'
                  : activeTab === t.id
                    ? 'bg-brand-soft text-brand'
                    : 'bg-surface-subtle text-ink-faint'
              "
            >
              {{ t.count() }}
            </span>
            <span
              v-if="activeTab === t.id"
              class="absolute left-0 right-0 -bottom-[13px] h-[3px] rounded-full bg-brand"
            />
          </button>
        </nav>

        <div class="flex items-center gap-2.5">
          <div class="relative w-56">
            <Search class="w-3.5 h-3.5 text-ink-faint absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              v-model="filterKeyword"
              type="text"
              placeholder="筛选当前列表..."
              class="w-full h-8 pl-8 pr-7 rounded-full bg-surface-panel border border-surface-border text-xs text-ink placeholder-ink-faint outline-none focus:border-brand transition"
            />
            <button
              v-if="filterKeyword"
              type="button"
              class="w-5 h-5 rounded-full flex items-center justify-center text-ink-faint hover:text-ink absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer"
              @click="filterKeyword = ''"
            >
              <X class="w-3 h-3" />
            </button>
          </div>

          <button
            v-if="
              (activeTab === 'videoHistory' && appStore.history.length > 0) ||
              (activeTab === 'comicHistory' && comicStore.history.length > 0)
            "
            type="button"
            class="h-8 px-3 rounded-full bg-surface-panel border border-surface-border hover:border-rose-400 hover:text-rose-500 text-xs text-ink-muted inline-flex items-center gap-1.5 transition cursor-pointer"
            @click="clearCurrentHistory"
          >
            <Trash2 class="w-3.5 h-3.5" />
            <span>清空历史</span>
          </button>
        </div>
      </section>

      <!-- Tab 1：影视历史（按今天/昨天/更早分组） -->
      <section v-if="activeTab === 'videoHistory'" class="space-y-6">
        <template v-if="groupedVideoHistory.length > 0">
          <div v-for="group in groupedVideoHistory" :key="group.label" class="space-y-3">
            <h2 class="text-xs font-semibold text-ink-muted">{{ group.label }}</h2>
            <div class="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
              <article
                v-for="h in group.items"
                :key="h.key"
                class="group rounded-2xl bg-surface-panel border border-surface-border/75 hover:border-brand/55 overflow-hidden shadow-soft transition cursor-pointer flex flex-col"
                @click="resumeVideo(h)"
              >
                <div class="relative aspect-[16/10] bg-surface-subtle overflow-hidden">
                  <img
                    v-if="h.poster && !failedPosters[h.key]"
                    :src="h.poster"
                    :alt="h.title"
                    loading="lazy"
                    class="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
                    @error="failedPosters[h.key] = true"
                  />
                  <div v-else class="w-full h-full flex items-center justify-center text-ink-faint">
                    <Film class="w-8 h-8 opacity-40" />
                  </div>

                  <button
                    type="button"
                    title="删除记录"
                    class="absolute top-2 right-2 w-7 h-7 rounded-full bg-black/60 hover:bg-rose-500 text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition cursor-pointer"
                    @click.stop="appStore.removeHistory(h.key)"
                  >
                    <Trash2 class="w-3.5 h-3.5" />
                  </button>

                  <div
                    class="absolute inset-x-0 bottom-0 px-2.5 pt-6 pb-2 bg-gradient-to-t from-black/85 via-black/45 to-transparent flex items-center justify-between text-[11px] text-white/95"
                  >
                    <span class="inline-flex items-center gap-1 truncate">
                      <Clock class="w-3 h-3 shrink-0" />
                      {{ formatClock(h.updatedAt) }}
                    </span>
                    <span class="font-mono shrink-0">
                      {{ formatDuration(h.positionSec)
                      }}{{ h.durationSec > 0 ? `/${formatDuration(h.durationSec)}` : '' }}
                    </span>
                  </div>

                  <!-- 底部播放进度红/绿条 -->
                  <div v-if="h.durationSec > 0" class="absolute inset-x-0 bottom-0 h-[3px] bg-white/25">
                    <div
                      class="h-full bg-brand"
                      :style="{ width: `${Math.min(100, Math.round((h.positionSec / h.durationSec) * 100))}%` }"
                    />
                  </div>
                </div>

                <div class="p-3 space-y-1">
                  <h3 class="text-sm font-semibold text-ink line-clamp-1 group-hover:text-brand transition">
                    {{ h.title }}
                  </h3>
                  <p class="text-xs text-ink-muted truncate">
                    {{ h.episodeName }} · {{ h.sourceName }}
                  </p>
                </div>
              </article>
            </div>
          </div>
        </template>

        <div v-else class="py-16 flex flex-col items-center justify-center text-center space-y-2.5 text-ink-muted">
          <Film class="w-10 h-10 text-brand/40" />
          <p class="text-sm font-medium text-ink">暂无影视观看历史</p>
          <button
            type="button"
            class="px-4 py-1.5 rounded-full bg-brand text-white text-xs font-semibold cursor-pointer"
            @click="router.push('/')"
          >
            去逛影视
          </button>
        </div>
      </section>

      <!-- Tab 2：漫画历史（按今天/昨天/更早分组，展示精确章节 + 第 X/Y 页） -->
      <section v-else-if="activeTab === 'comicHistory'" class="space-y-6">
        <template v-if="groupedComicHistory.length > 0">
          <div v-for="group in groupedComicHistory" :key="group.label" class="space-y-3">
            <h2 class="text-xs font-semibold text-ink-muted">{{ group.label }}</h2>
            <div class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
              <article
                v-for="h in group.items"
                :key="h.key"
                class="group rounded-2xl bg-surface-panel border border-surface-border/75 hover:border-brand/55 overflow-hidden shadow-soft transition cursor-pointer flex flex-col"
                @click="resumeComic(h)"
              >
                <div class="relative aspect-[3/4] bg-surface-subtle overflow-hidden">
                  <img
                    v-if="h.cover"
                    :src="resolveComicCover(h)"
                    :alt="h.title"
                    loading="lazy"
                    class="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
                  />
                  <div v-else class="w-full h-full flex items-center justify-center text-ink-faint">
                    <BookOpen class="w-8 h-8 opacity-40" />
                  </div>

                  <span class="absolute top-2 left-2 px-2 py-0.5 rounded-full bg-black/60 backdrop-blur-sm text-white text-[10px]">
                    {{ h.sourceName }}
                  </span>

                  <button
                    type="button"
                    title="删除记录"
                    class="absolute top-2 right-2 w-7 h-7 rounded-full bg-black/60 hover:bg-rose-500 text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition cursor-pointer"
                    @click.stop="comicStore.removeHistory(h.key)"
                  >
                    <Trash2 class="w-3.5 h-3.5" />
                  </button>

                  <div class="absolute inset-x-0 bottom-0 px-2.5 pt-6 pb-2 bg-gradient-to-t from-black/85 via-black/45 to-transparent text-[11px] text-white/95">
                    <p class="truncate font-medium">{{ formatComicPageBadge(h) }}</p>
                    <p class="text-[10px] text-white/75 truncate">{{ formatClock(h.updatedAt) }}</p>
                  </div>
                </div>

                <div class="p-3 space-y-1">
                  <h3 class="text-sm font-semibold text-ink line-clamp-1 group-hover:text-brand transition">
                    {{ h.title }}
                  </h3>
                  <p class="text-xs text-brand truncate">
                    {{ h.chapterTitle || `第 ${h.chapterIndex + 1} 话` }}
                  </p>
                </div>
              </article>
            </div>
          </div>
        </template>

        <div v-else class="py-16 flex flex-col items-center justify-center text-center space-y-2.5 text-ink-muted">
          <BookOpen class="w-10 h-10 text-brand/40" />
          <p class="text-sm font-medium text-ink">暂无漫画阅读历史</p>
          <button
            type="button"
            class="px-4 py-1.5 rounded-full bg-brand text-white text-xs font-semibold cursor-pointer"
            @click="router.push('/comic')"
          >
            去逛漫库
          </button>
        </div>
      </section>

      <!-- Tab 3：影视片单 -->
      <section v-else-if="activeTab === 'videoFavorites'">
        <div
          v-if="filteredVideoFavorites.length > 0"
          class="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-4"
        >
          <article
            v-for="f in filteredVideoFavorites"
            :key="f.key"
            class="group flex flex-col cursor-pointer"
            @click="openVideoFavorite(f)"
          >
            <div class="relative aspect-[3/4] rounded-2xl overflow-hidden bg-surface-subtle border border-surface-border/70 shadow-soft">
              <img
                v-if="f.poster"
                :src="f.poster"
                :alt="f.title"
                loading="lazy"
                class="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
              />
              <button
                type="button"
                title="移出片单"
                class="absolute top-2 right-2 w-7 h-7 rounded-full bg-black/60 hover:bg-rose-500 text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition cursor-pointer"
                @click.stop="
                  appStore.toggleFavorite({
                    key: f.key,
                    title: f.title,
                    poster: f.poster,
                    year: f.year,
                    rating: f.rating,
                    typeName: f.typeName,
                    remarks: f.remarks,
                    doubanId: f.doubanId
                  })
                "
              >
                <Trash2 class="w-3.5 h-3.5" />
              </button>
              <div
                v-if="f.remarks || f.rating"
                class="absolute inset-x-0 bottom-0 px-2 pt-5 pb-1.5 bg-gradient-to-t from-black/85 to-transparent"
              >
                <p class="text-[11px] text-white/95 truncate">{{ f.remarks || `豆瓣 ${f.rating}` }}</p>
              </div>
            </div>
            <h3 class="mt-2 text-xs font-semibold text-ink truncate group-hover:text-brand">{{ f.title }}</h3>
            <p class="text-[11px] text-ink-muted truncate">{{ f.year || f.typeName || '收藏影片' }}</p>
          </article>
        </div>

        <div v-else class="py-16 flex flex-col items-center justify-center text-center space-y-2.5 text-ink-muted">
          <Bookmark class="w-10 h-10 text-brand/40" />
          <p class="text-sm font-medium text-ink">影视片单还是空的</p>
          <button
            type="button"
            class="px-4 py-1.5 rounded-full bg-brand text-white text-xs font-semibold cursor-pointer"
            @click="router.push('/')"
          >
            去发现好片
          </button>
        </div>
      </section>

      <!-- Tab 4：漫画书架 -->
      <section v-else-if="activeTab === 'comicBookshelf'">
        <div
          v-if="filteredComicBookshelf.length > 0"
          class="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-4"
        >
          <article
            v-for="item in filteredComicBookshelf"
            :key="item.key"
            class="group flex flex-col cursor-pointer"
            @click="openComicDetailFromShelf(item)"
          >
            <div class="relative aspect-[3/4] rounded-2xl overflow-hidden bg-surface-subtle border border-surface-border/70 shadow-soft">
              <img
                v-if="item.cover"
                :src="resolveComicCover(item)"
                :alt="item.title"
                loading="lazy"
                class="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
              />
              <span class="absolute top-2 left-2 px-2 py-0.5 rounded-full bg-black/60 text-white text-[10px] max-w-[70%] truncate">
                {{ item.sourceName }}
              </span>
              <button
                type="button"
                title="移出书架"
                class="absolute top-2 right-2 w-7 h-7 rounded-full bg-black/60 hover:bg-rose-500 text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition cursor-pointer"
                @click.stop="
                  comicStore.toggleBookshelf({
                    key: item.key,
                    sourceId: item.sourceId,
                    sourceName: item.sourceName,
                    comicId: item.comicId,
                    title: item.title,
                    cover: item.cover,
                    coverReferer: item.coverReferer,
                    author: item.author,
                    latestChapter: item.latestChapter
                  })
                "
              >
                <Trash2 class="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                title="直接续读"
                class="absolute bottom-2 right-2 w-8 h-8 rounded-full bg-brand hover:bg-brand-hover text-white flex items-center justify-center opacity-0 group-hover:opacity-100 shadow-md transition cursor-pointer"
                @click.stop="resumeComicFromShelf(item)"
              >
                <Play class="w-3.5 h-3.5 fill-current" />
              </button>
              <div class="absolute inset-x-0 bottom-0 px-2 pt-5 pb-1.5 bg-gradient-to-t from-black/85 to-transparent">
                <p class="text-[11px] text-white/95 truncate">
                  <template v-if="findComicHistoryForShelf(item)">
                    {{ findComicHistoryForShelf(item)!.chapterTitle }} · {{ formatComicPageBadge(findComicHistoryForShelf(item)!) }}
                  </template>
                  <template v-else>
                    {{ item.latestChapter || '未开始阅读' }}
                  </template>
                </p>
              </div>
            </div>
            <h3 class="mt-2 text-xs font-semibold text-ink truncate group-hover:text-brand">{{ item.title }}</h3>
            <p class="text-[11px] text-ink-muted truncate">{{ item.author || item.sourceName }}</p>
          </article>
        </div>

        <div v-else class="py-16 flex flex-col items-center justify-center text-center space-y-2.5 text-ink-muted">
          <BookMarked class="w-10 h-10 text-brand/40" />
          <p class="text-sm font-medium text-ink">漫画书架还是空的</p>
          <button
            type="button"
            class="px-4 py-1.5 rounded-full bg-brand text-white text-xs font-semibold cursor-pointer"
            @click="router.push('/comic')"
          >
            去逛漫库
          </button>
        </div>
      </section>

      <!-- Tab 5：离线缓存（内嵌完整缓存管理 + 自定义目录迁移，无流量概念） -->
      <section v-else-if="activeTab === 'offline'">
        <OfflineCachePanel embedded :filter-keyword="filterKeyword" />
      </section>
    </div>
  </div>
</template>
