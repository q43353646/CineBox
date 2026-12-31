<script setup lang="ts">
import { computed, onMounted, ref, toRaw, watch } from 'vue'
import { useRouter } from 'vue-router'
import { exitMediaView } from '../router'
import {
  ArrowLeft,
  ChevronRight,
  Download,
  ExternalLink,
  Globe,
  Heart,
  Loader2,
  Play,
  RefreshCw,
  Send,
  Star,
  ThumbsUp,
  User,
  Zap
} from 'lucide-vue-next'
import type {
  MediaDetail,
  MediaReviewItem,
  MediaSummary,
  SourceLine
} from '@shared/types'
import MediaCard from '../components/MediaCard.vue'
import OfflineSelectModal from '../components/OfflineSelectModal.vue'
import { isMobileApp } from '../bridge/env'
import { launchMobileNativePlayback } from '../bridge/mobilePlayerLauncher'
import { useAppStore } from '../stores/appStore'
import { usePlayerStore } from '../stores/playerStore'
import { onHorizontalWheel } from '../utils/horizontalWheel'

const router = useRouter()
const appStore = useAppStore()
const playerStore = usePlayerStore()

type DetailTab = 'overview' | 'episodes' | 'reviews' | 'credits' | 'related' | 'staff'
const activeTab = ref<DetailTab>('overview')

const detail = ref<MediaDetail | null>(null)
const detailLoading = ref(false)
const introExpanded = ref(false)
const showOfflineModal = ref(false)

// 后台两段渐进聚合线路（第 1 段 MacCMS 秒出，第 2 段按类型智能追加网页高清源）
const lines = ref<SourceLine[]>([])
const linesLoading = ref(false)
const webLinesLoading = ref(false)
const selectedLineIdx = ref(0)

// 评论与本地短评
const localReviews = ref<MediaReviewItem[]>([])
const loadingMoreReviews = ref(false)
const showNoteComposer = ref(false)
const noteText = ref('')
const noteRating = ref(5)

const target = computed(() => playerStore.detailTarget)
const mediaKey = computed(() => {
  if (detail.value?.doubanId) return `douban:${detail.value.doubanId}`
  if (target.value?.doubanId) return `douban:${target.value.doubanId}`
  return target.value?.title || ''
})

const isFavorited = computed(() => (mediaKey.value ? appStore.isFavorited(mediaKey.value) : false))
const matchedHistory = computed(() =>
  appStore.history.find((h) => h.key === mediaKey.value || h.title === target.value?.title)
)
const activeLine = computed(() => lines.value[selectedLineIdx.value] || null)

const allReviews = computed<MediaReviewItem[]>(() => [
  ...localReviews.value,
  ...(detail.value?.reviews || [])
])

const starBars = computed(() => {
  const stats = detail.value?.ratingStats || [0, 0, 0, 0, 0]
  const max = Math.max(...stats, 0.01)
  return stats.map((ratio, idx) => ({
    label: `${idx + 1}星`,
    scoreLabel: `${(idx + 1) * 2}`,
    percent: Math.round(ratio * 100),
    heightPct: Math.max(8, Math.round((ratio / max) * 100))
  }))
})

const fiveStars = computed(() => {
  const val = detail.value?.rating || 0
  const full = Math.round(val / 2)
  return [1, 2, 3, 4, 5].map((i) => i <= full)
})

const staffCredits = computed(() =>
  (detail.value?.credits || []).filter((c) => c.category !== 'actor')
)

const displayCredits = computed(() => detail.value?.credits || [])

function openDoubanPage() {
  if (detail.value?.doubanUrl) {
    window.cinebox.openExternal(detail.value.doubanUrl)
  }
}

function toPlainMedia(media: MediaSummary): MediaSummary {
  const raw = toRaw(media)
  return JSON.parse(
    JSON.stringify({
      id: raw.id,
      title: raw.title,
      poster: raw.poster,
      year: raw.year,
      area: raw.area,
      rating: raw.rating,
      typeName: raw.typeName,
      actors: raw.actors,
      director: raw.director,
      description: raw.description,
      remarks: raw.remarks,
      doubanId: raw.doubanId,
      doubanUrl: raw.doubanUrl
    })
  )
}

