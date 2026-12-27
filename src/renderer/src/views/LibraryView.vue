<script setup lang="ts">
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { Bookmark, Clock, Play, Trash2 } from 'lucide-vue-next'
import type { FavoriteItem, WatchHistoryItem } from '@shared/types'
import { isMobileApp } from '../bridge/env'
import { launchMobileNativePlayback } from '../bridge/mobilePlayerLauncher'
import { useAppStore } from '../stores/appStore'
import { usePlayerStore } from '../stores/playerStore'

const router = useRouter()
const appStore = useAppStore()
const playerStore = usePlayerStore()
const activeTab = ref<'history' | 'favorites'>('history')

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
  <div class="h-full overflow-y-auto px-3.5 md:px-6 py-4 md:py-5 space-y-4 md:space-y-5">
    <div class="flex items-center justify-between">
      <div class="flex items-center gap-2">
        <button
          class="inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-medium transition"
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
          class="inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-medium transition"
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
        class="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-surface-panel border border-surface-border hover:border-rose-400 text-xs text-ink-muted hover:text-rose-500 transition"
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

      <div v-else class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 pb-6">
        <div
          v-for="h in appStore.history"
          :key="h.key"
          class="group flex gap-3.5 p-3.5 rounded-2xl bg-surface-panel border border-surface-border/75 hover:border-brand/50 transition shadow-soft"
        >
          <div
            class="w-20 aspect-[2/3] rounded-xl overflow-hidden bg-surface-subtle shrink-0 cursor-pointer relative"
            @click="playFromHistory(h)"
          >
            <img v-if="h.poster" :src="h.poster" :alt="h.title" class="w-full h-full object-cover" />
            <div
              class="absolute inset-0 bg-black/35 opacity-0 group-hover:opacity-100 flex items-center justify-center transition"
            >
              <Play class="w-6 h-6 text-white fill-white" />
            </div>
          </div>

          <div class="flex-1 min-w-0 flex flex-col justify-between">
            <div>
              <div class="flex items-start justify-between gap-2">
                <h3
                  class="text-xs font-bold text-ink truncate cursor-pointer hover:text-brand transition"
                  @click="openDetailFromHistory(h)"
                >
                  {{ h.title }}
                </h3>
                <button
                  title="删除记录"
                  class="p-1 rounded text-ink-faint hover:text-rose-500 transition"
                  @click="appStore.removeHistory(h.key)"
                >
                  <Trash2 class="w-3.5 h-3.5" />
                </button>
              </div>
              <p class="text-[11px] text-ink-muted mt-1">
                看到：{{ h.episodeName }} · {{ formatTime(h.positionSec) }}
              </p>
              <p class="text-[11px] text-ink-faint mt-0.5 truncate">线路：{{ h.sourceName }}</p>
            </div>

            <div class="space-y-1.5">
              <div v-if="h.durationSec > 0" class="h-1.5 w-full rounded-full bg-surface-subtle overflow-hidden">
                <div
                  class="h-full bg-brand rounded-full"
                  :style="{ width: `${Math.min(100, Math.round((h.positionSec / h.durationSec) * 100))}%` }"
                />
              </div>
              <div class="flex items-center gap-3 text-[11px]">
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

      <div v-else class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-4 pb-6">
        <div
          v-for="f in appStore.favorites"
          :key="f.key"
          class="group relative rounded-2xl bg-surface-card border border-surface-border/75 overflow-hidden hover:border-brand/55 transition shadow-soft"
        >
          <div class="relative aspect-[2/3] bg-surface-subtle cursor-pointer" @click="openDetailFromFavorite(f)">
            <img v-if="f.poster" :src="f.poster" :alt="f.title" class="w-full h-full object-cover" />
            <div
              class="absolute inset-0 bg-black/25 opacity-0 group-hover:opacity-100 flex items-center justify-center transition"
            >
              <span class="px-3 py-1 rounded-full bg-brand-soft text-brand-softText text-xs font-semibold">
                看详情
              </span>
            </div>
          </div>
          <div class="p-2.5 flex items-center justify-between gap-1">
            <p
              class="text-xs font-semibold text-ink truncate cursor-pointer hover:text-brand"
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
