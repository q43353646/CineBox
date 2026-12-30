<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  BookOpen,
  Clock,
  Film,
  Info,
  Layers,
  Loader2,
  Play,
  Search,
  Sparkles,
  Trash2,
  X
} from 'lucide-vue-next'
import type { AggregatedSearchResult, ComicAggregatedResult, ComicSummary } from '@shared/types'
import { isMobileApp } from '../bridge/env'
import { launchMobileNativePlayback } from '../bridge/mobilePlayerLauncher'
import { useAppStore } from '../stores/appStore'
import { useComicStore } from '../stores/comicStore'
import { usePlayerStore } from '../stores/playerStore'
import { useSearchStore } from '../stores/searchStore'

const route = useRoute()
const router = useRouter()
const appStore = useAppStore()
const comicStore = useComicStore()
const playerStore = usePlayerStore()
const searchStore = useSearchStore()

const activeTab = ref<'video' | 'comic'>(route.query.tab === 'comic' ? 'comic' : 'video')
const failedPosters = ref<Record<string, boolean>>({})

// 统一输入框：随当前 Tab 读写对应 store 关键词，切换 Tab 时自动沿用当前关键词
const queryInput = computed({
  get: () => (activeTab.value === 'comic' ? comicStore.searchKeyword : searchStore.queryInput),
  set: (v: string) => {
    if (activeTab.value === 'comic') {
      comicStore.searchKeyword = v
    } else {
      searchStore.queryInput = v
    }
  }
})

// 影视态
const videoResults = computed(() => searchStore.results)
const videoSearching = computed(() => searchStore.searching)
const videoSearchedOnce = computed(() => searchStore.searchedOnce)
const videoProgress = computed(() => searchStore.progress)
const searchHistory = computed(() => searchStore.searchHistory)

// 漫画态
const comicResults = computed<ComicAggregatedResult[]>(() => comicStore.searchResults)
const comicSearching = computed(() => comicStore.searching)
const comicProgressPercent = computed(() => {
  if (!comicStore.searchTotal) return 0
  return Math.min(100, Math.round((comicStore.searchDone / comicStore.searchTotal) * 100))
})

const enabledVideoApiCount = computed(() => appStore.sources.filter((s) => s.enabled).length)
const enabledVideoWebCount = computed(() => appStore.webRules.filter((r) => r.enabled).length)
const totalEnabledVideoSources = computed(
  () => enabledVideoApiCount.value + enabledVideoWebCount.value
)

const isBusy = computed(() => (activeTab.value === 'comic' ? comicSearching.value : videoSearching.value))

const videoHotKeywords = ['庆余年', '狂飙', '凡人修仙传', '三体', '唐朝诡事录', '莲花楼', '流浪地球', '漫长的季节']
const comicHotKeywords = ['一人之下', '斗破苍穹', '海贼王', '鬼灭之刃', '我独自升级', '间谍过家家', '咒术回战', '镖人']
const currentHotKeywords = computed(() =>
  activeTab.value === 'comic' ? comicHotKeywords : videoHotKeywords
)

function getMaxEpisodeCount(item: AggregatedSearchResult): number {
  let maxCount = 0
  for (const line of item.lines || []) {
    const n = line.episodes?.length || 0
    if (n > maxCount) maxCount = n
  }
  return maxCount
}

function getMobileEpisodeBadge(item: AggregatedSearchResult): string {
  const maxEp = getMaxEpisodeCount(item)
  if (maxEp > 1) return `最多 ${maxEp} 集`
  if (item.remarks) return item.remarks
  return maxEp === 1 ? '全 1 集' : ''
}

function markPosterFailed(key: string) {
  failedPosters.value = { ...failedPosters.value, [key]: true }
}

function resolveComicCover(cover: string, sourceId?: string, coverReferer?: string): string {
  return comicStore.resolveCoverUrl(cover, sourceId, coverReferer)
}

async function runUnifiedSearch(rawKw?: string, force = false) {
  const kw = (rawKw !== undefined ? rawKw : queryInput.value).trim()
  if (!kw) return
  if (activeTab.value === 'comic') {
    await comicStore.runSearch(kw)
  } else {
    await searchStore.runSearch(kw, {
      incognitoMode: Boolean(appStore.settings?.incognitoMode),
      force
    })
  }
}

