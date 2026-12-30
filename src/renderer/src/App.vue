<script setup lang="ts">
import { computed, onMounted, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Capacitor } from '@capacitor/core'
import { StatusBar, Style } from '@capacitor/status-bar'
import {
  BookOpen,
  Bookmark,
  ChevronLeft,
  Compass,
  Film,
  Layers,
  Loader2,
  Moon,
  Pin,
  PlayCircle,
  Search,
  Server,
  Settings,
  Sun
} from 'lucide-vue-next'
import MobileTabBar from './components/MobileTabBar.vue'
import TitleBar from './components/TitleBar.vue'
import UpdateModal from './components/UpdateModal.vue'
import { isMobileApp } from './bridge/env'
import {
  cancelMobilePlaybackLoading,
  mobilePlaybackLoading,
  mobilePlaybackStatus
} from './bridge/mobilePlayerLauncher'
import { useAppStore } from './stores/appStore'
import { useComicStore } from './stores/comicStore'
import { usePlayerStore } from './stores/playerStore'
import { exitMediaView } from './router'
import { isMediaViewPath } from '@shared/navigationHistory'

const isDesktopWin = !isMobileApp

const route = useRoute()
const router = useRouter()
const appStore = useAppStore()
const comicStore = useComicStore()
const playerStore = usePlayerStore()

const isComicReader = computed(() => route.path === '/comic/reader')
const hideMobileTabBar = computed(
  () => route.path === '/comic/reader' || route.path === '/comic/detail'
)

const videoNavItems = [
  { path: '/', label: '首页', icon: Compass },
  { path: '/search', label: '搜索', icon: Search },
  { path: '/player', label: '播放', icon: PlayCircle },
  { path: '/library', label: '片单', icon: Bookmark },
  { path: '/sources', label: '片源', icon: Server }
]

const comicNavItems = [
  { path: '/comic', label: '漫库', icon: Compass },
  { path: '/comic/search', label: '搜索', icon: Search },
  { path: '/comic/library', label: '书架', icon: BookOpen },
  { path: '/comic/sources', label: '图源', icon: Layers }
]

const activeNavItems = computed(() =>
  comicStore.mediaMode === 'comic' ? comicNavItems : videoNavItems
)

function switchMode(mode: 'video' | 'comic') {
  if (comicStore.mediaMode === mode) return
  comicStore.setMediaMode(mode)
  router.push(mode === 'comic' ? '/comic' : '/')
}

async function togglePin() {
  const next = !appStore.settings?.alwaysOnTop
  await window.cinebox.windowSetAlwaysOnTop(next)
  if (appStore.settings) appStore.settings.alwaysOnTop = next
  appStore.showToast(next ? '已置顶' : '取消置顶')
}

function handleDesktopBack() {
  if (isMediaViewPath(route.path)) {
    exitMediaView(router)
    return
  }
  router.back()
}

onMounted(() => {
  appStore.init()
  comicStore.init()
  if (comicStore.mediaMode === 'comic' && route.path === '/') {
    router.replace('/comic')
  }
})

watch(
  () => route.path,
  (p) => {
    if (p.startsWith('/comic') && comicStore.mediaMode !== 'comic') {
      comicStore.setMediaMode('comic')
    } else if (
      (p === '/' || p === '/search' || p === '/detail' || p === '/player' || p === '/library' || p === '/sources') &&
      comicStore.mediaMode !== 'video'
    ) {
      comicStore.setMediaMode('video')
    }
  }
)

watch(
  () => appStore.themeMode,
  (mode) => {
    if (Capacitor.isNativePlatform()) {
      StatusBar.setStyle({ style: mode === 'dark' ? Style.Dark : Style.Light }).catch(() => {})
    }
  },
  { immediate: true }
)
</script>