async function loadAllForTarget(media: MediaSummary) {
  activeTab.value = 'overview'
  introExpanded.value = false
  selectedLineIdx.value = 0
  showNoteComposer.value = false
  detail.value = null
  detailLoading.value = true
  linesLoading.value = true
  const currentTitle = media.title
  lines.value = media.matchedLines ? [...media.matchedLines] : []
  webLinesLoading.value = true

  let detailPromise: Promise<void>
  try {
    const plainMedia = toPlainMedia(media)
    detailPromise = window.cinebox
      .getMediaDetail(plainMedia)
      .then(async (d) => {
        if (target.value?.title !== currentTitle) return
        detail.value = d
        const key = d.doubanId ? `douban:${d.doubanId}` : d.title
        localReviews.value = await window.cinebox.getLocalReviews(key)
      })
      .catch(() => {})
      .finally(() => {
        detailLoading.value = false
      })
  } catch {
    detailLoading.value = false
    detailPromise = Promise.resolve()
  }

  // 第 1 段：高速 MacCMS 采集源先出（1~2秒即可点开播）
  let macPromise: Promise<void>
  if (lines.value.length > 0) {
    linesLoading.value = false
    macPromise = Promise.resolve()
  } else {
    try {
      macPromise = window.cinebox
        .resolveMacLines({ title: media.title, year: media.year })
        .then((res) => {
          if (target.value?.title !== currentTitle) return
          lines.value = res.lines
          if (matchedHistory.value) {
            const idx = res.lines.findIndex((l) => l.sourceId === matchedHistory.value!.sourceId)
            if (idx >= 0) selectedLineIdx.value = idx
          }
        })
        .catch(() => {})
        .finally(() => {
          linesLoading.value = false
        })
    } catch {
      linesLoading.value = false
      macPromise = Promise.resolve()
    }
  }

  // 第 2 段：后台并行按类型智能匹配网页规则源，抓到后无缝追加，不阻塞首屏与开播
  const webPromise = detailPromise
    .then(() =>
      window.cinebox.resolveWebLines({
        title: detail.value?.title || media.title,
        typeName: detail.value?.genres?.join(' ') || media.typeName,
        area: detail.value?.countries?.join(' ') || media.area
      })
    )
    .then((webLines) => {
      if (target.value?.title !== currentTitle) return
      if (webLines.length > 0) {
        const seen = new Set(lines.value.map((l) => `${l.sourceId}:${l.vodId}:${l.playFrom}`))
        const toAppend = webLines.filter((l) => !seen.has(`${l.sourceId}:${l.vodId}:${l.playFrom}`))
        if (toAppend.length > 0) {
          lines.value = [...lines.value, ...toAppend]
        }
      }
    })
    .catch(() => {})
    .finally(() => {
      webLinesLoading.value = false
    })

  await Promise.allSettled([detailPromise, macPromise, webPromise])
}

async function refreshLines() {
  if (!target.value) return
  linesLoading.value = true
  webLinesLoading.value = true
  try {
    const macRes = await window.cinebox.resolveMacLines({
      title: detail.value?.title || target.value.title,
      year: detail.value?.year || target.value.year
    })
    lines.value = macRes.lines
    linesLoading.value = false

    const webLines = await window.cinebox.resolveWebLines({
      title: detail.value?.title || target.value.title,
      typeName: detail.value?.genres?.join(' ') || target.value.typeName,
      area: detail.value?.countries?.join(' ') || target.value.area
    })
    if (webLines.length > 0) {
      lines.value = [...lines.value, ...webLines]
    }
    appStore.showToast('已刷新', 'success')
  } finally {
    linesLoading.value = false
    webLinesLoading.value = false
  }
}

async function loadMoreReviews() {
  if (!detail.value?.doubanId || loadingMoreReviews.value) return
  loadingMoreReviews.value = true
  try {
    const res = await window.cinebox.getMoreReviews({
      doubanId: detail.value.doubanId,
      mediaKind: detail.value.mediaKind,
      start: detail.value.reviews.length,
      count: 15
    })
    if (res.reviews.length > 0) {
      detail.value.reviews.push(...res.reviews)
    } else {
      appStore.showToast('没有更多短评')
    }
  } finally {
    loadingMoreReviews.value = false
  }
}

async function submitLocalNote() {
  const txt = noteText.value.trim()
  if (!txt || !mediaKey.value) return
  localReviews.value = await window.cinebox.addLocalReview({
    mediaKey: mediaKey.value,
    comment: txt,
    rating: noteRating.value
  })
  noteText.value = ''
  showNoteComposer.value = false
  appStore.showToast('已保存', 'success')
}

