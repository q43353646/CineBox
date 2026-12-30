<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import {
  AlertCircle,
  BookOpen,
  Clock,
  Layers,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Sparkles
} from 'lucide-vue-next'
import type { ComicCategoryTab, ComicHistoryItem, ComicSourceMeta, ComicSummary } from '@shared/types'
import { COMIC_GENRES } from '@core/comic/comicService'
import { isMobileApp } from '../bridge/env'
import { useComicStore } from '../stores/comicStore'

const router = useRouter()
const comicStore = useComicStore()

const channel = computed(() => comicStore.discoverChannel)
const isSourceMode = computed(() => channel.value === 'source')

const selectedGenre = ref('全部')
const selectedStatus = ref<'all' | 'serial' | 'completed'>('all')
const selectedSort = ref<'hot' | 'latest'>('hot')

const selectedSourceId = ref('')
const selectedCategoryId = ref('')
const sourceCategories = ref<ComicCategoryTab[]>([])
const activeSourceId = ref('')
const activeSourceName = ref('')

const items = ref<ComicSummary[]>([])
const page = ref(1)
const hasMore = ref(true)
const loading = ref(false)
const loadingMore = ref(false)
const warning = ref('')
const needsBypassUrl = ref('')
const bypassing = ref(false)
const loadMoreAnchor = ref<HTMLElement | null>(null)
let observer: IntersectionObserver | null = null

const statusOptions = [
  { id: 'all', label: '全部状态' },
  { id: 'serial', label: '连载中' },
  { id: 'completed', label: '已完结' }
] as const

const sortOptions = [
  { id: 'hot', label: '最热' },
  { id: 'latest', label: '最新' }
] as const

const enabledSources = computed<ComicSourceMeta[]>(() =>
  comicStore.enabledSources.length > 0 ? comicStore.enabledSources : comicStore.sources.slice(0, 4)
)

const channelCandidateSources = computed<ComicSourceMeta[]>(() => {
  const ch = channel.value
  if (ch === 'source' || ch === 'recommend') return enabledSources.value
  const matched = enabledSources.value.filter((s) => s.regions.includes(ch))
  return matched.length > 0 ? matched : enabledSources.value
})

const recentHistory = computed(() => comicStore.history.slice(0, 6))

function formatStatus(raw?: string): string {
  const s = String(raw || '').trim()
  if (!s) return ''
  const lower = s.toLowerCase()
  if (lower === 'ongoing' || lower === 'serial' || lower === 'updating') return '连载中'
  if (lower === 'completed' || lower === 'finished' || lower === 'end' || lower === 'ended') return '已完结'
  return s
}

function getCoverSrc(item: { cover: string; sourceId: string; coverReferer?: string }): string {
  return comicStore.resolveCoverUrl(item.cover, item.sourceId, item.coverReferer)
}

async function loadData(reset = true) {
  await comicStore.init()
  if (reset) {
    page.value = 1
    loading.value = true
    warning.value = ''
    needsBypassUrl.value = ''
  } else {
    if (!hasMore.value || loadingMore.value || loading.value) return
    page.value += 1
    loadingMore.value = true
  }

  try {
    const res = await comicStore.discover({
      channel: channel.value,
      genre: !isSourceMode.value && selectedGenre.value !== '全部' ? selectedGenre.value : undefined,
      status: !isSourceMode.value ? selectedStatus.value : undefined,
      sort: !isSourceMode.value ? selectedSort.value : undefined,
      sourceId: isSourceMode.value
        ? selectedSourceId.value || enabledSources.value[0]?.id
        : selectedSourceId.value || undefined,
      categoryId: isSourceMode.value ? selectedCategoryId.value || undefined : undefined,
      page: page.value
    })

    activeSourceId.value = res.activeSourceId
    activeSourceName.value = res.activeSourceName
    if (isSourceMode.value && !selectedSourceId.value) {
      selectedSourceId.value = res.activeSourceId
    }
    if (res.categories && res.categories.length > 0) {
      sourceCategories.value = res.categories
      if (isSourceMode.value && !selectedCategoryId.value) {
        selectedCategoryId.value = res.categories[0].id
      }
    }

    if (reset) {
      items.value = res.items
    } else {
      const seen = new Set(items.value.map((i) => `${i.sourceId}:${i.id}`))
      items.value.push(...res.items.filter((i) => !seen.has(`${i.sourceId}:${i.id}`)))
    }
    hasMore.value = res.hasMore && res.items.length > 0
    warning.value = res.warning || ''
    needsBypassUrl.value = res.needsBypassUrl || ''
  } catch (err) {
    warning.value = (err as Error).message || '漫库加载失败'
  } finally {
    loading.value = false
    loadingMore.value = false
  }
}

