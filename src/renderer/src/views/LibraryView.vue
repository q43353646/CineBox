<script setup lang="ts">
import { ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Bookmark, Clock, Play, Trash2 } from 'lucide-vue-next'
import type { FavoriteItem, WatchHistoryItem } from '@shared/types'
import { isMobileApp } from '../bridge/env'
import { launchMobileNativePlayback } from '../bridge/mobilePlayerLauncher'
import { useAppStore } from '../stores/appStore'
import { usePlayerStore } from '../stores/playerStore'

const route = useRoute()
const router = useRouter()
const appStore = useAppStore()
const playerStore = usePlayerStore()
const activeTab = ref<'history' | 'favorites'>(
  route.query.tab === 'favorites' ? 'favorites' : 'history'
)
watch(
  () => route.query.tab,
  (t) => {
    if (t === 'favorites' || t === 'history') activeTab.value = t
  }
)
const failedPosters = ref<Record<string, boolean>>({})

function markPosterFailed(key: string) {
  failedPosters.value = { ...failedPosters.value, [key]: true }
}

function formatTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec || 0))
  const m = Math.floor(s / 60)
  const r = s % 60
  return `${m}分${String(r).padStart(2, '0')}秒`
}

function playFromHistory(h: WatchHistoryItem) {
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

function openDetailFromHistory(h: WatchHistoryItem) {
  const media = {
    id: h.key,
    title: h.title,
    poster: h.poster,
    year: h.year,
    typeName: h.typeName,
    doubanId: h.doubanId
  }
  if (isMobileApp) {
    launchMobileNativePlayback(media, {
      initialSourceId: h.sourceId,
      initialEpisodeIndex: h.episodeIndex,
      initialEpisodeName: h.episodeName,
      initialPositionSec: h.positionSec
    })
    return
  }
  playerStore.openDetail(media)
  router.push('/detail')
}

function openDetailFromFavorite(f: FavoriteItem) {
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

async function clearAllHistory() {
  await appStore.clearHistory()
  appStore.showToast('已清空观看历史', 'success')
}
</script>

<template>
  <div
    class="h-full overflow-y-auto"
    :class="isMobileApp ? 'px-3 py-3 space-y-3' : 'px-3.5 md:px-6 py-4 md:py-5 space-y-4 md:space-y-5'"
  >
    <!-- 移动端：紧凑单行分段切换（彻底杜绝文字换行） -->
    <div v-if="isMobileApp" class="flex items-center justify-between gap-2">
      <div
        class="inline-flex items-center p-0.5 rounded-full bg-surface-panel border border-surface-border shrink-0"
      >
        <button
          type="button"
          class="inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-medium whitespace-nowrap transition"
          :class="
            activeTab === 'history' ? 'bg-brand text-white shadow-soft' : 'text-ink-muted'
          "
          @click="activeTab = 'history'"
        >
          <Clock class="w-3.5 h-3.5 shrink-0" />
          <span>历史 ({{ appStore.history.length }})</span>
        </button>

        <button
          type="button"
          class="inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-medium whitespace-nowrap transition"
          :class="
            activeTab === 'favorites' ? 'bg-brand text-white shadow-soft' : 'text-ink-muted'
          "
          @click="activeTab = 'favorites'"
        >
          <Bookmark class="w-3.5 h-3.5 shrink-0" />
          <span>收藏 ({{ appStore.favorites.length }})</span>
        </button>
      </div>

      <button
        v-if="activeTab === 'history' && appStore.history.length > 0"
        type="button"
        class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full bg-surface-panel border border-surface-border text-xs text-ink-muted active:text-rose-500 active:border-rose-400 whitespace-nowrap shrink-0 transition"
        @click="clearAllHistory"
      >
        <Trash2 class="w-3.5 h-3.5 shrink-0" />
        <span>清空</span>
      </button>
    </div>

    <!-- 桌面端：原有标签栏 -->
    <div v-else class="flex items-center justify-between">
      <div class="flex items-center gap-2">
        <button
          class="inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-medium whitespace-nowrap transition"
          :class="
            activeTab === 'history'
              ? 'bg-brand text-white shadow-soft'
              : 'bg-surface-panel text-ink-muted border border-surface-border hover:text-ink'
          "
          @click="activeTab = 'history'"
        >
          <Clock class="w-3.5 h-3.5" />
          观看历史（{{ appStore.history.length }}）
        </button>

        <button
          class="inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-medium whitespace-nowrap transition"
          :class="
            activeTab === 'favorites'
              ? 'bg-brand text-white shadow-soft'
              : 'bg-surface-panel text-ink-muted border border-surface-border hover:text-ink'
          "
          @click="activeTab = 'favorites'"
        >
          <Bookmark class="w-3.5 h-3.5" />
          我的追剧收藏（{{ appStore.favorites.length }}）
        </button>
      </div>

      <button
        v-if="activeTab === 'history' && appStore.history.length > 0"
        class="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-surface-panel border border-surface-border hover:border-rose-400 text-xs text-ink-muted hover:text-rose-500 whitespace-nowrap transition"
        @click="clearAllHistory"
      >
        <Trash2 class="w-3.5 h-3.5" />
        清空历史
      </button>
    </div>

    <!-- 观看历史 -->
    <div v-if="activeTab === 'history'">
      <div v-if="appStore.history.length === 0" class="py-24 text-center text-sm text-ink-muted">
        还没有观看记录，去「发现」或「搜索」挑一部片子看吧
      </div>

      <div
        v-else
        class="grid pb-6"
        :class="
          isMobileApp
            ? 'grid-cols-1 sm:grid-cols-2 gap-2.5'
            : 'grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4'
        "
      >
        <div
          v-for="h in appStore.history"
          :key="h.key"
          class="group flex bg-surface-panel border border-surface-border/75 hover:border-brand/50 transition shadow-soft"
          :class="isMobileApp ? 'gap-3 p-2.5 rounded-xl cursor-pointer active:scale-[0.99]' : 'gap-3.5 p-3.5 rounded-2xl'"
          @click="isMobileApp ? playFromHistory(h) : undefined"
        >
          <div
            class="aspect-[2/3] self-start rounded-lg overflow-hidden bg-surface-subtle shrink-0 cursor-pointer relative"
            :class="isMobileApp ? 'w-[70px]' : 'w-20 rounded-xl'"
            @click.stop="playFromHistory(h)"
          >
            <img
              v-if="h.poster && !failedPosters[`h:${h.key}`]"
              :src="h.poster"
              :alt="h.title"
              loading="lazy"
              class="w-full h-full object-cover"
              @error="markPosterFailed(`h:${h.key}`)"
            />
            <div
              v-else
              class="w-full h-full flex items-center justify-center p-1.5 text-center text-[11px] font-semibold text-ink-muted bg-gradient-to-br from-emerald-500/15 to-teal-500/10"
            >
              <span class="line-clamp-3">{{ h.title }}</span>
            </div>
            <div
              v-if="!isMobileApp"
              class="absolute inset-0 bg-black/35 opacity-0 group-hover:opacity-100 flex items-center justify-center transition"
            >
              <Play class="w-6 h-6 text-white fill-white" />
            </div>
          </div>

          <div class="flex-1 min-w-0 flex flex-col justify-between py-0.5">
            <div>
              <div class="flex items-start justify-between gap-2">
                <h3
                  class="font-bold text-ink truncate cursor-pointer hover:text-brand transition"
                  :class="isMobileApp ? 'text-[13px]' : 'text-xs'"
                  @click.stop="isMobileApp ? playFromHistory(h) : openDetailFromHistory(h)"
                >
                  {{ h.title }}
                </h3>
                <button
                  title="删除记录"
                  class="p-1 -mt-0.5 -mr-0.5 rounded text-ink-faint hover:text-rose-500 shrink-0 transition"
                  @click.stop="appStore.removeHistory(h.key)"
                >
                  <Trash2 class="w-3.5 h-3.5" />
                </button>
              </div>
              <p class="text-[11px] text-ink-muted mt-1">
                看到：{{ h.episodeName }} · {{ formatTime(h.positionSec) }}
              </p>
              <p class="text-[11px] text-ink-faint mt-0.5 truncate">线路：{{ h.sourceName }}</p>
            </div>

            <div class="space-y-1.5 pt-2">
              <div v-if="h.durationSec > 0" class="h-1.5 w-full rounded-full bg-surface-subtle overflow-hidden">
                <div
                  class="h-full bg-brand rounded-full"
                  :style="{ width: `${Math.min(100, Math.round((h.positionSec / h.durationSec) * 100))}%` }"
                />
              </div>
              <div v-if="!isMobileApp" class="flex items-center gap-3 text-[11px]">
                <button class="text-brand font-semibold hover:underline" @click="playFromHistory(h)">
                  继续播放 -&gt;
                </button>
                <button class="text-ink-muted hover:text-ink" @click="openDetailFromHistory(h)">
                  查看详情
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- 追剧收藏 -->
    <div v-else>
      <div v-if="appStore.favorites.length === 0" class="py-24 text-center text-sm text-ink-muted">
        暂无追剧收藏，在详情页点击「追剧收藏」即可加入片单
      </div>

      <div
        v-else
        class="grid pb-6"
        :class="
          isMobileApp
            ? 'grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-2.5'
            : 'grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-4'
        "
      >
        <div
          v-for="f in appStore.favorites"
          :key="f.key"
          class="group relative bg-surface-card border border-surface-border/75 overflow-hidden hover:border-brand/55 transition shadow-soft"
          :class="isMobileApp ? 'rounded-xl' : 'rounded-2xl'"
        >
          <div class="relative aspect-[2/3] bg-surface-subtle cursor-pointer" @click="openDetailFromFavorite(f)">
            <img
              v-if="f.poster && !failedPosters[`f:${f.key}`]"
              :src="f.poster"
              :alt="f.title"
              loading="lazy"
              class="w-full h-full object-cover"
              @error="markPosterFailed(`f:${f.key}`)"
            />
            <div
              v-else
              class="w-full h-full flex items-center justify-center p-2 text-center text-[11px] font-semibold text-ink-muted bg-gradient-to-br from-emerald-500/15 to-teal-500/10"
            >
              <span class="line-clamp-3">{{ f.title }}</span>
            </div>
            <div
              v-if="!isMobileApp"
              class="absolute inset-0 bg-black/25 opacity-0 group-hover:opacity-100 flex items-center justify-center transition"
            >
              <span class="px-3 py-1 rounded-full bg-brand-soft text-brand-softText text-xs font-semibold">
                看详情
              </span>
            </div>
          </div>
          <div class="flex items-center justify-between gap-1" :class="isMobileApp ? 'p-1.5' : 'p-2.5'">
            <p
              class="font-semibold text-ink truncate cursor-pointer hover:text-brand"
              :class="isMobileApp ? 'text-[11px]' : 'text-xs'"
              @click="openDetailFromFavorite(f)"
            >
              {{ f.title }}
            </p>
            <button
              title="移出收藏"
              class="p-1 rounded text-ink-faint hover:text-rose-500 shrink-0"
              @click="appStore.toggleFavorite(f)"
            >
              <Trash2 class="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
