<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Capacitor } from '@capacitor/core'
import { StatusBar } from '@capacitor/status-bar'
import {
  ArrowLeft,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Download,
  Layers,
  List,
  Loader2,
  RefreshCw,
  Settings2,
  ShieldAlert,
  Sun,
  X,
  ZoomIn
} from 'lucide-vue-next'
import type {
  ComicDetail,
  ComicImagePage,
  ComicReaderBg,
  ComicReaderMode,
  ComicSummary
} from '@shared/types'
import { applyVeneraModifyImage } from '@core/comic/imageModifyCompat'
import { CloudflareChallengeError } from '@core/comic/veneraRuntime'
import { findMatchedComicChapterIndex, normalizeComicTitle } from '@shared/comicChapterMatch'
import {
  computeScrollAnchorDelta,
  estimateDefaultPageHeight,
  evaluateTailChapterGuard,
  pickStableCurrentPage,
  shouldKeepPageMounted
} from '@shared/comicReaderGuard'
import { isMobileApp } from '../bridge/env'
import OfflineSelectModal from '../components/OfflineSelectModal.vue'
import { useAppStore } from '../stores/appStore'
import { useComicStore } from '../stores/comicStore'
import { useOfflineStore } from '../stores/offlineStore'

const route = useRoute()
const router = useRouter()
const appStore = useAppStore()
const comicStore = useComicStore()
const offlineStore = useOfflineStore()

const sourceId = computed(() => String(route.query.sourceId || ''))
const comicId = computed(() => String(route.query.comicId || ''))

const detail = ref<ComicDetail | null>(null)
const chapterIndex = ref(0)
const pages = ref<ComicImagePage[]>([])
const resolvedUrls = ref<string[]>([])
const pageStatuses = ref<Array<'pending' | 'loading' | 'loaded' | 'error'>>([])
const pageHeights = ref<number[]>([])
const pageMeasured = ref<boolean[]>([])

const currentPage = ref(0)
const loadingChapter = ref(false)
const errorMsg = ref('')
const bypassUrl = ref('')
const bypassing = ref(false)

// 沉浸式 HUD 与抽屉状态
const showHud = ref(false)
const showToc = ref(false)
const showSettings = ref(false)
const showAltDrawer = ref(false)
const showOfflineModal = ref(false)
const isCurrentChapterOffline = ref(false)
const loadingAlts = ref(false)
const switchingAlt = ref(false)
const alternatives = ref<ComicSummary[]>([])

// 缩放和平移（解决移动端 index.html user-scalable=no 锁定）
const zoomScale = ref(1)
const panX = ref(0)
const panY = ref(0)
let pinchStartDist = 0
let pinchStartScale = 1
let dragStartX = 0
let dragStartY = 0
let panStartX = 0
let panStartY = 0
let touchStartTime = 0
let touchStartClientX = 0
let touchStartClientY = 0
let lastTapTime = 0
let isDraggingZoom = false

const verticalScrollRef = ref<HTMLElement | null>(null)
const createdObjectUrls = new Set<string>()
const preloadedSet = new Set<number>()
const modifyInFlight = new Set<number>()
const pageLoadStartedAt = new Map<number, number>()
const autoRetriedPages = new Set<number>()
let scrollRaf = 0
let saveHistoryTimer: ReturnType<typeof setTimeout> | null = null
let slowPageWatchdog: ReturnType<typeof setInterval> | null = null
let activeChapterPrefetchToken = ''
let nextChapterPrefetchedIdx = -1
let autoNextTriggeredAt = 0
let restoringTargetPage: number | null = null
let restoringUntilMs = 0
let suppressScrollUntilMs = 0

const prefs = computed(() => comicStore.readerPrefs)
const mode = computed<ComicReaderMode>(() => prefs.value.mode || 'vertical')
const bgTheme = computed<ComicReaderBg>(() => prefs.value.bg || 'dark')
const brightness = computed(() => Math.min(1, Math.max(0.3, prefs.value.brightness ?? 1)))
const pageWidthPercent = computed(() => Math.min(100, Math.max(50, prefs.value.pageWidthPercent ?? 78)))
const autoNextVertical = computed(() => Boolean(prefs.value.autoNextChapterVertical))
const modeShortLabel = computed(() => {
  if (mode.value === 'ltr') return '左→右'
  if (mode.value === 'rtl') return '右→左'
  if (mode.value === 'double') return '双页'
  return '条漫'
})

const currentChapter = computed(() => detail.value?.chapters[chapterIndex.value] || null)
const totalChapters = computed(() => detail.value?.chapters.length || 0)
const totalPages = computed(() => pages.value.length)
const hasPrevChapter = computed(() => chapterIndex.value > 0)
const hasNextChapter = computed(() => chapterIndex.value < totalChapters.value - 1)
const tailGuard = computed(() => evaluateTailChapterGuard(pageStatuses.value, 3))
const defaultVerticalPageHeight = computed(() => {
  const hostW =
    verticalScrollRef.value?.clientWidth ||
    (typeof window !== 'undefined' ? window.innerWidth : 420)
  const colW = isMobileApp ? hostW : (hostW * pageWidthPercent.value) / 100
  return estimateDefaultPageHeight(colW)
})

const bgClass = computed(() => {
  if (bgTheme.value === 'paper') return 'bg-[#f4ecd8] text-[#2c2519]'
  if (bgTheme.value === 'light') return 'bg-white text-[#1a1a1a]'
  return 'bg-[#0f1110] text-white'
})

const doublePages = computed(() => {
  const idx = currentPage.value
  const list: Array<{ idx: number; url: string; status: string }> = []
  const first = idx
  const second = idx + 1
  if (first < totalPages.value) {
    list.push({
      idx: first,
      url: resolvedUrls.value[first] || '',
      status: pageStatuses.value[first] || 'pending'
    })
  }
  if (second < totalPages.value) {
    list.push({
      idx: second,
      url: resolvedUrls.value[second] || '',
      status: pageStatuses.value[second] || 'pending'
    })
  }
  return list
})

function revokeObjectUrls() {
  for (const u of createdObjectUrls) {
    try {
      URL.revokeObjectURL(u)
    } catch {
      // ignore
    }
  }
  createdObjectUrls.clear()
  preloadedSet.clear()
  modifyInFlight.clear()
  pageLoadStartedAt.clear()
  autoRetriedPages.clear()
}

function resetZoom() {
  zoomScale.value = 1
  panX.value = 0
  panY.value = 0
}

function isPageMountedInVertical(idx: number): boolean {
  return shouldKeepPageMounted(idx, currentPage.value, Boolean(pageMeasured.value[idx]), 10)
}

function getVerticalPageContainerStyle(idx: number): Record<string, string> | undefined {
  const mounted = isPageMountedInVertical(idx)
  const status = pageStatuses.value[idx] || 'pending'
  // 只要未卸载且已真实加载出图，由图片自然撑开（已记录精确高度）；否则锁死固定高度，彻底杜绝 0px 塌陷与末页挤在一起
  if (mounted && status === 'loaded') {
    return undefined
  }
  const h = pageHeights.value[idx] || defaultVerticalPageHeight.value
  return {
    height: `${h}px`,
    minHeight: `${h}px`
  }
}

function markVisibleLoadStart(anchorIdx: number) {
  const now = Date.now()
  const from = Math.max(0, anchorIdx - 1)
  const to = Math.min(totalPages.value - 1, anchorIdx + 4)
  for (let i = from; i <= to; i++) {
    if (pageStatuses.value[i] !== 'loaded' && pageStatuses.value[i] !== 'error') {
      if (!pageLoadStartedAt.has(i)) {
        pageLoadStartedAt.set(i, now)
      }
      if (pageStatuses.value[i] === 'pending') {
        pageStatuses.value[i] = 'loading'
      }
    }
  }
}

