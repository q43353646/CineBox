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
import MediaCard from '../components/MediaCard.vue'
import { isMobileApp } from '../bridge/env'
import { launchMobileNativePlayback } from '../bridge/mobilePlayerLauncher'
import { useAppStore } from '../stores/appStore'
import { usePlayerStore } from '../stores/playerStore'

const router = useRouter()
const appStore = useAppStore()
const playerStore = usePlayerStore()

const browseMode = computed<'douban' | 'source'>(() =>
  appStore.discoverTab === 'source' ? 'source' : 'douban'
)
const mediaType = computed<'tv' | 'movie' | 'show' | 'anime'>(() =>
  appStore.discoverTab === 'source' ? 'tv' : appStore.discoverTab
)

const selectedTag = ref('热门')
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

const quickTagsMap: Record<string, string[]> = {
  tv: ['热门', '国产剧', '美剧', '韩剧', '日剧', '港剧', '英剧', '豆瓣高分'],
  movie: ['热门', '最新', '豆瓣高分', '华语', '欧美', '韩国', '日本', '动作', '科幻', '悬疑'],
  anime: ['热门', '全部', '日本动画', '国产动画'],
  show: ['热门', '全部', '真人秀', '脱口秀']
}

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

async function loadData(reset = true) {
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
    } else {
      const seen = new Set(items.value.map((i) => i.id))
      items.value.push(...res.items.filter((i) => !seen.has(i.id)))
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
  () => appStore.discoverTab,
  (tab) => {
    if (tab === 'source') {
      if (!selectedSourceId.value && enabledSources.value.length > 0) {
        selectedSourceId.value = enabledSources.value[0].id
      }
      selectedTypeId.value = 'all'
      sourceCategories.value = []
    } else {
      selectedTag.value = quickTagsMap[tab]?.[0] || '热门'
      selectedGenre.value = '全部'
      selectedRegion.value = '全部'
      selectedYear.value = '全部'
    }
    loadData(true)
  }
)

watch(
  () => appStore.sources.length,
  () => {
    if (!selectedSourceId.value && enabledSources.value.length > 0) {
      selectedSourceId.value = enabledSources.value[0].id
    }
  }
)

onMounted(() => {
  if (enabledSources.value.length > 0) {
    selectedSourceId.value = enabledSources.value[0].id
  }
  loadData(true)
})

// 移动端左右滑动切换分类（自动避让内部横向滚动筛选条/最近观看条）
const discoverTabOrder = ['tv', 'movie', 'anime', 'show', 'source'] as const
let swipeStartX = 0
let swipeStartY = 0
let swipeStartAt = 0
let swipeIgnored = false

function isInsideHorizontalScroller(target: EventTarget | null): boolean {
  let el = target as HTMLElement | null
  while (el) {
    if (el.dataset?.swipeIgnore !== undefined) return true
    if (el.classList?.contains('overflow-x-auto') && el.scrollWidth > el.clientWidth + 4) {
      return true
    }
    el = el.parentElement
  }
  return false
}

function onDiscoverTouchStart(evt: TouchEvent) {
  if (!isMobileApp || evt.touches.length !== 1) return
  swipeIgnored = isInsideHorizontalScroller(evt.target)
  if (swipeIgnored) return
  swipeStartX = evt.touches[0].clientX
  swipeStartY = evt.touches[0].clientY
  swipeStartAt = Date.now()
}

function onDiscoverTouchEnd(evt: TouchEvent) {
  if (!isMobileApp || swipeIgnored || evt.changedTouches.length !== 1) return
  const dt = Date.now() - swipeStartAt
  if (dt > 550) return
  const dx = evt.changedTouches[0].clientX - swipeStartX
  const dy = evt.changedTouches[0].clientY - swipeStartY
  if (Math.abs(dx) < 64 || Math.abs(dx) < Math.abs(dy) * 1.5) return
  const curIdx = discoverTabOrder.indexOf(appStore.discoverTab)
  if (curIdx < 0) return
  const nextIdx = dx < 0 ? curIdx + 1 : curIdx - 1
  if (nextIdx >= 0 && nextIdx < discoverTabOrder.length) {
    appStore.setDiscoverTab(discoverTabOrder[nextIdx])
  }
}
</script>