async function switchChannelSource(sourceId: string) {
  selectedSourceId.value = sourceId
  if (!isSourceMode.value) {
    const ch = channel.value
    if (ch === 'recommend' || ch === 'cn' || ch === 'jp' || ch === 'kr') {
      await comicStore.updateReaderPrefs({
        defaultRegionSources: {
          ...comicStore.readerPrefs.defaultRegionSources,
          [ch]: sourceId
        }
      })
    }
  } else {
    selectedCategoryId.value = ''
    sourceCategories.value = []
  }
  await loadData(true)
}

async function handleBypass() {
  if (!needsBypassUrl.value || bypassing.value) return
  bypassing.value = true
  try {
    const res = await comicStore.openBypassForUrl(needsBypassUrl.value)
    if (res.ok) {
      await loadData(true)
    }
  } finally {
    bypassing.value = false
  }
}

function openComicDetail(item: ComicSummary) {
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

watch(channel, (ch) => {
  if (ch === 'source') {
    if (!selectedSourceId.value || !enabledSources.value.some((s) => s.id === selectedSourceId.value)) {
      selectedSourceId.value = enabledSources.value[0]?.id || ''
    }
    selectedCategoryId.value = ''
    sourceCategories.value = []
  } else {
    selectedSourceId.value = ''
    selectedGenre.value = '全部'
    selectedStatus.value = 'all'
    selectedSort.value = 'hot'
  }
  loadData(true)
})

onMounted(async () => {
  await comicStore.init()
  if (isSourceMode.value && enabledSources.value.length > 0) {
    selectedSourceId.value = enabledSources.value[0].id
  }
  await loadData(true)

  if (typeof IntersectionObserver !== 'undefined') {
    observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting) && hasMore.value && !loading.value && !loadingMore.value) {
          loadData(false)
        }
      },
      { rootMargin: '220px' }
    )
    if (loadMoreAnchor.value) observer.observe(loadMoreAnchor.value)
  }
})

onBeforeUnmount(() => {
  observer?.disconnect()
  observer = null
})
</script>

