<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import {
  BookMarked,
  BookOpen,
  Bookmark,
  ChevronRight,
  Clock,
  Cloud,
  Download,
  Film,
  History,
  Layers,
  Moon,
  Palette,
  Play,
  RefreshCw,
  Settings,
  Sparkles,
  Sun
} from 'lucide-vue-next'
import type { ComicBookshelfItem, FavoriteItem, WatchHistoryItem } from '@shared/types'
import logoImg from '../assets/logo.png'
import { isMobileApp } from '../bridge/env'
import { launchMobileNativePlayback } from '../bridge/mobilePlayerLauncher'
import { useAppStore } from '../stores/appStore'
import { useComicStore } from '../stores/comicStore'
import { useOfflineStore } from '../stores/offlineStore'
import { usePlayerStore } from '../stores/playerStore'

const DesktopMeView = defineAsyncComponent(() => import('./DesktopMeView.vue'))

const router = useRouter()
const appStore = useAppStore()
const comicStore = useComicStore()
const offlineStore = useOfflineStore()
const playerStore = usePlayerStore()
const checkingUpdate = ref(false)
const syncing = ref(false)

const totalVideoSourceCount = computed(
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

const totalHistoryCount = computed(
  () => appStore.history.length + comicStore.history.length
)

const previewComicShelf = computed(() => comicStore.bookshelf.slice(0, 10))
const previewComicHistory = computed(() => comicStore.history.slice(0, 10))

const videoShowcaseMode = computed<'favorites' | 'history'>(() =>
  appStore.favorites.length > 0 ? 'favorites' : 'history'
)
const previewFavorites = computed(() => appStore.favorites.slice(0, 10))
const previewWatchHistory = computed(() => appStore.history.slice(0, 10))

function resolveComicCover(item: { cover: string; sourceId: string; coverReferer?: string }): string {
  return comicStore.resolveCoverUrl(item.cover, item.sourceId, item.coverReferer)
}

function findComicProgress(item: ComicBookshelfItem): string {
  const hit = comicStore.history.find(
    (h) => (h.sourceId === item.sourceId && h.comicId === item.comicId) || h.key === item.key
  )
  if (hit) {
    const p = (hit.pageIndex || 0) + 1
    const pagePart = hit.totalPages ? `${Math.min(p, hit.totalPages)}/${hit.totalPages}页` : `${p}页`
    return `${hit.chapterTitle || `第${hit.chapterIndex + 1}话`} · ${pagePart}`
  }
  return item.latestChapter || '未开始'
}

function openSyncDirect() {
  router.push({ path: '/settings', query: { section: 'sync', open: 'server' } })
}

async function handleSyncBannerAction() {
  if (!webdavEnabled.value) {
    openSyncDirect()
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

function openComicItem(item: { sourceId: string; comicId: string; title: string; cover: string; coverReferer?: string }) {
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
  const hit = comicStore.history.find(
    (h) => (h.sourceId === item.sourceId && h.comicId === item.comicId) || h.key === item.key
  )
  if (hit) {
    router.push({
      path: '/comic/reader',
      query: {
        sourceId: hit.sourceId,
        comicId: hit.comicId,
        chapterIndex: String(hit.chapterIndex),
        pageIndex: String(hit.pageIndex || 0)
      }
    })
    return
  }
  openComicItem(item)
}

function openFavoriteVideo(f: FavoriteItem) {
  const media = {
    id: f.key,
    title: f.title,
    poster: f.poster,
    year: f.year,
    rating: f.rating,
    typeName: f.typeName,
    remarks: f.remarks,
    doubanId: f.doubanId
  }
  if (isMobileApp) {
    launchMobileNativePlayback(media)
    return
  }
  playerStore.openDetail(media)
  router.push('/detail')
}

function resumeWatchHistory(h: WatchHistoryItem) {
  const media = {
    id: h.key,
    title: h.title,
    poster: h.poster,
    year: h.year,
    typeName: h.typeName,
    doubanId: h.doubanId
  }
  const opts = {
    initialSourceId: h.sourceId,
    initialEpisodeIndex: h.episodeIndex,
    initialEpisodeName: h.episodeName,
    initialPositionSec: h.positionSec
  }
  if (isMobileApp) {
    launchMobileNativePlayback(media, opts)
    return
  }
  playerStore.openFromMedia(media, opts)
  router.push('/player')
}

async function checkUpdate() {
  checkingUpdate.value = true
  try {
    await appStore.checkUpdate(false)
  } finally {
    checkingUpdate.value = false
  }
}

onMounted(() => {
  comicStore.init()
})
</script>

<template>
  <!-- PC 桌面端渲染专属 B 站风宽屏「我的」空间，彻底脱离移动端布局 -->
  <DesktopMeView v-if="!isMobileApp" />

  <div v-else class="h-full overflow-y-auto bg-surface-bg">
    <div
      class="mx-auto space-y-3.5 pb-10"
      :class="isMobileApp ? 'max-w-2xl px-3.5 py-3' : 'max-w-4xl px-6 py-5 space-y-4'"
    >
      <!-- 1. 仿 B 站紧凑头部 + 三栏数字统计 -->
      <section
        class="rounded-3xl bg-surface-panel border border-surface-border/75 p-4 shadow-soft space-y-3.5"
      >
        <div class="flex items-center justify-between gap-3">
          <div class="flex items-center gap-3 min-w-0">
            <div class="relative shrink-0">
              <img
                :src="logoImg"
                alt="CineBox"
                class="w-12 h-12 rounded-2xl object-cover ring-2 ring-brand/25 shadow-soft"
              />
              <span
                class="absolute -bottom-1 -right-1 px-1.5 py-[1px] rounded-md bg-brand text-white text-[9px] font-bold"
              >
                PRO
              </span>
            </div>
            <div class="min-w-0">
              <div class="flex items-center gap-2">
                <h1 class="text-base sm:text-lg font-bold text-ink truncate">CineBox</h1>
                <span class="px-2 py-0.5 rounded-full bg-brand-soft text-brand text-[10.5px] font-mono font-semibold">
                  v{{ appStore.version }}
                </span>
              </div>
              <p class="text-[11.5px] text-ink-muted mt-0.5 truncate">
                影视 {{ totalVideoSourceCount }} 源 · 漫画 {{ comicStore.enabledSources.length }} 源 · 纯净追剧追漫
              </p>
            </div>
          </div>

          <!-- 右上角快捷操作（主题 + 设置） -->
          <div class="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              :title="appStore.themeMode === 'dark' ? '切浅色' : '切深色'"
              class="w-9 h-9 rounded-2xl bg-surface-bg border border-surface-border/80 flex items-center justify-center text-ink-muted hover:text-brand active:scale-95 transition cursor-pointer"
              @click="appStore.toggleTheme()"
            >
              <Sun v-if="appStore.themeMode === 'dark'" class="w-4 h-4 text-brand-gold" />
              <Moon v-else class="w-4 h-4" />
            </button>
            <button
              type="button"
              title="全部设置"
              class="w-9 h-9 rounded-2xl bg-surface-bg border border-surface-border/80 flex items-center justify-center text-ink-muted hover:text-brand active:scale-95 transition cursor-pointer"
              @click="router.push('/settings')"
            >
              <Settings class="w-4 h-4" />
            </button>
          </div>
        </div>

        <!-- 三栏数据概览（B 站统计风） -->
        <div class="grid grid-cols-3 divide-x divide-surface-border/70 pt-1">
          <button
            type="button"
            class="flex flex-col items-center py-1 hover:text-brand transition cursor-pointer"
            @click="router.push({ path: '/library', query: { tab: 'favorites' } })"
          >
            <span class="text-base font-bold text-ink tabular-nums">{{ appStore.favorites.length }}</span>
            <span class="text-[11px] text-ink-muted mt-0.5">影视片单</span>
          </button>
          <button
            type="button"
            class="flex flex-col items-center py-1 hover:text-brand transition cursor-pointer"
            @click="router.push({ path: '/comic/library', query: { tab: 'bookshelf' } })"
          >
            <span class="text-base font-bold text-ink tabular-nums">{{ comicStore.bookshelf.length }}</span>
            <span class="text-[11px] text-ink-muted mt-0.5">漫画书架</span>
          </button>
          <button
            type="button"
            class="flex flex-col items-center py-1 hover:text-brand transition cursor-pointer"
            @click="router.push({ path: '/library', query: { tab: 'history' } })"
          >
            <span class="text-base font-bold text-ink tabular-nums">{{ totalHistoryCount }}</span>
            <span class="text-[11px] text-ink-muted mt-0.5">历史足迹</span>
          </button>
        </div>
      </section>

      <!-- 2. 多设备云盘同步高亮横幅（点击一步直达配置表单，不绕弯） -->
      <section
        class="rounded-2xl bg-gradient-to-r from-brand-soft/90 via-brand-soft/60 to-surface-panel border border-brand/25 px-4 py-3 flex items-center justify-between gap-3 cursor-pointer"
        @click="openSyncDirect"
      >
        <div class="flex items-center gap-3 min-w-0">
          <div class="w-9 h-9 rounded-xl bg-brand/15 text-brand flex items-center justify-center shrink-0">
            <Cloud class="w-5 h-5" />
          </div>
          <div class="min-w-0">
            <p class="text-[13px] font-bold text-ink truncate">多设备云盘同步</p>
            <p class="text-[11px] text-ink-muted truncate">
              {{
                webdavEnabled
                  ? `已启用 · 上次同步 ${formattedLastSync} · 影视与漫画自动接续`
                  : '一键连接个人云盘，PC 与手机进度/书架无缝同步'
              }}
            </p>
          </div>
        </div>
        <button
          type="button"
          :disabled="syncing"
          class="px-3.5 py-1.5 rounded-full bg-brand hover:bg-brand-hover text-white text-xs font-semibold shrink-0 shadow-soft transition cursor-pointer"
          @click.stop="handleSyncBannerAction"
        >
          <RefreshCw v-if="syncing" class="w-3.5 h-3.5 animate-spin inline mr-1" />
          <span>{{ webdavEnabled ? '立即同步' : '去配置' }}</span>
        </button>
      </section>

      <!-- 3. 核心四宫格入口（B 站金刚区图标排布，告别单调长列表） -->
      <section class="rounded-3xl bg-surface-panel border border-surface-border/75 px-2 py-3.5 shadow-soft">
        <div class="grid grid-cols-4 gap-1">
          <button
            type="button"
            class="flex flex-col items-center gap-1.5 py-1.5 rounded-2xl hover:bg-surface-subtle/80 active:scale-95 transition cursor-pointer"
            @click="router.push({ path: '/library', query: { tab: 'favorites' } })"
          >
            <div class="w-10 h-10 rounded-2xl bg-emerald-500/15 text-brand flex items-center justify-center">
              <Bookmark class="w-5 h-5" />
            </div>
            <span class="text-[11.5px] font-medium text-ink">影视片单</span>
          </button>

          <button
            type="button"
            class="flex flex-col items-center gap-1.5 py-1.5 rounded-2xl hover:bg-surface-subtle/80 active:scale-95 transition cursor-pointer"
            @click="router.push({ path: '/comic/library', query: { tab: 'bookshelf' } })"
          >
            <div class="w-10 h-10 rounded-2xl bg-teal-500/15 text-teal-600 dark:text-teal-300 flex items-center justify-center">
              <BookMarked class="w-5 h-5" />
            </div>
            <span class="text-[11.5px] font-medium text-ink">漫画书架</span>
          </button>

          <button
            type="button"
            class="flex flex-col items-center gap-1.5 py-1.5 rounded-2xl hover:bg-surface-subtle/80 active:scale-95 transition cursor-pointer"
            @click="router.push({ path: '/library', query: { tab: 'history' } })"
          >
            <div class="w-10 h-10 rounded-2xl bg-sky-500/15 text-sky-600 dark:text-sky-300 flex items-center justify-center">
              <Clock class="w-5 h-5" />
            </div>
            <span class="text-[11.5px] font-medium text-ink">观看记录</span>
          </button>

          <button
            type="button"
            class="flex flex-col items-center gap-1.5 py-1.5 rounded-2xl hover:bg-surface-subtle/80 active:scale-95 transition cursor-pointer"
            @click="router.push({ path: '/comic/library', query: { tab: 'history' } })"
          >
            <div class="w-10 h-10 rounded-2xl bg-amber-500/15 text-amber-600 dark:text-amber-300 flex items-center justify-center">
              <History class="w-5 h-5" />
            </div>
            <span class="text-[11.5px] font-medium text-ink">阅读记录</span>
          </button>
        </div>
      </section>

      <!-- 3.5 离线缓存快捷入口卡 -->
      <section
        class="rounded-3xl bg-surface-panel border border-surface-border/75 px-4 py-3 flex items-center justify-between gap-3 shadow-soft cursor-pointer active:scale-[0.99] transition"
        @click="router.push('/offline')"
      >
        <div class="flex items-center gap-3 min-w-0">
          <div class="w-10 h-10 rounded-2xl bg-brand-soft text-brand flex items-center justify-center shrink-0 relative">
            <Download class="w-5 h-5" />
            <span
              v-if="offlineStore.runningCount > 0"
              class="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 px-1 rounded-full bg-amber-500 text-white text-[9px] font-bold flex items-center justify-center"
            >
              {{ offlineStore.runningCount }}
            </span>
          </div>
          <div class="min-w-0">
            <div class="flex items-center gap-2">
              <span class="text-sm font-bold text-ink">离线缓存</span>
              <span
                v-if="offlineStore.completedCount > 0"
                class="px-1.5 py-0.5 rounded-full bg-brand-soft text-brand text-[10px] font-semibold"
              >
                {{ offlineStore.completedCount }} 项已离线
              </span>
            </div>
            <p class="text-[11px] text-ink-muted truncate mt-0.5">
              {{
                offlineStore.runningCount > 0
                  ? `${offlineStore.runningCount} 个任务正在后台缓存 · 点击查看进度`
                  : '管理已下载的影视剧集与漫画章节，断网随时秒看'
              }}
            </p>
          </div>
        </div>
        <ChevronRight class="w-4 h-4 text-ink-faint shrink-0" />
      </section>

      <!-- 4. 我的漫画书架 · 封面横滑橱窗 -->
      <section class="rounded-3xl bg-surface-panel border border-surface-border/75 p-4 space-y-3 shadow-soft">
        <div class="flex items-center justify-between">
          <div class="flex items-center gap-2">
            <BookOpen class="w-4 h-4 text-brand" />
            <h2 class="text-sm font-bold text-ink">
              {{ previewComicShelf.length > 0 ? '我的漫画书架' : '最近阅读漫画' }}
            </h2>
            <span class="text-[11px] text-ink-faint">
              {{ previewComicShelf.length > 0 ? `${comicStore.bookshelf.length} 部` : `${comicStore.history.length} 部` }}
            </span>
          </div>
          <button
            type="button"
            class="text-xs text-ink-muted hover:text-brand inline-flex items-center gap-0.5 cursor-pointer"
            @click="router.push({ path: '/comic/library', query: { tab: previewComicShelf.length > 0 ? 'bookshelf' : 'history' } })"
          >
            <span>全部</span>
            <ChevronRight class="w-3.5 h-3.5" />
          </button>
        </div>

        <div
          v-if="previewComicShelf.length > 0"
          class="flex items-start gap-2.5 overflow-x-auto no-scrollbar pb-0.5"
        >
          <article
            v-for="item in previewComicShelf"
            :key="item.key"
            class="shrink-0 w-[92px] sm:w-[104px] group cursor-pointer"
            @click="resumeComicFromShelf(item)"
          >
            <div class="relative aspect-[3/4] rounded-xl overflow-hidden bg-surface-subtle border border-surface-border/60">
              <img
                v-if="item.cover"
                :src="resolveComicCover(item)"
                :alt="item.title"
                loading="lazy"
                class="w-full h-full object-cover group-hover:scale-[1.03] transition-transform"
              />
              <div class="absolute inset-x-0 bottom-0 px-1.5 pt-4 pb-1 bg-gradient-to-t from-black/80 to-transparent">
                <p class="text-[9.5px] text-white/95 truncate">{{ findComicProgress(item) }}</p>
              </div>
            </div>
            <p class="mt-1 text-[11.5px] font-medium text-ink truncate group-hover:text-brand">{{ item.title }}</p>
          </article>
        </div>

        <div
          v-else-if="previewComicHistory.length > 0"
          class="flex items-start gap-2.5 overflow-x-auto no-scrollbar pb-0.5"
        >
          <article
            v-for="h in previewComicHistory"
            :key="h.key"
            class="shrink-0 w-[92px] sm:w-[104px] group cursor-pointer"
            @click="
              router.push({
                path: '/comic/reader',
                query: { sourceId: h.sourceId, comicId: h.comicId, chapterIndex: String(h.chapterIndex), pageIndex: String(h.pageIndex || 0) }
              })
            "
          >
            <div class="relative aspect-[3/4] rounded-xl overflow-hidden bg-surface-subtle border border-surface-border/60">
              <img
                v-if="h.cover"
                :src="resolveComicCover(h)"
                :alt="h.title"
                loading="lazy"
                class="w-full h-full object-cover"
              />
              <div class="absolute inset-x-0 bottom-0 px-1.5 pt-4 pb-1 bg-gradient-to-t from-black/80 to-transparent">
                <p class="text-[9.5px] text-white/95 truncate">{{ h.chapterTitle }}</p>
              </div>
            </div>
            <p class="mt-1 text-[11.5px] font-medium text-ink truncate">{{ h.title }}</p>
          </article>
        </div>

        <div
          v-else
          class="rounded-2xl bg-surface-bg/80 border border-dashed border-surface-border px-3.5 py-3 flex items-center justify-between gap-3"
        >
          <div class="flex items-center gap-2 text-xs text-ink-muted">
            <Sparkles class="w-4 h-4 text-brand shrink-0" />
            <span>还没有追漫记录，去全源漫库挑一本开始看吧</span>
          </div>
          <button
            type="button"
            class="px-3 py-1 rounded-full bg-brand-soft text-brand text-[11px] font-semibold shrink-0 cursor-pointer"
            @click="router.push('/comic')"
          >
            去逛漫库
          </button>
        </div>
      </section>

      <!-- 5. 我的影视片单 / 最近追剧 · 海报横滑橱窗 -->
      <section class="rounded-3xl bg-surface-panel border border-surface-border/75 p-4 space-y-3 shadow-soft">
        <div class="flex items-center justify-between">
          <div class="flex items-center gap-2">
            <Film class="w-4 h-4 text-brand" />
            <h2 class="text-sm font-bold text-ink">
              {{ videoShowcaseMode === 'favorites' ? '我的影视片单' : '最近观看影视' }}
            </h2>
            <span class="text-[11px] text-ink-faint">
              {{ videoShowcaseMode === 'favorites' ? `${appStore.favorites.length} 部` : `${appStore.history.length} 条` }}
            </span>
          </div>
          <button
            type="button"
            class="text-xs text-ink-muted hover:text-brand inline-flex items-center gap-0.5 cursor-pointer"
            @click="router.push({ path: '/library', query: { tab: videoShowcaseMode } })"
          >
            <span>全部</span>
            <ChevronRight class="w-3.5 h-3.5" />
          </button>
        </div>

        <div
          v-if="videoShowcaseMode === 'favorites' && previewFavorites.length > 0"
          class="flex items-start gap-2.5 overflow-x-auto no-scrollbar pb-0.5"
        >
          <article
            v-for="f in previewFavorites"
            :key="f.key"
            class="shrink-0 w-[92px] sm:w-[104px] group cursor-pointer"
            @click="openFavoriteVideo(f)"
          >
            <div class="relative aspect-[3/4] rounded-xl overflow-hidden bg-surface-subtle border border-surface-border/60">
              <img
                v-if="f.poster"
                :src="f.poster"
                :alt="f.title"
                loading="lazy"
                class="w-full h-full object-cover group-hover:scale-[1.03] transition-transform"
              />
              <div
                v-if="f.rating || f.remarks"
                class="absolute inset-x-0 bottom-0 px-1.5 pt-4 pb-1 bg-gradient-to-t from-black/80 to-transparent"
              >
                <p class="text-[9.5px] text-white/95 truncate">{{ f.remarks || `豆瓣 ${f.rating}` }}</p>
              </div>
            </div>
            <p class="mt-1 text-[11.5px] font-medium text-ink truncate group-hover:text-brand">{{ f.title }}</p>
          </article>
        </div>

        <div
          v-else-if="previewWatchHistory.length > 0"
          class="flex items-start gap-2.5 overflow-x-auto no-scrollbar pb-0.5"
        >
          <article
            v-for="h in previewWatchHistory"
            :key="h.key"
            class="shrink-0 w-[92px] sm:w-[104px] group cursor-pointer"
            @click="resumeWatchHistory(h)"
          >
            <div class="relative aspect-[3/4] rounded-xl overflow-hidden bg-surface-subtle border border-surface-border/60">
              <img
                v-if="h.poster"
                :src="h.poster"
                :alt="h.title"
                loading="lazy"
                class="w-full h-full object-cover group-hover:scale-[1.03] transition-transform"
              />
              <span class="absolute top-1.5 right-1.5 w-6 h-6 rounded-full bg-black/55 text-white flex items-center justify-center">
                <Play class="w-3 h-3 fill-current" />
              </span>
              <div class="absolute inset-x-0 bottom-0 px-1.5 pt-4 pb-1 bg-gradient-to-t from-black/80 to-transparent">
                <p class="text-[9.5px] text-white/95 truncate">{{ h.episodeName }}</p>
              </div>
            </div>
            <p class="mt-1 text-[11.5px] font-medium text-ink truncate group-hover:text-brand">{{ h.title }}</p>
          </article>
        </div>

        <div
          v-else
          class="rounded-2xl bg-surface-bg/80 border border-dashed border-surface-border px-3.5 py-3 flex items-center justify-between gap-3"
        >
          <div class="flex items-center gap-2 text-xs text-ink-muted">
            <Film class="w-4 h-4 text-brand shrink-0" />
            <span>暂无收藏片单或观看记录，去影视广场看看热播新剧</span>
          </div>
          <button
            type="button"
            class="px-3 py-1 rounded-full bg-brand-soft text-brand text-[11px] font-semibold shrink-0 cursor-pointer"
            @click="router.push('/')"
          >
            去逛影视
          </button>
        </div>
      </section>

      <!-- 6. 更多服务四宫格（B 站「我的服务」风，将源与图源管理收口进设置二级菜单） -->
      <section class="rounded-3xl bg-surface-panel border border-surface-border/75 p-4 space-y-2.5 shadow-soft">
        <h2 class="text-sm font-bold text-ink px-0.5">更多服务</h2>
        <div class="grid grid-cols-4 gap-1.5">
          <button
            type="button"
            class="flex flex-col items-center gap-1.5 py-2.5 rounded-2xl hover:bg-surface-subtle/80 active:scale-95 transition cursor-pointer"
            @click="router.push({ path: '/settings', query: { section: 'sourceHub' } })"
          >
            <div class="w-10 h-10 rounded-2xl bg-brand-soft text-brand flex items-center justify-center">
              <Layers class="w-5 h-5" />
            </div>
            <span class="text-[11.5px] font-medium text-ink">源与图源</span>
          </button>

          <button
            type="button"
            class="flex flex-col items-center gap-1.5 py-2.5 rounded-2xl hover:bg-surface-subtle/80 active:scale-95 transition cursor-pointer"
            @click="openSyncDirect"
          >
            <div class="w-10 h-10 rounded-2xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 flex items-center justify-center">
              <Cloud class="w-5 h-5" />
            </div>
            <span class="text-[11.5px] font-medium text-ink">云盘同步</span>
          </button>

          <button
            type="button"
            class="flex flex-col items-center gap-1.5 py-2.5 rounded-2xl hover:bg-surface-subtle/80 active:scale-95 transition cursor-pointer"
            @click="router.push({ path: '/settings', query: { section: 'appearance' } })"
          >
            <div class="w-10 h-10 rounded-2xl bg-violet-500/15 text-violet-600 dark:text-violet-300 flex items-center justify-center">
              <Palette class="w-5 h-5" />
            </div>
            <span class="text-[11.5px] font-medium text-ink">外观网络</span>
          </button>

          <button
            type="button"
            :disabled="checkingUpdate"
            class="flex flex-col items-center gap-1.5 py-2.5 rounded-2xl hover:bg-surface-subtle/80 active:scale-95 transition cursor-pointer disabled:opacity-60"
            @click="checkUpdate"
          >
            <div class="w-10 h-10 rounded-2xl bg-amber-500/15 text-amber-600 dark:text-amber-300 flex items-center justify-center">
              <RefreshCw v-if="checkingUpdate" class="w-5 h-5 animate-spin" />
              <Download v-else class="w-5 h-5" />
            </div>
            <span class="text-[11.5px] font-medium text-ink">检查更新</span>
          </button>
        </div>
      </section>
    </div>
  </div>
</template>
