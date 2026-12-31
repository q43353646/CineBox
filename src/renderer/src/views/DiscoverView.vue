<script setup lang="ts">
import { computed, ref } from 'vue'
import { RefreshCw } from 'lucide-vue-next'
import { isMobileApp } from '../bridge/env'
import { type DiscoverTabId, useAppStore } from '../stores/appStore'
import SwipeViewPager from '../components/SwipeViewPager.vue'
import VideoDiscoverPanel from '../components/VideoDiscoverPanel.vue'

const appStore = useAppStore()
const tabOrder: DiscoverTabId[] = ['tv', 'movie', 'anime', 'show', 'source']
const panelRefs = ref<Array<InstanceType<typeof VideoDiscoverPanel> | null>>([])

const activeIndex = computed({
  get: () => {
    const idx = tabOrder.indexOf(appStore.discoverTab)
    return idx >= 0 ? idx : 0
  },
  set: (idx: number) => {
    const t = tabOrder[idx]
    if (t) appStore.setDiscoverTab(t)
  }
})

// 激活当前分类 + 静默预热相邻 1 个分类，保证手指拖动瞬间无缝露出真海报、无白屏
function shouldPreloadTab(idx: number): boolean {
  return Math.abs(idx - activeIndex.value) <= 1
}

const activeLoading = computed(() => Boolean(panelRefs.value[activeIndex.value]?.loading))

function refreshActivePanel() {
  panelRefs.value[activeIndex.value]?.refresh()
}
</script>

<template>
  <div v-if="isMobileApp" class="relative w-full h-full overflow-hidden bg-surface-bg">
    <SwipeViewPager v-model:active-index="activeIndex" :count="tabOrder.length">
      <div
        v-for="(tabId, idx) in tabOrder"
        :key="tabId"
        class="w-full h-full shrink-0 overflow-hidden"
      >
        <VideoDiscoverPanel
          :ref="(el) => (panelRefs[idx] = el as InstanceType<typeof VideoDiscoverPanel> | null)"
          :tab-id="tabId"
          :active="idx === activeIndex"
          :should-load="shouldPreloadTab(idx)"
        />
      </div>
    </SwipeViewPager>

    <!-- 移动端悬浮刷新钮（固定在外层不随 ViewPager 平移） -->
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

  <!-- PC 桌面端：直接渲染当前分类面板 -->
  <VideoDiscoverPanel
    v-else
    :key="tabOrder[activeIndex]"
    :tab-id="tabOrder[activeIndex]"
    :active="true"
    :should-load="true"
  />
</template>
