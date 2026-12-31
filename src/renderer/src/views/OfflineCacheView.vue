<script setup lang="ts">
import { onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { isMobileApp } from '../bridge/env'
import OfflineCachePanel from '../components/OfflineCachePanel.vue'

const router = useRouter()

onMounted(() => {
  // PC 桌面端统一收口到「我的 -> 离线缓存」Tab，避免孤立重复页面
  if (!isMobileApp) {
    void router.replace({ path: '/me', query: { tab: 'offline' } })
  }
})
</script>

<template>
  <div class="h-full flex flex-col overflow-hidden bg-surface-bg">
    <div class="flex-1 min-h-0 overflow-y-auto px-3.5 sm:px-6 py-3.5 sm:py-4">
      <div class="max-w-5xl mx-auto pb-8">
        <OfflineCachePanel />
      </div>
    </div>
  </div>
</template>
