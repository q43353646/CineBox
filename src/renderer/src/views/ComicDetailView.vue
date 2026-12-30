<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  ArrowDownUp,
  ArrowLeft,
  BookMarked,
  BookOpen,
  ChevronDown,
  ChevronUp,
  Layers,
  Loader2,
  Play,
  RefreshCw,
  ShieldAlert,
  X
} from 'lucide-vue-next'
import type { ComicChapter, ComicDetail, ComicSummary } from '@shared/types'
import { CloudflareChallengeError } from '@core/comic/veneraRuntime'
import { normalizeComicTitle } from '@shared/comicChapterMatch'
import { isMobileApp } from '../bridge/env'
import { useComicStore } from '../stores/comicStore'

const route = useRoute()
const router = useRouter()
const comicStore = useComicStore()

const sourceId = computed(() => String(route.query.sourceId || ''))
const comicId = computed(() => String(route.query.comicId || ''))
const fallbackTitle = computed(() => String(route.query.title || ''))
const fallbackCover = computed(() => String(route.query.cover || ''))
const fallbackCoverReferer = computed(() => String(route.query.coverReferer || ''))

const detail = ref<ComicDetail | null>(null)
const loading = ref(false)
const errorMsg = ref('')
const bypassUrl = ref('')
const bypassing = ref(false)
const descExpanded = ref(false)

// 章节排序与分页（每 30 话一页）
const reverseOrder = ref(false)
const chapterPage = ref(0)
const PAGE_SIZE = 30

// 换源弹窗
const showAltModal = ref(false)
const loadingAlts = ref(false)
const alternatives = ref<ComicSummary[]>([])

const normalizedKey = computed(() => {
  const title = detail.value?.title || fallbackTitle.value
  return normalizeComicTitle(title) || `${sourceId.value}:${comicId.value}`
})

const inBookshelf = computed(() => comicStore.isInBookshelf(normalizedKey.value))

const historyRecord = computed(() =>
  comicStore.history.find(
    (h) =>
      (h.sourceId === sourceId.value && h.comicId === comicId.value) ||
      (normalizedKey.value && h.key === normalizedKey.value)
  )
)

const resolvedCover = computed(() => {
  const raw = detail.value?.cover || fallbackCover.value
  const refUrl = detail.value?.coverReferer || fallbackCoverReferer.value
  return comicStore.resolveCoverUrl(raw, sourceId.value, refUrl)
})

const orderedChapters = computed<ComicChapter[]>(() => {
  const list = detail.value?.chapters || []
  return reverseOrder.value ? [...list].reverse() : list
})

const chapterGroups = computed(() => {
  const list = orderedChapters.value
  const total = list.length
  if (total <= PAGE_SIZE) return []
  const groups: Array<{ idx: number; label: string }> = []
  for (let i = 0; i < total; i += PAGE_SIZE) {
    const start = i + 1
    const end = Math.min(total, i + PAGE_SIZE)
    groups.push({ idx: groups.length, label: `${start}-${end}` })
  }
  return groups
})

const visibleChapters = computed<ComicChapter[]>(() => {
  const list = orderedChapters.value
  if (list.length <= PAGE_SIZE) return list
  const start = chapterPage.value * PAGE_SIZE
  return list.slice(start, start + PAGE_SIZE)
})

async function loadDetail(force = false) {
  if (!sourceId.value || !comicId.value) return
  loading.value = true
  errorMsg.value = ''
  bypassUrl.value = ''
  try {
    await comicStore.init()
    reverseOrder.value = Boolean(comicStore.readerPrefs.reverseChapterOrder)
    detail.value = await comicStore.loadDetail(sourceId.value, comicId.value, force)
    chapterPage.value = 0
  } catch (err) {
    if (err instanceof CloudflareChallengeError) {
      errorMsg.value = err.message
      bypassUrl.value = err.bypassUrl
    } else {
      errorMsg.value = (err as Error).message || '漫画详情加载失败'
    }
  } finally {
    loading.value = false
  }
}

async function handleBypass() {
  if (!bypassUrl.value || bypassing.value) return
  bypassing.value = true
  try {
    const res = await comicStore.openBypassForUrl(bypassUrl.value)
    if (res.ok) await loadDetail(true)
  } finally {
    bypassing.value = false
  }
}

async function toggleOrder() {
  reverseOrder.value = !reverseOrder.value
  chapterPage.value = 0
  await comicStore.updateReaderPrefs({ reverseChapterOrder: reverseOrder.value })
}

async function handleToggleBookshelf() {
  const d = detail.value
  if (!d) return
  await comicStore.toggleBookshelf({
    key: normalizedKey.value,
    sourceId: d.sourceId,
    sourceName: d.sourceName,
    comicId: d.id,
    title: d.title,
    cover: d.cover,
    coverReferer: d.coverReferer,
    author: d.author,
    latestChapter: d.latestChapter || d.chapters[d.chapters.length - 1]?.title
  })
}