function clearInput() {
  if (activeTab.value === 'comic') {
    comicStore.runSearch('')
  } else {
    searchStore.queryInput = ''
  }
}

async function switchTab(next: 'video' | 'comic') {
  if (activeTab.value === next) return
  const currentKw = queryInput.value.trim()
  activeTab.value = next
  if (currentKw) {
    if (next === 'comic') {
      comicStore.searchKeyword = currentKw
      if (comicStore.searchResults.length === 0 || comicStore.searchKeyword !== currentKw) {
        await comicStore.runSearch(currentKw)
      }
    } else {
      searchStore.queryInput = currentKw
      if (searchStore.activeQuery !== currentKw || searchStore.results.length === 0) {
        await searchStore.runSearch(currentKw, {
          incognitoMode: Boolean(appStore.settings?.incognitoMode),
          force: false
        })
      }
    }
  }
}

function openVideoDetail(item: AggregatedSearchResult) {
  const media = {
    id: item.key,
    title: item.title,
    poster: item.poster,
    year: item.year,
    area: item.area,
    typeName: item.typeName,
    remarks: item.remarks,
    actors: item.actors,
    director: item.director,
    description: item.description,
    matchedLines: item.lines,
    sourceCount: item.lines.length
  }
  if (isMobileApp) {
    launchMobileNativePlayback(media, { continueStreamLines: videoSearching.value })
    return
  }
  playerStore.openDetail(media)
  router.push('/detail')
}

function playVideoDirectly(item: AggregatedSearchResult, preferredSourceId?: string) {
  const media = {
    id: item.key,
    title: item.title,
    poster: item.poster,
    year: item.year,
    area: item.area,
    typeName: item.typeName,
    remarks: item.remarks,
    actors: item.actors,
    director: item.director,
    description: item.description,
    matchedLines: item.lines,
    sourceCount: item.lines.length
  }
  if (isMobileApp) {
    launchMobileNativePlayback(media, {
      initialSourceId: preferredSourceId,
      continueStreamLines: videoSearching.value
    })
    return
  }
  playerStore.openFromMedia(media, { initialSourceId: preferredSourceId })
  router.push('/player')
}

function openComicDetail(hit: ComicSummary, allHits?: ComicSummary[]) {
  if (allHits && allHits.length > 1) {
    comicStore.rememberAggregatedHits(hit.title, allHits)
  }
  router.push({
    path: '/comic/detail',
    query: {
      sourceId: hit.sourceId,
      comicId: hit.id,
      title: hit.title,
      cover: hit.cover,
      coverReferer: hit.coverReferer || ''
    }
  })
}

// 移动端结果区左右轻滑切换 影视 <-> 漫画
let swipeStartX = 0
let swipeStartY = 0
let swipeStartAt = 0

function onTouchStart(evt: TouchEvent) {
  if (!isMobileApp || evt.touches.length !== 1) return
  swipeStartX = evt.touches[0].clientX
  swipeStartY = evt.touches[0].clientY
  swipeStartAt = Date.now()
}

function onTouchEnd(evt: TouchEvent) {
  if (!isMobileApp || evt.changedTouches.length !== 1) return
  if (Date.now() - swipeStartAt > 500) return
  const dx = evt.changedTouches[0].clientX - swipeStartX
  const dy = evt.changedTouches[0].clientY - swipeStartY
  if (Math.abs(dx) < 70 || Math.abs(dx) < Math.abs(dy) * 1.6) return
  if (dx < 0 && activeTab.value === 'video') {
    void switchTab('comic')
  } else if (dx > 0 && activeTab.value === 'comic') {
    void switchTab('video')
  }
}

watch(
  () => [route.query.tab, route.query.q, route.query.ts],
  ([tab, q, ts], [_prevTab, prevQ, prevTs]) => {
    if (tab === 'comic' || tab === 'video') {
      activeTab.value = tab
    }
    if (typeof q === 'string' && q.trim()) {
      const changed = q !== prevQ || ts !== prevTs
      if (changed) {
        void runUnifiedSearch(q, Boolean(ts && ts !== prevTs))
      }
    }
  }
)

