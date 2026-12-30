<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { BookMarked, BookOpen, Clock, Play, Trash2 } from 'lucide-vue-next'
import type { ComicBookshelfItem, ComicHistoryItem } from '@shared/types'
import { isMobileApp } from '../bridge/env'
import { useComicStore } from '../stores/comicStore'

const route = useRoute()
const router = useRouter()
const comicStore = useComicStore()

const activeTab = ref<'bookshelf' | 'history'>(
  route.query.tab === 'history' ? 'history' : 'bookshelf'
)
watch(
  () => route.query.tab,
  (t) => {
    if (t === 'history' || t === 'bookshelf') activeTab.value = t
  }
)

const shelf = computed(() => comicStore.bookshelf)
const history = computed(() => comicStore.history)

function resolveCover(item: { cover: string; sourceId: string; coverReferer?: string }): string {
  return comicStore.resolveCoverUrl(item.cover, item.sourceId, item.coverReferer)
}

function findHistoryForShelf(item: ComicBookshelfItem): ComicHistoryItem | undefined {
  return comicStore.history.find(
    (h) => (h.sourceId === item.sourceId && h.comicId === item.comicId) || h.key === item.key
  )
}

function openShelfDetail(item: ComicBookshelfItem) {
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

function resumeFromHistory(h: ComicHistoryItem) {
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

function openHistoryDetail(h: ComicHistoryItem) {
  router.push({
    path: '/comic/detail',
    query: {
      sourceId: h.sourceId,
      comicId: h.comicId,
      title: h.title,
      cover: h.cover,
      coverReferer: h.coverReferer || ''
    }
  })
}

async function removeShelfItem(item: ComicBookshelfItem) {
  await comicStore.toggleBookshelf({
    key: item.key,
    sourceId: item.sourceId,
    sourceName: item.sourceName,
    comicId: item.comicId,
    title: item.title,
    cover: item.cover,
    coverReferer: item.coverReferer,
    author: item.author,
    latestChapter: item.latestChapter
  })
}

function formatTime(ts: number): string {
  try {
    return new Date(ts).toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit'
    })
  } catch {
    return ''
  }
}

onMounted(() => {
  comicStore.init()
})
</script>