function openReader(chapterIndex: number, pageIndex = 0) {
  router.push({
    path: '/comic/reader',
    query: {
      sourceId: sourceId.value,
      comicId: comicId.value,
      chapterIndex: String(chapterIndex),
      pageIndex: String(pageIndex)
    }
  })
}

function startOrContinueReading() {
  const chapters = detail.value?.chapters || []
  if (chapters.length === 0) return
  const hist = historyRecord.value
  if (hist && hist.sourceId === sourceId.value && hist.comicId === comicId.value) {
    const idx = Math.min(Math.max(0, hist.chapterIndex), chapters.length - 1)
    openReader(idx, hist.pageIndex || 0)
    return
  }
  openReader(0, 0)
}

async function openAlternativeDrawer() {
  showAltModal.value = true
  const title = detail.value?.title || fallbackTitle.value
  if (!title) return
  loadingAlts.value = true
  try {
    alternatives.value = await comicStore.findAlternatives(title, sourceId.value)
  } finally {
    loadingAlts.value = false
  }
}

function switchToSource(alt: ComicSummary) {
  showAltModal.value = false
  router.replace({
    path: '/comic/detail',
    query: {
      sourceId: alt.sourceId,
      comicId: alt.id,
      title: alt.title,
      cover: alt.cover,
      coverReferer: alt.coverReferer || ''
    }
  })
}

function formatStatus(raw?: string): string {
  const s = String(raw || '').trim()
  if (!s) return ''
  const lower = s.toLowerCase()
  if (lower === 'ongoing' || lower === 'serial' || lower === 'updating') return '连载中'
  if (lower === 'completed' || lower === 'finished' || lower === 'end' || lower === 'ended') return '已完结'
  if (lower === 'hiatus') return '休刊中'
  return s
}

function goBack() {
  if (window.history.length > 1) {
    router.back()
  } else {
    router.replace('/comic')
  }
}

watch(
  () => [route.query.sourceId, route.query.comicId],
  () => {
    detail.value = null
    alternatives.value = []
    loadDetail(false)
  }
)

onMounted(() => {
  loadDetail(false)
})
</script>

