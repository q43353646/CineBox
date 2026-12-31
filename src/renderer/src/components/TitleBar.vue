<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  ArrowDownCircle,
  ArrowLeft,
  Maximize2,
  Minimize2,
  Minus,
  Moon,
  Search,
  Sun,
  X
} from 'lucide-vue-next'
import logoImg from '../assets/logo.png'
import { isMobileApp } from '../bridge/env'
import { type DiscoverTabId, useAppStore } from '../stores/appStore'
import { useComicStore } from '../stores/comicStore'
import type { ComicRegionChannel } from '@shared/types'

const isDesktopWin = !isMobileApp

const route = useRoute()
const router = useRouter()
const appStore = useAppStore()
const comicStore = useComicStore()
const keyword = ref('')
const isMaximized = ref(false)
const mobileVideoNavRef = ref<HTMLElement | null>(null)
const mobileComicNavRef = ref<HTMLElement | null>(null)

async function centerActiveMobileTab(navEl: HTMLElement | null) {
  if (!isMobileApp || !navEl) return
  await nextTick()
  const activeBtn = navEl.querySelector<HTMLElement>('[data-active-tab="true"]')
  if (activeBtn && typeof activeBtn.scrollIntoView === 'function') {
    activeBtn.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' })
  }
}

watch(
  () => appStore.discoverTab,
  () => {
    void centerActiveMobileTab(mobileVideoNavRef.value)
  }
)

watch(
  () => comicStore.discoverChannel,
  () => {
    void centerActiveMobileTab(mobileComicNavRef.value)
  }
)

const discoverTabs: Array<{ id: DiscoverTabId; label: string }> = [
  { id: 'tv', label: '电视剧' },
  { id: 'movie', label: '电影' },
  { id: 'anime', label: '追番' },
  { id: 'show', label: '综艺' },
  { id: 'source', label: '源站直览' }
]

const comicTabs: Array<{ id: ComicRegionChannel; label: string }> = [
  { id: 'recommend', label: '推荐' },
  { id: 'cn', label: '国漫' },
  { id: 'jp', label: '日漫' },
  { id: 'kr', label: '韩漫' }
]

const isDiscoverPage = computed(() => route.path === '/')
const isComicDiscoverPage = computed(() => route.path === '/comic')

function selectComicTab(id: ComicRegionChannel) {
  comicStore.setDiscoverChannel(id)
  if (route.path !== '/comic') {
    router.push('/comic')
  }
}

const settingsSectionTitles: Record<string, string> = {
  sourceHub: '源与图源管理',
  playback: '播放设置',
  danmaku: '弹幕设置',
  sources: '过滤与订阅',
  appearance: '外观与网络',
  sync: '同步设置',
  storage: '存储与更新',
  about: '关于 CineBox'
}

const pageTitle = computed(() => {
  if (route.path === '/settings' && typeof route.query.section === 'string') {
    return settingsSectionTitles[route.query.section] || '设置'
  }
  switch (route.path) {
    case '/search':
      return '聚合搜索'
    case '/player':
      return '正在播放'
    case '/library':
      return '我的片单'
    case '/sources':
      return '片源管理'
    case '/settings':
      return '设置'
    case '/detail':
      return '影片详情'
    case '/me':
      return '我的'
    case '/offline':
      return '离线缓存'
    case '/comic':
      return '漫库'
    case '/comic/search':
      return '漫画搜索'
    case '/comic/detail':
      return '漫画详情'
    case '/comic/library':
      return '我的书架'
    case '/comic/sources':
      return '漫画图源'
    default:
      return ''
  }
})

function handleMobileBack() {
  if (window.history.length > 1) {
    router.back()
  } else if (route.path === '/settings' && route.query.section) {
    router.replace('/settings')
  } else {
    router.replace('/me')
  }
}

function selectDiscoverTab(id: DiscoverTabId) {
  appStore.setDiscoverTab(id)
  if (route.path !== '/') {
    router.push('/')
  }
}

function submitSearch() {
  const q = keyword.value.trim()
  if (!q) return
  const tab = route.path.startsWith('/comic') ? 'comic' : 'video'
  router.push({ path: '/search', query: { tab, q, ts: String(Date.now()) } })
}

async function toggleMaximize() {
  isMaximized.value = await window.cinebox.windowToggleMaximize()
}

function minimizeWindow() {
  window.cinebox.windowMinimize()
}

function closeWindow() {
  window.cinebox.windowClose()
}
</script>