onMounted(async () => {
  searchStore.ensureSubscribed()
  searchStore.loadSearchHistory()
  await comicStore.init()
  if (route.query.tab === 'comic' || route.query.tab === 'video') {
    activeTab.value = route.query.tab
  }
  const initialQ = typeof route.query.q === 'string' ? route.query.q.trim() : ''
  if (initialQ) {
    await runUnifiedSearch(initialQ, false)
  }
})
</script>

<template>
  <div
    class="h-full overflow-y-auto bg-surface-bg"
    :class="isMobileApp ? 'px-3 py-3 space-y-3' : 'px-4 md:px-7 py-4 md:py-5 space-y-4'"
    @touchstart.passive="onTouchStart"
    @touchend.passive="onTouchEnd"
  >
    <!-- 一体化聚合搜索头：圆角搜索框 + 分段「影视 | 漫画」切换胶囊 -->
    <section
      class="max-w-5xl mx-auto bg-surface-panel border border-surface-border/75 shadow-soft"
      :class="isMobileApp ? 'rounded-2xl p-3 space-y-2.5' : 'rounded-3xl p-4 md:p-5 space-y-3.5'"
    >
      <!-- 分段切换胶囊 -->
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div
          class="inline-flex items-center p-1 rounded-full bg-surface-subtle border border-surface-border/75 shrink-0"
        >
          <button
            type="button"
            class="px-3.5 sm:px-4 py-1.5 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer"
            :class="
              activeTab === 'video'
                ? 'bg-brand text-white shadow-soft'
                : 'text-ink-muted hover:text-ink'
            "
            @click="switchTab('video')"
          >
            <Film class="w-3.5 h-3.5 shrink-0" />
            <span>影视搜索</span>
          </button>
          <button
            type="button"
            class="px-3.5 sm:px-4 py-1.5 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer"
            :class="
              activeTab === 'comic'
                ? 'bg-brand text-white shadow-soft'
                : 'text-ink-muted hover:text-ink'
            "
            @click="switchTab('comic')"
          >
            <BookOpen class="w-3.5 h-3.5 shrink-0" />
            <span>漫画搜索</span>
          </button>
        </div>

        <button
          type="button"
          class="text-[11px] text-ink-muted hover:text-brand whitespace-nowrap shrink-0 transition cursor-pointer"
          @click="
            router.push({
              path: '/settings',
              query: { section: 'sourceHub', tab: activeTab }
            })
          "
        >
          <template v-if="activeTab === 'comic'">
            {{ isMobileApp ? `${comicStore.enabledSources.length}/${comicStore.sources.length} 图源` : `已启用 ${comicStore.enabledSources.length} / ${comicStore.sources.length} 个图源` }}
          </template>
          <template v-else>
            {{
              isMobileApp
                ? `${totalEnabledVideoSources} 源 (${enabledVideoApiCount}+${enabledVideoWebCount})`
                : `已启用 ${totalEnabledVideoSources} 个片源（${enabledVideoApiCount} 采集 + ${enabledVideoWebCount} 网页）`
            }}
          </template>
        </button>
      </div>

      <!-- 搜索框 -->
      <form class="flex gap-2" @submit.prevent="runUnifiedSearch(undefined, true)">
        <div class="relative flex-1 min-w-0">
          <Search
            class="w-4 h-4 text-ink-faint absolute top-1/2 -translate-y-1/2 pointer-events-none"
            :class="isMobileApp ? 'left-3.5' : 'left-4'"
          />
          <input
            v-model="queryInput"
            type="text"
            :placeholder="
              activeTab === 'comic'
                ? '搜索国漫、日漫、韩漫...'
                : '搜索影视、剧集、动漫...'
            "
            class="w-full rounded-full bg-surface-subtle/90 border border-surface-border text-ink placeholder-ink-faint focus:outline-none focus:bg-surface-bg focus:border-brand transition"
            :class="isMobileApp ? 'h-10 pl-10 pr-8 text-[13px]' : 'h-11 pl-11 pr-9 text-sm'"
          />
          <button
            v-if="queryInput"
            type="button"
            class="w-6 h-6 rounded-full flex items-center justify-center text-ink-faint hover:text-ink absolute right-2.5 top-1/2 -translate-y-1/2 cursor-pointer"
            @click="clearInput"
          >
            <X class="w-3.5 h-3.5" />
          </button>
        </div>
        <button
          type="submit"
          :disabled="isBusy"
          class="rounded-full bg-brand hover:bg-brand-hover text-xs font-semibold text-white transition disabled:opacity-50 inline-flex items-center gap-1.5 shadow-soft shrink-0 cursor-pointer"
          :class="isMobileApp ? 'px-4 h-10' : 'px-6 h-11'"
        >
          <Loader2 v-if="isBusy" class="w-4 h-4 animate-spin" />
          <span>{{ isBusy ? '搜索中' : '搜索' }}</span>
        </button>
      </form>

      <!-- 热门搜索标签 -->
      <div class="flex flex-wrap items-center gap-1.5">
        <span class="inline-flex items-center gap-1 text-[11px] text-ink-faint mr-0.5">
          <Sparkles class="w-3 h-3 text-brand" />
          热门：
        </span>
        <button
          v-for="kw in currentHotKeywords"
          :key="kw"
          type="button"
          class="px-2.5 py-1 rounded-full bg-surface-subtle hover:bg-brand-soft hover:text-brand text-[11.5px] text-ink-muted transition cursor-pointer"
          @click="runUnifiedSearch(kw, true)"
        >
          {{ kw }}
        </button>
      </div>

      <!-- 影视历史搜索记录 -->
      <div
        v-if="activeTab === 'video' && searchHistory.length > 0"
        class="flex flex-wrap items-center gap-1.5 pt-0.5"
      >
        <span class="inline-flex items-center gap-1 text-[11px] text-ink-faint">
          <Clock class="w-3 h-3" />
          历史：
        </span>
        <div
          v-for="kw in searchHistory"
          :key="kw"
          class="inline-flex items-center gap-1 pl-2.5 pr-1.5 py-1 rounded-full bg-surface-subtle/80 hover:bg-surface-hover text-[11.5px] text-ink-muted hover:text-ink transition"
        >
          <button type="button" class="leading-none cursor-pointer" @click="runUnifiedSearch(kw)">
            {{ kw }}
          </button>
          <button
            type="button"
            title="删除"
            class="p-0.5 rounded-full opacity-60 hover:opacity-100 cursor-pointer"
            @click.stop="searchStore.removeHistoryItem(kw)"
          >
            <X class="w-3 h-3" />
          </button>
        </div>
        <button
          type="button"
          class="ml-auto inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] text-ink-faint hover:text-rose-500 transition cursor-pointer"
          @click="searchStore.clearAllHistory()"
        >
          <Trash2 class="w-3 h-3" />
          清空
        </button>
      </div>

      <!-- 实时进度提示 -->
      <div v-if="activeTab === 'video' && videoSearching" class="flex items-center gap-2 text-xs text-ink-muted">
        <Loader2 class="w-3.5 h-3.5 animate-spin text-brand" />
        <span>正在聚合检索影视（{{ videoProgress.done }} / {{ videoProgress.total || '...' }}）</span>
      </div>
      <div v-if="activeTab === 'comic' && comicSearching" class="space-y-1">
        <div class="flex items-center gap-2 text-xs text-ink-muted">
          <Loader2 class="w-3.5 h-3.5 animate-spin text-brand" />
          <span>正在并发检索 {{ comicStore.searchDone }} / {{ comicStore.searchTotal }} 个漫画图源...</span>
        </div>
        <div class="h-1 rounded-full bg-surface-subtle overflow-hidden">
          <div
            class="h-full bg-brand rounded-full transition-all duration-300"
            :style="{ width: `${Math.max(12, comicProgressPercent)}%` }"
          />
        </div>
      </div>
    </section>

    <!-- Tab A：影视聚合搜索结果 -->
    <section v-if="activeTab === 'video'" class="max-w-5xl mx-auto space-y-2.5 pb-8">
      <template v-if="videoResults.length > 0">
        <div class="text-xs text-ink-muted px-1">
          共聚合 <strong class="text-ink">{{ videoResults.length }}</strong> 部影视
        </div>

        <!-- 移动端紧凑海报横卡 -->
        <div v-if="isMobileApp" class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <div
            v-for="item in videoResults"
            :key="item.key"
            class="flex items-start gap-3 p-2.5 rounded-2xl bg-surface-panel border border-surface-border/75 active:border-brand/60 transition shadow-soft cursor-pointer"
            @click="openVideoDetail(item)"
          >
            <div class="w-[78px] aspect-[2/3] self-start rounded-xl overflow-hidden bg-surface-subtle shrink-0">
              <img
                v-if="item.poster && !failedPosters[item.key]"
                :src="item.poster"
                :alt="item.title"
                loading="lazy"
                class="w-full h-full object-cover"
                @error="markPosterFailed(item.key)"
              />
              <div
                v-else
                class="w-full h-full flex items-center justify-center p-1.5 text-center text-[11px] font-semibold text-ink-muted bg-brand-soft/40"
              >
                <span class="line-clamp-3">{{ item.title }}</span>
              </div>
            </div>

            <div class="flex-1 min-w-0 flex flex-col justify-between min-h-[116px]">
              <div>
                <div class="flex items-center justify-between gap-2">
                  <h3 class="text-[13.5px] font-bold text-ink truncate">{{ item.title }}</h3>
                  <span class="shrink-0 px-2 py-0.5 rounded-full bg-brand-soft text-brand text-[10.5px] font-semibold">
                    {{ item.lines.length }} 线
                  </span>
                </div>
                <p class="mt-1 text-[11.5px] text-ink-muted flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span v-if="item.year">{{ item.year }}</span>
                  <span v-if="item.area">{{ item.area }}</span>
                  <span v-if="item.typeName">{{ item.typeName }}</span>
                  <span v-if="getMobileEpisodeBadge(item)" class="text-brand font-semibold">
                    {{ getMobileEpisodeBadge(item) }}
                  </span>
                </p>
                <p v-if="item.actors" class="mt-1 text-[11px] text-ink-faint line-clamp-1">
                  主演：{{ item.actors }}
                </p>
                <p v-if="item.description" class="mt-1 text-[11.5px] text-ink-muted line-clamp-2 leading-snug">
                  {{ item.description }}
                </p>
              </div>
            </div>
          </div>
        </div>

        <!-- 桌面端大屏海报横卡 -->
        <div v-else class="grid grid-cols-1 xl:grid-cols-2 gap-3.5">
          <div
            v-for="item in videoResults"
            :key="item.key"
            class="flex items-start gap-4 p-4 rounded-2xl bg-surface-panel border border-surface-border/75 hover:border-brand/50 transition shadow-soft"
          >
            <div
              class="w-28 aspect-[2/3] self-start rounded-xl overflow-hidden bg-surface-subtle shrink-0 cursor-pointer group"
              @click="openVideoDetail(item)"
            >
              <img
                v-if="item.poster && !failedPosters[item.key]"
                :src="item.poster"
                :alt="item.title"
                class="w-full h-full object-cover group-hover:scale-105 transition duration-300"
                @error="markPosterFailed(item.key)"
              />
              <div v-else class="w-full h-full flex items-center justify-center p-2 text-center text-xs text-ink-muted">
                <span class="line-clamp-3">{{ item.title }}</span>
              </div>
            </div>

            <div class="flex-1 min-w-0 flex flex-col justify-between gap-2.5">
              <div>
                <div class="flex items-start justify-between gap-2">
                  <h3
                    class="text-[15px] font-bold text-ink hover:text-brand transition cursor-pointer truncate"
                    @click="openVideoDetail(item)"
                  >
                    {{ item.title }}
                  </h3>
                  <span class="shrink-0 px-2 py-0.5 rounded-full bg-brand-soft text-brand text-[11px] font-semibold">
                    {{ item.lines.length }} 线路
                  </span>
                </div>
                <p class="mt-1 text-xs text-ink-muted flex flex-wrap gap-x-2">
                  <span v-if="item.year">{{ item.year }}</span>
                  <span v-if="item.area">{{ item.area }}</span>
                  <span v-if="item.typeName">{{ item.typeName }}</span>
                  <span v-if="item.remarks" class="text-brand">{{ item.remarks }}</span>
                </p>
                <p v-if="item.description" class="mt-1.5 text-xs text-ink-muted line-clamp-2 leading-relaxed">
                  {{ item.description }}
                </p>
              </div>

              <div class="flex items-center gap-2">
                <button
                  type="button"
                  class="px-3.5 py-1.5 rounded-full bg-brand hover:bg-brand-hover text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  @click="playVideoDirectly(item)"
                >
                  <Play class="w-3.5 h-3.5 fill-current" />
                  <span>立即播放</span>
                </button>
                <button
                  type="button"
                  class="px-3 py-1.5 rounded-full bg-surface-subtle hover:bg-surface-hover text-ink-muted hover:text-ink text-xs inline-flex items-center gap-1 cursor-pointer"
                  @click="openVideoDetail(item)"
                >
                  <Info class="w-3.5 h-3.5" />
                  <span>详情与选集</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </template>

      <div
        v-else-if="!videoSearching"
        class="py-16 flex flex-col items-center justify-center text-center space-y-2 text-ink-muted"
      >
        <Film class="w-9 h-9 text-brand/40" />
        <p class="text-sm font-medium text-ink">
          {{ videoSearchedOnce ? '未找到相关影视' : '输入片名即可聚合检索全网影视线路' }}
        </p>
        <p class="text-xs">支持点击上方「漫画搜索」无缝切换查同名漫画</p>
      </div>
    </section>

    <!-- Tab B：漫画全源聚合搜索结果 -->
    <section v-else class="max-w-5xl mx-auto space-y-2.5 pb-8">
      <template v-if="comicResults.length > 0">
        <div class="text-xs text-ink-muted px-1">
          共聚合 <strong class="text-ink">{{ comicResults.length }}</strong> 部漫画（已自动简繁归一）
        </div>

        <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
          <article
            v-for="group in comicResults"
            :key="group.key"
            class="p-3 rounded-2xl bg-surface-panel border border-surface-border/75 hover:border-brand/50 transition flex gap-3.5 shadow-soft cursor-pointer"
            @click="openComicDetail(group.hits[0], group.hits)"
          >
            <div class="w-[82px] sm:w-[90px] aspect-[3/4] rounded-xl overflow-hidden bg-surface-subtle shrink-0">
              <img
                v-if="group.cover"
                :src="resolveComicCover(group.cover, group.hits[0]?.sourceId, group.coverReferer)"
                :alt="group.title"
                loading="lazy"
                class="w-full h-full object-cover"
              />
              <div v-else class="w-full h-full flex items-center justify-center text-ink-faint">
                <BookOpen class="w-6 h-6 opacity-40" />
              </div>
            </div>

            <div class="min-w-0 flex-1 flex flex-col justify-between py-0.5">
              <div class="space-y-1">
                <div class="flex items-start justify-between gap-2">
                  <h3 class="text-sm font-bold text-ink line-clamp-1">{{ group.title }}</h3>
                  <span
                    class="shrink-0 px-2 py-0.5 rounded-full bg-brand-soft text-brand text-[10.5px] font-semibold inline-flex items-center gap-1"
                  >
                    <Layers class="w-3 h-3" />
                    {{ group.hits.length }} 源
                  </span>
                </div>
                <p v-if="group.author" class="text-xs text-ink-muted truncate">作者：{{ group.author }}</p>
                <p v-if="group.latestChapter" class="text-xs text-brand truncate">
                  最新：{{ group.latestChapter }}
                </p>
              </div>

              <div class="flex flex-wrap items-center gap-1.5 pt-2">
                <button
                  v-for="hit in group.hits.slice(0, 5)"
                  :key="`${hit.sourceId}:${hit.id}`"
                  type="button"
                  class="px-2 py-0.5 rounded-md bg-surface-subtle hover:bg-brand-soft hover:text-brand text-[10.5px] text-ink-muted transition cursor-pointer"
                  @click.stop="openComicDetail(hit, group.hits)"
                >
                  {{ hit.sourceName }}
                </button>
              </div>
            </div>
          </article>
        </div>
      </template>

      <div
        v-else-if="!comicSearching"
        class="py-16 flex flex-col items-center justify-center text-center space-y-2 text-ink-muted"
      >
        <BookOpen class="w-9 h-9 text-brand/40" />
        <p class="text-sm font-medium text-ink">
          {{ comicStore.searchKeyword ? '未搜到相关漫画' : '输入书名即可多源并发搜索漫画' }}
        </p>
        <p class="text-xs">自动兼容简繁体并归并多个图源，点击任意来源标签可直接切源</p>
      </div>
    </section>
  </div>
</template>
