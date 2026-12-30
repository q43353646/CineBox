<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import {
  BookOpen,
  ChevronRight,
  Cloud,
  Download,
  Layers,
  Moon,
  RefreshCw,
  Server,
  Settings,
  Sun
} from 'lucide-vue-next'
import logoImg from '../assets/logo.png'
import { useAppStore } from '../stores/appStore'
import { useComicStore } from '../stores/comicStore'

const router = useRouter()
const appStore = useAppStore()
const comicStore = useComicStore()
const checkingUpdate = ref(false)
const syncing = ref(false)

const webdavEnabled = computed(
  () => Boolean(appStore.settings?.webdav?.enabled && appStore.settings?.webdav?.serverUrl)
)

const enabledSourceCount = computed(() => appStore.sources.filter((s) => s.enabled).length)
const enabledWebRuleCount = computed(() => appStore.webRules.filter((r) => r.enabled).length)
const enabledComicSourceCount = computed(() => comicStore.enabledSources.length)

async function quickSync() {
  if (!webdavEnabled.value) {
    router.push('/settings')
    return
  }
  syncing.value = true
  try {
    const res = await window.cinebox.syncWebDav('all')
    if (res.ok) {
      await Promise.all([appStore.reloadAfterSync(), comicStore.reloadAfterSync()])
      appStore.showToast('云盘双向同步完成（影视 + 漫画）', 'success')
    } else {
      appStore.showToast(res.message || '同步失败', 'error')
    }
  } finally {
    syncing.value = false
  }
}

async function checkUpdate() {
  checkingUpdate.value = true
  try {
    await appStore.checkUpdate(false)
  } finally {
    checkingUpdate.value = false
  }
}
</script>

