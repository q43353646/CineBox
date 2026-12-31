<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import {
  AlertCircle,
  BookOpen,
  ChevronRight,
  Clock,
  Layers,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Sparkles
} from 'lucide-vue-next'
import type {
  ComicAggregatedDiscoverItem,
  ComicHistoryItem,
  ComicRegionChannel
} from '@shared/types'
import { COMIC_GENRES } from '@core/comic/comicService'
import { isMobileApp } from '../bridge/env'
import { useComicStore } from '../stores/comicStore'
import { onHorizontalWheel } from '../utils/horizontalWheel'

const props = defineProps<{
  channel: ComicRegionChannel
  active: boolean
  shouldLoad: boolean
}>()

const router = useRouter()
const comicStore = useComicStore()

const selectedGenre = ref('全部')
const selectedStatus = ref<'all' | 'serial' | 'completed'>('all')
const selectedSort = ref<'hot' | 'latest'>('hot')

const items = ref<ComicAggregatedDiscoverItem[]>([])
const page = ref(1)
const hasMore = ref(true)
const loading = ref(false)
const loadingMore = ref(false)
const doneSources = ref(0)
const totalSources = ref(0)
const warning = ref('')
const needsBypassUrl = ref('')
const bypassing = ref(false)
const hasLoadedOnce = ref(false)
const coverFallbackIdx = ref<Record<string, number>>({})
const loadMoreAnchor = ref<HTMLElement | null>(null)
let observer: IntersectionObserver | null = null
let activeLoadSeq = 0

const statusOptions = [
  { id: 'all', label: '全部状态' },
  { id: 'serial', label: '连载中' },
  { id: 'completed', label: '已完结' }
] as const

const sortOptions = [
  { id: 'hot', label: '最热' },
  { id: 'latest', label: '最新' }
] as const

const recentHistory = computed(() => comicStore.history.slice(0, 6))

function buildCacheKey(): string {
  return `${props.channel}::${selectedGenre.value}::${selectedStatus.value}::${selectedSort.value}`
}

function formatStatus(raw?: string): string {
  const s = String(raw || '').trim()
  if (!s) return ''
  const lower = s.toLowerCase()
  if (lower === 'ongoing' || lower === 'serial' || lower === 'updating') return '连载中'
  if (lower === 'completed' || lower === 'finished' || lower === 'end' || lower === 'ended') return '已完结'
  return s
}

function formatHistoryProgress(h: ComicHistoryItem): string {
  const ch = h.chapterTitle || `第 ${h.chapterIndex + 1} 话`
  const p = (h.pageIndex || 0) + 1
  if (h.totalPages && h.totalPages > 0) {
    return `${ch} · 第 ${Math.min(p, h.totalPages)}/${h.totalPages} 页`
  }
  return p > 1 ? `${ch} · 第 ${p} 页` : ch
}

function getCoverSrc(item: { cover: string; sourceId: string; coverReferer?: string }): string {
  return comicStore.resolveCoverUrl(item.cover, item.sourceId, item.coverReferer)
}

function getAggregatedCoverSrc(item: ComicAggregatedDiscoverItem): string {
  const idx = coverFallbackIdx.value[item.key] || 0
  if (idx === 0) return getCoverSrc(item)
  const altHits = item.hits.filter((h) => h.cover && h.cover !== item.cover)
  const target = altHits[idx - 1]
  if (!target) return ''
  return getCoverSrc(target)
}

function onAggregatedCoverError(item: ComicAggregatedDiscoverItem) {
  const cur = coverFallbackIdx.value[item.key] || 0
  const altCount = item.hits.filter((h) => h.cover && h.cover !== item.cover).length
  if (cur <= altCount) {
    coverFallbackIdx.value = { ...coverFallbackIdx.value, [item.key]: cur + 1 }
  }
}