async function ensurePageReady(idx: number) {
  if (idx < 0 || idx >= pages.value.length) return
  const page = pages.value[idx]
  if (!page) return

  const proxyUrl = comicStore.resolvePageProxyUrl(page, sourceId.value)
  if (!page.modifyImageScript) {
    if (!resolvedUrls.value[idx]) {
      resolvedUrls.value[idx] = proxyUrl
    }
    if (!preloadedSet.has(idx) && proxyUrl) {
      preloadedSet.add(idx)
      const img = new Image()
      img.decoding = 'async'
      img.src = proxyUrl
      if (typeof img.decode === 'function') {
        img.decode().catch(() => {})
      }
    }
    return
  }

  // 需要 Canvas 像素重排解混淆的源
  if (resolvedUrls.value[idx]?.startsWith('blob:') || modifyInFlight.has(idx)) return
  modifyInFlight.add(idx)
  pageStatuses.value[idx] = 'loading'
  try {
    const resp = await fetch(proxyUrl)
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
    const rawBlob = await resp.blob()
    const chId = currentChapter.value?.id || ''
    const outBlob = await applyVeneraModifyImage(
      rawBlob,
      page.modifyImageScript,
      comicId.value,
      chId,
      page.url
    )
    const objUrl = URL.createObjectURL(outBlob)
    createdObjectUrls.add(objUrl)
    resolvedUrls.value[idx] = objUrl
    pageStatuses.value[idx] = 'loaded'
  } catch {
    pageStatuses.value[idx] = 'error'
  } finally {
    modifyInFlight.delete(idx)
  }
}

function preloadAround(anchorIdx: number) {
  markVisibleLoadStart(anchorIdx)
  // 1. 触发本地代理原生 8-10 路高并发预拉（绕过 WebView 6 连接上限），预拉往后 12 页
  const nativeAhead = Math.min(16, Math.max(8, prefs.value.preloadCount || 12))
  const batchPages = pages.value.slice(anchorIdx, Math.min(totalPages.value, anchorIdx + nativeAhead + 1))
  if (batchPages.length > 0 && activeChapterPrefetchToken) {
    comicStore.triggerProxyPrefetch(batchPages, sourceId.value, activeChapterPrefetchToken)
  }

  // 2. 渲染层对近 3 页做 Image + decode() 预解码（毫秒级上屏无主线程掉帧）
  for (let i = Math.max(0, anchorIdx - 1); i <= Math.min(totalPages.value - 1, anchorIdx + 3); i++) {
    void ensurePageReady(i)
  }

  // 3. 跨话无缝预取：读到 60% 进度时静默预取下一话图片清单 + 前 5 页
  const d = detail.value
  if (
    d &&
    hasNextChapter.value &&
    totalPages.value > 0 &&
    anchorIdx >= Math.floor(totalPages.value * 0.6) &&
    nextChapterPrefetchedIdx !== chapterIndex.value + 1
  ) {
    nextChapterPrefetchedIdx = chapterIndex.value + 1
    const nextCh = d.chapters[chapterIndex.value + 1]
    if (nextCh) {
      const nextToken = `${activeChapterPrefetchToken}:next:${nextCh.id}`
      void comicStore.prefetchChapter(d.sourceId, d.id, nextCh.id, d.extra, 5, nextToken)
    }
  }
}

function flushSaveHistoryNow() {
  if (saveHistoryTimer) {
    clearTimeout(saveHistoryTimer)
    saveHistoryTimer = null
  }
  const d = detail.value
  const ch = currentChapter.value
  if (!d || !ch || pages.value.length === 0) return
  void comicStore.upsertHistory({
    key: normalizeComicTitle(d.title) || `${d.sourceId}:${d.id}`,
    sourceId: d.sourceId,
    sourceName: d.sourceName,
    comicId: d.id,
    title: d.title,
    cover: d.cover,
    coverReferer: d.coverReferer,
    chapterId: ch.id,
    chapterTitle: ch.title,
    chapterIndex: chapterIndex.value,
    totalChapters: d.chapters.length,
    pageIndex: currentPage.value,
    totalPages: totalPages.value,
    updatedAt: Date.now()
  })
}

function scheduleSaveHistory() {
  if (saveHistoryTimer) clearTimeout(saveHistoryTimer)
  saveHistoryTimer = setTimeout(() => {
    saveHistoryTimer = null
    flushSaveHistoryNow()
  }, 320)
}

async function loadChapter(targetIdx: number, initialPage = 0) {
  const d = detail.value
  if (!d || d.chapters.length === 0) return
  // 切换章节前先同步落盘当前阅读进度
  if (pages.value.length > 0 && currentChapter.value) {
    flushSaveHistoryNow()
  }
  const clamped = Math.min(Math.max(0, targetIdx), d.chapters.length - 1)
  chapterIndex.value = clamped
  const ch = d.chapters[clamped]

  revokeObjectUrls()
  resetZoom()
  activeChapterPrefetchToken = `${d.sourceId}:${d.id}:${clamped}:${Date.now()}`
  nextChapterPrefetchedIdx = -1
  restoringTargetPage = null
  restoringUntilMs = 0
  loadingChapter.value = true
  errorMsg.value = ''
  bypassUrl.value = ''
  pages.value = []
  resolvedUrls.value = []
  pageStatuses.value = []
  pageHeights.value = []
  pageMeasured.value = []
  currentPage.value = 0

  try {
    // 全局离线优先：若该话已完整缓存在本地，直接零流量秒读本地原图（断网同样可用）
    await offlineStore.init()
    const offlineTask = offlineStore.findCompletedComicChapter(d.sourceId, d.id, ch.id)
    let list: ComicImagePage[] = []
    if (offlineTask) {
      const localPages = await offlineStore.loadOfflineComicPages(offlineTask)
      if (localPages && localPages.length > 0) {
        list = localPages
        isCurrentChapterOffline.value = true
      }
    }
    if (list.length === 0) {
      isCurrentChapterOffline.value = false
      list = await comicStore.loadChapterImages(d.sourceId, d.id, ch.id, d.extra)
    }
    pages.value = list
    resolvedUrls.value = list.map((p) => {
      if (p.modifyImageScript) return ''
      if (p.url.includes('/offline/')) return p.url
      return comicStore.resolvePageProxyUrl(p, d.sourceId)
    })
    pageStatuses.value = list.map(() => 'pending')
    const initH = defaultVerticalPageHeight.value
    pageHeights.value = list.map(() => initH)
    pageMeasured.value = list.map(() => false)
    const targetPage = Math.min(Math.max(0, initialPage), Math.max(0, list.length - 1))
    currentPage.value = targetPage

    if (list.length === 0) {
      errorMsg.value = '该章节未返回图片，可点击右上角「换源」切到其他图源继续看。'
      loadingChapter.value = false
      return
    }

    if (mode.value === 'vertical' && targetPage > 0) {
      restoringTargetPage = targetPage
      restoringUntilMs = Date.now() + 1600
    }

    preloadAround(targetPage)
    // 必须先结束 loadingChapter 让条漫滚动容器挂载进 DOM，再精准滚到目标页
    loadingChapter.value = false
    flushSaveHistoryNow()
    await nextTick()
    if (mode.value === 'vertical') {
      if (targetPage > 0) {
        scrollToVerticalPage(targetPage)
        requestAnimationFrame(() => {
          scrollToVerticalPage(targetPage)
          requestAnimationFrame(() => {
            scrollToVerticalPage(targetPage)
          })
        })
      } else if (verticalScrollRef.value) {
        verticalScrollRef.value.scrollTop = 0
      }
    }
  } catch (err) {
    if (err instanceof CloudflareChallengeError) {
      errorMsg.value = err.message
      bypassUrl.value = err.bypassUrl
    } else {
      errorMsg.value = (err as Error).message || '章节图片加载失败'
    }
    loadingChapter.value = false
  }
}

