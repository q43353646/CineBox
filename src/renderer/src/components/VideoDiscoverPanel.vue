<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import {
  AlertCircle,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clock,
  Loader2,
  RefreshCw
} from 'lucide-vue-next'
import type { CatalogCategory, MediaSummary } from '@shared/types'
import MediaCard from './MediaCard.vue'
import { isMobileApp } from '../bridge/env'
import { launchMobileNativePlayback } from '../bridge/mobilePlayerLauncher'
import { type DiscoverTabId, useAppStore } from '../stores/appStore'
import { usePlayerStore } from '../stores/playerStore'
import { onHorizontalWheel } from '../utils/horizontalWheel'

const props = defineProps<{
  tabId: DiscoverTabId
  active: boolean
  shouldLoad: boolean
}>()

const router = useRouter()
const appStore = useAppStore()
const playerStore = usePlayerStore()

const browseMode = computed<'douban' | 'source'>(() =>
  props.tabId === 'source' ? 'source' : 'douban'
)
const mediaType = computed<'tv' | 'movie' | 'show' | 'anime'>(() =>
  props.tabId === 'source' ? 'tv' : props.tabId
)

const quickTagsMap: Record<string, string[]> = {
  tv: ['热门', '国产剧', '美剧', '韩剧', '日剧', '港剧', '英剧', '豆瓣高分'],
  movie: ['热门', '最新', '豆瓣高分', '华语', '欧美', '韩国', '日本', '动作', '科幻', '悬疑'],
  anime: ['热门', '全部', '日本动画', '国产动画'],
  show: ['热门', '全部', '真人秀', '脱口秀']
}

const selectedTag = ref(quickTagsMap[props.tabId]?.[0] || '热门')
const selectedGenre = ref('全部')
const selectedRegion = ref('全部')
const selectedYear = ref('全部')
const selectedSort = ref<'U' | 'T' | 'S' | 'R'>('U')

const selectedSourceId = ref('')
const selectedTypeId = ref('all')
const sourceCategories = ref<CatalogCategory[]>([])

const items = ref<MediaSummary[]>([])
const page = ref(1)
const hasMore = ref(true)
const loading = ref(false)
const loadingMore = ref(false)
const warning = ref('')
const showMoreFilters = ref(false)
const hasLoadedOnce = ref(false)

const genres = ['全部', '剧情', '喜剧', '动作', '爱情', '科幻', '悬疑', '犯罪', '惊悚', '古装', '奇幻', '战争', '家庭']
const regions = ['全部', '中国大陆', '中国香港', '中国台湾', '美国', '韩国', '日本', '英国', '泰国']
const years = ['全部', '2026', '2025', '2024', '2023', '2022', '2021', '2020', '2010,2019']
const sorts = [
  { id: 'U', label: '综合排序', shortLabel: '最热' },
  { id: 'R', label: '最新上线', shortLabel: '最新' },
  { id: 'S', label: '最高评分', shortLabel: '高分' }
] as const

function formatMobileRegion(r: string): string {
  if (r === '全部') return '全部'
  if (r === '中国大陆') return '内地'
  return r
}

const currentQuickTags = computed(() => quickTagsMap[mediaType.value] || ['热门'])
const enabledSources = computed(() => appStore.sources.filter((s) => s.enabled))
const latestHistory = computed(() => appStore.history.slice(0, 4))

