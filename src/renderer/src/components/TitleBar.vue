<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  ArrowDownCircle,
  Maximize2,
  Minimize2,
  Minus,
  Search,
  X
} from 'lucide-vue-next'
import logoImg from '../assets/logo.png'
import { type DiscoverTabId, useAppStore } from '../stores/appStore'

const route = useRoute()
const router = useRouter()
const appStore = useAppStore()
const keyword = ref('')
const isMaximized = ref(false)

const discoverTabs: Array<{ id: DiscoverTabId; label: string }> = [
  { id: 'tv', label: '电视剧' },
  { id: 'movie', label: '电影' },
  { id: 'anime', label: '追番' },
  { id: 'show', label: '综艺' },
  { id: 'source', label: '源站直览' }
]

const isDiscoverPage = computed(() => route.path === '/')

const pageTitle = computed(() => {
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
    default:
      return ''
  }
})

function selectDiscoverTab(id: DiscoverTabId) {
  appStore.setDiscoverTab(id)
  if (route.path !== '/') {
    router.push('/')
  }
}

function submitSearch() {
  const q = keyword.value.trim()
  if (!q) return
  router.push({ path: '/search', query: { q, ts: String(Date.now()) } })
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
  <!-- B站桌面端风格纯白顶栏：左 Logo + 水平分类标签 / 页标题，右圆角搜索框 + 极简窗口控制 -->
  <header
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

    <!-- 其余页面：简洁标题 -->
    <div v-else class="no-drag flex items-center ml-1">
      <span class="text-[15px] font-semibold text-ink">{{ pageTitle }}</span>
    </div>

    <!-- 中央可拖拽空白区 -->
    <div class="drag-region flex-1 h-full min-w-[24px]" @dblclick="toggleMaximize" />

    <!-- 右侧搜索框（B站同款浅灰圆角搜索框） -->
    <form class="no-drag shrink-0 w-[260px] lg:w-[310px] mr-3" @submit.prevent="submitSearch">
      <div class="relative w-full">
        <input
          v-model="keyword"
          type="text"
          placeholder="搜索你感兴趣的影视、动漫..."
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
    </div>
  </header>
</template>
