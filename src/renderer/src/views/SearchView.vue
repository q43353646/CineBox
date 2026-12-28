<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Clock, Info, Loader2, Play, Search, Sparkles, Trash2, X } from 'lucide-vue-next'
import type { AggregatedSearchResult } from '@shared/types'
import { isMobileApp } from '../bridge/env'
import { launchMobileNativePlayback } from '../bridge/mobilePlayerLauncher'
import { useAppStore } from '../stores/appStore'
import { usePlayerStore } from '../stores/playerStore'

const route = useRoute()
const router = useRouter()
const appStore = useAppStore()
const playerStore = usePlayerStore()

const queryInput = ref('')
const activeQuery = ref('')
const results = ref<AggregatedSearchResult[]>([])
const searching = ref(false)
const searchedOnce = ref(false)
const progress = ref({ done: 0, total: 0 })
const searchHistory = ref<string[]>([])
const failedPosters = ref<Record<string, boolean>>({})

const hotKeywords = ['庆余年', '狂飙', '凡人修仙传', '三体', '唐朝诡事录', '莲花楼', '流浪地球', '漫长的季节']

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

let unsubProgress: (() => void) | null = null
let unsubChunk: (() => void) | null = null

async function loadSearchHistory() {
  try {
    searchHistory.value = await window.cinebox.getSearchHistory()
  } catch {
    searchHistory.value = []
  }
}

async function removeHistoryItem(kw: string) {
  searchHistory.value = await window.cinebox.removeSearchHistory(kw)
}

async function clearAllHistory() {
  searchHistory.value = await window.cinebox.clearSearchHistory()
}

async function runSearch(kw?: string) {
  const target = (kw ?? queryInput.value).trim()
  if (!target) return
  queryInput.value = target
  activeQuery.value = target
  searching.value = true
  searchedOnce.value = true
  results.value = []
  progress.value = { done: 0, total: 0 }

  if (!appStore.settings?.incognitoMode) {
    window.cinebox
      .addSearchHistory(target)
      .then((list) => {
        searchHistory.value = list
      })
      .catch(() => {})
  }

  try {
    const finalResults = await window.cinebox.searchAll(target)
    if (activeQuery.value === target) {
      results.value = finalResults
    }
  } finally {
    if (activeQuery.value === target) {
      searching.value = false
    }
  }
}

function openDetail(item: AggregatedSearchResult) {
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
    launchMobileNativePlayback(media, { continueStreamLines: searching.value })
    return
  }
  playerStore.openDetail(media)
  router.push('/detail')
}

function playItemDirectly(item: AggregatedSearchResult, preferredSourceId?: string) {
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
      continueStreamLines: searching.value
    })
    return
  }
  playerStore.openFromMedia(media, { initialSourceId: preferredSourceId })
  router.push('/player')
}

watch(
  () => [route.query.q, route.query.ts],
  ([q]) => {
    if (typeof q === 'string' && q.trim()) {
      runSearch(q)
    }
  }
)

onMounted(() => {
  loadSearchHistory()
  unsubProgress = window.cinebox.onSearchProgress((ev) => {
    if (ev.query === activeQuery.value) {
      progress.value = { done: ev.doneSources, total: ev.totalSources }
    }
  })
  unsubChunk = window.cinebox.onSearchChunk((ev) => {
    if (ev.query === activeQuery.value) {
      results.value = ev.results
      if (ev.done) {
        searching.value = false
      }
    }
  })
  const initialQ = typeof route.query.q === 'string' ? route.query.q.trim() : ''
  if (initialQ) {
    runSearch(initialQ)
  }
})

onBeforeUnmount(() => {
  unsubProgress?.()
  unsubChunk?.()
})
</script>