async function initReader() {
  if (!sourceId.value || !comicId.value) return
  await comicStore.init()
  await offlineStore.init()
  loadingChapter.value = true
  errorMsg.value = ''
  try {
    let loaded: ComicDetail
    const offlineTaskId = String(route.query.offlineTaskId || '')
    try {
      loaded = await comicStore.loadDetail(sourceId.value, comicId.value)
    } catch (onlineErr) {
      // 断网或源站不可达时，自动用本地已离线缓存的同本章节构建完整可翻章目录
      const siblings = offlineStore.completedComicTasks
        .filter((t) => t.sourceId === sourceId.value && t.meta.comicId === comicId.value)
        .sort((a, b) => (a.meta.chapterIndex ?? 0) - (b.meta.chapterIndex ?? 0))
      const anchor = (offlineTaskId ? siblings.find((t) => t.id === offlineTaskId) : siblings[0]) || siblings[0]
      if (!anchor) throw onlineErr
      loaded = {
        id: comicId.value,
        sourceId: sourceId.value,
        sourceName: `${anchor.sourceName} · 已离线`,
        title: anchor.title,
        cover: anchor.coverRelPath ? offlineStore.buildOfflineUrl(anchor.coverRelPath) : anchor.cover,
        coverReferer: anchor.coverReferer,
        description: '本地离线缓存章节（断网可读）',
        chapters: siblings.map((t, i) => ({
          id: t.meta.chapterId || '',
          title: t.subTitle,
          index: i
        }))
      }
    }
    detail.value = loaded
    const qChRaw = route.query.chapterIndex
    const qPageRaw = route.query.pageIndex
    let chIdx = Number.isFinite(Number(qChRaw)) ? Number(qChRaw) : 0
    if (offlineTaskId && loaded.chapters.length > 0) {
      const targetTask = offlineStore.completedComicTasks.find((t) => t.id === offlineTaskId)
      const matched = targetTask
        ? loaded.chapters.findIndex((c) => c.id === targetTask.meta.chapterId)
        : -1
      if (matched >= 0) chIdx = matched
    }
    let pageIdx = qPageRaw !== undefined && qPageRaw !== '' && Number.isFinite(Number(qPageRaw))
      ? Number(qPageRaw)
      : -1
    if (pageIdx < 0) {
      const key = normalizeComicTitle(loaded.title) || `${loaded.sourceId}:${loaded.id}`
      const hist = comicStore.history.find(
        (h) =>
          (h.sourceId === loaded.sourceId && h.comicId === loaded.id && h.chapterIndex === chIdx) ||
          (h.key === key && h.chapterIndex === chIdx)
      )
      pageIdx = hist?.pageIndex ?? 0
    }
    await loadChapter(chIdx, Math.max(0, pageIdx))
  } catch (err) {
    if (err instanceof CloudflareChallengeError) {
      errorMsg.value = err.message
      bypassUrl.value = err.bypassUrl
    } else {
      errorMsg.value = (err as Error).message || '无法加载漫画信息'
    }
    loadingChapter.value = false
  }
}

function scrollToVerticalPage(idx: number) {
  const container = verticalScrollRef.value
  if (!container) return
  const el = container.querySelector<HTMLElement>(`[data-comic-page="${idx}"]`)
  if (el) {
    container.scrollTop = el.offsetTop
  }
}

function releaseRestoreLock() {
  if (restoringTargetPage !== null) {
    restoringTargetPage = null
    restoringUntilMs = 0
  }
}

function onVerticalScroll() {
  if (scrollRaf) return
  scrollRaf = requestAnimationFrame(() => {
    scrollRaf = 0
    const container = verticalScrollRef.value
    if (!container || pages.value.length === 0) return

    // 滚动锚点补偿瞬间的合成 scroll 事件忽略，避免页码抖动
    if (Date.now() < suppressScrollUntilMs) {
      return
    }

    // 断点页码恢复保护期内，禁止首帧 scrollTop=0 将已恢复的第 N 页误覆盖回第 1 页
    if (restoringTargetPage !== null) {
      if (Date.now() < restoringUntilMs) {
        const targetEl = container.querySelector<HTMLElement>(`[data-comic-page="${restoringTargetPage}"]`)
        if (targetEl && Math.abs(container.scrollTop - targetEl.offsetTop) > container.clientHeight * 0.8) {
          container.scrollTop = targetEl.offsetTop
          return
        }
        return
      }
      restoringTargetPage = null
    }

    const nodes = container.querySelectorAll<HTMLElement>('[data-comic-page]')
    const rects: Array<{ idx: number; top: number; height: number }> = []
    for (const node of nodes) {
      const idx = Number(node.dataset.comicPage || 0)
      rects.push({ idx, top: node.offsetTop, height: node.offsetHeight })
    }
    const bestIdx = pickStableCurrentPage(rects, container.scrollTop, container.clientHeight, currentPage.value)
    if (bestIdx !== currentPage.value) {
      currentPage.value = bestIdx
      preloadAround(bestIdx)
      scheduleSaveHistory()
    }
    // 可选功能：开启「条漫自动无缝切下一话」且章末所有页加载完成后才允许自动切下一话，绝不跳过未加载页
    if (
      autoNextVertical.value &&
      hasNextChapter.value &&
      totalPages.value > 0 &&
      !tailGuard.value.blockAutoNext &&
      container.scrollTop + container.clientHeight >= container.scrollHeight - 24 &&
      Date.now() - autoNextTriggeredAt > 1800
    ) {
      autoNextTriggeredAt = Date.now()
      void loadChapter(chapterIndex.value + 1, 0)
    }
  })
}

function onImageLoaded(idx: number, evt: Event) {
  const img = evt.target as HTMLImageElement | null
  const container = verticalScrollRef.value
  const pageEl = container?.querySelector<HTMLElement>(`[data-comic-page="${idx}"]`) || null
  const prevH = pageHeights.value[idx] || defaultVerticalPageHeight.value

  // 在 DOM 高度变化前记录当前阅读锚点页的精确视口相对位置（数学级 0 像素位移补偿）
  const anchorIdx = currentPage.value
  const anchorEl =
    mode.value === 'vertical' && container
      ? container.querySelector<HTMLElement>(`[data-comic-page="${anchorIdx}"]`)
      : null
  const anchorBeforeTop = anchorEl ? anchorEl.getBoundingClientRect().top : null

  let nextH = prevH
  if (img) {
    const colW =
      pageEl?.clientWidth ||
      img.parentElement?.clientWidth ||
      (container ? (isMobileApp ? container.clientWidth : (container.clientWidth * pageWidthPercent.value) / 100) : 420)
    if (img.naturalWidth > 0 && img.naturalHeight > 0 && colW > 60) {
      nextH = Math.max(80, Math.round((colW * img.naturalHeight) / img.naturalWidth))
    } else if (img.offsetHeight > 60) {
      nextH = img.offsetHeight
    }
  }

  const pageTop = pageEl?.offsetTop ?? 0
  const fallbackDelta =
    mode.value === 'vertical' && container && restoringTargetPage === null
      ? computeScrollAnchorDelta(idx, anchorIdx, pageTop, container.scrollTop, prevH, nextH)
      : 0

  pageHeights.value[idx] = nextH
  pageMeasured.value[idx] = true
  pageStatuses.value[idx] = 'loaded'
  pageLoadStartedAt.delete(idx)

  if (mode.value === 'vertical' && container) {
    // 断点恢复窗口内，若目标页或上方邻近图高度变化，立即重锚防止页面漂移
    if (
      restoringTargetPage !== null &&
      Date.now() < restoringUntilMs &&
      idx <= restoringTargetPage &&
      Math.abs(nextH - prevH) > 4
    ) {
      void nextTick(() => scrollToVerticalPage(restoringTargetPage!))
    } else if (idx < anchorIdx && (anchorBeforeTop !== null || fallbackDelta !== 0)) {
      // 视口上方图片高度变化：以真实 DOM 渲染前后锚点位移精确补偿 scrollTop，锁死画面 0 像素漂移
      suppressScrollUntilMs = Date.now() + 120
      void nextTick(() => {
        const c = verticalScrollRef.value
        if (!c) return
        const elNow = c.querySelector<HTMLElement>(`[data-comic-page="${anchorIdx}"]`)
        const exactShift =
          elNow && anchorBeforeTop !== null
            ? Math.round(elNow.getBoundingClientRect().top - anchorBeforeTop)
            : fallbackDelta
        if (Math.abs(exactShift) >= 1) {
          c.scrollTop = Math.max(0, c.scrollTop + exactShift)
        }
      })
    }
  }
}

