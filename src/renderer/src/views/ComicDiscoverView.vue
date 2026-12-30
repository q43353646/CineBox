<script setup lang="ts">
import { computed, onMounted } from 'vue'
import type { ComicRegionChannel } from '@shared/types'
import { isMobileApp } from '../bridge/env'
import { useComicStore } from '../stores/comicStore'
import ComicDiscoverPanel from '../components/ComicDiscoverPanel.vue'
import SwipeViewPager from '../components/SwipeViewPager.vue'

const comicStore = useComicStore()

const channels: ComicRegionChannel[] = ['recommend', 'cn', 'jp', 'kr']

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

onMounted(() => {
  comicStore.init()
  if (!channels.includes(comicStore.discoverChannel)) {
    comicStore.setDiscoverChannel('recommend')
  }
})
</script>

<template>
  <!-- 移动端：真 ViewPager 1:1 实时跟手水平滑动多面板容器 -->
  <SwipeViewPager
    v-if="isMobileApp"
    v-model:active-index="activeIndex"
    :count="channels.length"
  >
    <div
      v-for="(ch, idx) in channels"
      :key="ch"
      class="w-full h-full shrink-0 overflow-hidden"
    >
      <ComicDiscoverPanel
        :channel="ch"
        :active="idx === activeIndex"
        :should-load="shouldPreloadChannel(idx)"
      />
    </div>
  </SwipeViewPager>

  <!-- PC 桌面端：渲染当前活跃频道面板 -->
  <ComicDiscoverPanel
    v-else
    :key="channels[activeIndex]"
    :channel="channels[activeIndex]"
    :active="true"
    :should-load="true"
  />
</template>