<template>
  <div
    class="h-full overflow-y-auto"
    :class="isMobileApp ? 'px-3 py-3 space-y-3' : 'px-3.5 md:px-6 py-4 md:py-5 space-y-4 md:space-y-5'"
  >
    <div
      class="bg-surface-panel border border-surface-border/75 shadow-soft"
      :class="isMobileApp ? 'rounded-2xl p-3 space-y-2.5' : 'rounded-3xl p-3.5 md:p-5 space-y-3'"
    >
      <form class="flex gap-2" @submit.prevent="runSearch()">
        <div class="relative flex-1 min-w-0">
          <Search
            class="w-4 h-4 text-ink-faint absolute top-1/2 -translate-y-1/2"
            :class="isMobileApp ? 'left-3.5' : 'left-4'"
          />
          <input
            v-model="queryInput"
            type="text"
            :placeholder="
              isMobileApp
                ? '搜索剧名、电影、动漫...'
                : '输入剧名、电影名、番剧名或关键词，双轨并发聚合并自动合并线路...'
            "
            class="w-full rounded-full bg-surface-subtle/90 border border-surface-border text-ink placeholder-ink-faint focus:outline-none focus:bg-surface-panel focus:border-brand transition"
            :class="isMobileApp ? 'h-10 pl-10 pr-3.5 text-[13px]' : 'h-11 pl-11 pr-4 text-sm'"
          />
        </div>
        <button
          type="submit"
          :disabled="searching"
          class="rounded-full bg-brand hover:bg-brand-hover text-xs font-semibold text-white transition disabled:opacity-50 inline-flex items-center gap-1.5 shadow-soft shrink-0"
          :class="isMobileApp ? 'px-4 h-10' : 'px-6 h-11'"
        >
          <Loader2 v-if="searching" class="w-4 h-4 animate-spin" />
          <span>{{ searching ? '搜索中' : isMobileApp ? '搜索' : '全网搜片' }}</span>
        </button>
      </form>

      <!-- 热门搜索仅桌面端展示，移动端取消热门搜索 -->
      <div v-if="!isMobileApp" class="flex flex-wrap items-center gap-2">
        <span class="inline-flex items-center gap-1 text-[11px] text-ink-faint">
          <Sparkles class="w-3 h-3 text-brand" />
          热门搜索：
        </span>
        <button
          v-for="kw in hotKeywords"
          :key="kw"
          class="px-3 py-1 rounded-full bg-surface-subtle hover:bg-surface-hover text-xs text-ink-muted hover:text-ink transition"
          @click="runSearch(kw)"
        >
          {{ kw }}
        </button>
      </div>

      <div v-if="searchHistory.length > 0" class="flex flex-wrap items-center gap-2 pt-0.5">
        <span class="inline-flex items-center gap-1 text-[11px] text-ink-faint">
          <Clock class="w-3 h-3 text-ink-faint" />
          历史搜索：
        </span>
        <div
          v-for="kw in searchHistory"
          :key="kw"
          class="group inline-flex items-center gap-1 pl-3 pr-1.5 py-1 rounded-full bg-surface-subtle/80 hover:bg-surface-hover text-xs text-ink-muted hover:text-ink transition"
        >
          <button type="button" class="leading-none" @click="runSearch(kw)">
            {{ kw }}
          </button>
          <button
            type="button"
            title="删除该条记录"
            class="p-0.5 rounded-full opacity-60 hover:opacity-100 hover:bg-surface-border/60 transition"
            @click.stop="removeHistoryItem(kw)"
          >
            <X class="w-3 h-3" />
          </button>
        </div>
        <button
          type="button"
          class="ml-auto inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] text-ink-faint hover:text-rose-500 hover:bg-rose-500/10 transition"
          @click="clearAllHistory"
        >
          <Trash2 class="w-3 h-3" />
          清空
        </button>
      </div>

      <div v-if="searching" class="flex items-center gap-2.5 text-xs text-ink-muted pt-1">
        <Loader2 class="w-3.5 h-3.5 animate-spin text-brand" />
        <span>
          正在双轨并发检索采集站与已启用网页/番剧源（{{ progress.done }} / {{ progress.total || '...' }}）并实时流式聚合...
        </span>
      </div>
    </div>

    <div v-if="results.length > 0" class="space-y-2.5 pb-8">
      <div class="flex items-center justify-between text-xs text-ink-muted px-0.5">
        <span>
          共找到 <strong class="text-ink">{{ results.length }}</strong> 部相关作品
          <span v-if="searching" class="ml-1.5 text-brand">（正在流式补齐线路...）</span>
        </span>
        <span v-if="!isMobileApp">点击封面或片名先看评分/简介/吐槽，也可一键直播</span>
      </div>

      <!-- 移动端：紧凑横卡，固定 2:3 海报比例不拉伸裁切，去冗余按钮，仅留最多集数，整卡直进 -->
      <div v-if="isMobileApp" class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <div
          v-for="item in results"
          :key="item.key"
          class="flex items-start gap-3 p-2.5 rounded-xl bg-surface-panel border border-surface-border/75 active:border-brand/60 active:scale-[0.99] transition shadow-soft cursor-pointer"
          @click="openDetail(item)"
        >
          <div class="w-[78px] aspect-[2/3] self-start rounded-lg overflow-hidden bg-surface-subtle shrink-0">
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
              class="w-full h-full flex items-center justify-center p-1.5 text-center text-[11px] font-semibold text-ink-muted bg-gradient-to-br from-emerald-500/15 to-teal-500/10"
            >
              <span class="line-clamp-3">{{ item.title }}</span>
            </div>
          </div>

          <div class="flex-1 min-w-0 flex flex-col justify-between min-h-[117px]">
            <div>
              <div class="flex items-center justify-between gap-2">
                <h3 class="text-[13.5px] font-bold text-ink truncate">
                  {{ item.title }}
                </h3>
                <span
                  class="shrink-0 px-2 py-0.5 rounded-full bg-brand-soft text-brand-softText text-[10.5px] font-semibold whitespace-nowrap"
                >
                  {{ item.lines.length }} 条线路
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

      <!-- 桌面端：原有大屏聚合搜索卡片 -->
      <div v-else class="grid grid-cols-1 xl:grid-cols-2 gap-4">
        <div
          v-for="item in results"
          :key="item.key"
          class="flex items-start gap-4 p-4 rounded-2xl bg-surface-panel border border-surface-border/75 hover:border-brand/50 transition shadow-soft"
        >
          <div
            class="w-28 aspect-[2/3] self-start rounded-xl overflow-hidden bg-surface-subtle shrink-0 cursor-pointer relative group"
            @click="openDetail(item)"
          >
            <img
              v-if="item.poster && !failedPosters[item.key]"
              :src="item.poster"
              :alt="item.title"
              class="w-full h-full object-cover group-hover:scale-105 transition duration-300"
              @error="markPosterFailed(item.key)"
            />
            <div
              v-else
              class="w-full h-full flex items-center justify-center p-2 text-center text-xs font-semibold text-ink-muted bg-gradient-to-br from-emerald-500/15 to-teal-500/10"
            >
              {{ item.title }}
            </div>
            <div
              class="absolute inset-0 bg-black/30 opacity-0 group-hover:opacity-100 flex items-center justify-center transition"
            >
              <span class="px-2.5 py-1 rounded-full bg-brand-soft text-brand-softText text-[11px] font-semibold">
                看详情
              </span>
            </div>
          </div>

          <div class="flex-1 min-w-0 flex flex-col justify-between gap-2">
            <div>
              <div class="flex items-start justify-between gap-2">
                <h3
                  class="text-sm font-bold text-ink hover:text-brand cursor-pointer truncate transition"
                  @click="openDetail(item)"
                >
                  {{ item.title }}
                </h3>
                <span
                  class="shrink-0 px-2.5 py-0.5 rounded-full bg-brand-soft text-brand-softText text-[11px] font-semibold"
                >
                  {{ item.lines.length }} 条线路
                </span>
              </div>

              <p class="mt-1 text-xs text-ink-muted flex flex-wrap gap-x-2 gap-y-0.5">
                <span v-if="item.year">{{ item.year }}</span>
                <span v-if="item.area">{{ item.area }}</span>
                <span v-if="item.typeName">{{ item.typeName }}</span>
                <span v-if="item.remarks" class="text-brand font-medium">{{ item.remarks }}</span>
              </p>

              <p v-if="item.actors" class="mt-1.5 text-[11px] text-ink-faint line-clamp-1">
                主演：{{ item.actors }}
              </p>
              <p v-if="item.description" class="mt-1 text-xs text-ink-muted line-clamp-2 leading-relaxed">
                {{ item.description }}
              </p>
            </div>

            <div class="flex flex-wrap items-center gap-1.5 pt-1">
              <button
                class="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-brand hover:bg-brand-hover text-xs font-medium text-white transition"
                @click="openDetail(item)"
              >
                <Info class="w-3.5 h-3.5" />
                查看详情
              </button>
              <button
                class="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-brand-soft hover:brightness-95 text-xs font-medium text-brand-softText transition"
                @click="playItemDirectly(item)"
              >
                <Play class="w-3 h-3 fill-current" />
                直接播
              </button>
              <button
                v-for="line in item.lines.slice(0, 3)"
                :key="`${line.sourceId}-${line.vodId}-${line.playFrom}`"
                class="px-2.5 py-1 rounded-full bg-surface-subtle hover:bg-surface-hover text-[11px] text-ink-muted hover:text-ink transition"
                @click="playItemDirectly(item, line.sourceId)"
              >
                {{ line.sourceName }} · {{ line.episodes.length }}集
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>

    <div v-else-if="searchedOnce && !searching" class="py-20 text-center space-y-2">
      <p class="text-sm text-ink-muted">未在已启用的采集站与网页/番剧源中搜到「{{ activeQuery || queryInput }}」</p>
      <p class="text-xs text-ink-faint">建议简化关键词，或前往「片源」页测活与管理采集源 / 网页规则</p>
    </div>
  </div>
</template>