function triggerVideoCoverPrefetch(list: MediaSummary[]) {
  if (!appStore.proxyBaseUrl || list.length === 0) return
  const prefetchItems: Array<{ url: string; referer?: string }> = []
  for (const it of list.slice(0, 18)) {
    const raw = it.poster || ''
    if (!raw) continue
    try {
      if (raw.includes('/proxy/image?')) {
        const u = new URL(raw)
        const target = u.searchParams.get('url')
        const ref = u.searchParams.get('referer') || undefined
        if (target) prefetchItems.push({ url: target, referer: ref })
      } else if (/^https?:\/\//i.test(raw)) {
        prefetchItems.push({ url: raw })
      }
    } catch {
      // ignore malformed url
    }
  }
  if (prefetchItems.length === 0) return
  fetch(`${appStore.proxyBaseUrl}/proxy/image-prefetch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: `vid:${props.tabId}:${Date.now()}`, items: prefetchItems })
  }).catch(() => {})
}

async function loadData(reset = true) {
  hasLoadedOnce.value = true
  if (reset) {
    page.value = 1
    loading.value = true
    warning.value = ''
  } else {
    if (!hasMore.value || loadingMore.value) return
    page.value += 1
    loadingMore.value = true
  }

  try {
    const res = await window.cinebox.getCatalog({
      mode: browseMode.value,
      mediaType: mediaType.value,
      tag: selectedTag.value,
      genre: selectedGenre.value === '全部' ? undefined : selectedGenre.value,
      region: selectedRegion.value === '全部' ? undefined : selectedRegion.value,
      year: selectedYear.value === '全部' ? undefined : selectedYear.value,
      sort: selectedSort.value,
      sourceId: selectedSourceId.value || enabledSources.value[0]?.id,
      typeId: selectedTypeId.value,
      page: page.value,
      pageSize: 24
    })

    if (reset) {
      items.value = res.items
      triggerVideoCoverPrefetch(res.items)
    } else {
      const seen = new Set(items.value.map((i) => i.id))
      const appended = res.items.filter((i) => !seen.has(i.id))
      items.value.push(...appended)
      triggerVideoCoverPrefetch(appended)
    }
    hasMore.value = res.hasMore
    warning.value = res.warning || ''
    if (res.categories && res.categories.length > 0) {
      sourceCategories.value = res.categories
    }
  } catch (err) {
    warning.value = (err as Error).message || '数据加载失败'
  } finally {
    loading.value = false
    loadingMore.value = false
  }
}

function openDetail(item: MediaSummary) {
  if (isMobileApp) {
    launchMobileNativePlayback(item)
    return
  }
  playerStore.openDetail(item)
  router.push('/detail')
}

function quickPlay(item: MediaSummary) {
  if (isMobileApp) {
    launchMobileNativePlayback(item)
    return
  }
  playerStore.openFromMedia(item)
  router.push('/player')
}

function resumeHistory(h: (typeof appStore.history)[number]) {
  const media: MediaSummary = {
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

watch(
  () => appStore.sources.length,
  () => {
    if (!selectedSourceId.value && enabledSources.value.length > 0) {
      selectedSourceId.value = enabledSources.value[0].id
      if (props.tabId === 'source' && props.shouldLoad && !hasLoadedOnce.value) {
        void loadData(true)
      }
    }
  }
)

watch(
  () => props.shouldLoad,
  (ok) => {
    if (ok && !hasLoadedOnce.value) {
      if (enabledSources.value.length > 0 && !selectedSourceId.value) {
        selectedSourceId.value = enabledSources.value[0].id
      }
      void loadData(true)
    }
  },
  { immediate: true }
)

onMounted(() => {
  if (enabledSources.value.length > 0 && !selectedSourceId.value) {
    selectedSourceId.value = enabledSources.value[0].id
  }
})

defineExpose({
  refresh: () => loadData(true),
  loading
})
</script>

<template>
  <div
    class="relative w-full h-full overflow-y-auto bg-surface-bg"
    :class="isMobileApp ? 'px-3 py-2.5 space-y-2.5' : 'px-3.5 md:px-7 py-3.5 md:py-5 space-y-4 md:space-y-5'"
  >
    <!-- 移动端：单行横滑紧凑筛选区 -->
    <section v-if="isMobileApp && browseMode === 'douban'" class="space-y-2 text-[12.5px]">
      <div class="flex items-center gap-2">
        <span class="shrink-0 px-2.5 py-0.5 rounded-full bg-brand-soft text-brand text-[11px] font-semibold">
          类型
        </span>
        <div data-swipe-ignore class="flex-1 min-w-0 flex items-center gap-1 overflow-x-auto no-scrollbar">
          <button
            v-for="tag in currentQuickTags"
            :key="tag"
            type="button"
            class="shrink-0 whitespace-nowrap px-2.5 py-0.5 rounded-full transition"
            :class="
              selectedTag === tag ? 'text-brand font-semibold bg-brand-soft/60' : 'text-ink-muted'
            "
            @click="
              selectedTag = tag;
              loadData(true)
            "
          >
            {{ tag }}
          </button>
        </div>
      </div>

      <div class="flex items-center gap-2">
        <span class="shrink-0 px-2.5 py-0.5 rounded-full bg-brand-soft text-brand text-[11px] font-semibold">
          地区
        </span>
        <div data-swipe-ignore class="flex-1 min-w-0 flex items-center gap-1 overflow-x-auto no-scrollbar">
          <button
            v-for="r in regions"
            :key="r"
            type="button"
            class="shrink-0 whitespace-nowrap px-2.5 py-0.5 rounded-full transition"
            :class="
              selectedRegion === r ? 'text-brand font-semibold bg-brand-soft/60' : 'text-ink-muted'
            "
            @click="
              selectedRegion = r;
              loadData(true)
            "
          >
            {{ formatMobileRegion(r) }}
          </button>
        </div>
      </div>

      <template v-if="showMoreFilters">
        <div class="flex items-center gap-2">
          <span class="shrink-0 px-2.5 py-0.5 rounded-full bg-brand-soft text-brand text-[11px] font-semibold">
            风格
          </span>
          <div data-swipe-ignore class="flex-1 min-w-0 flex items-center gap-1 overflow-x-auto no-scrollbar">
            <button
              v-for="g in genres"
              :key="g"
              type="button"
              class="shrink-0 whitespace-nowrap px-2.5 py-0.5 rounded-full transition"
              :class="
                selectedGenre === g ? 'text-brand font-semibold bg-brand-soft/60' : 'text-ink-muted'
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

        <div class="flex items-center gap-2">
          <span class="shrink-0 px-2.5 py-0.5 rounded-full bg-brand-soft text-brand text-[11px] font-semibold">
            年代
          </span>
          <div data-swipe-ignore class="flex-1 min-w-0 flex items-center gap-1 overflow-x-auto no-scrollbar">
            <button
              v-for="y in years"
              :key="y"
              type="button"
              class="shrink-0 whitespace-nowrap px-2.5 py-0.5 rounded-full transition"
              :class="
                selectedYear === y ? 'text-brand font-semibold bg-brand-soft/60' : 'text-ink-muted'
              "
              @click="
                selectedYear = y;
                loadData(true)
              "
            >
              {{ y === '2010,2019' ? '2010-2019' : y }}
            </button>
          </div>
        </div>
      </template>

      <div class="flex items-center justify-between pt-0.5">
        <div class="flex items-center">
          <template v-for="(s, idx) in sorts" :key="s.id">
            <span v-if="idx > 0" class="mx-2 text-surface-border text-[11px] select-none">|</span>
            <button
              type="button"
              class="py-0.5 text-[13px] transition"
              :class="selectedSort === s.id ? 'text-ink font-bold' : 'text-ink-muted'"
              @click="
                selectedSort = s.id;
                loadData(true)
              "
            >
              {{ s.shortLabel }}
            </button>
          </template>
        </div>

        <button
          type="button"
          class="inline-flex items-center gap-0.5 text-[12px] text-ink-muted active:text-brand transition shrink-0"
          @click="showMoreFilters = !showMoreFilters"
        >
          <span>{{ showMoreFilters ? '收起筛选' : '更多筛选' }}</span>
          <ChevronUp v-if="showMoreFilters" class="w-3.5 h-3.5" />
          <ChevronDown v-else class="w-3.5 h-3.5" />
        </button>
      </div>
    </section>

    <!-- 移动端：源站直览单行横滑筛选区 -->
    <section v-else-if="isMobileApp" class="space-y-2 text-[12.5px]">
      <div class="flex items-center gap-2">
        <span class="shrink-0 px-2.5 py-0.5 rounded-full bg-brand-soft text-brand text-[11px] font-semibold">
          片源
        </span>
        <div data-swipe-ignore class="flex-1 min-w-0 flex items-center gap-1 overflow-x-auto no-scrollbar">
          <button
            v-for="src in enabledSources"
            :key="src.id"
            type="button"
            class="shrink-0 whitespace-nowrap px-2.5 py-0.5 rounded-full transition"
            :class="
              selectedSourceId === src.id ? 'text-brand font-semibold bg-brand-soft/60' : 'text-ink-muted'
            "
            @click="
              selectedSourceId = src.id;
              selectedTypeId = 'all';
              sourceCategories = [];
              loadData(true)
            "
          >
            {{ src.name }}
          </button>
        </div>
      </div>

      <div v-if="sourceCategories.length > 0" class="flex items-center gap-2">
        <span class="shrink-0 px-2.5 py-0.5 rounded-full bg-brand-soft text-brand text-[11px] font-semibold">
          分类
        </span>
        <div data-swipe-ignore class="flex-1 min-w-0 flex items-center gap-1 overflow-x-auto no-scrollbar">
          <button
            type="button"
            class="shrink-0 whitespace-nowrap px-2.5 py-0.5 rounded-full transition"
            :class="selectedTypeId === 'all' ? 'text-brand font-semibold bg-brand-soft/60' : 'text-ink-muted'"
            @click="
              selectedTypeId = 'all';
              loadData(true)
            "
          >
            全部
          </button>
          <button
            v-for="cat in sourceCategories"
            :key="cat.id"
            type="button"
            class="shrink-0 whitespace-nowrap px-2.5 py-0.5 rounded-full transition"
            :class="
              selectedTypeId === cat.id ? 'text-brand font-semibold bg-brand-soft/60' : 'text-ink-muted'
            "
            @click="
              selectedTypeId = cat.id;
              loadData(true)
            "
          >
            {{ cat.name }}
          </button>
        </div>
      </div>
    </section>

    <!-- 桌面端：扁平多行标签筛选区 -->
    <section v-else-if="browseMode === 'douban'" class="space-y-2.5 text-[13px]">
      <div class="flex items-center justify-between gap-4">
        <div class="flex flex-wrap items-center gap-1.5">
          <button
            v-for="s in sorts"
            :key="s.id"
            type="button"
            class="px-3 py-1 rounded-md transition cursor-pointer"
            :class="
              selectedSort === s.id
                ? 'bg-brand-soft text-brand font-medium'
                : 'text-ink-muted hover:text-ink'
            "
            @click="
              selectedSort = s.id;
              loadData(true)
            "
          >
            {{ s.label }}
          </button>
        </div>

        <button
          type="button"
          class="inline-flex items-center gap-1 px-3 py-1 rounded-md border border-surface-border text-xs text-ink-muted hover:text-ink hover:border-brand/40 transition shrink-0 cursor-pointer"
          @click="showMoreFilters = !showMoreFilters"
        >
          <span>更多筛选</span>
          <ChevronUp v-if="showMoreFilters" class="w-3.5 h-3.5" />
          <ChevronDown v-else class="w-3.5 h-3.5" />
        </button>
      </div>

      <div class="flex flex-wrap items-center gap-1.5">
        <button
          v-for="tag in currentQuickTags"
          :key="tag"
          type="button"
          class="px-3 py-1 rounded-md transition cursor-pointer"
          :class="
            selectedTag === tag
              ? 'bg-brand-soft text-brand font-medium'
              : 'text-ink-muted hover:text-ink'
          "
          @click="
            selectedTag = tag;
            loadData(true)
          "
        >
          {{ tag }}
        </button>
      </div>

      <div class="flex flex-wrap items-center gap-1.5">
        <button
          v-for="r in regions"
          :key="r"
          type="button"
          class="px-3 py-1 rounded-md transition cursor-pointer"
          :class="
            selectedRegion === r
              ? 'bg-brand-soft text-brand font-medium'
              : 'text-ink-muted hover:text-ink'
          "
          @click="
            selectedRegion = r;
            loadData(true)
          "
        >
          {{ r === '全部' ? '全部地区' : r }}
        </button>
      </div>

      <template v-if="showMoreFilters">
        <div class="flex flex-wrap items-center gap-1.5">
          <button
            v-for="g in genres"
            :key="g"
            type="button"
            class="px-3 py-1 rounded-md transition cursor-pointer"
            :class="
              selectedGenre === g
                ? 'bg-brand-soft text-brand font-medium'
                : 'text-ink-muted hover:text-ink'
            "
            @click="
              selectedGenre = g;
              loadData(true)
            "
          >
            {{ g === '全部' ? '全部风格' : g }}
          </button>
        </div>

        <div class="flex flex-wrap items-center gap-1.5">
          <button
            v-for="y in years"
            :key="y"
            type="button"
            class="px-3 py-1 rounded-md transition cursor-pointer"
            :class="
              selectedYear === y
                ? 'bg-brand-soft text-brand font-medium'
                : 'text-ink-muted hover:text-ink'
            "
            @click="
              selectedYear = y;
              loadData(true)
            "
          >
            {{ y === '全部' ? '全部年份' : y === '2010,2019' ? '2010-2019' : y }}
          </button>
        </div>
      </template>
    </section>

    <!-- 桌面端源站直览扁平筛选区 -->
    <section v-else class="space-y-2.5 text-[13px]">
      <div class="flex flex-wrap items-center gap-1.5">
        <span class="text-xs text-ink-faint mr-1">采集源</span>
        <button
          v-for="src in enabledSources"
          :key="src.id"
          type="button"
          class="px-3 py-1 rounded-md transition cursor-pointer"
          :class="
            selectedSourceId === src.id
              ? 'bg-brand-soft text-brand font-medium'
              : 'text-ink-muted hover:text-ink'
          "
          @click="
            selectedSourceId = src.id;
            selectedTypeId = 'all';
            sourceCategories = [];
            loadData(true)
          "
        >
          {{ src.name }}
        </button>
      </div>

      <div v-if="sourceCategories.length > 0" class="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          class="px-3 py-1 rounded-md transition cursor-pointer"
          :class="
            selectedTypeId === 'all'
              ? 'bg-brand-soft text-brand font-medium'
              : 'text-ink-muted hover:text-ink'
          "
          @click="
            selectedTypeId = 'all';
            loadData(true)
          "
        >
          全部分类
        </button>
        <button
          v-for="cat in sourceCategories"
          :key="cat.id"
          type="button"
          class="px-3 py-1 rounded-md transition cursor-pointer"
          :class="
            selectedTypeId === cat.id
              ? 'bg-brand-soft text-brand font-medium'
              : 'text-ink-muted hover:text-ink'
          "
          @click="
            selectedTypeId = cat.id;
            loadData(true)
          "
        >
          {{ cat.name }}
        </button>
      </div>
    </section>

    <!-- 轻量化单行“继续观看”条（与漫画首页“继续阅读”像素级对齐） -->
    <div
      v-if="latestHistory.length > 0"
      data-swipe-ignore
      class="flex items-center gap-2 overflow-x-auto no-scrollbar border-t border-surface-border/70"
      :class="isMobileApp ? 'pt-2 pb-0.5' : 'pt-3 pb-1 gap-2.5'"
      @wheel="onHorizontalWheel"
    >
      <span class="inline-flex items-center gap-1 text-xs font-semibold text-ink-muted shrink-0">
        <Clock class="w-3.5 h-3.5 text-brand" />
        继续观看
      </span>
      <button
        v-for="h in latestHistory"
        :key="h.key"
        type="button"
        class="flex items-center gap-1.5 rounded-lg bg-surface-panel hover:bg-surface-subtle border border-surface-border/60 transition shrink-0 cursor-pointer text-left"
        :class="isMobileApp ? 'pl-1.5 pr-2 py-1 max-w-[220px]' : 'pl-2 pr-2.5 py-1.5 gap-2 max-w-[260px]'"
        @click="resumeHistory(h)"
      >
        <img
          v-if="h.poster"
          :src="h.poster"
          :alt="h.title"
          loading="lazy"
          class="w-5 h-7 rounded object-cover shrink-0 bg-surface-subtle"
        />
        <span class="text-xs font-medium text-ink truncate">{{ h.title }}</span>
        <span class="text-[11px] text-brand shrink-0">
          {{ h.episodeName }} · {{ Math.floor(h.positionSec / 60) }}:{{ String(Math.floor(h.positionSec % 60)).padStart(2, '0') }}
        </span>
        <ChevronRight class="w-3 h-3 text-ink-faint shrink-0" />
      </button>
      <button
        type="button"
        class="inline-flex items-center gap-0.5 text-[11px] text-ink-muted hover:text-brand shrink-0 pl-1 cursor-pointer"
        @click="router.push({ path: '/library', query: { tab: 'history' } })"
      >
        <span>全部</span>
        <ChevronRight class="w-3 h-3" />
      </button>
    </div>

    <!-- 异常提示 -->
    <div
      v-if="warning"
      class="flex items-center justify-between gap-3 rounded-xl bg-amber-500/10 border border-amber-500/25 px-4 py-2.5 text-xs text-amber-800 dark:text-amber-200"
    >
      <div class="flex items-center gap-2">
        <AlertCircle class="w-4 h-4 shrink-0 text-amber-500" />
        <span>{{ warning }}</span>
      </div>
      <button
        v-if="browseMode === 'douban'"
        type="button"
        class="px-3 py-1 rounded-md bg-amber-500/20 hover:bg-amber-500/30 shrink-0 transition"
        @click="appStore.setDiscoverTab('source')"
      >
        切到源站直览
      </button>
    </div>

    <!-- 骨架屏 -->
    <div
      v-if="loading && items.length === 0"
      class="grid"
      :class="
        isMobileApp
          ? 'grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-x-2.5 gap-y-3.5'
          : 'grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-x-4 gap-y-6'
      "
    >
      <div v-for="n in 12" :key="n" class="animate-pulse">
        <div
          class="bg-surface-subtle"
          :class="isMobileApp ? 'aspect-[2/3] rounded-lg' : 'aspect-[3/4] rounded-xl'"
        />
        <div class="pt-2 space-y-1.5">
          <div class="h-3 bg-surface-subtle rounded w-4/5" />
          <div class="h-2.5 bg-surface-subtle/70 rounded w-1/2" />
        </div>
      </div>
    </div>

    <!-- 高密度海报网格 -->
    <div
      v-else-if="items.length > 0"
      class="grid"
      :class="
        isMobileApp
          ? 'grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-x-2.5 gap-y-3.5'
          : 'grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-x-4 gap-y-6'
      "
    >
      <MediaCard
        v-for="(it, idx) in items"
        :key="it.id"
        :item="it"
        :compact="isMobileApp"
        :eager="idx < 9"
        @select="openDetail"
        @play="quickPlay"
      />
    </div>

    <div v-else-if="!loading && hasLoadedOnce" class="py-20 text-center text-sm text-ink-muted">
      暂无匹配影片，可切换筛选条件或使用搜索框全网搜片
    </div>

    <!-- 加载更多 -->
    <div v-if="!loading && items.length > 0 && hasMore" class="flex justify-center pt-2 pb-8">
      <button
        type="button"
        :disabled="loadingMore"
        class="inline-flex items-center gap-2 px-6 py-2 rounded-lg bg-surface-panel hover:bg-surface-subtle border border-surface-border text-xs font-medium text-ink transition disabled:opacity-50 cursor-pointer"
        @click="loadData(false)"
      >
        <Loader2 v-if="loadingMore" class="w-3.5 h-3.5 animate-spin text-brand" />
        <span>{{ loadingMore ? '正在加载更多...' : '加载更多影片' }}</span>
      </button>
    </div>

    <!-- PC 桌面端右下角悬浮刷新按钮（移动端由外层 DiscoverView 统一悬浮，避免被 transform 容器裁剪） -->
    <button
      v-if="!isMobileApp"
      type="button"
      title="刷新列表"
      class="fixed z-30 right-6 bottom-6 w-10 h-10 rounded-xl bg-surface-bg border border-surface-border shadow-elevated flex items-center justify-center text-ink-muted hover:text-brand hover:border-brand/50 transition cursor-pointer"
      @click="loadData(true)"
    >
      <RefreshCw class="w-4 h-4" :class="{ 'animate-spin text-brand': loading }" />
    </button>
  </div>
</template>