async function toggleFav() {
  if (!target.value) return
  await appStore.toggleFavorite({
    key: mediaKey.value,
    title: detail.value?.title || target.value.title,
    poster: detail.value?.poster || target.value.poster,
    year: detail.value?.year || target.value.year,
    rating: detail.value?.rating ? String(detail.value.rating) : target.value.rating,
    typeName: detail.value?.genres?.[0] || target.value.typeName,
    doubanId: detail.value?.doubanId || target.value.doubanId
  })
}

function startWatch(lineIdx?: number, epIdx?: number) {
  if (!target.value) return
  const d = detail.value
  const hist = matchedHistory.value
  const chosenLineIdx = lineIdx !== undefined ? lineIdx : selectedLineIdx.value
  const chosenEpIdx =
    epIdx !== undefined ? epIdx : hist && lineIdx === undefined ? hist.episodeIndex : 0
  const chosenPos =
    lineIdx === undefined && epIdx === undefined && hist ? hist.positionSec : 0

  const chosenEpName =
    epIdx !== undefined
      ? lines.value[chosenLineIdx]?.episodes[epIdx]?.name
      : lineIdx === undefined && hist
        ? hist.episodeName
        : lines.value[chosenLineIdx]?.episodes[chosenEpIdx]?.name

  const media = {
    id: mediaKey.value,
    title: d?.title || target.value.title,
    poster: d?.poster || target.value.poster,
    year: d?.year || target.value.year,
    area: d?.countries?.[0] || target.value.area,
    rating: d?.rating ? String(d.rating) : target.value.rating,
    typeName: d?.genres?.join(' / ') || target.value.typeName,
    description: d?.intro || target.value.description,
    doubanId: d?.doubanId || target.value.doubanId,
    matchedLines: lines.value
  }
  const opts = {
    initialLineIndex: chosenLineIdx,
    initialEpisodeIndex: chosenEpIdx,
    initialEpisodeName: chosenEpName,
    initialPositionSec: chosenPos
  }

  if (isMobileApp) {
    launchMobileNativePlayback(media, opts)
    return
  }

  playerStore.openFromMedia(media, opts)
  router.replace('/player')
}

function openRecommendation(item: MediaSummary) {
  playerStore.openDetail(item)
}

watch(
  () => playerStore.detailTarget,
  (next) => {
    if (next) loadAllForTarget(next)
  }
)

onMounted(() => {
  if (target.value) {
    loadAllForTarget(target.value)
  }
})
</script>

