<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  ArrowDownUp,
  ArrowLeft,
  BookMarked,
  BookOpen,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Download,
  Layers,
  Loader2,
  Play,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  X
} from 'lucide-vue-next'
import type { ComicChapter, ComicDetail, ComicSummary } from '@shared/types'
import { CloudflareChallengeError } from '@core/comic/veneraRuntime'
import { normalizeComicTitle } from '@shared/comicChapterMatch'
import { isMobileApp } from '../bridge/env'
import OfflineSelectModal from '../components/OfflineSelectModal.vue'
import { useComicStore } from '../stores/comicStore'
import { onHorizontalWheel } from '../utils/horizontalWheel'

const route = useRoute()
const router = useRouter()
const comicStore = useComicStore()
const showOfflineModal = ref(false)
const expandAllGroups = ref(false)
const groupStripRef = ref<HTMLElement | null>(null)
const canScrollGroupLeft = ref(false)
const canScrollGroupRight = ref(false)

function updateGroupScrollButtons() {
  const el = groupStripRef.value
  if (!el || expandAllGroups.value) {
    canScrollGroupLeft.value = false
    canScrollGroupRight.value = false
    return
  }
  canScrollGroupLeft.value = el.scrollLeft > 4
  canScrollGroupRight.value = el.scrollLeft + el.clientWidth < el.scrollWidth - 4
}

function handleGroupStripWheel(e: WheelEvent) {
  if (expandAllGroups.value) return
  onHorizontalWheel(e)
  updateGroupScrollButtons()
}

function scrollGroupStrip(dir: -1 | 1) {
  const el = groupStripRef.value
  if (!el) return
  el.scrollBy({ left: dir * 280, behavior: 'smooth' })
  setTimeout(updateGroupScrollButtons, 240)
}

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

const knownAltCount = computed(() => {
  const title = detail.value?.title || fallbackTitle.value
  return comicStore.getKnownAlternatives(title, sourceId.value).length
})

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

function formatStatus(raw?: string): string {
  const s = String(raw || '').trim()
  if (!s) return ''
  const lower = s.toLowerCase()
  if (lower === 'ongoing' || lower === 'serial' || lower === 'updating') return '连载中'
  if (lower === 'completed' || lower === 'finished' || lower === 'end' || lower === 'ended') return '已完结'
  if (lower === 'hiatus') return '休刊中'
  return s
}

/**
 * 详情页黄金 2 秒预热：后台提前预取「应读章节」图片清单 + 前 3 张图片至本地代理缓存
 */
function prewarmTargetChapter(d: ComicDetail) {
  if (!d.chapters.length) return
  const hist = historyRecord.value
  let targetIdx = 0
  if (hist && hist.sourceId === d.sourceId && hist.comicId === d.id) {
    targetIdx = Math.min(Math.max(0, hist.chapterIndex), d.chapters.length - 1)
  }
  const targetCh = d.chapters[targetIdx]
  if (!targetCh) return
  const token = `detail:${d.sourceId}:${d.id}:${targetCh.id}`
  void comicStore.prefetchChapter(d.sourceId, d.id, targetCh.id, d.extra, 3, token)
}

