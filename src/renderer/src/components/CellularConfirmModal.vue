<script setup lang="ts">
import { WifiOff } from 'lucide-vue-next'
import { useOfflineStore } from '../stores/offlineStore'

const offlineStore = useOfflineStore()
</script>

<template>
  <transition
    enter-active-class="transition duration-200 ease-out"
    enter-from-class="opacity-0"
    enter-to-class="opacity-100"
    leave-active-class="transition duration-150 ease-in"
    leave-from-class="opacity-100"
    leave-to-class="opacity-0"
  >
    <div
      v-if="offlineStore.cellularPrompt.visible"
      class="fixed inset-0 z-[70] flex items-center justify-center bg-black/55 backdrop-blur-sm p-4"
      @click.self="offlineStore.resolveCellularPrompt('cancel')"
    >
      <div
        class="w-full max-w-sm rounded-3xl bg-surface-panel border border-surface-border shadow-elevated p-5 space-y-4"
      >
        <div class="flex items-start gap-3">
          <div class="w-10 h-10 rounded-2xl bg-amber-500/15 text-amber-500 flex items-center justify-center shrink-0">
            <WifiOff class="w-5 h-5" />
          </div>
          <div class="min-w-0">
            <h3 class="text-sm font-bold text-ink">
              {{ offlineStore.cellularPrompt.title || '流量下载提醒' }}
            </h3>
            <p class="mt-1 text-xs text-ink-muted leading-relaxed">
              {{ offlineStore.cellularPrompt.message }}
            </p>
          </div>
        </div>

        <div class="flex flex-col gap-2 pt-1">
          <button
            type="button"
            class="w-full py-2.5 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs font-semibold transition cursor-pointer"
            @click="offlineStore.resolveCellularPrompt('once')"
          >
            {{
              offlineStore.cellularPrompt.mode === 'paused-by-cellular'
                ? '使用流量继续下载（本次）'
                : '仍使用移动流量下载（本次）'
            }}
          </button>
          <button
            type="button"
            class="w-full py-2.5 rounded-xl bg-brand-soft hover:bg-brand/20 text-brand text-xs font-semibold transition cursor-pointer"
            @click="offlineStore.resolveCellularPrompt('always')"
          >
            始终允许使用移动流量下载
          </button>
          <button
            type="button"
            class="w-full py-2 rounded-xl bg-surface-subtle hover:bg-surface-hover text-ink-muted text-xs font-medium transition cursor-pointer"
            @click="offlineStore.resolveCellularPrompt('cancel')"
          >
            {{
              offlineStore.cellularPrompt.mode === 'paused-by-cellular'
                ? '保持暂停（待连接 Wi-Fi 后恢复）'
                : '取消'
            }}
          </button>
        </div>
      </div>
    </div>
  </transition>
</template>
