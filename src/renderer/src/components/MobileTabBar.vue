<script setup lang="ts">
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { BookOpen, Bookmark, Compass, Search, User } from 'lucide-vue-next'
import { useComicStore } from '../stores/comicStore'

const route = useRoute()
const router = useRouter()
const comicStore = useComicStore()

const videoTabs = [
  { path: '/', label: '发现', icon: Compass, match: (p: string) => p === '/' || p === '/detail' },
  { path: '/search', label: '搜索', icon: Search, match: (p: string) => p === '/search' },
  { path: '/library', label: '片单', icon: Bookmark, match: (p: string) => p === '/library' },
  {
    path: '/me',
    label: '我的',
    icon: User,
    match: (p: string) => p === '/me' || p === '/sources' || p === '/settings'
  }
]

const comicTabs = [
  { path: '/comic', label: '漫库', icon: Compass, match: (p: string) => p === '/comic' || p === '/comic/detail' },
  { path: '/comic/search', label: '搜索', icon: Search, match: (p: string) => p === '/comic/search' },
  { path: '/comic/library', label: '书架', icon: BookOpen, match: (p: string) => p === '/comic/library' },
  {
    path: '/me',
    label: '我的',
    icon: User,
    match: (p: string) => p === '/me' || p === '/comic/sources' || p === '/settings'
  }
]

const tabs = computed(() => (comicStore.mediaMode === 'comic' ? comicTabs : videoTabs))
</script>

<template>
  <nav
    class="shrink-0 bg-surface-bg/95 backdrop-blur-md border-t border-surface-border select-none"
    style="padding-bottom: env(safe-area-inset-bottom)"
  >
    <div class="h-14 max-w-2xl mx-auto grid grid-cols-4 items-center px-2">
      <button
        v-for="tab in tabs"
        :key="tab.path"
        type="button"
        class="flex flex-col items-center justify-center gap-1 py-1.5 rounded-xl transition active:scale-95"
        :class="tab.match(route.path) ? 'text-brand font-semibold' : 'text-ink-muted'"
        @click="router.push(tab.path)"
      >
        <component :is="tab.icon" class="w-5 h-5" />
        <span class="text-[11px] leading-none">{{ tab.label }}</span>
      </button>
    </div>
  </nav>
</template>