async function loadData(reset = true, forceRefresh = false) {
  await comicStore.init()
  const cacheKey = buildCacheKey()

  if (reset && !forceRefresh) {
    const cached = comicStore.getDiscoverCacheSlot(cacheKey)
    if (cached && cached.items.length > 0 && Date.now() - cached.updatedAt < 5 * 60 * 1000) {
      items.value = cached.items
      page.value = cached.page
      hasMore.value = cached.hasMore
      doneSources.value = cached.doneSources
      totalSources.value = cached.totalSources
      warning.value = ''
      needsBypassUrl.value = ''
      loading.value = false
      loadingMore.value = false
      hasLoadedOnce.value = true
      return
    }
  }

  const seq = ++activeLoadSeq
  hasLoadedOnce.value = true
  if (reset) {
    page.value = 1
    loading.value = true
    loadingMore.value = false
    warning.value = ''
    needsBypassUrl.value = ''
    doneSources.value = 0
    totalSources.value = comicStore.enabledSources.length || 4
    if (forceRefresh) {
      items.value = []
    }
  } else {
    if (!hasMore.value || loadingMore.value || loading.value) return
    page.value += 1
    loadingMore.value = true
  }

  try {
    const finalRes = await comicStore.discoverAggregated(
      {
        channel: props.channel,
        genre: selectedGenre.value !== '全部' ? selectedGenre.value : undefined,
        status: selectedStatus.value,
        sort: selectedSort.value,
        page: page.value
      },
      (update) => {
        if (seq !== activeLoadSeq) return
        items.value = update.items
        doneSources.value = update.doneSources
        totalSources.value = update.totalSources
        hasMore.value = update.hasMore
        if (update.items.length > 0) {
          loading.value = false
          comicStore.triggerCoverPrefetch(update.items, `comic-cov:${props.channel}:${seq}`)
        }
      },
      reset ? [] : items.value
    )

    if (seq !== activeLoadSeq) return
    items.value = finalRes.items
    if (finalRes.items.length > 0) {
      comicStore.triggerCoverPrefetch(finalRes.items, `comic-cov:${props.channel}:${seq}:final`)
    }
    doneSources.value = finalRes.doneSources
    totalSources.value = finalRes.totalSources
    hasMore.value = finalRes.hasMore && finalRes.items.length > 0
    warning.value = finalRes.warning || ''
    needsBypassUrl.value = finalRes.needsBypassUrl || ''

    if (finalRes.items.length > 0) {
      comicStore.setDiscoverCacheSlot(cacheKey, {
        items: finalRes.items,
        page: page.value,
        hasMore: hasMore.value,
        doneSources: finalRes.doneSources,
        totalSources: finalRes.totalSources,
        updatedAt: Date.now()
      })
    }
  } catch (err) {
    if (seq !== activeLoadSeq) return
    warning.value = (err as Error).message || '全源聚合加载失败'
  } finally {
    if (seq === activeLoadSeq) {
      loading.value = false
      loadingMore.value = false
    }
  }
}

async function handleBypass() {
  if (!needsBypassUrl.value || bypassing.value) return
  bypassing.value = true
  try {
    const res = await comicStore.openBypassForUrl(needsBypassUrl.value)
    if (res.ok) await loadData(true, true)
  } finally {
    bypassing.value = false
  }
}

