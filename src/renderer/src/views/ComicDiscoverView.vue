<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { RefreshCw } from 'lucide-vue-next'
import type { ComicRegionChannel } from '@shared/types'
import { isMobileApp } from '../bridge/env'
import { useComicStore } from '../stores/comicStore'
import ComicDiscoverPanel from '../components/ComicDiscoverPanel.vue'
import SwipeViewPager from '../components/SwipeViewPager.vue'

const comicStore = useComicStore()

const channels: ComicRegionChannel[] = ['recommend', 'cn', 'jp', 'kr']
const panelRefs = ref<Array<InstanceType<typeof ComicDiscoverPanel> | null>>([])

const activeIndex = computed({
  get: () => {
    const idx = channels.indexOf(comicStore.discoverChannel)
    return idx >= 0 ? idx : 0
  },
  set: (idx: number) => {
    const ch = channels[idx]
    if (ch) comicStore.setDiscoverChannel(ch)
  }
})

// 移动端激活当前页 + 相邻 1 页预热，手指一拖瞬间露出相邻分类真实封面
function shouldPreloadChannel(idx: number): boolean {
  return Math.abs(idx - activeIndex.value) <= 1
}

const activeLoading = computed(() => Boolean(panelRefs.value[activeIndex.value]?.loading))

function refreshActivePanel() {
  panelRefs.value[activeIndex.value]?.refresh()
}

onMounted(() => {
  comicStore.init()
  if (!channels.includes(comicStore.discoverChannel)) {
    comicStore.setDiscoverChannel('recommend')
  }
})
</script>

<template>
  <!-- 移动端：真 ViewPager 1:1 实时跟手水平滑动多面板容器 + 与影视首页像素一致的悬浮刷新钮 -->
  <div v-if="isMobileApp" class="relative w-full h-full overflow-hidden bg-surface-bg">
    <SwipeViewPager v-model:active-index="activeIndex" :count="channels.length">
      <div
        v-for="(ch, idx) in channels"
        :key="ch"
        class="w-full h-full shrink-0 overflow-hidden"
      >
        <ComicDiscoverPanel
          :ref="(el) => (panelRefs[idx] = el as InstanceType<typeof ComicDiscoverPanel> | null)"
          :channel="ch"
          :active="idx === activeIndex"
          :should-load="shouldPreloadChannel(idx)"
        />
      </div>
    </SwipeViewPager>

    <button
      type="button"
      title="刷新列表"
      class="fixed z-30 right-4 w-10 h-10 rounded-xl bg-surface-bg/95 border border-surface-border shadow-elevated flex items-center justify-center text-ink-muted active:text-brand transition cursor-pointer"
      style="bottom: calc(5rem + env(safe-area-inset-bottom))"
      @click="refreshActivePanel"
    >
      <RefreshCw class="w-4 h-4" :class="{ 'animate-spin text-brand': activeLoading }" />
    </button>
  </div>

  <!-- PC 桌面端：渲染当前活跃频道面板 -->
  <ComicDiscoverPanel
    v-else
    :key="channels[activeIndex]"
    :channel="channels[activeIndex]"
    :active="true"
    :should-load="true"
  />
</template>