<template>
  <div class="h-full overflow-y-auto bg-surface-bg relative">
    <!-- 顶部沉浸头图区域 -->
    <section class="relative overflow-hidden border-b border-surface-border/70">
      <!-- 模糊背景 -->
      <div
        v-if="resolvedCover"
        class="absolute inset-0 bg-cover bg-center scale-110 blur-2xl opacity-20 dark:opacity-25 pointer-events-none"
        :style="{ backgroundImage: `url(${resolvedCover})` }"
      />
      <div class="absolute inset-0 bg-gradient-to-b from-surface-bg/55 via-surface-bg/80 to-surface-bg pointer-events-none" />

      <div
        class="relative max-w-5xl mx-auto px-4 md:px-7 pb-5"
        :style="isMobileApp ? 'padding-top: calc(env(safe-area-inset-top) + 10px)' : 'padding-top: 18px'"
      >
        <!-- 顶部返回与换源条 -->
        <div class="flex items-center justify-between gap-2 mb-4">
          <button
            type="button"
            class="h-9 px-3 rounded-full bg-surface-panel/90 border border-surface-border/80 text-xs font-medium text-ink inline-flex items-center gap-1.5 hover:border-brand transition cursor-pointer"
            @click="goBack"
          >
            <ArrowLeft class="w-4 h-4" />
            <span>返回</span>
          </button>

          <div class="flex items-center gap-2">
            <button
              type="button"
              class="h-9 px-3.5 rounded-full bg-surface-panel/90 border border-surface-border/80 text-xs font-medium text-ink hover:border-brand hover:text-brand inline-flex items-center gap-1.5 transition cursor-pointer"
              @click="openAlternativeDrawer"
            >
              <Layers class="w-3.5 h-3.5 text-brand" />
              <span>全源换源</span>
            </button>
            <button
              type="button"
              title="刷新详情"
              class="w-9 h-9 rounded-full bg-surface-panel/90 border border-surface-border/80 flex items-center justify-center text-ink-muted hover:text-brand transition cursor-pointer"
              @click="loadDetail(true)"
            >
              <RefreshCw class="w-3.5 h-3.5" :class="{ 'animate-spin': loading }" />
            </button>
          </div>
        </div>

        <!-- 封面 + 元信息 -->
        <div class="flex gap-4 md:gap-6 items-start">
          <div class="w-[108px] sm:w-[136px] md:w-[152px] aspect-[3/4] rounded-2xl overflow-hidden bg-surface-subtle border border-surface-border/80 shadow-soft shrink-0">
            <img
              v-if="resolvedCover"
              :src="resolvedCover"
              :alt="detail?.title || fallbackTitle"
              class="w-full h-full object-cover"
            />
            <div v-else class="w-full h-full flex items-center justify-center text-ink-faint">
              <BookOpen class="w-8 h-8 opacity-40" />
            </div>
          </div>

          <div class="min-w-0 flex-1 space-y-2.5">
            <h1 class="text-lg sm:text-xl md:text-2xl font-bold text-ink leading-snug">
              {{ detail?.title || fallbackTitle || '加载中...' }}
            </h1>

            <div class="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
              <span class="px-2.5 py-0.5 rounded-full bg-brand-soft text-brand font-semibold">
                {{ detail?.sourceName || comicStore.getSourceById(sourceId)?.name || sourceId }}
              </span>
              <span v-if="detail?.status" class="px-2 py-0.5 rounded-full bg-surface-subtle text-ink-muted">
                {{ formatStatus(detail.status) }}
              </span>
              <span v-if="detail?.author">作者：{{ detail.author }}</span>
            </div>

            <div v-if="detail?.tags && detail.tags.length > 0" class="flex flex-wrap gap-1.5">
              <span
                v-for="t in detail.tags.slice(0, 8)"
                :key="t"
                class="px-2 py-0.5 rounded-md bg-surface-panel/90 border border-surface-border/70 text-[11px] text-ink-muted"
              >
                {{ t }}
              </span>
            </div>

            <!-- 简介 -->
            <div v-if="detail?.description" class="text-xs text-ink-muted leading-relaxed">
              <p :class="descExpanded ? '' : 'line-clamp-3'">{{ detail.description }}</p>
              <button
                v-if="detail.description.length > 85"
                type="button"
                class="mt-1 text-[11px] text-brand inline-flex items-center gap-0.5 cursor-pointer"
                @click="descExpanded = !descExpanded"
              >
                <span>{{ descExpanded ? '收起简介' : '展开简介' }}</span>
                <ChevronUp v-if="descExpanded" class="w-3 h-3" />
                <ChevronDown v-else class="w-3 h-3" />
              </button>
            </div>

            <!-- 操作按钮行 -->
            <div class="flex flex-wrap items-center gap-2.5 pt-1">
              <button
                type="button"
                :disabled="!detail || detail.chapters.length === 0"
                class="h-10 px-5 rounded-full bg-brand hover:bg-brand-hover text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-2 shadow-soft transition cursor-pointer disabled:opacity-50"
                @click="startOrContinueReading"
              >
                <Play class="w-4 h-4 fill-current" />
                <span>
                  {{
                    historyRecord && historyRecord.sourceId === sourceId && historyRecord.comicId === comicId
                      ? `继续阅读 · ${historyRecord.chapterTitle}`
                      : '开始阅读'
                  }}
                </span>
              </button>

              <button
                type="button"
                :disabled="!detail"
                class="h-10 px-4 rounded-full border text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
                :class="
                  inBookshelf
                    ? 'bg-brand-soft border-brand/40 text-brand'
                    : 'bg-surface-panel border-surface-border text-ink hover:border-brand'
                "
                @click="handleToggleBookshelf"
              >
                <BookMarked class="w-4 h-4" />
                <span>{{ inBookshelf ? '已在书架' : '加入书架' }}</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>

    <!-- 详情加载 / 报错 / 过盾 -->
    <div class="max-w-5xl mx-auto px-4 md:px-7 py-5 space-y-4">
      <div
        v-if="loading && !detail"
        class="py-12 flex flex-col items-center justify-center gap-2.5 text-ink-muted"
      >
        <Loader2 class="w-6 h-6 animate-spin text-brand" />
        <span class="text-xs">正在解析漫画目录...</span>
      </div>

      <div
        v-else-if="errorMsg"
        class="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 flex flex-wrap items-center justify-between gap-3"
      >
        <div class="flex items-center gap-2.5 text-xs text-ink">
          <ShieldAlert class="w-4 h-4 text-amber-500 shrink-0" />
          <span>{{ errorMsg }}</span>
        </div>
        <div class="flex items-center gap-2">
          <button
            v-if="bypassUrl"
            type="button"
            :disabled="bypassing"
            class="px-4 py-1.5 rounded-full bg-brand text-white text-xs font-semibold cursor-pointer"
            @click="handleBypass"
          >
            {{ bypassing ? '验证中...' : '一键过盾验证' }}
          </button>
          <button
            type="button"
            class="px-3.5 py-1.5 rounded-full bg-surface-panel border border-surface-border text-xs text-ink cursor-pointer"
            @click="loadDetail(true)"
          >
            重试
          </button>
        </div>
      </div>

      <!-- 章节列表 -->
      <section v-if="detail" class="space-y-3">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <h2 class="text-sm sm:text-base font-bold text-ink">章节目录</h2>
            <span class="text-xs text-ink-muted">共 {{ detail.chapters.length }} 话</span>
          </div>
          <button
            type="button"
            class="px-3 py-1 rounded-full bg-surface-panel border border-surface-border hover:border-brand text-xs text-ink-muted hover:text-brand inline-flex items-center gap-1.5 transition cursor-pointer"
            @click="toggleOrder"
          >
            <ArrowDownUp class="w-3.5 h-3.5" />
            <span>{{ reverseOrder ? '倒序' : '正序' }}</span>
          </button>
        </div>

        <!-- 分组页签（超 30 话） -->
        <div v-if="chapterGroups.length > 0" class="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-1">
          <button
            v-for="g in chapterGroups"
            :key="g.idx"
            type="button"
            class="shrink-0 px-3 py-1 rounded-full text-xs transition cursor-pointer"
            :class="
              chapterPage === g.idx
                ? 'bg-brand text-white font-semibold'
                : 'bg-surface-panel border border-surface-border/75 text-ink-muted hover:text-ink'
            "
            @click="chapterPage = g.idx"
          >
            {{ g.label }}
          </button>
        </div>

        <!-- 章节按钮网格 -->
        <div
          v-if="visibleChapters.length > 0"
          class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-2"
        >
          <button
            v-for="ch in visibleChapters"
            :key="`${ch.index}:${ch.id}`"
            type="button"
            class="px-3 py-2.5 rounded-xl border text-left text-xs truncate transition cursor-pointer"
            :class="
              historyRecord &&
              historyRecord.sourceId === sourceId &&
              historyRecord.comicId === comicId &&
              historyRecord.chapterIndex === ch.index
                ? 'bg-brand-soft border-brand text-brand font-semibold'
                : 'bg-surface-panel border-surface-border/75 text-ink hover:border-brand/60 hover:text-brand'
            "
            @click="openReader(ch.index, 0)"
          >
            {{ ch.title }}
          </button>
        </div>
        <p v-else class="py-8 text-center text-xs text-ink-muted">
          该图源暂未解析到章节，可点击右上角「全源换源」切换其他图源。
        </p>
      </section>
    </div>

    <!-- 全源换源弹窗 -->
    <div
      v-if="showAltModal"
      class="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] flex items-end sm:items-center justify-center p-0 sm:p-4"
      @click.self="showAltModal = false"
    >
      <div
        class="w-full sm:max-w-md max-h-[75vh] rounded-t-3xl sm:rounded-3xl bg-surface-panel border border-surface-border shadow-xl flex flex-col overflow-hidden"
      >
        <div class="px-5 py-3.5 border-b border-surface-border flex items-center justify-between">
          <div class="flex items-center gap-2">
            <Layers class="w-4 h-4 text-brand" />
            <h3 class="text-sm font-bold text-ink">切换图源</h3>
          </div>
          <button
            type="button"
            class="w-8 h-8 rounded-full flex items-center justify-center text-ink-muted hover:text-ink cursor-pointer"
            @click="showAltModal = false"
          >
            <X class="w-4 h-4" />
          </button>
        </div>

        <div class="p-4 overflow-y-auto space-y-2">
          <div v-if="loadingAlts" class="py-10 flex flex-col items-center gap-2 text-xs text-ink-muted">
            <Loader2 class="w-5 h-5 animate-spin text-brand" />
            <span>正在匹配其余已启用图源...</span>
          </div>

          <template v-else-if="alternatives.length > 0">
            <button
              v-for="alt in alternatives"
              :key="`${alt.sourceId}:${alt.id}`"
              type="button"
              class="w-full p-3 rounded-2xl bg-surface-bg border border-surface-border/75 hover:border-brand flex items-center justify-between gap-3 text-left transition cursor-pointer"
              @click="switchToSource(alt)"
            >
              <div class="min-w-0 flex-1 space-y-0.5">
                <p class="text-xs font-bold text-ink truncate">{{ alt.sourceName }}</p>
                <p class="text-[11px] text-ink-muted truncate">{{ alt.title }}</p>
              </div>
              <span class="shrink-0 text-[11px] text-brand font-medium max-w-[120px] truncate">
                {{ alt.latestChapter || '切换' }}
              </span>
            </button>
          </template>

          <p v-else class="py-10 text-center text-xs text-ink-muted">
            其余已启用图源未找到同名漫画，可在「图源管理」中开启更多图源。
          </p>
        </div>
      </div>
    </div>
  </div>
</template>