<template>
  <div
    class="h-full overflow-y-auto bg-surface-bg"
    :class="isMobileApp ? 'px-3 py-3 space-y-3.5' : 'px-5 md:px-8 py-5 space-y-5'"
  >
    <!-- 顶部分段切换栏 -->
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="inline-flex items-center p-1 rounded-full bg-surface-panel border border-surface-border/80">
        <button
          type="button"
          class="px-4 py-1.5 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer"
          :class="
            activeTab === 'bookshelf'
              ? 'bg-brand text-white shadow-soft'
              : 'text-ink-muted hover:text-ink'
          "
          @click="activeTab = 'bookshelf'"
        >
          <BookMarked class="w-3.5 h-3.5" />
          <span>书架 ({{ shelf.length }})</span>
        </button>
        <button
          type="button"
          class="px-4 py-1.5 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer"
          :class="
            activeTab === 'history'
              ? 'bg-brand text-white shadow-soft'
              : 'text-ink-muted hover:text-ink'
          "
          @click="activeTab = 'history'"
        >
          <Clock class="w-3.5 h-3.5" />
          <span>阅读记录 ({{ history.length }})</span>
        </button>
      </div>

      <button
        v-if="activeTab === 'history' && history.length > 0"
        type="button"
        class="px-3 py-1.5 rounded-full bg-surface-panel border border-surface-border hover:border-red-400 hover:text-red-500 text-xs text-ink-muted inline-flex items-center gap-1.5 transition cursor-pointer"
        @click="comicStore.clearHistory()"
      >
        <Trash2 class="w-3.5 h-3.5" />
        <span>清空记录</span>
      </button>
    </div>

    <!-- 书架网格 -->
    <template v-if="activeTab === 'bookshelf'">
      <div
        v-if="shelf.length > 0"
        class="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-3 md:gap-4"
      >
        <article
          v-for="item in shelf"
          :key="item.key"
          class="group flex flex-col cursor-pointer"
          @click="openShelfDetail(item)"
        >
          <div
            class="relative aspect-[3/4] rounded-2xl overflow-hidden bg-surface-subtle border border-surface-border/70 shadow-soft"
          >
            <img
              v-if="item.cover"
              :src="resolveCover(item)"
              :alt="item.title"
              loading="lazy"
              class="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
            />
            <div v-else class="w-full h-full flex items-center justify-center text-ink-faint">
              <BookOpen class="w-7 h-7 opacity-40" />
            </div>

            <span
              class="absolute top-1.5 left-1.5 px-2 py-0.5 rounded-full bg-black/55 backdrop-blur-sm text-white text-[10px] max-w-[72%] truncate"
            >
              {{ item.sourceName }}
            </span>

            <button
              type="button"
              title="移出书架"
              class="absolute top-1.5 right-1.5 w-6 h-6 rounded-full bg-black/55 hover:bg-red-500 text-white flex items-center justify-center opacity-85 sm:opacity-0 sm:group-hover:opacity-100 transition cursor-pointer"
              @click.stop="removeShelfItem(item)"
            >
              <Trash2 class="w-3 h-3" />
            </button>

            <div
              class="absolute inset-x-0 bottom-0 px-2 pt-5 pb-1.5 bg-gradient-to-t from-black/80 via-black/45 to-transparent"
            >
              <p class="text-[10.5px] text-white/95 truncate">
                {{
                  findHistoryForShelf(item)?.chapterTitle
                    ? `读至 ${findHistoryForShelf(item)!.chapterTitle}`
                    : item.latestChapter || '未开始阅读'
                }}
              </p>
            </div>
          </div>

          <h3 class="mt-1.5 text-[12.5px] font-semibold text-ink line-clamp-1 group-hover:text-brand transition">
            {{ item.title }}
          </h3>
        </article>
      </div>

      <div v-else class="py-16 flex flex-col items-center justify-center text-center space-y-2.5 text-ink-muted">
        <BookMarked class="w-9 h-9 text-brand/45" />
        <p class="text-sm font-medium text-ink">书架还是空的</p>
        <p class="text-xs">在漫画详情页点击「加入书架」，跨设备也会自动同步你的追漫清单。</p>
        <button
          type="button"
          class="px-4 py-1.5 rounded-full bg-brand text-white text-xs font-semibold cursor-pointer"
          @click="router.push('/comic')"
        >
          去逛漫库
        </button>
      </div>
    </template>

    <!-- 阅读历史列表 -->
    <template v-else>
      <div v-if="history.length > 0" class="grid grid-cols-1 md:grid-cols-2 gap-3">
        <article
          v-for="h in history"
          :key="h.key"
          class="p-3 rounded-2xl bg-surface-panel border border-surface-border/75 hover:border-brand/50 flex items-center gap-3.5 transition shadow-soft"
        >
          <div
            class="w-[64px] aspect-[3/4] rounded-xl overflow-hidden bg-surface-subtle shrink-0 cursor-pointer"
            @click="openHistoryDetail(h)"
          >
            <img
              v-if="h.cover"
              :src="resolveCover(h)"
              :alt="h.title"
              loading="lazy"
              class="w-full h-full object-cover"
            />
          </div>

          <div class="min-w-0 flex-1 space-y-1 cursor-pointer" @click="resumeFromHistory(h)">
            <h3 class="text-sm font-bold text-ink truncate">{{ h.title }}</h3>
            <p class="text-xs text-brand truncate">
              上次读到：{{ h.chapterTitle || `第 ${h.chapterIndex + 1} 话` }}
              <span v-if="h.totalPages" class="text-ink-muted">
                · 第 {{ Math.min(h.pageIndex + 1, h.totalPages) }}/{{ h.totalPages }} 页
              </span>
            </p>
            <p class="text-[11px] text-ink-faint flex items-center gap-2">
              <span>{{ h.sourceName }}</span>
              <span>{{ formatTime(h.updatedAt) }}</span>
            </p>
          </div>

          <div class="flex flex-col items-end gap-1.5 shrink-0">
            <button
              type="button"
              class="px-3 py-1.5 rounded-full bg-brand hover:bg-brand-hover text-white text-xs font-semibold inline-flex items-center gap-1 transition cursor-pointer"
              @click="resumeFromHistory(h)"
            >
              <Play class="w-3 h-3 fill-current" />
              <span>续读</span>
            </button>
            <button
              type="button"
              title="删除记录"
              class="p-1.5 rounded-full text-ink-faint hover:text-red-500 transition cursor-pointer"
              @click="comicStore.removeHistory(h.key)"
            >
              <Trash2 class="w-3.5 h-3.5" />
            </button>
          </div>
        </article>
      </div>

      <div v-else class="py-16 flex flex-col items-center justify-center text-center space-y-2.5 text-ink-muted">
        <Clock class="w-9 h-9 text-brand/45" />
        <p class="text-sm font-medium text-ink">暂无阅读记录</p>
        <p class="text-xs">打开任意漫画阅读后会自动记录章节与页码。</p>
      </div>
    </template>
  </div>
</template>