<template>
  <div class="h-full overflow-y-auto px-4 py-4">
    <div class="max-w-2xl mx-auto space-y-4 pb-8">
    <!-- 顶部品牌概览卡 -->
    <div
      class="rounded-3xl bg-surface-panel border border-surface-border/80 p-4 flex items-center justify-between gap-3 shadow-soft"
    >
      <div class="flex items-center gap-3 min-w-0">
        <img :src="logoImg" alt="CineBox" class="w-12 h-12 rounded-2xl object-cover shadow-soft" />
        <div class="min-w-0">
          <div class="flex items-center gap-2">
            <h1 class="text-base font-bold text-ink">CineBox</h1>
            <span class="px-2 py-0.5 rounded-full bg-brand-soft text-brand text-[10px] font-mono">
              v{{ appStore.version }}
            </span>
          </div>
          <p class="text-xs text-ink-muted mt-0.5">
            追剧 {{ appStore.favorites.length }} · 漫画书架 {{ comicStore.bookshelf.length }} · 历史 {{ appStore.history.length + comicStore.history.length }}
          </p>
        </div>
      </div>

      <button
        type="button"
        class="w-10 h-10 rounded-2xl bg-surface-bg border border-surface-border flex items-center justify-center text-ink-muted active:scale-95 transition"
        @click="appStore.toggleTheme()"
      >
        <Sun v-if="appStore.themeMode === 'dark'" class="w-5 h-5 text-brand-gold" />
        <Moon v-else class="w-5 h-5" />
      </button>
    </div>

    <!-- WebDAV 多设备同步快捷卡 -->
    <div
      class="rounded-3xl bg-surface-panel border border-surface-border/80 p-4 flex items-center justify-between gap-3"
    >
      <div class="flex items-center gap-3 min-w-0">
        <div
          class="w-10 h-10 rounded-2xl bg-emerald-400/20 text-brand flex items-center justify-center shrink-0"
        >
          <Cloud class="w-5 h-5" />
        </div>
        <div class="min-w-0">
          <p class="text-sm font-semibold text-ink">WebDAV 多设备同步</p>
          <p class="text-[11px] text-ink-muted truncate">
            {{ webdavEnabled ? '已连接云盘，可与电脑端实时接续进度' : '未配置，前往设置连接你的云盘' }}
          </p>
        </div>
      </div>
      <button
        type="button"
        :disabled="syncing"
        class="px-3.5 py-1.5 rounded-full text-xs font-semibold shrink-0 transition"
        :class="
          webdavEnabled
            ? 'bg-brand text-white'
            : 'bg-brand-soft text-brand-softText'
        "
        @click="quickSync"
      >
        <RefreshCw v-if="syncing" class="w-3.5 h-3.5 animate-spin inline mr-1" />
        <span>{{ webdavEnabled ? '立即同步' : '去配置' }}</span>
      </button>
    </div>

    <!-- 快捷管理入口 -->
    <div class="rounded-3xl bg-surface-panel border border-surface-border/80 divide-y divide-surface-border/70 overflow-hidden">
      <button
        type="button"
        class="w-full px-4 py-3.5 flex items-center justify-between gap-3 text-left active:bg-surface-hover/50 transition"
        @click="router.push('/comic/sources')"
      >
        <div class="flex items-center gap-3">
          <Layers class="w-5 h-5 text-brand" />
          <div>
            <p class="text-sm font-medium text-ink">漫画图源管理</p>
            <p class="text-[11px] text-ink-muted mt-0.5">
              {{ enabledComicSourceCount }} / {{ comicStore.sources.length }} 个漫画源已启用 · 支持测活、过盾与改域名
            </p>
          </div>
        </div>
        <ChevronRight class="w-4 h-4 text-ink-faint" />
      </button>

      <button
        type="button"
        class="w-full px-4 py-3.5 flex items-center justify-between gap-3 text-left active:bg-surface-hover/50 transition"
        @click="router.push('/comic/library')"
      >
        <div class="flex items-center gap-3">
          <BookOpen class="w-5 h-5 text-brand" />
          <div>
            <p class="text-sm font-medium text-ink">漫画书架与阅读记录</p>
            <p class="text-[11px] text-ink-muted mt-0.5">
              收藏 {{ comicStore.bookshelf.length }} 部 · 已读 {{ comicStore.history.length }} 部
            </p>
          </div>
        </div>
        <ChevronRight class="w-4 h-4 text-ink-faint" />
      </button>

      <button
        type="button"
        class="w-full px-4 py-3.5 flex items-center justify-between gap-3 text-left active:bg-surface-hover/50 transition"
        @click="router.push('/sources')"
      >
        <div class="flex items-center gap-3">
          <Server class="w-5 h-5 text-brand" />
          <div>
            <p class="text-sm font-medium text-ink">片源与网页规则管理</p>
            <p class="text-[11px] text-ink-muted mt-0.5">
              {{ enabledSourceCount }} 个采集站 · {{ enabledWebRuleCount }} 条网页规则已启用
            </p>
          </div>
        </div>
        <ChevronRight class="w-4 h-4 text-ink-faint" />
      </button>

      <button
        type="button"
        class="w-full px-4 py-3.5 flex items-center justify-between gap-3 text-left active:bg-surface-hover/50 transition"
        @click="router.push('/settings')"
      >
        <div class="flex items-center gap-3">
          <Settings class="w-5 h-5 text-brand" />
          <div>
            <p class="text-sm font-medium text-ink">播放、弹幕与同步设置</p>
            <p class="text-[11px] text-ink-muted mt-0.5">倍速、去广告、弹幕源、WebDAV 云盘与网络代理</p>
          </div>
        </div>
        <ChevronRight class="w-4 h-4 text-ink-faint" />
      </button>

      <button
        type="button"
        :disabled="checkingUpdate"
        class="w-full px-4 py-3.5 flex items-center justify-between gap-3 text-left active:bg-surface-hover/50 transition"
        @click="checkUpdate"
      >
        <div class="flex items-center gap-3">
          <Download class="w-5 h-5 text-brand" />
          <div>
            <p class="text-sm font-medium text-ink">检查新版本</p>
            <p class="text-[11px] text-ink-muted mt-0.5">
              当前版本 v{{ appStore.version }} · 支持应用内一键覆盖更新
            </p>
          </div>
        </div>
        <RefreshCw v-if="checkingUpdate" class="w-4 h-4 text-brand animate-spin" />
        <ChevronRight v-else class="w-4 h-4 text-ink-faint" />
      </button>
    </div>
    </div>
  </div>
</template>