function openComicDetail(item: ComicAggregatedDiscoverItem) {
  if (item.hits.length > 1) {
    comicStore.rememberAggregatedHits(item.title, item.hits)
  }
  router.push({
    path: '/comic/detail',
    query: {
      sourceId: item.sourceId,
      comicId: item.id,
      title: item.title,
      cover: item.cover,
      coverReferer: item.coverReferer || ''
    }
  })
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

watch(
  () => props.shouldLoad,
  (ok) => {
    if (ok && !hasLoadedOnce.value) {
      void loadData(true, false)
    }
  },
  { immediate: true }
)

onMounted(() => {
  if (typeof IntersectionObserver !== 'undefined') {
    observer = new IntersectionObserver(
      (entries) => {
        if (
          props.active &&
          entries.some((e) => e.isIntersecting) &&
          hasMore.value &&
          !loading.value &&
          !loadingMore.value
        ) {
          void loadData(false, false)
        }
      },
      { rootMargin: '260px' }
    )
    if (loadMoreAnchor.value) observer.observe(loadMoreAnchor.value)
  }
})

onBeforeUnmount(() => {
  observer?.disconnect()
  observer = null
})

defineExpose({
  refresh: () => loadData(true, true),
  loading
})
</script>

<template>
  <div
    class="w-full h-full overflow-y-auto bg-surface-bg"
    :class="isMobileApp ? 'px-3 py-2.5 space-y-2.5' : 'px-4 md:px-7 py-4 md:py-5 space-y-4'"
  >
    <!-- 1. 移动端：无外框扁平横滑筛选区（与影视首页像素级对齐） -->
    <section v-if="isMobileApp" class="space-y-2 text-[12.5px]">
      <div class="flex items-center gap-2">
        <span class="shrink-0 px-2.5 py-0.5 rounded-full bg-brand-soft text-brand text-[11px] font-semibold">
          题材
        </span>
        <div
          data-swipe-ignore
          class="flex-1 min-w-0 flex items-center gap-1 overflow-x-auto no-scrollbar"
        >
          <button
            v-for="g in COMIC_GENRES"
            :key="g"
            type="button"
            class="shrink-0 whitespace-nowrap px-2.5 py-0.5 rounded-full transition"
            :class="
              selectedGenre === g ? 'text-brand font-semibold bg-brand-soft/60' : 'text-ink-muted'
            "
            @click="
              selectedGenre = g;
              loadData(true, false)
            "
          >
            {{ g }}
          </button>
        </div>
      </div>

      <div class="flex items-center gap-2">
        <span class="shrink-0 px-2.5 py-0.5 rounded-full bg-brand-soft text-brand text-[11px] font-semibold">
          状态
        </span>
        <div
          data-swipe-ignore
          class="flex-1 min-w-0 flex items-center gap-1 overflow-x-auto no-scrollbar"
        >
          <button
            v-for="st in statusOptions"
            :key="st.id"
            type="button"
            class="shrink-0 whitespace-nowrap px-2.5 py-0.5 rounded-full transition"
            :class="
              selectedStatus === st.id ? 'text-brand font-semibold bg-brand-soft/60' : 'text-ink-muted'
            "
            @click="
              selectedStatus = st.id;
              loadData(true, false)
            "
          >
            {{ st.label }}
          </button>
        </div>
      </div>

      <div class="flex items-center justify-between pt-0.5">
        <div class="flex items-center">
          <template v-for="(so, idx) in sortOptions" :key="so.id">
            <span v-if="idx > 0" class="mx-2 text-surface-border text-[11px] select-none">|</span>
            <button
              type="button"
              class="py-0.5 text-[13px] transition"
              :class="selectedSort === so.id ? 'text-ink font-bold' : 'text-ink-muted'"
              @click="
                selectedSort = so.id;
                loadData(true, false)
              "
            >
              {{ so.label }}
            </button>
          </template>
        </div>

        <span class="inline-flex items-center gap-1 text-[12px] text-ink-muted shrink-0">
          <Layers class="w-3.5 h-3.5 text-brand" />
          <template v-if="doneSources < totalSources && totalSources > 0">
            聚合中 {{ doneSources }}/{{ totalSources }} 源
          </template>
          <template v-else>
            已聚合 {{ totalSources || comicStore.enabledSources.length }} 源
          </template>
        </span>
      </div>
    </section>

    <!-- 1. PC 桌面端：扁平多行筛选栏 -->
    <section
      v-else
      class="rounded-2xl bg-surface-panel/85 border border-surface-border/75 px-3.5 py-2.5 space-y-2 text-xs"
    >
      <div class="flex items-center gap-2">
        <span class="shrink-0 px-2.5 py-0.5 rounded-full bg-brand-soft text-brand text-[11px] font-semibold">
          题材
        </span>
        <div
          data-swipe-ignore
          class="flex-1 min-w-0 flex items-center gap-1 overflow-x-auto no-scrollbar"
          @wheel="onHorizontalWheel"
        >
          <button
            v-for="g in COMIC_GENRES"
            :key="g"
            type="button"
            class="shrink-0 whitespace-nowrap px-2.5 py-1 rounded-full transition cursor-pointer"
            :class="
              selectedGenre === g
                ? 'bg-brand text-white font-semibold'
                : 'text-ink-muted hover:text-ink hover:bg-surface-subtle'
            "
            @click="
              selectedGenre = g;
              loadData(true, false)
            "
          >
            {{ g }}
          </button>
        </div>
      </div>

      <div class="flex flex-wrap items-center justify-between gap-2 pt-0.5">
        <div
          data-swipe-ignore
          class="flex items-center gap-1 overflow-x-auto no-scrollbar"
          @wheel="onHorizontalWheel"
        >
          <button
            v-for="st in statusOptions"
            :key="st.id"
            type="button"
            class="shrink-0 px-2.5 py-1 rounded-full text-[11.5px] transition cursor-pointer"
            :class="
              selectedStatus === st.id
                ? 'bg-brand-soft text-brand font-semibold'
                : 'text-ink-muted hover:text-ink hover:bg-surface-subtle'
            "
            @click="
              selectedStatus = st.id;
              loadData(true, false)
            "
          >
            {{ st.label }}
          </button>
          <span class="w-px h-3.5 bg-surface-border mx-1 shrink-0" />
          <button
            v-for="so in sortOptions"
            :key="so.id"
            type="button"
            class="shrink-0 px-2.5 py-1 rounded-full text-[11.5px] transition cursor-pointer"
            :class="
              selectedSort === so.id
                ? 'bg-brand-soft text-brand font-semibold'
                : 'text-ink-muted hover:text-ink hover:bg-surface-subtle'
            "
            @click="
              selectedSort = so.id;
              loadData(true, false)
            "
          >
            {{ so.label }}
          </button>
        </div>

        <div class="flex items-center gap-1.5 shrink-0 text-[11px] text-ink-muted">
          <span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-surface-subtle">
            <Layers class="w-3 h-3 text-brand" />
            <template v-if="doneSources < totalSources && totalSources > 0">
              聚合中 {{ doneSources }}/{{ totalSources }} 源
            </template>
            <template v-else>
              已聚合 {{ totalSources || comicStore.enabledSources.length }} 源
            </template>
          </span>
          <button
            type="button"
            title="强制刷新全源"
            class="w-7 h-7 rounded-full flex items-center justify-center text-ink-muted hover:text-brand hover:bg-surface-subtle transition cursor-pointer"
            @click="loadData(true, true)"
          >
            <RefreshCw class="w-3.5 h-3.5" :class="{ 'animate-spin': loading || (doneSources < totalSources && totalSources > 0) }" />
          </button>
        </div>
      </div>
    </section>

    <!-- 2. 继续阅读快捷条（与影视首页“继续观看”完全统一的轻量化单行横滑条） -->
    <div
      v-if="recentHistory.length > 0"
      data-swipe-ignore
      class="flex items-center gap-2 overflow-x-auto no-scrollbar border-t border-surface-border/70"
      :class="isMobileApp ? 'pt-2 pb-0.5' : 'pt-3 pb-1 gap-2.5'"
      @wheel="onHorizontalWheel"
    >
      <span class="inline-flex items-center gap-1 text-xs font-semibold text-ink-muted shrink-0">
        <Clock class="w-3.5 h-3.5 text-brand" />
        继续阅读
      </span>
      <button
        v-for="h in recentHistory"
        :key="`${h.sourceId}:${h.comicId}`"
        type="button"
        class="flex items-center gap-1.5 rounded-lg bg-surface-panel hover:bg-surface-subtle border border-surface-border/60 transition shrink-0 cursor-pointer text-left"
        :class="isMobileApp ? 'pl-1.5 pr-2 py-1 max-w-[220px]' : 'pl-2 pr-2.5 py-1.5 gap-2 max-w-[260px]'"
        @click="resumeComic(h)"
      >
        <img
          v-if="h.cover"
          :src="getCoverSrc(h)"
          :alt="h.title"
          loading="lazy"
          class="w-5 h-7 rounded object-cover shrink-0 bg-surface-subtle"
        />
        <span class="text-xs font-medium text-ink truncate">{{ h.title }}</span>
        <span class="text-[11px] text-brand shrink-0 max-w-[96px] truncate">
          {{ formatHistoryProgress(h) }}
        </span>
        <ChevronRight class="w-3 h-3 text-ink-faint shrink-0" />
      </button>
      <button
        type="button"
        class="inline-flex items-center gap-0.5 text-[11px] text-ink-muted hover:text-brand shrink-0 pl-1 cursor-pointer"
        @click="router.push({ path: '/comic/library', query: { tab: 'history' } })"
      >
        <span>全部</span>
        <ChevronRight class="w-3 h-3" />
      </button>
    </div>

    <!-- 异常 / Cloudflare 过盾提示 -->
    <div
      v-if="warning"
      class="rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 flex flex-wrap items-center justify-between gap-3"
    >
      <div class="flex items-center gap-2.5 text-xs text-ink min-w-0">
        <ShieldAlert v-if="needsBypassUrl" class="w-4 h-4 text-amber-500 shrink-0" />
        <AlertCircle v-else class="w-4 h-4 text-amber-500 shrink-0" />
        <span class="truncate">{{ warning }}</span>
      </div>
      <div class="flex items-center gap-2 shrink-0">
        <button
          v-if="needsBypassUrl"
          type="button"
          :disabled="bypassing"
          class="px-3.5 py-1.5 rounded-full bg-brand hover:bg-brand-hover text-white text-xs font-semibold transition cursor-pointer disabled:opacity-60"
          @click="handleBypass"
        >
          {{ bypassing ? '验证中...' : '一键过盾验证' }}
        </button>
        <button
          type="button"
          class="px-3 py-1.5 rounded-full bg-surface-panel border border-surface-border text-xs text-ink hover:border-brand transition cursor-pointer"
          @click="loadData(true, true)"
        >
          重试
        </button>
      </div>
    </div>

    <!-- 骨架屏 -->
    <div
      v-if="loading && items.length === 0"
      class="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-3 md:gap-4"
    >
      <div v-for="n in 12" :key="n" class="space-y-2 animate-pulse">
        <div class="aspect-[3/4] rounded-2xl bg-surface-subtle" />
        <div class="h-3.5 rounded bg-surface-subtle w-4/5" />
        <div class="h-2.5 rounded bg-surface-subtle w-1/2" />
      </div>
    </div>

    <!-- 全源聚合漫画卡片网格 -->
    <div
      v-else-if="items.length > 0"
      class="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-3 md:gap-4"
    >
      <article
        v-for="(item, idx) in items"
        :key="item.key"
        class="group cursor-pointer flex flex-col"
        @click="openComicDetail(item)"
      >
        <div
          class="relative aspect-[3/4] rounded-2xl overflow-hidden bg-surface-subtle border border-surface-border/60 shadow-soft transition-transform duration-200 group-hover:-translate-y-0.5"
        >
          <img
            v-if="getAggregatedCoverSrc(item)"
            :src="getAggregatedCoverSrc(item)"
            :alt="item.title"
            :loading="idx < 9 ? 'eager' : 'lazy'"
            :fetchpriority="idx < 9 ? 'high' : 'auto'"
            decoding="async"
            class="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
            @error="onAggregatedCoverError(item)"
          />
          <div v-else class="w-full h-full flex items-center justify-center text-ink-faint">
            <BookOpen class="w-7 h-7 opacity-40" />
          </div>

          <span
            class="absolute top-1.5 left-1.5 px-2 py-0.5 rounded-full bg-black/60 backdrop-blur-sm text-white text-[10px] font-medium max-w-[82%] truncate"
          >
            {{ item.hits.length > 1 ? `${item.hits.length} 源 · ${item.sourceName}` : item.sourceName }}
          </span>

          <div
            v-if="item.latestChapter || item.status"
            class="absolute inset-x-0 bottom-0 px-2 pt-5 pb-1.5 bg-gradient-to-t from-black/80 via-black/40 to-transparent"
          >
            <p class="text-[10.5px] text-white/95 truncate font-medium">
              {{ item.latestChapter || formatStatus(item.status) }}
            </p>
          </div>
        </div>

        <h3
          class="mt-1.5 text-[12.5px] md:text-[13px] font-semibold text-ink line-clamp-1 group-hover:text-brand transition"
        >
          {{ item.title }}
        </h3>
        <p v-if="item.author" class="text-[11px] text-ink-muted line-clamp-1">
          {{ item.author }}
        </p>
      </article>
    </div>

    <!-- 空状态 -->
    <div
      v-else-if="!loading && hasLoadedOnce"
      class="py-16 flex flex-col items-center justify-center text-center space-y-3 text-ink-muted"
    >
      <Sparkles class="w-9 h-9 text-brand/50" />
      <p class="text-sm font-medium text-ink">当前筛选暂无漫画</p>
      <p class="text-xs text-ink-muted">可切换题材/状态，或在「设置 → 源与图源管理」检查图源状态。</p>
      <button
        type="button"
        class="px-4 py-1.5 rounded-full bg-brand text-white text-xs font-semibold cursor-pointer"
        @click="loadData(true, true)"
      >
        重新加载
      </button>
    </div>

    <!-- 底部加载更多锚点 -->
    <div ref="loadMoreAnchor" class="py-5 flex items-center justify-center">
      <button
        v-if="hasMore && items.length > 0"
        type="button"
        :disabled="loadingMore"
        class="px-5 py-2 rounded-full bg-surface-panel border border-surface-border hover:border-brand text-xs text-ink-muted hover:text-brand inline-flex items-center gap-2 transition cursor-pointer disabled:opacity-50"
        @click="loadData(false, false)"
      >
        <Loader2 v-if="loadingMore" class="w-3.5 h-3.5 animate-spin" />
        <span>{{ loadingMore ? '正在聚合下一页...' : '加载更多漫画' }}</span>
      </button>
      <span v-else-if="items.length > 0" class="text-[11px] text-ink-faint">
        — 已聚合 {{ items.length }} 部去重漫画 —
      </span>
    </div>
  </div>
</template>