function onImageError(idx: number) {
  pageLoadStartedAt.delete(idx)
  // 首次单图失败自动静默重试一次（带时间戳刷新），二次失败才展示手动重试卡
  if (!autoRetriedPages.has(idx)) {
    autoRetriedPages.add(idx)
    retryPage(idx)
    return
  }
  pageStatuses.value[idx] = 'error'
}

function retryTailUnfinishedPages() {
  const start = Math.max(0, totalPages.value - 3)
  for (let i = start; i < totalPages.value; i++) {
    if (pageStatuses.value[i] !== 'loaded') {
      retryPage(i)
    }
  }
}

function startSlowPageWatchdog() {
  if (slowPageWatchdog) clearInterval(slowPageWatchdog)
  slowPageWatchdog = setInterval(() => {
    if (loadingChapter.value || totalPages.value === 0) return
    const now = Date.now()
    const from = Math.max(0, currentPage.value)
    const to = Math.min(totalPages.value - 1, currentPage.value + 3)
    for (let i = from; i <= to; i++) {
      const st = pageStatuses.value[i]
      if (st === 'loaded' || st === 'error') continue
      const started = pageLoadStartedAt.get(i)
      if (!started) {
        pageLoadStartedAt.set(i, now)
        continue
      }
      if (now - started >= 5200 && !autoRetriedPages.has(i)) {
        autoRetriedPages.add(i)
        pageLoadStartedAt.set(i, now)
        retryPage(i)
      }
    }
  }, 1800)
}

function retryPage(idx: number) {
  const page = pages.value[idx]
  if (!page) return
  pageStatuses.value[idx] = 'loading'
  pageLoadStartedAt.set(idx, Date.now())
  if (page.modifyImageScript) {
    resolvedUrls.value[idx] = ''
    void ensurePageReady(idx)
    return
  }
  const base = comicStore.resolvePageProxyUrl(page, sourceId.value)
  const sep = base.includes('?') ? '&' : '?'
  resolvedUrls.value[idx] = `${base}${sep}_r=${Date.now()}`
}

function goPageDelta(delta: number) {
  if (totalPages.value === 0) return
  const step = mode.value === 'double' ? 2 : 1
  const next = currentPage.value + delta * step
  if (next < 0) {
    if (hasPrevChapter.value) {
      void loadChapter(chapterIndex.value - 1, 0)
    } else {
      appStore.showToast('已经是第一话第一页', 'info')
    }
    return
  }
  if (next >= totalPages.value) {
    if (hasNextChapter.value) {
      void loadChapter(chapterIndex.value + 1, 0)
    } else {
      appStore.showToast('已经是最新一话最后一页', 'info')
    }
    return
  }
  currentPage.value = next
  resetZoom()
  preloadAround(next)
  scheduleSaveHistory()
  if (mode.value === 'vertical') {
    scrollToVerticalPage(next)
  }
}

function onPageSliderInput(evt: Event) {
  const val = Number((evt.target as HTMLInputElement).value || 0)
  currentPage.value = Math.min(Math.max(0, val), Math.max(0, totalPages.value - 1))
  preloadAround(currentPage.value)
  scheduleSaveHistory()
  if (mode.value === 'vertical') {
    scrollToVerticalPage(currentPage.value)
  }
}

function handleStageClick(evt: MouseEvent) {
  if (isDraggingZoom) {
    isDraggingZoom = false
    return
  }
  if (showToc.value || showSettings.value || showAltDrawer.value) {
    showToc.value = false
    showSettings.value = false
    showAltDrawer.value = false
    return
  }
  const rect = (evt.currentTarget as HTMLElement).getBoundingClientRect()
  const ratioX = (evt.clientX - rect.left) / Math.max(1, rect.width)

  if (mode.value === 'vertical') {
    showHud.value = !showHud.value
    return
  }
  if (ratioX < 0.3) {
    goPageDelta(mode.value === 'rtl' ? 1 : -1)
  } else if (ratioX > 0.7) {
    goPageDelta(mode.value === 'rtl' ? -1 : 1)
  } else {
    showHud.value = !showHud.value
  }
}

// 触控双指捏合缩放 + 双击缩放 + 单页左右滑翻页
function getTouchDist(t1: Touch, t2: Touch): number {
  const dx = t1.clientX - t2.clientX
  const dy = t1.clientY - t2.clientY
  return Math.hypot(dx, dy)
}

function onTouchStart(evt: TouchEvent) {
  if (evt.touches.length === 2) {
    pinchStartDist = getTouchDist(evt.touches[0], evt.touches[1])
    pinchStartScale = zoomScale.value
    return
  }
  if (evt.touches.length === 1) {
    const t = evt.touches[0]
    touchStartTime = Date.now()
    touchStartClientX = t.clientX
    touchStartClientY = t.clientY
    if (zoomScale.value > 1.02) {
      dragStartX = t.clientX
      dragStartY = t.clientY
      panStartX = panX.value
      panStartY = panY.value
    }
  }
}

function onTouchMove(evt: TouchEvent) {
  if (evt.touches.length === 2 && pinchStartDist > 0) {
    evt.preventDefault()
    const dist = getTouchDist(evt.touches[0], evt.touches[1])
    const next = Math.min(3, Math.max(1, pinchStartScale * (dist / pinchStartDist)))
    zoomScale.value = Number(next.toFixed(2))
    if (zoomScale.value <= 1.02) {
      panX.value = 0
      panY.value = 0
    }
    return
  }
  if (evt.touches.length === 1 && zoomScale.value > 1.02) {
    evt.preventDefault()
    const t = evt.touches[0]
    panX.value = panStartX + (t.clientX - dragStartX)
    panY.value = panStartY + (t.clientY - dragStartY)
    if (Math.hypot(t.clientX - dragStartX, t.clientY - dragStartY) > 6) {
      isDraggingZoom = true
    }
  }
}

function onTouchEnd(evt: TouchEvent) {
  if (evt.touches.length < 2) {
    pinchStartDist = 0
  }
  if (evt.changedTouches.length === 1 && evt.touches.length === 0) {
    const t = evt.changedTouches[0]
    const dx = t.clientX - touchStartClientX
    const dy = t.clientY - touchStartClientY
    const dt = Date.now() - touchStartTime

    // 双击缩放（在 260ms 内二次轻触）
    if (dt < 220 && Math.abs(dx) < 12 && Math.abs(dy) < 12) {
      const now = Date.now()
      if (now - lastTapTime < 280) {
        lastTapTime = 0
        if (zoomScale.value > 1.1) {
          resetZoom()
        } else {
          zoomScale.value = 2
        }
        return
      }
      lastTapTime = now
    }

    // 非条漫模式且未缩放时的水平轻扫翻页
    if (mode.value !== 'vertical' && zoomScale.value <= 1.02 && dt < 450 && Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      if (dx < 0) {
        goPageDelta(mode.value === 'rtl' ? -1 : 1)
      } else {
        goPageDelta(mode.value === 'rtl' ? 1 : -1)
      }
    }
  }
}