async function loadDetail(force = false) {
  if (!sourceId.value || !comicId.value) return
  loading.value = true
  errorMsg.value = ''
  bypassUrl.value = ''
  try {
    await comicStore.init()
    reverseOrder.value = Boolean(comicStore.readerPrefs.reverseChapterOrder)
    const loaded = await comicStore.loadDetail(sourceId.value, comicId.value, force)
    detail.value = loaded
    chapterPage.value = 0
    prewarmTargetChapter(loaded)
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

function openChapterFromGrid(ch: ComicChapter) {
  const hist = historyRecord.value
  const sameChapter =
    hist &&
    hist.sourceId === sourceId.value &&
    hist.comicId === comicId.value &&
    hist.chapterIndex === ch.index
  openReader(ch.index, sameChapter ? hist.pageIndex || 0 : 0)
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

function formatResumeLabel(): string {
  const hist = historyRecord.value
  if (!hist || hist.sourceId !== sourceId.value || hist.comicId !== comicId.value) {
    return '开始阅读'
  }
  const chTitle = hist.chapterTitle || `第 ${hist.chapterIndex + 1} 话`
  const p = (hist.pageIndex || 0) + 1
  if (hist.totalPages && hist.totalPages > 0) {
    return `继续阅读 · ${chTitle} (${Math.min(p, hist.totalPages)}/${hist.totalPages}页)`
  }
  return p > 1 ? `继续阅读 · ${chTitle} (第${p}页)` : `继续阅读 · ${chTitle}`
}

async function openAlternativeDrawer() {
  showAltModal.value = true
  const title = detail.value?.title || fallbackTitle.value
  if (!title) return
  // 立刻先显示已归并候选源（0ms 响应），同时后台补齐其余启用源
  const known = comicStore.getKnownAlternatives(title, sourceId.value)
  if (known.length > 0) {
    alternatives.value = known
  }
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
    expandAllGroups.value = false
    loadDetail(false)
  }
)

watch(
  () => [chapterGroups.value.length, expandAllGroups.value],
  () => {
    void nextTick(() => updateGroupScrollButtons())
  }
)

onMounted(() => {
  loadDetail(false)
  window.addEventListener('resize', updateGroupScrollButtons)
})

onBeforeUnmount(() => {
  window.removeEventListener('resize', updateGroupScrollButtons)
})
</script>

<template>
  <div class="h-full overflow-y-auto bg-surface-bg relative">
    <!-- 顶部沉浸头图区域（精致莫兰迪渐变 + 紧凑无空洞排版） -->
    <section class="relative overflow-hidden border-b border-surface-border/70">
      <div
        v-if="resolvedCover"
        class="absolute inset-0 bg-cover bg-center scale-110 blur-2xl opacity-25 dark:opacity-30 pointer-events-none"
        :style="{ backgroundImage: `url(${resolvedCover})` }"
      />
      <div
        class="absolute inset-0 bg-gradient-to-b from-surface-bg/45 via-surface-bg/85 to-surface-bg pointer-events-none"
      />

      <div
        class="relative max-w-4xl mx-auto px-4 md:px-7 pb-5 space-y-4"
        :style="isMobileApp ? 'padding-top: calc(env(safe-area-inset-top) + 10px)' : 'padding-top: 18px'"
      >
        <!-- 顶部返回与工具条 -->
        <div class="flex items-center justify-between gap-2">
          <button
            type="button"
            class="h-9 px-3.5 rounded-full bg-surface-panel/90 backdrop-blur-md border border-surface-border/80 text-xs font-medium text-ink inline-flex items-center gap-1.5 hover:border-brand transition cursor-pointer shadow-soft"
            @click="goBack"
          >
            <ArrowLeft class="w-4 h-4" />
            <span>返回</span>
          </button>

          <div class="flex items-center gap-2">
            <button
              type="button"
              class="h-9 px-3.5 rounded-full bg-surface-panel/90 backdrop-blur-md border border-surface-border/80 text-xs font-medium text-ink hover:border-brand hover:text-brand inline-flex items-center gap-1.5 transition cursor-pointer shadow-soft"
              @click="openAlternativeDrawer"
            >
              <Layers class="w-3.5 h-3.5 text-brand" />
              <span>{{ knownAltCount > 0 ? `全源换源 (${knownAltCount + 1})` : '全源换源' }}</span>
            </button>
            <button
              type="button"
              title="刷新详情"
              class="w-9 h-9 rounded-full bg-surface-panel/90 backdrop-blur-md border border-surface-border/80 flex items-center justify-center text-ink-muted hover:text-brand transition cursor-pointer shadow-soft"
              @click="loadDetail(true)"
            >
              <RefreshCw class="w-3.5 h-3.5" :class="{ 'animate-spin': loading }" />
            </button>
          </div>
        </div>

        <!-- 封面 + 元信息左右严格齐平（无空白洞） -->
        <div class="flex gap-4 md:gap-6 items-stretch">
          <div
            class="w-[112px] sm:w-[132px] md:w-[144px] aspect-[3/4] rounded-2xl overflow-hidden bg-surface-subtle ring-1 ring-black/10 dark:ring-white/10 shadow-lg shrink-0"
          >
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

          <div class="min-w-0 flex-1 flex flex-col justify-between py-0.5">
            <div class="space-y-2">
              <h1 class="text-lg sm:text-xl md:text-2xl font-bold text-ink leading-snug line-clamp-2">
                {{ detail?.title || fallbackTitle || '加载中...' }}
              </h1>

              <div class="flex flex-wrap items-center gap-1.5 text-[11.5px]">
                <span class="px-2.5 py-0.5 rounded-full bg-brand-soft text-brand font-semibold">
                  {{ detail?.sourceName || comicStore.getSourceById(sourceId)?.name || sourceId }}
                </span>
                <span
                  v-if="detail?.status"
                  class="px-2.5 py-0.5 rounded-full bg-surface-panel/90 border border-surface-border/75 text-ink-muted font-medium"
                >
                  {{ formatStatus(detail.status) }}
                </span>
                <span
                  v-if="detail?.chapters?.length"
                  class="px-2.5 py-0.5 rounded-full bg-surface-panel/90 border border-surface-border/75 text-ink-muted"
                >
                  共 {{ detail.chapters.length }} 话
                </span>
              </div>

              <p v-if="detail?.author" class="text-xs text-ink-muted truncate">
                作者：{{ detail.author }}
              </p>
            </div>

            <div v-if="detail?.tags && detail.tags.length > 0" class="flex flex-wrap gap-1.5 pt-2">
              <span
                v-for="t in detail.tags.slice(0, 6)"
                :key="t"
                class="px-2 py-0.5 rounded-md bg-surface-panel/85 border border-surface-border/70 text-[10.5px] text-ink-muted"
              >
                {{ t }}
              </span>
            </div>
          </div>
        </div>

        <!-- 简介独立全宽卡（不挤压右侧，视觉干净优雅） -->
        <div
          v-if="detail?.description"
          class="rounded-2xl bg-surface-panel/80 backdrop-blur-sm border border-surface-border/70 px-3.5 py-2.5 text-xs text-ink-muted leading-relaxed"
        >
          <p :class="descExpanded ? '' : 'line-clamp-2'">{{ detail.description }}</p>
          <button
            v-if="detail.description.length > 68"
            type="button"
            class="mt-1 text-[11px] font-medium text-brand inline-flex items-center gap-0.5 cursor-pointer"
            @click="descExpanded = !descExpanded"
          >
            <span>{{ descExpanded ? '收起简介' : '展开全部简介' }}</span>
            <ChevronUp v-if="descExpanded" class="w-3.5 h-3.5" />
            <ChevronDown v-else class="w-3.5 h-3.5" />
          </button>
        </div>

        <!-- 通栏并排双按钮（左 65% 主按钮开始/继续阅读 + 右 35% 加入/已在书架） -->
        <div class="flex items-center gap-2.5 pt-0.5">
          <button
            type="button"
            :disabled="!detail || detail.chapters.length === 0"
            class="flex-[1.65] h-11 px-4 rounded-2xl bg-gradient-to-r from-brand to-emerald-600 hover:brightness-105 active:scale-[0.99] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 shadow-md transition cursor-pointer disabled:opacity-50 min-w-0"
            @click="startOrContinueReading"
          >
            <Play class="w-4 h-4 fill-current shrink-0" />
            <span class="truncate">
              {{ formatResumeLabel() }}
            </span>
          </button>

          <button
            type="button"
            :disabled="!detail"
            class="flex-1 h-11 px-3 rounded-2xl border text-xs sm:text-sm font-semibold whitespace-nowrap inline-flex items-center justify-center gap-1.5 active:scale-[0.99] transition cursor-pointer disabled:opacity-50 shrink-0"
            :class="
              inBookshelf
                ? 'bg-brand-soft border-brand/40 text-brand'
                : 'bg-surface-panel border-surface-border text-ink hover:border-brand hover:text-brand'
            "
            @click="handleToggleBookshelf"
          >
            <BookMarked class="w-4 h-4 shrink-0" />
            <span>{{ inBookshelf ? '已在书架' : '加入书架' }}</span>
          </button>

          <button
            type="button"
            :disabled="!detail || detail.chapters.length === 0"
            title="离线缓存章节"
            class="h-11 px-3.5 rounded-2xl border border-surface-border bg-surface-panel hover:border-brand hover:text-brand text-ink text-sm font-semibold inline-flex items-center justify-center gap-1.5 active:scale-[0.99] transition cursor-pointer disabled:opacity-50 shrink-0"
            @click="showOfflineModal = true"
          >
            <Download class="w-4 h-4 shrink-0" />
            <span>缓存</span>
          </button>
        </div>
      </div>
    </section>

    <!-- 详情加载 / 报错 / 过盾 / 章节列表 -->
    <div class="max-w-4xl mx-auto px-4 md:px-7 py-4 space-y-4">
      <div
        v-if="loading && !detail"
        class="py-12 flex flex-col items-center justify-center gap-2.5 text-ink-muted"
      >
        <Loader2 class="w-6 h-6 animate-spin text-brand" />
        <span class="text-xs">正在解析漫画目录并预热首话...</span>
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
      <section v-if="detail" class="space-y-3 pb-8">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <h2 class="text-sm sm:text-base font-bold text-ink">章节目录</h2>
            <span class="text-xs text-ink-muted">共 {{ detail.chapters.length }} 话</span>
            <span class="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-brand-soft/70 text-brand text-[10.5px]">
              <Sparkles class="w-3 h-3" />
              已开启极速预热
            </span>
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

        <!-- 分组页签（超 30 话：PC 端支持鼠标滚轮横滑 + 左右翻页箭头 + 一键展开全部平铺） -->
        <div v-if="chapterGroups.length > 0" class="space-y-2">
          <div v-if="expandAllGroups" class="space-y-2">
            <div class="flex flex-wrap items-center gap-1.5">
              <button
                v-for="g in chapterGroups"
                :key="`exp-${g.idx}`"
                type="button"
                class="px-3 py-1 rounded-full text-xs transition cursor-pointer"
                :class="
                  chapterPage === g.idx
                    ? 'bg-brand text-white font-semibold shadow-soft'
                    : 'bg-surface-panel border border-surface-border/75 text-ink-muted hover:text-ink'
                "
                @click="chapterPage = g.idx"
              >
                {{ g.label }}
              </button>
              <button
                type="button"
                class="px-2.5 py-1 rounded-full text-xs font-medium text-brand bg-brand-soft/80 hover:bg-brand-soft inline-flex items-center gap-0.5 transition cursor-pointer"
                @click="expandAllGroups = false"
              >
                <span>收起</span>
                <ChevronUp class="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div v-else class="flex items-center gap-1.5">
            <button
              v-if="!isMobileApp && canScrollGroupLeft"
              type="button"
              title="向左查看章节分组"
              class="w-7 h-7 rounded-full bg-surface-panel border border-surface-border/80 hover:border-brand/50 flex items-center justify-center text-ink-muted hover:text-ink shrink-0 cursor-pointer transition"
              @click="scrollGroupStrip(-1)"
            >
              <ChevronLeft class="w-4 h-4" />
            </button>

            <div
              ref="groupStripRef"
              class="flex-1 min-w-0 flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5"
              @scroll="updateGroupScrollButtons"
              @wheel="handleGroupStripWheel"
            >
              <button
                v-for="g in chapterGroups"
                :key="g.idx"
                type="button"
                class="shrink-0 px-3 py-1 rounded-full text-xs transition cursor-pointer"
                :class="
                  chapterPage === g.idx
                    ? 'bg-brand text-white font-semibold shadow-soft'
                    : 'bg-surface-panel border border-surface-border/75 text-ink-muted hover:text-ink'
                "
                @click="chapterPage = g.idx"
              >
                {{ g.label }}
              </button>
            </div>

            <button
              v-if="!isMobileApp && canScrollGroupRight"
              type="button"
              title="向右查看章节分组"
              class="w-7 h-7 rounded-full bg-surface-panel border border-surface-border/80 hover:border-brand/50 flex items-center justify-center text-ink-muted hover:text-ink shrink-0 cursor-pointer transition"
              @click="scrollGroupStrip(1)"
            >
              <ChevronRight class="w-4 h-4" />
            </button>

            <button
              v-if="!isMobileApp && chapterGroups.length > 6"
              type="button"
              class="shrink-0 px-2.5 py-1 rounded-full text-xs font-medium text-brand bg-brand-soft/80 hover:bg-brand-soft inline-flex items-center gap-0.5 transition cursor-pointer"
              @click="expandAllGroups = true"
            >
              <span>展开全部</span>
              <ChevronDown class="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <!-- 章节按钮网格 -->
        <div
          v-if="visibleChapters.length > 0"
          class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2"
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
            @click="openChapterFromGrid(ch)"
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
            <Loader2 v-if="loadingAlts && alternatives.length > 0" class="w-3.5 h-3.5 animate-spin text-brand" />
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
          <div v-if="loadingAlts && alternatives.length === 0" class="py-10 flex flex-col items-center gap-2 text-xs text-ink-muted">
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
            其余已启用图源未找到同名漫画，可在「设置 → 源与图源管理」开启更多图源。
          </p>
        </div>
      </div>
    </div>

    <OfflineSelectModal
      :visible="showOfflineModal"
      mode="comic"
      :comic-detail="detail"
      @close="showOfflineModal = false"
    />
  </div>
</template>