<template>
  <!-- Android 移动端与平板统一顶部栏（基于平台判定，绝不回退为桌面窗口顶栏） -->
  <header
    v-if="isMobileApp && route.path !== '/detail' && route.path !== '/player' && route.path !== '/comic/detail' && route.path !== '/comic/reader'"
    class="shrink-0 bg-surface-bg border-b border-surface-border select-none"
    style="padding-top: env(safe-area-inset-top)"
  >
    <div v-if="isDiscoverPage || isComicDiscoverPage" class="px-3.5 sm:px-5 pt-2 pb-1 space-y-1">
      <div class="flex items-center justify-between gap-2.5">
        <div class="flex items-center gap-2 shrink-0">
          <img :src="logoImg" alt="CineBox" class="w-7 h-7 rounded-lg object-cover" />
          <span class="font-bold tracking-tight text-brand text-[16px]">CineBox</span>
          <span class="px-2 py-0.5 rounded-full bg-brand-soft text-brand text-[10.5px] font-semibold">
            {{ isComicDiscoverPage ? '漫画' : '影视' }}
          </span>
        </div>

        <div class="flex items-center gap-1.5 shrink-0">
          <button
            v-if="
              appStore.updateState.status === 'available' ||
              appStore.updateState.status === 'downloading' ||
              appStore.updateState.status === 'downloaded'
            "
            type="button"
            class="p-2 rounded-full bg-brand-soft text-brand shrink-0"
            @click="appStore.showUpdateModal = true"
          >
            <ArrowDownCircle class="w-4 h-4 animate-pulse" />
          </button>

          <button
            type="button"
            class="w-8 h-8 rounded-full flex items-center justify-center text-ink-muted active:bg-surface-subtle"
            @click="appStore.toggleTheme()"
          >
            <Sun v-if="appStore.themeMode === 'dark'" class="w-4 h-4 text-brand-gold" />
            <Moon v-else class="w-4 h-4" />
          </button>
        </div>
      </div>

      <nav ref="mobileVideoNavRef" v-if="isDiscoverPage" class="flex items-center gap-1 overflow-x-auto no-scrollbar">
        <button
          v-for="tab in discoverTabs"
          :key="tab.id"
          type="button"
          :data-active-tab="appStore.discoverTab === tab.id ? 'true' : undefined"
          class="relative px-3 py-1.5 text-[13px] shrink-0 transition-all duration-200"
          :class="
            appStore.discoverTab === tab.id ? 'text-brand font-bold scale-[1.04]' : 'text-ink-muted font-medium'
          "
          @click="selectDiscoverTab(tab.id)"
        >
          {{ tab.label }}
          <span
            v-if="appStore.discoverTab === tab.id"
            class="absolute left-1/2 -translate-x-1/2 bottom-0 w-4 h-[2.5px] rounded-full bg-brand transition-all duration-200"
          />
        </button>
      </nav>

      <nav ref="mobileComicNavRef" v-else class="flex items-center gap-1 overflow-x-auto no-scrollbar">
        <button
          v-for="tab in comicTabs"
          :key="tab.id"
          type="button"
          :data-active-tab="comicStore.discoverChannel === tab.id ? 'true' : undefined"
          class="relative px-3 py-1.5 text-[13px] shrink-0 transition-all duration-200"
          :class="
            comicStore.discoverChannel === tab.id
              ? 'text-brand font-bold scale-[1.04]'
              : 'text-ink-muted font-medium'
          "
          @click="selectComicTab(tab.id)"
        >
          {{ tab.label }}
          <span
            v-if="comicStore.discoverChannel === tab.id"
            class="absolute left-1/2 -translate-x-1/2 bottom-0 w-4 h-[2.5px] rounded-full bg-brand transition-all duration-200"
          />
        </button>
      </nav>
    </div>

    <div v-else class="h-12 px-3.5 sm:px-5 flex items-center justify-between gap-2">
      <div class="flex items-center gap-2 min-w-0">
        <button
          v-if="
            route.path === '/sources' ||
            route.path === '/settings' ||
            route.path === '/comic/sources' ||
            route.path === '/library' ||
            route.path === '/comic/library'
          "
          type="button"
          class="w-8 h-8 rounded-full flex items-center justify-center text-ink-muted active:bg-surface-subtle"
          @click="handleMobileBack"
        >
          <ArrowLeft class="w-4 h-4" />
        </button>
        <span class="text-[15px] font-bold text-ink truncate">{{ pageTitle }}</span>
      </div>

      <!-- /me 页面顶部卡片内已自带主题切换按钮，避免右上角重复 -->
      <div v-if="route.path !== '/me'" class="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          class="w-8 h-8 rounded-full flex items-center justify-center text-ink-muted active:bg-surface-subtle"
          @click="appStore.toggleTheme()"
        >
          <Sun v-if="appStore.themeMode === 'dark'" class="w-4 h-4 text-brand-gold" />
          <Moon v-else class="w-4 h-4" />
        </button>
      </div>
    </div>
  </header>

  <!-- Windows Electron 桌面端纯白顶栏 -->
  <header
    v-else-if="isDesktopWin"
    class="h-14 shrink-0 flex items-center pl-5 pr-3 bg-surface-bg border-b border-surface-border select-none"
  >
    <!-- 品牌 Logo -->
    <button
      type="button"
      class="no-drag shrink-0 flex items-center gap-2.5 pr-4 py-1 rounded-lg hover:opacity-85 transition"
      @click="router.push('/')"
    >
      <img
        :src="logoImg"
        alt="CineBox"
        class="w-7 h-7 rounded-lg object-cover"
      />
      <span class="font-bold tracking-tight text-brand text-[16px]">CineBox</span>
    </button>

    <!-- 发现页：水平分类标签（B站风底部指示条） -->
    <nav v-if="isDiscoverPage" class="no-drag flex items-center gap-1 ml-1">
      <button
        v-for="tab in discoverTabs"
        :key="tab.id"
        type="button"
        class="relative px-3.5 py-2 text-[14px] transition cursor-pointer"
        :class="
          appStore.discoverTab === tab.id
            ? 'text-brand font-semibold'
            : 'text-ink-muted hover:text-ink font-medium'
        "
        @click="selectDiscoverTab(tab.id)"
      >
        {{ tab.label }}
        <span
          v-if="appStore.discoverTab === tab.id"
          class="absolute left-1/2 -translate-x-1/2 bottom-0.5 w-5 h-[3px] rounded-full bg-brand"
        />
      </button>
    </nav>

    <!-- 漫库发现页：国漫/日漫/韩漫/图源库标签 -->
    <nav v-else-if="isComicDiscoverPage" class="no-drag flex items-center gap-1 ml-1">
      <button
        v-for="tab in comicTabs"
        :key="tab.id"
        type="button"
        class="relative px-3.5 py-2 text-[14px] transition cursor-pointer"
        :class="
          comicStore.discoverChannel === tab.id
            ? 'text-brand font-semibold'
            : 'text-ink-muted hover:text-ink font-medium'
        "
        @click="selectComicTab(tab.id)"
      >
        {{ tab.label }}
        <span
          v-if="comicStore.discoverChannel === tab.id"
          class="absolute left-1/2 -translate-x-1/2 bottom-0.5 w-5 h-[3px] rounded-full bg-brand"
        />
      </button>
    </nav>

    <!-- 其余页面：简洁标题 -->
    <div v-else class="no-drag flex items-center ml-1">
      <span class="text-[15px] font-semibold text-ink">{{ pageTitle }}</span>
    </div>

    <!-- 中央可拖拽空白区 -->
    <div class="drag-region flex-1 h-full min-w-[24px]" @dblclick="toggleMaximize" />

    <!-- 右侧搜索框（自动跟随当前页面影视/漫画） -->
    <form class="no-drag shrink-0 w-[260px] lg:w-[310px] mr-3" @submit.prevent="submitSearch">
      <div class="relative w-full">
        <input
          v-model="keyword"
          type="text"
          :placeholder="route.path.startsWith('/comic') ? '搜索国漫、日漫、韩漫...' : '搜索你感兴趣的影视、动漫...'"
          class="w-full h-9 pl-4 pr-10 rounded-lg bg-surface-subtle border border-transparent text-[13px] text-ink placeholder-ink-faint focus:outline-none focus:bg-surface-bg focus:border-brand/50 transition"
        />
        <button
          type="submit"
          title="搜索"
          class="absolute right-1.5 top-1/2 -translate-y-1/2 w-7 h-7 rounded-md flex items-center justify-center text-ink-muted hover:text-brand hover:bg-surface-hover/60 transition"
        >
          <Search class="w-4 h-4" />
        </button>
      </div>
    </form>

    <!-- 更新提醒与窗口控制按钮（完全脱离 drag-region） -->
    <div class="no-drag shrink-0 flex items-center gap-0.5 relative z-20">
      <button
        v-if="
          appStore.updateState.status === 'available' ||
          appStore.updateState.status === 'downloading' ||
          appStore.updateState.status === 'downloaded'
        "
        type="button"
        class="mr-2 flex items-center gap-1.5 px-3 py-1 rounded-full bg-brand-soft text-brand-softText text-xs font-medium hover:brightness-95 transition cursor-pointer"
        @click="appStore.showUpdateModal = true"
      >
        <ArrowDownCircle class="w-3.5 h-3.5 animate-pulse" />
        <span>
          {{
            appStore.updateState.status === 'downloaded'
              ? '新版就绪'
              : appStore.updateState.status === 'downloading'
                ? `${appStore.updateState.percent || 0}%`
                : `v${appStore.updateState.latestVersion}`
          }}
        </span>
      </button>

      <template v-if="isDesktopWin">
        <button
          type="button"
          title="最小化"
          class="w-9 h-8 rounded-lg flex items-center justify-center text-ink-muted hover:text-ink hover:bg-surface-subtle transition cursor-pointer"
          @click="minimizeWindow"
        >
          <Minus class="w-4 h-4" />
        </button>

        <button
          type="button"
          :title="isMaximized ? '还原' : '最大化'"
          class="w-9 h-8 rounded-lg flex items-center justify-center text-ink-muted hover:text-ink hover:bg-surface-subtle transition cursor-pointer"
          @click="toggleMaximize"
        >
          <Minimize2 v-if="isMaximized" class="w-3.5 h-3.5" />
          <Maximize2 v-else class="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          title="关闭"
          class="w-9 h-8 rounded-lg flex items-center justify-center text-ink-muted hover:text-white hover:bg-rose-500 transition cursor-pointer"
          @click="closeWindow"
        >
          <X class="w-4 h-4" />
        </button>
      </template>
    </div>
  </header>
</template>