function onKeyDown(evt: KeyboardEvent) {
  if (evt.key === 'Escape') {
    if (showToc.value || showSettings.value || showAltDrawer.value) {
      showToc.value = false
      showSettings.value = false
      showAltDrawer.value = false
    } else {
      goBack()
    }
    return
  }
  if (evt.key === '[') {
    if (hasPrevChapter.value) void loadChapter(chapterIndex.value - 1, 0)
    return
  }
  if (evt.key === ']') {
    if (hasNextChapter.value) void loadChapter(chapterIndex.value + 1, 0)
    return
  }
  if (mode.value === 'vertical') {
    const el = verticalScrollRef.value
    if (!el) return
    if (evt.key === 'ArrowDown' || evt.key === 'PageDown' || evt.key === ' ') {
      evt.preventDefault()
      el.scrollBy({ top: el.clientHeight * 0.8, behavior: 'smooth' })
    } else if (evt.key === 'ArrowUp' || evt.key === 'PageUp') {
      evt.preventDefault()
      el.scrollBy({ top: -el.clientHeight * 0.8, behavior: 'smooth' })
    }
    return
  }
  if (evt.key === 'ArrowRight' || evt.key === ' ' || evt.key === 'PageDown') {
    evt.preventDefault()
    goPageDelta(mode.value === 'rtl' ? -1 : 1)
  } else if (evt.key === 'ArrowLeft' || evt.key === 'PageUp') {
    evt.preventDefault()
    goPageDelta(mode.value === 'rtl' ? 1 : -1)
  }
}

async function openAlternativeDrawer() {
  showAltDrawer.value = true
  showSettings.value = false
  showToc.value = false
  const title = detail.value?.title
  if (!title) return
  const known = comicStore.getKnownAlternatives(title, sourceId.value)
  if (known.length > 0) alternatives.value = known
  loadingAlts.value = true
  try {
    alternatives.value = await comicStore.findAlternatives(title, sourceId.value)
  } finally {
    loadingAlts.value = false
  }
}

function cycleReadingMode() {
  const order: ComicReaderMode[] = isMobileApp
    ? ['vertical', 'ltr', 'rtl']
    : ['vertical', 'ltr', 'rtl', 'double']
  const cur = order.indexOf(mode.value)
  const next = order[(cur + 1) % order.length]
  void setMode(next)
  const labels: Record<ComicReaderMode, string> = {
    vertical: '条漫竖滑',
    ltr: '左→右单页',
    rtl: '右→左单页',
    double: '双页跨页'
  }
  appStore.showToast(`已切至：${labels[next]}`, 'success')
}

async function toggleAutoNextVertical() {
  await comicStore.updateReaderPrefs({ autoNextChapterVertical: !autoNextVertical.value })
}

async function switchSourcePreservingChapter(alt: ComicSummary) {
  if (switchingAlt.value) return
  switchingAlt.value = true
  try {
    const curTitle = currentChapter.value?.title || ''
    const curIdx = chapterIndex.value
    const curTotal = totalChapters.value
    const targetDetail = await comicStore.loadDetail(alt.sourceId, alt.id)
    const rawMatched = findMatchedComicChapterIndex(curTitle, curIdx, curTotal, targetDetail.chapters)
    const matchedIdx = rawMatched >= 0 ? rawMatched : 0
    showAltDrawer.value = false
    appStore.showToast(
      `已切至 ${alt.sourceName} · ${targetDetail.chapters[matchedIdx]?.title || `第${matchedIdx + 1}话`}`,
      'success'
    )
    router.replace({
      path: '/comic/reader',
      query: {
        sourceId: alt.sourceId,
        comicId: alt.id,
        chapterIndex: String(matchedIdx),
        pageIndex: '0'
      }
    })
  } catch (err) {
    appStore.showToast(`换源失败：${(err as Error).message}`, 'error')
  } finally {
    switchingAlt.value = false
  }
}

async function handleBypass() {
  if (!bypassUrl.value || bypassing.value) return
  bypassing.value = true
  try {
    const res = await comicStore.openBypassForUrl(bypassUrl.value)
    if (res.ok) await loadChapter(chapterIndex.value, currentPage.value)
  } finally {
    bypassing.value = false
  }
}

async function setMode(next: ComicReaderMode) {
  resetZoom()
  await comicStore.updateReaderPrefs({ mode: next })
  await nextTick()
  if (next === 'vertical') {
    scrollToVerticalPage(currentPage.value)
  }
}

async function setBg(next: ComicReaderBg) {
  await comicStore.updateReaderPrefs({ bg: next })
}

async function setBrightness(val: number) {
  await comicStore.updateReaderPrefs({ brightness: val })
}

async function setPageWidth(val: number) {
  await comicStore.updateReaderPrefs({ pageWidthPercent: val })
}

function goBack() {
  flushSaveHistoryNow()
  if (window.history.length > 1) {
    router.back()
  } else {
    router.replace({
      path: '/comic/detail',
      query: { sourceId: sourceId.value, comicId: comicId.value }
    })
  }
}

function onVisibilityChange() {
  if (document.hidden) flushSaveHistoryNow()
}

watch(
  () => [route.query.sourceId, route.query.comicId, route.query.chapterIndex],
  () => {
    void initReader()
  }
)

onMounted(() => {
  window.addEventListener('keydown', onKeyDown)
  window.addEventListener('pagehide', flushSaveHistoryNow)
  document.addEventListener('visibilitychange', onVisibilityChange)
  if (Capacitor.isNativePlatform()) {
    StatusBar.hide().catch(() => {})
  }
  startSlowPageWatchdog()
  void initReader()
})

onBeforeUnmount(() => {
  flushSaveHistoryNow()
  window.removeEventListener('keydown', onKeyDown)
  window.removeEventListener('pagehide', flushSaveHistoryNow)
  document.removeEventListener('visibilitychange', onVisibilityChange)
  if (saveHistoryTimer) clearTimeout(saveHistoryTimer)
  if (slowPageWatchdog) clearInterval(slowPageWatchdog)
  if (scrollRaf) cancelAnimationFrame(scrollRaf)
  revokeObjectUrls()
  if (Capacitor.isNativePlatform()) {
    StatusBar.show().catch(() => {})
  }
})
</script>