<template>
  <div class="h-screen w-screen flex bg-surface-bg text-ink overflow-hidden">
    <!-- B站桌面端风格极浅灰窄侧栏（仅 Windows Electron 桌面端显示，阅读器沉浸态隐藏） -->
    <aside
      v-if="isDesktopWin && !isComicReader"
      class="w-[68px] shrink-0 bg-surface-panel border-r border-surface-border flex flex-col items-center py-3 select-none"
    >
      <!-- 顶部返回按钮（对齐顶栏高度） -->
      <div class="h-9 flex items-center justify-center mb-2">
        <button
          type="button"
          title="返回上一页"
          class="no-drag w-8 h-8 rounded-lg flex items-center justify-center text-ink-muted hover:text-ink hover:bg-surface-hover/80 transition cursor-pointer"
          @click="handleDesktopBack"
        >
          <ChevronLeft class="w-4 h-4" />
        </button>
      </div>

      <!-- 顶层「影视 | 漫画」双模式切换胶囊 -->
      <div class="w-full px-1.5 mb-3">
        <div class="rounded-xl bg-surface-subtle/90 p-0.5 flex flex-col gap-0.5 border border-surface-border/60">
          <button
            type="button"
            title="影视模式"
            class="w-full py-1.5 rounded-lg flex flex-col items-center justify-center gap-0.5 text-[10px] font-semibold transition cursor-pointer"
            :class="
              comicStore.mediaMode === 'video'
                ? 'bg-brand text-white shadow-soft'
                : 'text-ink-muted hover:text-ink'
            "
            @click="switchMode('video')"
          >
            <Film class="w-3.5 h-3.5" />
            <span>影视</span>
          </button>
          <button
            type="button"
            title="漫画模式"
            class="w-full py-1.5 rounded-lg flex flex-col items-center justify-center gap-0.5 text-[10px] font-semibold transition cursor-pointer"
            :class="
              comicStore.mediaMode === 'comic'
                ? 'bg-brand text-white shadow-soft'
                : 'text-ink-muted hover:text-ink'
            "
            @click="switchMode('comic')"
          >
            <BookOpen class="w-3.5 h-3.5" />
            <span>漫画</span>
          </button>
        </div>
      </div>

      <!-- 主导航图标组 -->
      <div class="flex flex-col items-center gap-2 w-full px-1.5">
        <button
          v-for="nav in activeNavItems"
          :key="nav.path"
          type="button"
          class="relative w-full py-2 rounded-xl flex flex-col items-center justify-center gap-1 transition cursor-pointer"
          :class="
            route.path === nav.path ||
            (nav.path === '/' && route.path === '/detail') ||
            (nav.path === '/comic' && route.path === '/comic/detail')
              ? 'text-brand font-semibold bg-brand-soft/80'
              : 'text-ink-muted hover:text-ink hover:bg-surface-hover/65'
          "
          @click="router.push(nav.path)"
        >
          <component :is="nav.icon" class="w-[19px] h-[19px]" />
          <span class="text-[11px] leading-none">{{ nav.label }}</span>
          <span
            v-if="nav.path === '/player' && playerStore.session"
            class="absolute top-1.5 right-2.5 w-1.5 h-1.5 rounded-full bg-brand"
          />
        </button>
      </div>

      <!-- 底部功能图标组（深浅模式、窗口置顶、设置） -->
      <div class="mt-auto flex flex-col items-center gap-1.5 w-full px-2 pt-3 border-t border-surface-border/70">
        <button
          type="button"
          :title="appStore.themeMode === 'dark' ? '切换纯白浅色模式' : '切换深色模式'"
          class="w-10 h-10 rounded-xl flex items-center justify-center text-ink-muted hover:text-ink hover:bg-surface-hover/70 transition cursor-pointer"
          @click="appStore.toggleTheme()"
        >
          <Sun v-if="appStore.themeMode === 'dark'" class="w-[18px] h-[18px] text-brand-gold" />
          <Moon v-else class="w-[18px] h-[18px]" />
        </button>

        <button
          v-if="isDesktopWin"
          type="button"
          title="窗口置顶"
          class="w-10 h-10 rounded-xl flex items-center justify-center transition cursor-pointer"
          :class="
            appStore.settings?.alwaysOnTop
              ? 'text-brand bg-brand-soft'
              : 'text-ink-muted hover:text-ink hover:bg-surface-hover/70'
          "
          @click="togglePin"
        >
          <Pin class="w-[17px] h-[17px]" />
        </button>

        <button
          type="button"
          title="设置"
          class="w-10 h-10 rounded-xl flex items-center justify-center transition cursor-pointer"
          :class="
            route.path === '/settings'
              ? 'text-brand bg-brand-soft'
              : 'text-ink-muted hover:text-ink hover:bg-surface-hover/70'
          "
          @click="router.push('/settings')"
        >
          <Settings class="w-[18px] h-[18px]" />
        </button>
      </div>
    </aside>

    <!-- 右侧主区：纯白顶栏 + 内容画布 -->
    <div class="flex-1 min-w-0 flex flex-col overflow-hidden bg-surface-bg">
      <TitleBar v-if="!isComicReader" />
      <main class="flex-1 min-w-0 min-h-0 overflow-hidden bg-surface-bg">
        <router-view />
      </main>
      <MobileTabBar v-if="isMobileApp && !hideMobileTabBar" />
    </div>

    <!-- 移动端直启原生播放器解析遮罩（支持一键取消） -->
    <div
      v-if="mobilePlaybackLoading"
      class="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-sm p-6"
    >
      <div
        class="w-full max-w-xs rounded-3xl bg-surface-panel border border-surface-border p-5 flex flex-col items-center gap-3.5 text-center shadow-elevated"
      >
        <Loader2 class="w-8 h-8 text-brand animate-spin" />
        <p class="text-sm font-semibold text-ink">{{ mobilePlaybackStatus || '正在准备播放...' }}</p>
        <button
          type="button"
          class="px-5 py-1.5 rounded-full bg-surface-subtle text-xs text-ink-muted hover:text-ink transition"
          @click="cancelMobilePlaybackLoading"
        >
          取消
        </button>
      </div>
    </div>

    <!-- 全局 Toast -->
    <transition
      enter-active-class="transition duration-200 ease-out"
      enter-from-class="opacity-0 translate-y-2"
      enter-to-class="opacity-100 translate-y-0"
      leave-active-class="transition duration-150 ease-in"
      leave-from-class="opacity-100 translate-y-0"
      leave-to-class="opacity-0 translate-y-2"
    >
      <div
        v-if="appStore.toastMessage"
        class="fixed left-1/2 -translate-x-1/2 z-50 px-5 py-2.5 rounded-full text-xs font-medium shadow-elevated border backdrop-blur-md max-w-[90vw] truncate"
        :class="[
          isMobileApp ? 'bottom-20' : 'bottom-6',
          appStore.toastType === 'error'
            ? 'bg-rose-600 text-white border-rose-500'
            : appStore.toastType === 'success'
              ? 'bg-brand text-white border-brand'
              : 'bg-surface-bg/95 text-ink border-surface-border'
        ]"
      >
        {{ appStore.toastMessage }}
      </div>
    </transition>

    <UpdateModal />
  </div>
</template>