<template>
  <div v-if="!target" class="h-full flex flex-col items-center justify-center gap-3 text-ink-muted">
    <p class="text-sm">请先选择一部影片查看详情</p>
    <button
      class="px-5 py-2 rounded-full bg-brand text-white text-xs font-medium hover:bg-brand-hover transition"
      @click="router.push('/')"
    >
      返回发现页
    </button>
  </div>

  <div v-else class="relative h-full overflow-y-auto bg-surface-bg">
    <!-- 顶部高斯模糊海报大背景 Hero 区（仿参考图） -->
    <div class="relative overflow-hidden">
      <!-- 背景模糊图层 -->
      <div class="absolute inset-0 pointer-events-none select-none overflow-hidden">
        <img
          v-if="detail?.poster || target.poster"
          :src="detail?.poster || target.poster"
          alt=""
          class="w-full h-full object-cover scale-125 blur-3xl opacity-45 dark:opacity-30 saturate-125"
        />
        <div
          class="absolute inset-0 bg-gradient-to-b from-surface-bg/25 via-surface-bg/55 to-surface-bg"
        />
      </div>

      <!-- 顶部返回与快捷栏 -->
      <div
        class="relative z-10 max-w-5xl mx-auto px-4 md:px-6 pt-4 md:pt-5 flex items-center justify-between"
        style="padding-top: max(1rem, env(safe-area-inset-top))"
      >
        <button
          class="w-9 h-9 rounded-full bg-surface-panel/70 backdrop-blur-md border border-surface-border/60 flex items-center justify-center text-ink hover:bg-surface-panel transition shadow-soft"
          title="返回"
          @click="exitMediaView(router)"
        >
          <ArrowLeft class="w-4 h-4" />
        </button>

        <div class="flex items-center gap-2">
          <button
            v-if="detail?.doubanUrl"
            class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-surface-panel/75 backdrop-blur-md border border-surface-border/60 text-xs text-ink-muted hover:text-ink transition"
            @click="openDoubanPage"
          >
            <ExternalLink class="w-3.5 h-3.5" />
            豆瓣原页
          </button>
          <button
            class="w-9 h-9 rounded-full bg-surface-panel/70 backdrop-blur-md border border-surface-border/60 flex items-center justify-center text-ink-muted hover:text-ink transition"
            title="重新匹配全网播放线路"
            @click="refreshLines"
          >
            <RefreshCw class="w-4 h-4" :class="{ 'animate-spin': linesLoading }" />
          </button>
        </div>
      </div>

      <!-- Hero 主信息区：左海报+元数据 / 右评分透视柱状图 -->
      <div
        class="relative z-10 max-w-5xl mx-auto px-4 md:px-6 pt-4 md:pt-5 pb-6 md:pb-8 flex flex-col md:flex-row md:items-end justify-between gap-6 md:gap-8"
      >
        <div class="flex items-start gap-4 md:gap-6 min-w-0">
          <!-- 高清圆角海报 -->
          <div
            class="w-28 sm:w-36 md:w-40 aspect-[2/3] rounded-2xl overflow-hidden bg-surface-subtle shadow-elevated border border-white/40 dark:border-white/10 shrink-0"
          >
            <img
              v-if="detail?.poster || target.poster"
              :src="detail?.poster || target.poster"
              :alt="detail?.title || target.title"
              class="w-full h-full object-cover"
            />
          </div>

          <!-- 剧名 + 首播日期 + 评分人数星级 + 排名 + 追剧按钮 -->
          <div class="min-w-0 pt-1 space-y-2.5">
            <div>
              <h1 class="text-2xl font-bold text-ink tracking-tight leading-snug">
                {{ detail?.title || target.title }}
              </h1>
              <p v-if="detail?.originalTitle && detail.originalTitle !== detail.title" class="text-xs text-ink-muted mt-0.5">
                {{ detail.originalTitle }}
              </p>
            </div>

            <div class="space-y-1">
              <p class="text-xs text-ink-muted">上映 / 首播：</p>
              <p class="text-lg font-bold text-brand tracking-tight">
                {{ detail?.pubdate || target.year || '热播中' }}
              </p>
            </div>

            <div class="space-y-1">
              <p class="text-xs text-ink-muted">
                {{ detail?.ratingCount ? `${detail.ratingCount.toLocaleString()} 人评分：` : '综合评分：' }}
              </p>
              <div class="flex items-center gap-2">
                <span class="text-base font-bold text-brand">
                  {{ detail?.rating ? detail.rating.toFixed(1) : target.rating || '暂无' }}
                </span>
                <div class="flex items-center gap-0.5">
                  <Star
                    v-for="(filled, i) in fiveStars"
                    :key="i"
                    class="w-4 h-4"
                    :class="filled ? 'text-brand fill-brand' : 'text-ink-faint/40'"
                  />
                </div>
              </div>
            </div>

            <p v-if="detail?.honorText" class="text-xs font-semibold text-brand">
              {{ detail.honorText }}
            </p>
            <p v-else-if="detail?.doingCount || detail?.doneCount" class="text-xs text-ink-muted">
              <span v-if="detail.doingCount">{{ detail.doingCount.toLocaleString() }} 人在看</span>
              <span v-if="detail.doingCount && detail.doneCount"> · </span>
              <span v-if="detail.doneCount">{{ detail.doneCount.toLocaleString() }} 人看过</span>
            </p>

            <!-- 追剧收藏胶囊按钮（仿参考图深绿药丸） -->
            <div class="pt-1 flex flex-wrap items-center gap-2.5">
              <button
                class="inline-flex items-center gap-2 px-5 py-2 rounded-full text-xs font-semibold whitespace-nowrap shrink-0 transition shadow-soft"
                :class="
                  isFavorited
                    ? 'bg-brand-soft text-brand-softText'
                    : 'bg-brand hover:bg-brand-hover text-white'
                "
                @click="toggleFav"
              >
                <Heart class="w-3.5 h-3.5 shrink-0" :class="{ 'fill-current': isFavorited }" />
                <span>{{ isFavorited ? '已追剧' : '未追' }}</span>
              </button>

              <button
                v-if="lines.length > 0"
                type="button"
                class="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-surface-panel border border-surface-border hover:border-brand hover:text-brand text-xs font-semibold text-ink whitespace-nowrap shrink-0 transition shadow-soft cursor-pointer"
                @click="showOfflineModal = true"
              >
                <Download class="w-3.5 h-3.5 shrink-0" />
                <span>离线缓存</span>
              </button>

              <span class="text-xs text-ink-muted">
                <template v-if="linesLoading">加载线路中...</template>
                <template v-else-if="lines.length > 0">
                  {{ lines.length }} 条线路
                </template>
                <template v-else-if="webLinesLoading">加载线路中...</template>
                <template v-else>暂无线路</template>
              </span>
            </div>
          </div>
        </div>

        <!-- 右侧评分透视柱状图（1:1 仿参考图风格） -->
        <div
          v-if="detail && detail.rating > 0"
          class="w-full md:w-72 shrink-0 rounded-2xl bg-surface-panel/60 backdrop-blur-md border border-surface-border/60 p-4 space-y-2.5"
        >
          <div class="flex items-center justify-between text-xs text-ink-muted">
            <span class="font-medium text-ink">评分透视</span>
            <span>5 星制分布</span>
          </div>

          <div class="h-28 flex items-end justify-between gap-3 px-2 pt-2">
            <div
              v-for="bar in starBars"
              :key="bar.label"
              class="flex-1 h-full flex flex-col items-center justify-end gap-1.5 group"
              :title="`${bar.label}：${bar.percent}%`"
            >
              <span class="text-[10px] text-ink-faint opacity-0 group-hover:opacity-100 transition font-mono">
                {{ bar.percent }}%
              </span>
              <div
                class="w-full max-w-[26px] rounded-t-lg bg-ink-muted/45 group-hover:bg-brand transition-all duration-300"
                :style="{ height: `${bar.heightPct}%` }"
              />
              <span class="text-[11px] text-ink-muted font-medium">{{ bar.label }}</span>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- 居中极简 6 Tab 切换条 -->
    <div class="sticky top-0 z-20 bg-surface-bg/92 backdrop-blur-md border-b border-surface-border/70">
      <div
        class="max-w-5xl mx-auto px-3 md:px-6 flex items-center md:justify-center gap-5 sm:gap-9 overflow-x-auto no-scrollbar"
        @wheel="onHorizontalWheel"
      >
        <button
          v-for="tab in [
            { id: 'overview', label: '概览' },
            { id: 'episodes', label: `选集与线路 (${lines.length})` },
            { id: 'reviews', label: `吐槽 (${detail?.reviewsTotal || allReviews.length})` },
            { id: 'credits', label: '演职员' },
            { id: 'related', label: '关联' },
            { id: 'staff', label: '制作信息' }
          ]"
          :key="tab.id"
          class="relative py-3.5 text-sm font-medium whitespace-nowrap transition"
          :class="
            activeTab === tab.id ? 'text-brand font-semibold' : 'text-ink-muted hover:text-ink'
          "
          @click="activeTab = tab.id as DetailTab"
        >
          {{ tab.label }}
          <span
            v-if="activeTab === tab.id"
            class="absolute bottom-0 left-1/2 -translate-x-1/2 w-8 h-[3px] rounded-full bg-brand"
          />
        </button>
      </div>
    </div>

    <!-- Tab 正文内容区 -->
    <div class="max-w-5xl mx-auto px-6 py-7 pb-28">
      <div v-if="detailLoading && !detail" class="py-16 flex items-center justify-center gap-2 text-sm text-ink-muted">
        <Loader2 class="w-4 h-4 animate-spin text-brand" />
        加载中...
      </div>

      <!-- Tab 1: 概览 -->
      <div v-else-if="activeTab === 'overview'" class="space-y-8">
        <section class="space-y-3">
          <h2 class="text-base font-semibold text-ink">简介</h2>
          <p
            class="text-sm text-ink/85 leading-7 whitespace-pre-line"
            :class="{ 'line-clamp-5': !introExpanded }"
          >
            {{ detail?.intro || target.description || '暂无剧情简介' }}
          </p>
          <div class="flex justify-end">
            <button
              v-if="(detail?.intro || '').length > 140"
              class="text-xs font-medium text-brand hover:underline"
              @click="introExpanded = !introExpanded"
            >
              {{ introExpanded ? '收起简介' : '展开全部' }}
            </button>
          </div>
        </section>

        <section v-if="detail?.tags?.length" class="space-y-3">
          <h2 class="text-base font-semibold text-ink">标签</h2>
          <div class="flex flex-wrap gap-2">
            <span
              v-for="tag in detail.tags"
              :key="tag.name"
              class="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-surface-panel border border-surface-border text-xs text-ink shadow-sm"
            >
              <span>{{ tag.name }}</span>
              <span v-if="tag.count" class="text-ink-faint font-mono text-[11px]">{{ tag.count }}</span>
            </span>
          </div>
        </section>
      </div>

      <!-- Tab 2: 选集与线路（用户明确确认需要！） -->
      <div v-else-if="activeTab === 'episodes'" class="space-y-6">
        <div v-if="linesLoading" class="py-14 flex flex-col items-center justify-center gap-2.5 text-ink-muted">
          <Loader2 class="w-6 h-6 animate-spin text-brand" />
          <p class="text-xs">加载线路中...</p>
        </div>

        <div v-else-if="lines.length === 0" class="py-16 text-center space-y-3">
          <p class="text-sm text-ink-muted">暂未匹配到可播放线路</p>
          <div class="flex justify-center gap-2.5">
            <button
              class="px-4 py-2 rounded-full bg-brand text-white text-xs font-medium"
              @click="refreshLines"
            >
              重新搜索
            </button>
            <button
              class="px-4 py-2 rounded-full bg-surface-panel border border-surface-border text-xs text-ink"
              @click="router.push({ path: '/search', query: { q: detail?.title || target.title } })"
            >
              去搜索页
            </button>
          </div>
        </div>

        <template v-else>
          <!-- 线路胶囊切换 -->
          <div class="space-y-2.5">
            <div class="flex items-center justify-between">
              <h2 class="text-sm font-semibold text-ink">
                播放线路（{{ lines.length }}）
              </h2>
            </div>
            <div class="flex flex-wrap gap-2">
              <button
                v-for="(line, idx) in lines"
                :key="`${line.sourceId}-${line.vodId}-${line.playFrom}-${idx}`"
                class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs border transition"
                :class="
                  idx === selectedLineIdx
                    ? 'bg-brand text-white border-brand shadow-soft font-medium'
                    : 'bg-surface-panel border-surface-border text-ink hover:border-brand/50'
                "
                @click="selectedLineIdx = idx"
              >
                <Globe v-if="line.kind === 'web'" class="w-3.5 h-3.5 opacity-85" />
                <Zap v-else class="w-3.5 h-3.5 opacity-85" />
                <span>{{ line.sourceName }}</span>
                <span
                  class="px-1.5 py-0.5 rounded text-[10px] font-mono"
                  :class="idx === selectedLineIdx ? 'bg-white/25 text-white' : 'bg-brand-soft text-brand-softText'"
                >
                  {{ line.episodes.length }}集
                </span>
                <span
                  v-if="line.qualityLabel"
                  class="px-1.5 py-0.5 rounded text-[10px]"
                  :class="idx === selectedLineIdx ? 'bg-white/20' : 'bg-surface-subtle text-ink-muted'"
                >
                  {{ line.qualityLabel }}
                </span>
                <span v-if="line.latencyMs && line.latencyMs < 9000" class="text-[10px] opacity-75 font-mono">
                  {{ line.latencyMs }}ms
                </span>
              </button>
            </div>
          </div>

          <!-- 选集网格 -->
          <div v-if="activeLine" class="space-y-3">
            <div class="flex items-center justify-between text-xs text-ink-muted">
              <span>共 {{ activeLine.episodes.length }} 集</span>
            </div>
            <div class="grid grid-cols-3 sm:grid-cols-5 md:grid-cols-7 lg:grid-cols-8 gap-2.5">
              <button
                v-for="(ep, idx) in activeLine.episodes"
                :key="`${ep.name}-${idx}`"
                class="px-3 py-2.5 rounded-xl bg-surface-panel hover:bg-brand-soft hover:text-brand-softText border border-surface-border hover:border-brand/40 text-xs font-medium text-ink truncate transition shadow-sm"
                :title="ep.name"
                @click="startWatch(selectedLineIdx, idx)"
              >
                {{ ep.name }}
              </button>
            </div>
          </div>
        </template>
      </div>

      <!-- Tab 3: 吐槽（1:1 仿参考图 2） -->
      <div v-else-if="activeTab === 'reviews'" class="space-y-5">
        <!-- 顶部“下面我简单喵两句”本地短评触发条 -->
        <div class="rounded-2xl bg-surface-subtle/90 border border-surface-border/70 overflow-hidden">
          <button
            class="w-full px-5 py-3.5 flex items-center justify-between text-xs text-ink-muted hover:text-ink transition"
            @click="showNoteComposer = !showNoteComposer"
          >
            <span>下面我简单喵两句（记录你的个人观影短评）</span>
            <ChevronRight
              class="w-4 h-4 transition-transform"
              :class="{ 'rotate-90': showNoteComposer }"
            />
          </button>

          <div v-if="showNoteComposer" class="px-5 pb-4 pt-1 space-y-3 border-t border-surface-border/60">
            <div class="flex items-center gap-2 text-xs text-ink-muted">
              <span>打分：</span>
              <button
                v-for="s in 5"
                :key="s"
                class="p-0.5"
                @click="noteRating = s"
              >
                <Star
                  class="w-4 h-4"
                  :class="s <= noteRating ? 'text-brand fill-brand' : 'text-ink-faint/40'"
                />
              </button>
            </div>
            <textarea
              v-model="noteText"
              rows="3"
              placeholder="写下这部片子的观后感，仅保存在本地..."
              class="w-full p-3 rounded-xl bg-surface-panel border border-surface-border text-xs text-ink focus:outline-none focus:border-brand"
            />
            <div class="flex justify-end">
              <button
                class="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full bg-brand hover:bg-brand-hover text-xs font-medium text-white transition"
                @click="submitLocalNote"
              >
                <Send class="w-3.5 h-3.5" />
                发布本地短评
              </button>
            </div>
          </div>
        </div>

        <div v-if="allReviews.length === 0" class="py-16 text-center text-sm text-ink-muted">
          暂无网友短评
        </div>

        <div v-else class="divide-y divide-surface-border/60">
          <article v-for="rev in allReviews" :key="rev.id" class="py-5 space-y-2.5">
            <div class="flex items-center justify-between gap-3">
              <div class="flex items-center gap-3 min-w-0">
                <div
                  class="w-9 h-9 rounded-full overflow-hidden bg-surface-subtle border border-surface-border shrink-0 flex items-center justify-center"
                >
                  <img
                    v-if="rev.avatar"
                    :src="rev.avatar"
                    :alt="rev.author"
                    class="w-full h-full object-cover"
                  />
                  <User v-else class="w-4 h-4 text-ink-muted" />
                </div>
                <div class="min-w-0">
                  <div class="flex items-center gap-2">
                    <span class="text-xs font-semibold text-ink truncate">{{ rev.author }}</span>
                    <span
                      v-if="rev.isLocal"
                      class="px-1.5 py-0.5 rounded bg-brand-soft text-brand-softText text-[10px]"
                    >
                      个人笔记
                    </span>
                  </div>
                  <p class="text-[11px] text-ink-faint">{{ rev.createdAt }}</p>
                </div>
              </div>

              <div class="flex items-center gap-3 shrink-0">
                <div v-if="rev.rating > 0" class="flex items-center gap-0.5">
                  <Star
                    v-for="s in 5"
                    :key="s"
                    class="w-3.5 h-3.5"
                    :class="s <= rev.rating ? 'text-ink fill-ink' : 'text-ink-faint/35'"
                  />
                </div>
                <span
                  v-if="rev.voteCount > 0"
                  class="inline-flex items-center gap-1 text-[11px] text-ink-faint font-mono"
                >
                  <ThumbsUp class="w-3 h-3" />
                  {{ rev.voteCount }}
                </span>
              </div>
            </div>

            <p class="text-sm text-ink/85 leading-relaxed pl-12 whitespace-pre-line">
              {{ rev.comment }}
            </p>
          </article>
        </div>

        <div
          v-if="detail?.doubanId && detail.reviews.length < detail.reviewsTotal"
          class="flex justify-center pt-2"
        >
          <button
            :disabled="loadingMoreReviews"
            class="px-5 py-2 rounded-full bg-surface-panel border border-surface-border hover:border-brand text-xs text-ink transition"
            @click="loadMoreReviews"
          >
            {{ loadingMoreReviews ? '加载中...' : '加载更多吐槽' }}
          </button>
        </div>
      </div>

      <!-- Tab 4: 演职员 / 角色（1:1 仿参考图 3） -->
      <div v-else-if="activeTab === 'credits'">
        <div v-if="displayCredits.length === 0" class="py-16 text-center text-sm text-ink-muted">
          暂无演职员表数据
        </div>

        <div v-else class="divide-y divide-surface-border/50">
          <div
            v-for="person in displayCredits"
            :key="person.id"
            class="flex items-center justify-between gap-4 px-4 py-3 rounded-xl hover:bg-surface-subtle/75 transition"
          >
            <div class="flex items-center gap-3.5 min-w-0">
              <div
                class="w-11 h-11 rounded-full overflow-hidden bg-surface-subtle border border-surface-border shrink-0 flex items-center justify-center"
              >
                <img
                  v-if="person.avatar"
                  :src="person.avatar"
                  :alt="person.name"
                  class="w-full h-full object-cover"
                />
                <User v-else class="w-4 h-4 text-ink-faint" />
              </div>
              <div class="min-w-0">
                <p class="text-sm font-medium text-ink truncate">{{ person.name }}</p>
                <p class="text-xs text-ink-muted truncate mt-0.5">
                  {{ person.role || person.latinName || '演职员' }}
                </p>
              </div>
            </div>

            <span class="text-xs text-ink-muted shrink-0">
              {{
                person.category === 'director'
                  ? '导演'
                  : person.category === 'writer'
                    ? '编剧'
                    : person.category === 'actor'
                      ? '主演 / 演员'
                      : '制作'
              }}
            </span>
          </div>
        </div>
      </div>

      <!-- Tab 5: 关联推荐 -->
      <div v-else-if="activeTab === 'related'">
        <div v-if="!detail?.recommendations?.length" class="py-16 text-center text-sm text-ink-muted">
          暂无相关推荐影片
        </div>
        <div
          v-else
          class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-4"
        >
          <MediaCard
            v-for="rec in detail.recommendations"
            :key="rec.id"
            :item="rec"
            @select="openRecommendation"
          />
        </div>
      </div>

      <!-- Tab 6: 制作信息 -->
      <div v-else class="space-y-6">
        <div class="rounded-2xl bg-surface-panel border border-surface-border p-5 grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
          <div>
            <span class="text-ink-faint">片名</span>
            <p class="text-ink font-medium mt-1">{{ detail?.title || target.title }}</p>
          </div>
          <div v-if="detail?.originalTitle">
            <span class="text-ink-faint">原名</span>
            <p class="text-ink font-medium mt-1">{{ detail.originalTitle }}</p>
          </div>
          <div v-if="detail?.countries?.length">
            <span class="text-ink-faint">制片国家 / 地区</span>
            <p class="text-ink font-medium mt-1">{{ detail.countries.join(' / ') }}</p>
          </div>
          <div v-if="detail?.languages?.length">
            <span class="text-ink-faint">语言</span>
            <p class="text-ink font-medium mt-1">{{ detail.languages.join(' / ') }}</p>
          </div>
          <div v-if="detail?.episodesCount">
            <span class="text-ink-faint">总集数</span>
            <p class="text-ink font-medium mt-1">{{ detail.episodesCount }} 集</p>
          </div>
          <div v-if="detail?.durations?.length">
            <span class="text-ink-faint">片长</span>
            <p class="text-ink font-medium mt-1">{{ detail.durations.join(' / ') }}</p>
          </div>
          <div v-if="detail?.aka?.length" class="sm:col-span-2">
            <span class="text-ink-faint">又名</span>
            <p class="text-ink font-medium mt-1">{{ detail.aka.join(' / ') }}</p>
          </div>
        </div>

        <div v-if="staffCredits.length > 0" class="space-y-2">
          <h3 class="text-sm font-semibold text-ink">主创人员</h3>
          <div class="flex flex-wrap gap-2">
            <span
              v-for="p in staffCredits"
              :key="p.id"
              class="px-3 py-1.5 rounded-xl bg-surface-panel border border-surface-border text-xs text-ink"
            >
              {{ p.name }} <span class="text-ink-faint">({{ p.role }})</span>
            </span>
          </div>
        </div>
      </div>
    </div>

    <!-- 右下角悬浮柔绿圆角「开始观看」主按钮（Android 手机与平板统一避开底部 4-Tab 栏） -->
    <div
      class="fixed z-30 flex items-center gap-2.5"
      :class="isMobileApp ? 'right-4 bottom-20' : 'right-8 bottom-7'"
      :style="isMobileApp ? { bottom: 'calc(5rem + env(safe-area-inset-bottom))' } : undefined"
    >
      <button
        class="inline-flex items-center gap-2.5 px-6 py-3.5 rounded-2xl bg-brand-soft hover:brightness-95 active:scale-95 text-brand-softText font-semibold text-sm shadow-elevated border border-brand/15 transition"
        @click="startWatch()"
      >
        <Play class="w-4 h-4 fill-current" />
        <span>
          {{ matchedHistory ? `继续观看 · ${matchedHistory.episodeName}` : '开始观看' }}
        </span>
      </button>
    </div>

    <OfflineSelectModal
      :visible="showOfflineModal"
      mode="video"
      :media-key="mediaKey"
      :media-title="detail?.title || target?.title || ''"
      :media-poster="detail?.poster || target?.poster || ''"
      :video-lines="lines"
      :initial-line-index="selectedLineIdx"
      @close="showOfflineModal = false"
    />
  </div>
</template>
