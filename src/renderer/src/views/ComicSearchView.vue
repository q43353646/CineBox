<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { BookOpen, Layers, Loader2, Search, Sparkles, X } from 'lucide-vue-next'
import type { ComicAggregatedResult, ComicSummary } from '@shared/types'
import { isMobileApp } from '../bridge/env'
import { useComicStore } from '../stores/comicStore'

const route = useRoute()
const router = useRouter()
const comicStore = useComicStore()

const inputKeyword = ref(comicStore.searchKeyword || '')

const hotKeywords = [
  '斗破苍穹',
  '海贼王',
  '鬼灭之刃',
  '我独自升级',
  '间谍过家家',
  '咒术回战',
  '镖人',
  '一人之下'
]

const results = computed<ComicAggregatedResult[]>(() => comicStore.searchResults)
const progressPercent = computed(() => {
  if (!comicStore.searchTotal) return 0
  return Math.min(100, Math.round((comicStore.searchDone / comicStore.searchTotal) * 100))
})

function resolveCover(cover: string, sourceId?: string, coverReferer?: string): string {
  return comicStore.resolveCoverUrl(cover, sourceId, coverReferer)
}

async function doSearch(raw?: string) {
  const q = (raw !== undefined ? raw : inputKeyword.value).trim()
  inputKeyword.value = q
  if (!q) return
  await comicStore.runSearch(q)
}

function clearSearch() {
  inputKeyword.value = ''
  comicStore.runSearch('')
}

function openDetail(hit: ComicSummary) {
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

watch(
  () => [route.query.q, route.query.ts],
  ([q]) => {
    if (typeof q === 'string' && q.trim()) {
      doSearch(q)
    }
  }
)

onMounted(async () => {
  await comicStore.init()
  if (typeof route.query.q === 'string' && route.query.q.trim()) {
    doSearch(route.query.q)
  }
})
</script>

<template>
  <div
    class="h-full overflow-y-auto bg-surface-bg"
    :class="isMobileApp ? 'px-3 py-3 space-y-3.5' : 'px-5 md:px-8 py-5 space-y-5'"
  >
    <!-- 搜索框 -->
    <div class="max-w-3xl mx-auto space-y-3">
      <form class="relative flex items-center gap-2" @submit.prevent="doSearch()">
        <div class="relative flex-1">
          <Search class="w-4 h-4 text-ink-faint absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            v-model="inputKeyword"
            type="text"
            placeholder="搜索国漫、日漫、韩漫书名（自动简繁聚合）..."
            class="w-full h-11 pl-10 pr-9 rounded-full bg-surface-panel border border-surface-border text-sm text-ink placeholder:text-ink-faint outline-none focus:border-brand transition shadow-soft"
          />
          <button
            v-if="inputKeyword"
            type="button"
            class="w-6 h-6 rounded-full flex items-center justify-center text-ink-faint hover:text-ink absolute right-2.5 top-1/2 -translate-y-1/2 cursor-pointer"
            @click="clearSearch"
          >
            <X class="w-3.5 h-3.5" />
          </button>
        </div>
        <button
          type="submit"
          :disabled="comicStore.searching"
          class="h-11 px-5 rounded-full bg-brand hover:bg-brand-hover text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 transition cursor-pointer disabled:opacity-60 shrink-0"
        >
          <Loader2 v-if="comicStore.searching" class="w-4 h-4 animate-spin" />
          <span>搜索</span>
        </button>
      </form>

      <!-- 热门搜索快捷词 -->
      <div class="flex flex-wrap items-center gap-1.5">
        <span class="text-[11px] text-ink-faint mr-1">热门：</span>
        <button
          v-for="kw in hotKeywords"
          :key="kw"
          type="button"
          class="px-2.5 py-1 rounded-full bg-surface-panel border border-surface-border/70 hover:border-brand hover:text-brand text-[11.5px] text-ink-muted transition cursor-pointer"
          @click="doSearch(kw)"
        >
          {{ kw }}
        </button>
      </div>

      <!-- 实时检索进度条 -->
      <div v-if="comicStore.searching || comicStore.searchKeyword" class="space-y-1.5">
        <div class="flex items-center justify-between text-[11.5px] text-ink-muted">
          <span>
            <template v-if="comicStore.searching">
              正在并发检索 {{ comicStore.searchDone }} / {{ comicStore.searchTotal }} 个图源...
            </template>
            <template v-else>
              「{{ comicStore.searchKeyword }}」共聚合 {{ results.length }} 部作品（检索 {{ comicStore.searchDone }} 个图源）
            </template>
          </span>
          <button
            type="button"
            class="text-brand hover:underline cursor-pointer"
            @click="router.push('/comic/sources')"
          >
            管理图源 ({{ comicStore.enabledSources.length }})
          </button>
        </div>
        <div v-if="comicStore.searching" class="h-1 rounded-full bg-surface-subtle overflow-hidden">
          <div
            class="h-full bg-brand rounded-full transition-all duration-300"
            :style="{ width: `${Math.max(10, progressPercent)}%` }"
          />
        </div>
      </div>
    </div>

    <!-- 聚合结果列表 -->
    <div
      v-if="results.length > 0"
      class="max-w-5xl mx-auto grid grid-cols-1 md:grid-cols-2 gap-3"
    >
      <article
        v-for="group in results"
        :key="group.key"
        class="p-3 rounded-2xl bg-surface-panel border border-surface-border/75 hover:border-brand/50 transition flex gap-3.5 shadow-soft cursor-pointer"
        @click="openDetail(group.hits[0])"
      >
        <div class="w-[82px] sm:w-[92px] aspect-[3/4] rounded-xl overflow-hidden bg-surface-subtle shrink-0">
          <img
            v-if="group.cover"
            :src="resolveCover(group.cover, group.hits[0]?.sourceId, group.coverReferer)"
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

          <!-- 可直选各个来源 -->
          <div class="flex flex-wrap items-center gap-1.5 pt-2">
            <button
              v-for="hit in group.hits.slice(0, 5)"
              :key="`${hit.sourceId}:${hit.id}`"
              type="button"
              class="px-2 py-0.5 rounded-md bg-surface-subtle hover:bg-brand-soft hover:text-brand text-[10.5px] text-ink-muted transition cursor-pointer"
              @click.stop="openDetail(hit)"
            >
              {{ hit.sourceName }}
            </button>
          </div>
        </div>
      </article>
    </div>

    <!-- 空状态 / 首次提示 -->
    <div
      v-else-if="!comicStore.searching"
      class="py-16 flex flex-col items-center justify-center text-center space-y-2.5 text-ink-muted"
    >
      <Sparkles class="w-9 h-9 text-brand/45" />
      <p class="text-sm font-medium text-ink">
        {{ comicStore.searchKeyword ? '未搜到相关漫画' : '输入书名即可并发聚合搜索' }}
      </p>
      <p class="text-xs text-ink-muted max-w-sm">
        自动兼容简体/繁体书名并按作品归并多个图源，点击任意图源标签可直接切换。
      </p>
    </div>
  </div>
</template>
