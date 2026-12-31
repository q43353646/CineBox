<script setup lang="ts">
import { useRoute, useRouter } from 'vue-router'
import { BookOpen, Film, Search, User } from 'lucide-vue-next'
import { useOfflineStore } from '../stores/offlineStore'

const route = useRoute()
const router = useRouter()
const offlineStore = useOfflineStore()

const tabs = [
  {
    path: '/',
    label: '影视',
    icon: Film,
    match: (p: string) => p === '/' || p === '/detail' || p === '/player'
  },
  {
    path: '/comic',
    label: '漫画',
    icon: BookOpen,
    match: (p: string) => p === '/comic' || p === '/comic/detail' || p === '/comic/reader'
  },
  {
    path: '/search',
    label: '搜索',
    icon: Search,
    match: (p: string) => p === '/search' || p === '/comic/search'
  },
  {
    path: '/me',
    label: '我的',
    icon: User,
    match: (p: string) =>
      p === '/me' ||
      p === '/library' ||
      p === '/comic/library' ||
      p === '/sources' ||
      p === '/comic/sources' ||
      p === '/settings' ||
      p === '/offline'
  }
]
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
        <div class="relative flex items-center justify-center">
          <component :is="tab.icon" class="w-5 h-5" />
          <span
            v-if="tab.path === '/me' && offlineStore.runningCount > 0"
            class="absolute -top-1.5 -right-2.5 min-w-[16px] h-[16px] px-1 rounded-full bg-brand text-white text-[9.5px] font-bold leading-none flex items-center justify-center shadow-sm"
          >
            {{ offlineStore.runningCount > 99 ? '99+' : offlineStore.runningCount }}
          </span>
        </div>
        <span class="text-[11px] leading-none">{{ tab.label }}</span>
      </button>
    </div>
  </nav>
</template>