<template>
  <div
    class="relative h-full overflow-y-auto bg-surface-bg"
    :class="isMobileApp ? 'px-3 py-2.5 space-y-3' : 'px-4 md:px-7 py-4 md:py-5 space-y-4'"
  >
    <!-- 最近阅读快捷条 -->
    <section v-if="recentHistory.length > 0 && !isSourceMode" class="space-y-2">
      <div class="flex items-center justify-between">
        <div class="flex items-center gap-1.5 text-xs font-semibold text-ink">
          <Clock class="w-3.5 h-3.5 text-brand" />
          <span>继续阅读</span>
        </div>
        <button
          type="button"
          class="text-[11px] text-ink-muted hover:text-brand transition cursor-pointer"
          @click="router.push('/comic/library')"
        >
          查看全部
        </button>
      </div>
      <div class="flex items-center gap-2.5 overflow-x-auto no-scrollbar pb-0.5">
        <button
          v-for="h in recentHistory"
          :key="`${h.sourceId}:${h.comicId}`"
          type="button"
          class="shrink-0 w-[210px] sm:w-[235px] flex items-center gap-2.5 p-2 rounded-2xl bg-surface-panel border border-surface-border/75 hover:border-brand/40 transition text-left cursor-pointer"
          @click="resumeComic(h)"
        >
          <div class="w-10 h-[54px] rounded-lg overflow-hidden bg-surface-subtle shrink-0">
            <img
              v-if="h.cover"
              :src="getCoverSrc(h)"
              :alt="h.title"
              loading="lazy"
              class="w-full h-full object-cover"
            />
          </div>
          <div class="min-w-0 flex-1 space-y-0.5">
            <p class="text-xs font-semibold text-ink truncate">{{ h.title }}</p>
            <p class="text-[11px] text-brand truncate">{{ h.chapterTitle || `第 ${h.chapterIndex + 1} 话` }}</p>
            <p class="text-[10px] text-ink-faint truncate">{{ h.sourceName }}</p>
          </div>
        </button>
      </div>
    </section>

    <!-- 轨道 A：推荐 / 国漫 / 日漫 / 韩漫 统一筛选栏 -->
    <section
      v-if="!isSourceMode"
      class="rounded-2xl bg-surface-panel/85 border border-surface-border/75 px-3.5 py-2.5 space-y-2 text-xs"
    >
      <!-- 题材 -->
      <div class="flex items-center gap-2">
        <span class="shrink-0 px-2.5 py-0.5 rounded-full bg-brand-soft text-brand text-[11px] font-semibold">
          题材
        </span>
        <div class="flex-1 min-w-0 flex items-center gap-1 overflow-x-auto no-scrollbar">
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
              loadData(true)
            "
          >
            {{ g }}
          </button>
        </div>
      </div>

      <!-- 状态 + 排序 + 当前主力图源切换 -->
      <div class="flex flex-wrap items-center justify-between gap-2 pt-0.5">
        <div class="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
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
              loadData(true)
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
              loadData(true)
            "
          >
            {{ so.label }}
          </button>
        </div>

        <!-- 主力图源快切 -->
        <div class="flex items-center gap-1.5 shrink-0">
          <Layers class="w-3.5 h-3.5 text-brand" />
          <select
            :value="activeSourceId"
            class="h-7 px-2.5 rounded-full bg-surface-subtle border border-surface-border text-[11.5px] text-ink outline-none focus:border-brand cursor-pointer"
            @change="switchChannelSource(($event.target as HTMLSelectElement).value)"
          >
            <option v-for="s in channelCandidateSources" :key="s.id" :value="s.id">
              {{ s.name }}{{ s.requiresProxy ? ' (需代理)' : '' }}
            </option>
          </select>
          <button
            type="button"
            title="刷新"
            class="w-7 h-7 rounded-full flex items-center justify-center text-ink-muted hover:text-brand hover:bg-surface-subtle transition cursor-pointer"
            @click="loadData(true)"
          >
            <RefreshCw class="w-3.5 h-3.5" :class="{ 'animate-spin': loading }" />
          </button>
        </div>
      </div>
    </section>

    <!-- 轨道 B：图源库直览（选择任意图源 + 原生分类/榜单） -->
    <section
      v-else
      class="rounded-2xl bg-surface-panel/85 border border-surface-border/75 px-3.5 py-2.5 space-y-2.5 text-xs"
    >
      <div class="flex items-center gap-2">
        <span class="shrink-0 px-2.5 py-0.5 rounded-full bg-brand-soft text-brand text-[11px] font-semibold">
          图源
        </span>
        <div class="flex-1 min-w-0 flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          <button
            v-for="s in enabledSources"
            :key="s.id"
            type="button"
            class="shrink-0 whitespace-nowrap px-3 py-1 rounded-full transition cursor-pointer inline-flex items-center gap-1"
            :class="
              (selectedSourceId || activeSourceId) === s.id
                ? 'bg-brand text-white font-semibold'
                : 'bg-surface-subtle text-ink-muted hover:text-ink'
            "
            @click="switchChannelSource(s.id)"
          >
            <span>{{ s.name }}</span>
            <span v-if="s.requiresProxy" class="text-[10px] opacity-80">代理</span>
          </button>
        </div>
        <button
          type="button"
          class="shrink-0 px-2.5 py-1 rounded-full bg-surface-subtle text-ink-muted hover:text-brand text-[11px] transition cursor-pointer"
          @click="router.push('/comic/sources')"
        >
          管理图源
        </button>
      </div>

      <div v-if="sourceCategories.length > 0" class="flex items-center gap-2">
        <span class="shrink-0 px-2.5 py-0.5 rounded-full bg-surface-subtle text-ink-muted text-[11px] font-medium">
          分类
        </span>
        <div class="flex-1 min-w-0 flex items-center gap-1 overflow-x-auto no-scrollbar">
          <button
            v-for="cat in sourceCategories"
            :key="cat.id"
            type="button"
            class="shrink-0 whitespace-nowrap px-2.5 py-1 rounded-full transition cursor-pointer"
            :class="
              selectedCategoryId === cat.id
                ? 'bg-brand-soft text-brand font-semibold'
                : 'text-ink-muted hover:text-ink hover:bg-surface-subtle'
            "
            @click="
              selectedCategoryId = cat.id;
              loadData(true)
            "
          >
            {{ cat.name }}
          </button>
        </div>
      </div>
    </section>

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
          @click="loadData(true)"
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

    <!-- 漫画卡片网格 -->
    <div
      v-else-if="items.length > 0"
      class="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-3 md:gap-4"
    >
      <article
        v-for="item in items"
        :key="`${item.sourceId}:${item.id}`"
        class="group cursor-pointer flex flex-col"
        @click="openComicDetail(item)"
      >
        <div
          class="relative aspect-[3/4] rounded-2xl overflow-hidden bg-surface-subtle border border-surface-border/60 shadow-soft transition-transform duration-200 group-hover:-translate-y-0.5"
        >
          <img
            v-if="item.cover"
            :src="getCoverSrc(item)"
            :alt="item.title"
            loading="lazy"
            class="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
          />
          <div v-else class="w-full h-full flex items-center justify-center text-ink-faint">
            <BookOpen class="w-7 h-7 opacity-40" />
          </div>

          <!-- 左上角图源角标 -->
          <span
            class="absolute top-1.5 left-1.5 px-2 py-0.5 rounded-full bg-black/55 backdrop-blur-sm text-white text-[10px] font-medium max-w-[80%] truncate"
          >
            {{ item.sourceName }}
          </span>

          <!-- 底部最新话角标 -->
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
      v-else-if="!loading"
      class="py-16 flex flex-col items-center justify-center text-center space-y-3 text-ink-muted"
    >
      <Sparkles class="w-9 h-9 text-brand/50" />
      <p class="text-sm font-medium text-ink">当前筛选暂无漫画</p>
      <p class="text-xs text-ink-muted">可以切换筛选条件、换一个主力图源，或前往图源管理测活。</p>
      <button
        type="button"
        class="px-4 py-1.5 rounded-full bg-brand text-white text-xs font-semibold cursor-pointer"
        @click="loadData(true)"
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
        @click="loadData(false)"
      >
        <Loader2 v-if="loadingMore" class="w-3.5 h-3.5 animate-spin" />
        <span>{{ loadingMore ? '正在加载更多...' : '加载更多漫画' }}</span>
      </button>
      <span v-else-if="items.length > 0" class="text-[11px] text-ink-faint">
        — 已到底部 · 当前主力源：{{ activeSourceName }} —
      </span>
    </div>
  </div>
</template>