<template>
  <div
    class="relative w-full h-full overflow-hidden select-none"
    :class="bgClass"
    @touchstart="onTouchStart"
    @touchmove="onTouchMove"
    @touchend="onTouchEnd"
  >
    <!-- 亮度遮罩层（降低亮度时柔和压暗，不阻塞交互） -->
    <div
      v-if="brightness < 0.99"
      class="fixed inset-0 z-30 pointer-events-none bg-black transition-opacity"
      :style="{ opacity: (1 - brightness) * 0.72 }"
    />

    <!-- 加载中 -->
    <div
      v-if="loadingChapter"
      class="w-full h-full flex flex-col items-center justify-center gap-3 text-sm opacity-80"
    >
      <Loader2 class="w-7 h-7 animate-spin text-brand" />
      <span>正在加载 {{ currentChapter?.title || '章节图片' }}...</span>
    </div>

    <!-- 错误 / 过盾状态 -->
    <div
      v-else-if="errorMsg"
      class="w-full h-full flex flex-col items-center justify-center gap-4 px-6 text-center"
    >
      <ShieldAlert class="w-10 h-10 text-amber-500" />
      <p class="text-sm max-w-md">{{ errorMsg }}</p>
      <div class="flex flex-wrap items-center justify-center gap-2.5">
        <button
          v-if="bypassUrl"
          type="button"
          :disabled="bypassing"
          class="px-4 py-2 rounded-full bg-brand text-white text-xs font-semibold cursor-pointer"
          @click="handleBypass"
        >
          {{ bypassing ? '验证中...' : '一键过盾验证' }}
        </button>
        <button
          type="button"
          class="px-4 py-2 rounded-full bg-white/15 hover:bg-white/25 text-xs font-semibold cursor-pointer"
          @click="loadChapter(chapterIndex, 0)"
        >
          重新加载
        </button>
        <button
          type="button"
          class="px-4 py-2 rounded-full bg-brand/20 text-brand text-xs font-semibold cursor-pointer"
          @click="openAlternativeDrawer"
        >
          切换图源
        </button>
        <button
          type="button"
          class="px-4 py-2 rounded-full bg-white/10 text-xs cursor-pointer"
          @click="goBack"
        >
          返回详情
        </button>
      </div>
    </div>

    <!-- 模式 A：条漫无缝竖滑 -->
    <div
      v-else-if="mode === 'vertical'"
      ref="verticalScrollRef"
      class="w-full h-full overflow-y-auto overflow-x-hidden"
      style="overflow-anchor: none"
      @scroll.passive="onVerticalScroll"
      @wheel.passive="releaseRestoreLock"
      @touchmove.passive="releaseRestoreLock"
      @click="handleStageClick"
    >
      <div
        class="mx-auto flex flex-col items-center transition-transform duration-75 origin-top"
        :style="{
          width: isMobileApp ? '100%' : `${pageWidthPercent}%`,
          transform: zoomScale > 1 ? `translate3d(${panX}px, ${panY}px, 0) scale(${zoomScale})` : undefined
        }"
      >
        <div
          v-for="(p, idx) in pages"
          :key="`${chapterIndex}-${idx}`"
          :data-comic-page="idx"
          class="w-full relative flex items-center justify-center overflow-hidden"
          :style="getVerticalPageContainerStyle(idx)"
        >
          <template v-if="isPageMountedInVertical(idx)">
            <img
              v-if="resolvedUrls[idx] && pageStatuses[idx] !== 'error'"
              :src="resolvedUrls[idx]"
              :alt="`第 ${idx + 1} 页`"
              :fetchpriority="idx >= currentPage && idx <= currentPage + 3 ? 'high' : 'auto'"
              decoding="async"
              class="w-full block select-none transition-opacity duration-200"
              :class="
                pageStatuses[idx] === 'loaded'
                  ? 'h-auto opacity-100'
                  : 'absolute inset-0 h-full object-contain opacity-0 pointer-events-none'
              "
              draggable="false"
              @load="onImageLoaded(idx, $event)"
              @error="onImageError(idx)"
            />
            <div
              v-if="pageStatuses[idx] === 'error'"
              class="w-full h-full flex flex-col items-center justify-center gap-2.5 text-xs border-b"
              :class="
                bgTheme === 'dark'
                  ? 'bg-white/[0.04] text-white/80 border-white/[0.06]'
                  : 'bg-black/[0.03] text-black/70 border-black/[0.06]'
              "
            >
              <span class="opacity-80">第 {{ idx + 1 }} / {{ totalPages }} 页加载失败</span>
              <button
                type="button"
                class="px-3.5 py-1.5 rounded-full bg-brand text-white text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                @click.stop="retryPage(idx)"
              >
                <RefreshCw class="w-3 h-3" />
                <span>重试本页</span>
              </button>
            </div>
            <div
              v-else-if="pageStatuses[idx] !== 'loaded'"
              class="w-full h-full flex flex-col items-center justify-center gap-2.5 text-xs border-b"
              :class="
                bgTheme === 'dark'
                  ? 'bg-white/[0.03] text-white/60 border-white/[0.05]'
                  : 'bg-black/[0.03] text-black/50 border-black/[0.06]'
              "
            >
              <Loader2 class="w-5 h-5 animate-spin text-brand" />
              <span>第 {{ idx + 1 }} / {{ totalPages }} 页加载中...</span>
            </div>
          </template>
          <div
            v-else
            class="w-full h-full flex items-center justify-center text-[11px] opacity-30"
          >
            第 {{ idx + 1 }} 页
          </div>
        </div>

        <!-- 章节末尾自然衔接栏（带末页未加载护栏，杜绝未读完末页误导跳转下一话） -->
        <div class="w-full py-10 px-4 flex flex-col items-center gap-3 text-center">
          <template v-if="tailGuard.ready">
            <p class="text-xs opacity-65">
              本话已读完 · {{ currentChapter?.title }}
            </p>
            <div class="flex items-center gap-3">
              <button
                v-if="hasPrevChapter"
                type="button"
                class="px-4 py-2 rounded-full bg-white/10 hover:bg-white/20 text-xs font-medium cursor-pointer"
                @click.stop="loadChapter(chapterIndex - 1, 0)"
              >
                上一话
              </button>
              <button
                v-if="hasNextChapter"
                type="button"
                class="px-5 py-2 rounded-full bg-brand hover:bg-brand-hover text-white text-xs font-semibold cursor-pointer"
                @click.stop="loadChapter(chapterIndex + 1, 0)"
              >
                继续看下一话
              </button>
              <span v-else class="text-xs opacity-55">已是最新一话</span>
            </div>
          </template>
          <template v-else>
            <div class="flex items-center gap-2 text-xs opacity-80">
              <Loader2 v-if="tailGuard.pendingPages.length > 0" class="w-4 h-4 animate-spin text-brand" />
              <span v-if="tailGuard.pendingPages.length > 0">
                本章最后第 {{ tailGuard.pendingPages.join('、') }} 页正在加载，暂未完结
              </span>
              <span v-else>
                本章最后第 {{ tailGuard.errorPages.join('、') }} 页加载失败
              </span>
            </div>
            <div class="flex items-center gap-3">
              <button
                type="button"
                class="px-4 py-2 rounded-full bg-brand hover:bg-brand-hover text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                @click.stop="retryTailUnfinishedPages"
              >
                <RefreshCw class="w-3.5 h-3.5" />
                <span>重试未加载页</span>
              </button>
              <button
                v-if="hasNextChapter"
                type="button"
                class="px-3.5 py-2 rounded-full bg-white/10 hover:bg-white/20 text-[11px] opacity-70 hover:opacity-100 cursor-pointer"
                @click.stop="loadChapter(chapterIndex + 1, 0)"
              >
                跳过并进入下一话
              </button>
            </div>
          </template>
        </div>
      </div>
    </div>

    <!-- 模式 B：单页翻页（LTR / RTL）与双页跨页 -->
    <div
      v-else
      class="w-full h-full flex items-center justify-center overflow-hidden"
      @click="handleStageClick"
    >
      <div
        class="w-full h-full flex items-center justify-center gap-1 transition-transform duration-75"
        :style="{
          transform: zoomScale > 1 ? `translate3d(${panX}px, ${panY}px, 0) scale(${zoomScale})` : undefined
        }"
      >
        <template v-if="mode === 'double'">
          <div
            v-for="dp in doublePages"
            :key="`${chapterIndex}-${dp.idx}`"
            class="h-full max-w-[49%] flex items-center justify-center"
          >
            <img
              v-if="dp.url && dp.status !== 'error'"
              :src="dp.url"
              :alt="`第 ${dp.idx + 1} 页`"
              class="max-h-full max-w-full object-contain select-none"
              draggable="false"
              @load="pageStatuses[dp.idx] = 'loaded'"
              @error="pageStatuses[dp.idx] = 'error'"
            />
            <button
              v-else-if="dp.status === 'error'"
              type="button"
              class="px-3.5 py-1.5 rounded-full bg-brand text-white text-xs font-semibold cursor-pointer"
              @click.stop="retryPage(dp.idx)"
            >
              重试第 {{ dp.idx + 1 }} 页
            </button>
            <Loader2 v-else class="w-6 h-6 animate-spin text-brand" />
          </div>
        </template>

        <template v-else>
          <img
            v-if="resolvedUrls[currentPage] && pageStatuses[currentPage] !== 'error'"
            :src="resolvedUrls[currentPage]"
            :alt="`第 ${currentPage + 1} 页`"
            class="max-h-full max-w-full object-contain select-none"
            draggable="false"
            @load="pageStatuses[currentPage] = 'loaded'"
            @error="pageStatuses[currentPage] = 'error'"
          />
          <button
            v-else-if="pageStatuses[currentPage] === 'error'"
            type="button"
            class="px-4 py-2 rounded-full bg-brand text-white text-xs font-semibold cursor-pointer"
            @click.stop="retryPage(currentPage)"
          >
            第 {{ currentPage + 1 }} 页加载失败，点击重试
          </button>
          <Loader2 v-else class="w-7 h-7 animate-spin text-brand" />
        </template>
      </div>
    </div>

    <!-- 右下角极简角标（始终不打扰阅读，显示当前页码与缩放重置） -->
    <div
      v-if="!showHud && totalPages > 0"
      class="fixed bottom-3 right-3 z-20 flex items-center gap-1.5 pointer-events-auto"
    >
      <button
        v-if="zoomScale > 1.05"
        type="button"
        class="px-2.5 py-1 rounded-full bg-black/65 backdrop-blur-sm text-white text-[11px] inline-flex items-center gap-1 cursor-pointer"
        @click.stop="resetZoom"
      >
        <ZoomIn class="w-3 h-3" />
        <span>{{ Math.round(zoomScale * 100) }}% 重置</span>
      </button>
      <div class="px-2.5 py-1 rounded-full bg-black/55 backdrop-blur-sm text-white/90 text-[11px] font-mono">
        {{ currentPage + 1 }} / {{ totalPages }}
      </div>
    </div>

    <!-- 顶部浮动 HUD -->
    <header
      v-if="showHud"
      class="fixed top-0 inset-x-0 z-40 bg-neutral-950/95 backdrop-blur-md text-white border-b border-white/15 shadow-lg px-3 sm:px-5 py-2.5 flex items-center justify-between gap-3"
      :style="
        isMobileApp
          ? 'background: rgba(16, 20, 18, 0.94); padding-top: calc(env(safe-area-inset-top) + 8px)'
          : 'background: rgba(16, 20, 18, 0.94)'
      "
      @click.stop
    >
      <div class="flex items-center gap-2 min-w-0">
        <button
          type="button"
          class="w-9 h-9 rounded-full hover:bg-white/10 flex items-center justify-center shrink-0 cursor-pointer"
          @click="goBack"
        >
          <ArrowLeft class="w-5 h-5" />
        </button>
        <div class="min-w-0">
          <p class="text-xs sm:text-sm font-bold truncate flex items-center gap-1.5">
            <span class="truncate">{{ detail?.title || '阅读器' }}</span>
            <span
              v-if="isCurrentChapterOffline"
              class="px-1.5 py-0.5 rounded bg-emerald-500/25 text-emerald-300 text-[10px] font-semibold shrink-0"
            >
              已离线
            </span>
          </p>
          <p class="text-[11px] text-white/70 truncate">
            {{ currentChapter?.title || '' }} · {{ detail?.sourceName }}
          </p>
        </div>
      </div>

      <div class="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          class="h-8 px-3 rounded-full bg-white/15 hover:bg-brand border border-white/20 text-white text-xs font-medium inline-flex items-center gap-1.5 transition cursor-pointer"
          @click="showOfflineModal = true"
        >
          <Download class="w-3.5 h-3.5" />
          <span>缓存</span>
        </button>
        <button
          type="button"
          class="h-8 px-3 rounded-full bg-white/15 hover:bg-brand border border-white/20 text-white text-xs font-medium inline-flex items-center gap-1.5 transition cursor-pointer"
          @click="openAlternativeDrawer"
        >
          <Layers class="w-3.5 h-3.5" />
          <span>换源</span>
        </button>
        <button
          type="button"
          title="重载本话"
          class="w-8 h-8 rounded-full bg-white/15 hover:bg-white/25 border border-white/20 text-white flex items-center justify-center cursor-pointer"
          @click="loadChapter(chapterIndex, currentPage)"
        >
          <RefreshCw class="w-3.5 h-3.5" />
        </button>
      </div>
    </header>

    <!-- 底部浮动 HUD -->
    <footer
      v-if="showHud"
      class="fixed bottom-0 inset-x-0 z-40 bg-neutral-950/95 backdrop-blur-md text-white border-t border-white/15 shadow-lg px-4 py-3 space-y-3"
      :style="
        isMobileApp
          ? 'background: rgba(16, 20, 18, 0.94); padding-bottom: calc(env(safe-area-inset-bottom) + 12px)'
          : 'background: rgba(16, 20, 18, 0.94)'
      "
      @click.stop
    >
      <!-- 进度滑块 -->
      <div class="flex items-center gap-2 min-w-0">
        <button
          type="button"
          :disabled="!hasPrevChapter"
          class="px-2 py-1.5 rounded-lg bg-white/15 hover:bg-white/25 border border-white/15 text-white text-[11px] disabled:opacity-40 inline-flex items-center gap-0.5 cursor-pointer shrink-0"
          @click="loadChapter(chapterIndex - 1, 0)"
        >
          <ChevronLeft class="w-3.5 h-3.5" />
          <span>上一话</span>
        </button>

        <input
          type="range"
          min="0"
          :max="Math.max(0, totalPages - 1)"
          :value="currentPage"
          class="flex-1 min-w-0 w-full accent-brand h-1.5 cursor-pointer"
          @input="onPageSliderInput"
        />

        <span class="text-[11px] font-mono text-white/90 shrink-0 tabular-nums">
          {{ totalPages > 0 ? `${currentPage + 1}/${totalPages}` : '0/0' }}
        </span>

        <button
          type="button"
          :disabled="!hasNextChapter"
          class="px-2 py-1.5 rounded-lg bg-white/15 hover:bg-white/25 border border-white/15 text-white text-[11px] disabled:opacity-40 inline-flex items-center gap-0.5 cursor-pointer shrink-0"
          @click="loadChapter(chapterIndex + 1, 0)"
        >
          <span>下一话</span>
          <ChevronRight class="w-3.5 h-3.5" />
        </button>
      </div>

      <!-- 快捷工具行（已去重：顶部保留换源，底部专注目录/翻页模式/设置） -->
      <div class="flex items-center justify-around text-xs text-white">
        <button
          type="button"
          class="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/10 hover:bg-white/20 text-white cursor-pointer"
          @click="
            showToc = true;
            showSettings = false
          "
        >
          <List class="w-4 h-4" />
          <span>目录 ({{ totalChapters }})</span>
        </button>
        <button
          type="button"
          class="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/10 hover:bg-white/20 text-white cursor-pointer"
          @click="cycleReadingMode"
        >
          <BookOpen class="w-4 h-4" />
          <span>模式：{{ modeShortLabel }}</span>
        </button>
        <button
          type="button"
          class="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/10 hover:bg-white/20 text-white cursor-pointer"
          @click="
            showSettings = true;
            showToc = false
          "
        >
          <Settings2 class="w-4 h-4" />
          <span>阅读设置</span>
        </button>
      </div>
    </footer>

    <!-- 侧边章节目录抽屉 -->
    <div
      v-if="showToc && detail"
      class="fixed inset-0 z-50 bg-black/50 flex justify-start"
      @click.self="showToc = false"
    >
      <div class="w-[290px] max-w-[82vw] h-full bg-[#151a17] text-white flex flex-col border-r border-white/10">
        <div class="px-4 py-3.5 border-b border-white/10 flex items-center justify-between">
          <span class="text-sm font-bold truncate">目录（共 {{ detail.chapters.length }} 话）</span>
          <button type="button" class="p-1.5 rounded-full hover:bg-white/10 cursor-pointer" @click="showToc = false">
            <X class="w-4 h-4" />
          </button>
        </div>
        <div class="flex-1 overflow-y-auto p-2.5 space-y-1">
          <button
            v-for="ch in detail.chapters"
            :key="`${ch.index}:${ch.id}`"
            type="button"
            class="w-full px-3 py-2.5 rounded-xl text-left text-xs truncate transition cursor-pointer"
            :class="
              ch.index === chapterIndex
                ? 'bg-brand text-white font-semibold'
                : 'text-white/80 hover:bg-white/10'
            "
            @click="
              showToc = false;
              showHud = false;
              loadChapter(ch.index, 0)
            "
          >
            {{ ch.title }}
          </button>
        </div>
      </div>
    </div>

    <!-- 阅读设置底部面板 -->
    <div
      v-if="showSettings"
      class="fixed inset-0 z-50 bg-black/50 flex items-end justify-center"
      @click.self="showSettings = false"
    >
      <div class="w-full max-w-lg rounded-t-3xl bg-[#161b18] text-white border-t border-white/15 p-5 space-y-4">
        <div class="flex items-center justify-between">
          <span class="text-sm font-bold">阅读偏好设置</span>
          <button type="button" class="p-1 rounded-full hover:bg-white/10 cursor-pointer" @click="showSettings = false">
            <X class="w-4 h-4" />
          </button>
        </div>

        <!-- 阅读模式 -->
        <div class="space-y-2">
          <p class="text-xs text-white/70">翻页模式</p>
          <div class="grid grid-cols-4 gap-2 text-xs">
            <button
              v-for="m in [
                { id: 'vertical', label: '条漫竖滑' },
                { id: 'ltr', label: '左→右' },
                { id: 'rtl', label: '右→左' },
                { id: 'double', label: '双页' }
              ]"
              :key="m.id"
              type="button"
              class="py-2 rounded-xl border transition cursor-pointer"
              :class="
                mode === m.id
                  ? 'bg-brand border-brand text-white font-semibold'
                  : 'bg-white/5 border-white/15 text-white/80 hover:bg-white/10'
              "
              @click="setMode(m.id as ComicReaderMode)"
            >
              {{ m.label }}
            </button>
          </div>
        </div>

        <!-- 背景底色 -->
        <div class="space-y-2">
          <p class="text-xs text-white/70">阅读底色</p>
          <div class="grid grid-cols-3 gap-2 text-xs">
            <button
              v-for="b in [
                { id: 'dark', label: '深夜黑' },
                { id: 'paper', label: '护眼纸' },
                { id: 'light', label: '纯白' }
              ]"
              :key="b.id"
              type="button"
              class="py-2 rounded-xl border transition cursor-pointer"
              :class="
                bgTheme === b.id
                  ? 'bg-brand border-brand text-white font-semibold'
                  : 'bg-white/5 border-white/15 text-white/80 hover:bg-white/10'
              "
              @click="setBg(b.id as ComicReaderBg)"
            >
              {{ b.label }}
            </button>
          </div>
        </div>

        <!-- 亮度滑块 -->
        <div class="space-y-1.5">
          <div class="flex items-center justify-between text-xs text-white/70">
            <span class="inline-flex items-center gap-1.5">
              <Sun class="w-3.5 h-3.5" />
              亮度调节
            </span>
            <span>{{ Math.round(brightness * 100) }}%</span>
          </div>
          <input
            type="range"
            min="0.3"
            max="1"
            step="0.05"
            :value="brightness"
            class="w-full accent-brand cursor-pointer"
            @input="setBrightness(Number(($event.target as HTMLInputElement).value))"
          />
        </div>

        <!-- 条漫自动无缝切下一话开关 -->
        <div v-if="mode === 'vertical'" class="flex items-center justify-between pt-1">
          <div>
            <p class="text-xs font-medium text-white">条漫自动无缝切下一话</p>
            <p class="text-[11px] text-white/55">滑到章尾时自动衔接下一话（已提前预拉）</p>
          </div>
          <button
            type="button"
            role="switch"
            :aria-checked="autoNextVertical"
            class="relative inline-flex items-center w-11 h-6 rounded-full p-0.5 transition-colors cursor-pointer"
            :class="autoNextVertical ? 'bg-brand' : 'bg-white/20'"
            @click="toggleAutoNextVertical"
          >
            <span
              class="inline-block w-5 h-5 rounded-full bg-white shadow transition-transform"
              :class="autoNextVertical ? 'translate-x-5' : 'translate-x-0'"
            />
          </button>
        </div>

        <!-- PC 端页面宽度滑块 -->
        <div v-if="!isMobileApp && mode === 'vertical'" class="space-y-1.5">
          <div class="flex items-center justify-between text-xs text-white/70">
            <span>条漫页宽</span>
            <span>{{ pageWidthPercent }}%</span>
          </div>
          <input
            type="range"
            min="50"
            max="100"
            step="2"
            :value="pageWidthPercent"
            class="w-full accent-brand cursor-pointer"
            @input="setPageWidth(Number(($event.target as HTMLInputElement).value))"
          />
        </div>
      </div>
    </div>

    <!-- 阅读器内无缝换源抽屉（自动按话数对齐） -->
    <div
      v-if="showAltDrawer"
      class="fixed inset-0 z-50 bg-black/55 flex items-end sm:items-center justify-center p-0 sm:p-4"
      @click.self="showAltDrawer = false"
    >
      <div class="w-full sm:max-w-md max-h-[70vh] rounded-t-3xl sm:rounded-3xl bg-[#161b18] text-white border border-white/15 flex flex-col overflow-hidden">
        <div class="px-5 py-3.5 border-b border-white/10 flex items-center justify-between">
          <div>
            <p class="text-sm font-bold">无缝换源（自动对齐当前话）</p>
            <p class="text-[11px] text-white/60">当前：{{ detail?.sourceName }} · {{ currentChapter?.title }}</p>
          </div>
          <button type="button" class="p-1.5 rounded-full hover:bg-white/10 cursor-pointer" @click="showAltDrawer = false">
            <X class="w-4 h-4" />
          </button>
        </div>

        <div class="p-4 overflow-y-auto space-y-2">
          <div v-if="loadingAlts || switchingAlt" class="py-10 flex flex-col items-center gap-2 text-xs text-white/70">
            <Loader2 class="w-5 h-5 animate-spin text-brand" />
            <span>{{ switchingAlt ? '正在对齐章节并加载...' : '正在搜索其余已启用图源...' }}</span>
          </div>

          <template v-else-if="alternatives.length > 0">
            <button
              v-for="alt in alternatives"
              :key="`${alt.sourceId}:${alt.id}`"
              type="button"
              class="w-full p-3 rounded-2xl bg-white/5 hover:bg-brand/25 border border-white/10 hover:border-brand flex items-center justify-between gap-3 text-left transition cursor-pointer"
              @click="switchSourcePreservingChapter(alt)"
            >
              <div class="min-w-0 flex-1 space-y-0.5">
                <p class="text-xs font-bold truncate">{{ alt.sourceName }}</p>
                <p class="text-[11px] text-white/65 truncate">{{ alt.title }}</p>
              </div>
              <span class="text-[11px] text-brand shrink-0 max-w-[110px] truncate">
                {{ alt.latestChapter || '切换' }}
              </span>
            </button>
          </template>

          <p v-else class="py-10 text-center text-xs text-white/60">
            其余已启用图源暂未找到同名作品。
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
