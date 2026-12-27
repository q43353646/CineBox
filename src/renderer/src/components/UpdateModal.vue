<script setup lang="ts">
import { computed } from 'vue'
import { Download, ExternalLink, RefreshCw, Sparkles, X } from 'lucide-vue-next'
import { renderSafeReleaseNotesHtml } from '@shared/releaseNotesFormat'
import { useAppStore } from '../stores/appStore'

const appStore = useAppStore()
const st = computed(() => appStore.updateState)
const formattedReleaseNotes = computed(() => renderSafeReleaseNotesHtml(st.value.releaseNotes))

function formatBytes(n?: number): string {
  if (!n) return '0 B'
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

async function startDownload() {
  await window.cinebox.downloadUpdate()
}

function installNow() {
  window.cinebox.quitAndInstall()
}

async function ignoreThisVersion() {
  if (st.value.latestVersion) {
    await window.cinebox.ignoreUpdateVersion(st.value.latestVersion)
  }
  appStore.showUpdateModal = false
}

function openReleasePage() {
  if (st.value.releaseUrl) {
    window.cinebox.openExternal(st.value.releaseUrl)
  }
}
</script>

<template>
  <div
    v-if="appStore.showUpdateModal"
    class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4"
  >
    <div
      class="w-full max-w-md rounded-3xl bg-surface-panel border border-surface-border shadow-elevated overflow-hidden"
    >
      <div class="flex items-center justify-between px-5 py-4 border-b border-surface-border/75">
        <div class="flex items-center gap-2">
          <Sparkles class="w-4 h-4 text-brand" />
          <h2 class="text-sm font-semibold text-ink">发现 CineBox 新版本</h2>
        </div>
        <button
          class="p-1.5 rounded-full text-ink-muted hover:text-ink hover:bg-surface-subtle transition"
          @click="appStore.showUpdateModal = false"
        >
          <X class="w-4 h-4" />
        </button>
      </div>

      <div class="p-5 space-y-4">
        <div
          class="flex items-center justify-between text-xs bg-surface-subtle/80 rounded-2xl px-4 py-3 border border-surface-border/70"
        >
          <div>
            <span class="text-ink-muted">当前版本</span>
            <p class="font-mono text-ink mt-0.5">v{{ st.currentVersion }}</p>
          </div>
          <span class="text-ink-faint">-&gt;</span>
          <div class="text-right">
            <span class="text-brand font-medium">最新版本</span>
            <p class="font-mono font-bold text-brand mt-0.5">
              v{{ st.latestVersion || st.currentVersion }}
            </p>
          </div>
        </div>

        <div class="space-y-1.5">
          <p class="text-xs font-medium text-ink">更新说明</p>
          <div
            class="cb-release-notes max-h-52 overflow-y-auto rounded-2xl bg-surface-subtle/60 border border-surface-border/70 p-3.5 text-xs text-ink/85 leading-relaxed"
            v-html="formattedReleaseNotes"
          />
        </div>

        <div v-if="st.status === 'downloading'" class="space-y-1.5">
          <div class="flex justify-between text-xs text-ink">
            <span>正在下载更新包...</span>
            <span class="font-mono font-semibold text-brand">{{ st.percent || 0 }}%</span>
          </div>
          <div class="h-2 w-full rounded-full bg-surface-subtle overflow-hidden">
            <div
              class="h-full bg-brand transition-all duration-200 rounded-full"
              :style="{ width: `${st.percent || 0}%` }"
            />
          </div>
          <div class="flex justify-between text-[11px] text-ink-faint font-mono">
            <span>{{ formatBytes(st.transferred) }} / {{ formatBytes(st.total) }}</span>
            <span>{{ formatBytes(st.bytesPerSecond) }}/s</span>
          </div>
        </div>

        <p
          v-if="st.error"
          class="text-xs text-rose-600 dark:text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-xl p-3"
        >
          {{ st.error }}
        </p>

        <div class="flex items-center justify-between pt-1 gap-2">
          <div class="flex items-center gap-3">
            <button
              class="text-xs text-ink-muted hover:text-ink transition"
              @click="ignoreThisVersion"
            >
              忽略此版本
            </button>
            <button
              class="inline-flex items-center gap-1 text-xs text-ink-muted hover:text-brand transition"
              @click="openReleasePage"
            >
              <ExternalLink class="w-3.5 h-3.5" />
              Releases
            </button>
          </div>

          <div class="flex items-center gap-2">
            <button
              v-if="st.status === 'downloaded'"
              class="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-brand hover:bg-brand-hover text-xs font-medium text-white transition shadow-soft"
              @click="installNow"
            >
              <RefreshCw class="w-3.5 h-3.5" />
              立即重启安装
            </button>
            <button
              v-else-if="st.status !== 'downloading'"
              class="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-brand hover:bg-brand-hover text-xs font-medium text-white transition shadow-soft"
              @click="startDownload"
            >
              <Download class="w-3.5 h-3.5" />
              {{ st.isPortable ? '前往下载便携版' : '立即下载更新' }}
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