<template>
  <div
    class="relative h-full overflow-y-auto bg-surface-bg"
    :class="isMobileApp ? 'px-3 py-2.5 space-y-2.5' : 'px-3.5 md:px-7 py-3.5 md:py-5 space-y-4 md:space-y-5'"
    @touchstart.passive="onDiscoverTouchStart"
    @touchend.passive="onDiscoverTouchEnd"
  >
    <!-- 移动端：爱奇艺风单行横滑紧凑筛选区（绝不折行撑爆首屏） -->
    <section v-if="isMobileApp && browseMode === 'douban'" class="space-y-2 text-[12.5px]">
      <!-- 第 1 行：类型单行横滑 -->
      <div class="flex items-center gap-2">
        <span class="shrink-0 px-2.5 py-0.5 rounded-full bg-brand-soft text-brand text-[11px] font-semibold">
          类型
        </span>
        <div class="flex-1 min-w-0 flex items-center gap-1 overflow-x-auto no-scrollbar">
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

      <!-- 第 2 行：地区单行横滑 -->
      <div class="flex items-center gap-2">
        <span class="shrink-0 px-2.5 py-0.5 rounded-full bg-brand-soft text-brand text-[11px] font-semibold">
          地区
        </span>
        <div class="flex-1 min-w-0 flex items-center gap-1 overflow-x-auto no-scrollbar">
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

      <!-- 折叠展开：风格 + 年份单行横滑 -->
      <template v-if="showMoreFilters">
        <div class="flex items-center gap-2">
          <span class="shrink-0 px-2.5 py-0.5 rounded-full bg-brand-soft text-brand text-[11px] font-semibold">
            风格
          </span>
          <div class="flex-1 min-w-0 flex items-center gap-1 overflow-x-auto no-scrollbar">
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
          <div class="flex-1 min-w-0 flex items-center gap-1 overflow-x-auto no-scrollbar">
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

      <!-- 第 3 行：最热 | 最新 | 高分 + 更多筛选 -->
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
        <div class="flex-1 min-w-0 flex items-center gap-1 overflow-x-auto no-scrollbar">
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
        <div class="flex-1 min-w-0 flex items-center gap-1 overflow-x-auto no-scrollbar">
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

    <!-- 桌面端：B站追番同款扁平多行标签筛选区（无厚重卡片边框与下拉框） -->
    <section v-else-if="browseMode === 'douban'" class="space-y-2.5 text-[13px]">
      <!-- 第 1 行：排序 + 右侧“更多筛选”折叠开关 -->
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

      <!-- 第 2 行：快捷频道榜单 -->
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

      <!-- 第 3 行：地区 -->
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

      <!-- 折叠展开：风格与年份 -->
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

    <!-- 源站直览扁平筛选区 -->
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

    <!-- 轻量化单行“继续观看”条 -->
    <div
      v-if="latestHistory.length > 0"
      class="flex items-center gap-2 overflow-x-auto no-scrollbar border-t border-surface-border/70"
      :class="isMobileApp ? 'pt-2 pb-0.5' : 'pt-3 pb-1 gap-2.5'"
    >
      <span class="inline-flex items-center gap-1 text-xs font-semibold text-ink-muted shrink-0">
        <Clock class="w-3.5 h-3.5 text-brand" />
        继续观看
      </span>
      <button
        v-for="h in latestHistory"
        :key="h.key"
        type="button"
        class="flex items-center gap-1.5 rounded-lg bg-surface-panel hover:bg-surface-subtle transition shrink-0 cursor-pointer"
        :class="isMobileApp ? 'px-2.5 py-1 max-w-[200px]' : 'px-3 py-1.5 gap-2 max-w-[240px]'"
        @click="resumeHistory(h)"
      >
        <span class="text-xs font-medium text-ink truncate">{{ h.title }}</span>
        <span class="text-[11px] text-ink-faint shrink-0">
          {{ h.episodeName }} · {{ Math.floor(h.positionSec / 60) }}:{{ String(Math.floor(h.positionSec % 60)).padStart(2, '0') }}
        </span>
        <ChevronRight class="w-3 h-3 text-ink-faint shrink-0" />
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
      v-if="loading"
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
        v-for="it in items"
        :key="it.id"
        :item="it"
        :compact="isMobileApp"
        @select="openDetail"
        @play="quickPlay"
      />
    </div>

    <div v-else class="py-20 text-center text-sm text-ink-muted">
      暂无匹配影片，可切换筛选条件或使用右上角搜索框全网搜片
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

    <!-- 右下角悬浮刷新按钮（移动端自动上移避开底部 4-Tab 导航栏） -->
    <button
      type="button"
      title="刷新列表"
      class="fixed z-30 w-10 h-10 rounded-xl bg-surface-bg border border-surface-border shadow-elevated flex items-center justify-center text-ink-muted hover:text-brand hover:border-brand/50 transition cursor-pointer"
      :class="isMobileApp ? 'right-4 bottom-20' : 'right-6 bottom-6'"
      :style="isMobileApp ? { bottom: 'calc(5rem + env(safe-area-inset-bottom))' } : undefined"
      @click="loadData(true)"
    >
      <RefreshCw class="w-4 h-4" :class="{ 'animate-spin text-brand': loading }" />
    </button>
  </div>
</template>
