<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import {
  ArrowLeft,
  ArrowRight,
  ChevronRight,
  CloudUpload,
  Clock,
  Eye,
  EyeOff,
  Filter,
  Heart,
  Layers,
  Loader2,
  MonitorSmartphone,
  RefreshCw,
  Server,
  Settings2
} from 'lucide-vue-next'
import type { WebDavConfig } from '@shared/types'
import { useAppStore } from '../stores/appStore'
import { useComicStore } from '../stores/comicStore'

const route = useRoute()
const appStore = useAppStore()
const comicStore = useComicStore()

// 三态导航：overview（同步设置卡片）-> detail（多设备同步控制）-> server（连接 WebDAV 表单）
const viewMode = ref<'overview' | 'detail' | 'server'>('overview')

const serverUrl = ref('')
const username = ref('')
const password = ref('')
const showPassword = ref(false)
const testing = ref(false)
const syncingScope = ref<'' | 'watch' | 'rules' | 'all'>('')

const cfg = computed<WebDavConfig>(() => {
  return (
    appStore.settings?.webdav || {
      enabled: false,
      serverUrl: '',
      username: '',
      password: '',
      syncHistory: true,
      syncFavorites: true,
      syncDanmakuBlockWords: true,
      syncSources: false
    }
  )
})

const isConfigured = computed(() => Boolean(cfg.value.serverUrl?.trim()))
const canSync = computed(() => isConfigured.value && cfg.value.enabled)

const formattedLastSync = computed(() => {
  const ts = cfg.value.lastSyncedAt
  if (!ts) return '尚未同步'
  try {
    return new Date(ts).toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit'
    })
  } catch {
    return '已同步'
  }
})

const serverHostLabel = computed(() => {
  const raw = (cfg.value.serverUrl || '').trim()
  if (!raw) return '需要支持 WebDAV 的云盘或服务器'
  try {
    const u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`)
    return `${u.host}${u.pathname !== '/' ? u.pathname : ''}`
  } catch {
    return raw
  }
})

function syncFormFromStore() {
  serverUrl.value = cfg.value.serverUrl || ''
  username.value = cfg.value.username || ''
  password.value = cfg.value.password || ''
}

watch(
  () => appStore.settings?.webdav,
  () => {
    if (viewMode.value !== 'server') {
      syncFormFromStore()
    }
  },
  { immediate: true, deep: true }
)

watch(
  () => [route.query.section, route.query.open, isConfigured.value],
  ([sec, openMode]) => {
    if (sec !== 'sync' && !openMode) return
    if (openMode === 'server') {
      syncFormFromStore()
      viewMode.value = isConfigured.value ? 'detail' : 'server'
    } else if (openMode === 'detail') {
      syncFormFromStore()
      viewMode.value = 'detail'
    }
  },
  { immediate: true }
)

function openDetail() {
  syncFormFromStore()
  viewMode.value = 'detail'
}

function openServerForm() {
  syncFormFromStore()
  viewMode.value = 'server'
}

async function patchWebDav(patch: Partial<WebDavConfig>, toast?: string) {
  const next: WebDavConfig = {
    ...cfg.value,
    ...patch
  }
  await appStore.updateSettings({ webdav: next })
  if (toast) appStore.showToast(toast, 'success')
}

async function toggleEnabled() {
  if (!isConfigured.value) {
    appStore.showToast('请先点击「连接你的云盘」配置 WebDAV 服务器', 'error')
    return
  }
  await patchWebDav(
    { enabled: !cfg.value.enabled },
    !cfg.value.enabled ? '已启用 WebDAV 多设备同步' : '已关闭 WebDAV 同步'
  )
}

async function saveAndTest() {
  const url = serverUrl.value.trim()
  if (!url) {
    appStore.showToast('请填写 WebDAV 服务器地址（如坚果云、Alist、Nextcloud）', 'error')
    return
  }
  testing.value = true
  try {
    const testPayload = {
      serverUrl: url,
      username: username.value.trim(),
      password: password.value
    }
    const res = await window.cinebox.testWebDav(testPayload)
    if (res.ok) {
      await patchWebDav({
        ...testPayload,
        enabled: true
      })
      appStore.showToast(res.message || 'WebDAV 连接成功', 'success')
      viewMode.value = 'detail'
    } else {
      await patchWebDav(testPayload)
      appStore.showToast(res.message || '连接测试失败', 'error')
    }
  } catch (err) {
    appStore.showToast(`测试异常：${(err as Error).message}`, 'error')
  } finally {
    testing.value = false
  }
}

async function triggerSync(scope: 'watch' | 'rules' | 'all') {
  if (!canSync.value || syncingScope.value) return
  syncingScope.value = scope
  try {
    const res = await window.cinebox.syncWebDav(scope)
    if (res.ok) {
      await Promise.all([appStore.reloadAfterSync(), comicStore.reloadAfterSync()])
      const c = res.counts
      const detail =
        scope === 'watch' && c
          ? `观看记录 ${c.history} 条 · 收藏 ${c.favorites} 部`
          : scope === 'rules' && c
            ? `屏蔽词 ${c.danmakuBlockWords} 条 · 采集源 ${c.sources} 个 · 网页规则 ${c.webRules} 条`
            : '全部数据已完成双向合并'
      appStore.showToast(`同步成功：${detail}`, 'success')
    } else {
      appStore.showToast(res.message || '同步失败', 'error')
    }
  } catch (err) {
    appStore.showToast(`同步异常：${(err as Error).message}`, 'error')
  } finally {
    syncingScope.value = ''
  }
}
</script>

<template>
  <div class="space-y-4">
    <!-- 视图 1：同步设置概览卡片 -->
    <template v-if="viewMode === 'overview'">
      <div class="flex items-center gap-3.5 px-1">
        <div
          class="w-11 h-11 rounded-2xl bg-emerald-400/25 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 flex items-center justify-center shrink-0"
        >
          <RefreshCw class="w-5 h-5" />
        </div>
        <div>
          <h3 class="text-[15px] font-bold text-ink">让观影保持同步</h3>
          <p class="text-xs text-ink-muted mt-0.5">
            连接自己的 WebDAV 云盘，在电脑与安卓手机间无缝接续观看记录、收藏与弹幕屏蔽词。
          </p>
        </div>
      </div>

      <div
        class="rounded-3xl bg-surface-panel/85 border border-surface-border/80 p-5 space-y-4 shadow-soft"
      >
        <div class="flex items-start justify-between gap-3">
          <div
            class="w-11 h-11 rounded-2xl bg-sky-400/20 dark:bg-sky-500/20 text-sky-700 dark:text-sky-300 flex items-center justify-center shrink-0"
          >
            <MonitorSmartphone class="w-5 h-5" />
          </div>

          <span
            class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-medium"
            :class="
              canSync
                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                : 'bg-surface-subtle text-ink-muted'
            "
          >
            <Settings2 class="w-3 h-3" />
            <span>{{ canSync ? '已启用' : isConfigured ? '已配置' : '未配置' }}</span>
          </span>
        </div>

        <div class="space-y-1">
          <p class="text-xs font-medium text-brand">WebDAV</p>
          <h4 class="text-lg font-bold text-ink">多设备同步</h4>
          <p class="text-xs text-ink-muted">通过自己的云盘，在其他设备接着看。</p>
          <p class="text-[11px] text-ink-faint pt-1">
            观看记录 · 收藏 · 弹幕屏蔽词 · 片源规则
            <span v-if="cfg.lastSyncedAt" class="ml-2 text-brand">
              （上次同步：{{ formattedLastSync }}）
            </span>
          </p>
        </div>

        <div class="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            class="flex-1 min-w-[180px] h-10 rounded-full bg-brand-soft hover:brightness-95 text-brand-softText text-xs font-semibold inline-flex items-center justify-center gap-2 transition cursor-pointer"
            @click="openDetail"
          >
            <ArrowRight class="w-4 h-4" />
            <span>{{ isConfigured ? '管理 WebDAV 同步' : '设置 WebDAV' }}</span>
          </button>

          <button
            v-if="canSync"
            type="button"
            :disabled="Boolean(syncingScope)"
            class="h-10 px-4 rounded-full bg-brand hover:bg-brand-hover text-white text-xs font-semibold inline-flex items-center gap-1.5 transition disabled:opacity-50 cursor-pointer"
            @click="triggerSync('all')"
          >
            <Loader2 v-if="syncingScope === 'all'" class="w-3.5 h-3.5 animate-spin" />
            <RefreshCw v-else class="w-3.5 h-3.5" />
            <span>一键同步</span>
          </button>
        </div>
      </div>
    </template>

    <!-- 视图 2：多设备同步控制页 -->
    <template v-else-if="viewMode === 'detail'">
      <div class="flex items-center gap-2.5">
        <button
          type="button"
          class="p-1.5 rounded-full hover:bg-surface-subtle text-ink-muted hover:text-ink transition cursor-pointer"
          @click="viewMode = 'overview'"
        >
          <ArrowLeft class="w-4 h-4" />
        </button>
        <h3 class="text-[15px] font-bold text-ink">多设备同步</h3>
      </div>

      <div class="flex items-center gap-3.5 px-1">
        <div
          class="w-11 h-11 rounded-2xl bg-emerald-400/25 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 flex items-center justify-center shrink-0"
        >
          <MonitorSmartphone class="w-5 h-5" />
        </div>
        <div>
          <p class="text-base font-bold text-ink">WebDAV</p>
          <p class="text-xs text-ink-muted">连接自己的云盘，同步观看记录、收藏与弹幕屏蔽词。</p>
        </div>
      </div>

      <div class="space-y-2">
        <button
          type="button"
          class="w-full flex items-center justify-between gap-3 px-4 py-3.5 rounded-2xl bg-surface-panel/85 border border-surface-border/75 hover:border-brand/50 transition text-left cursor-pointer"
          @click="openServerForm"
        >
          <div class="flex items-center gap-3 min-w-0">
            <Server class="w-4 h-4 text-ink-muted shrink-0" />
            <div class="min-w-0">
              <p class="text-[13px] font-medium text-ink">连接你的云盘</p>
              <p class="text-[11px] text-ink-faint truncate mt-0.5">{{ serverHostLabel }}</p>
            </div>
          </div>
          <ChevronRight class="w-4 h-4 text-ink-faint shrink-0" />
        </button>

        <div
          class="flex items-center justify-between gap-3 px-4 py-3.5 rounded-2xl bg-surface-panel/85 border border-surface-border/75"
          :class="{ 'opacity-60': !isConfigured }"
        >
          <div class="flex items-center gap-3 min-w-0">
            <RefreshCw class="w-4 h-4 text-ink-muted shrink-0" />
            <div>
              <p class="text-[13px] font-medium text-ink">启用 WebDAV</p>
              <p class="text-[11px] text-ink-faint mt-0.5">
                {{
                  !isConfigured
                    ? '请先配置服务器'
                    : cfg.lastSyncedAt
                      ? `上次同步：${formattedLastSync}`
                      : '已配置服务器，可开启同步'
                }}
              </p>
            </div>
          </div>
          <button
            type="button"
            class="relative w-10 h-5 rounded-full transition-colors duration-200 shrink-0 cursor-pointer"
            :class="cfg.enabled && isConfigured ? 'bg-brand' : 'bg-ink-faint/30'"
            @click="toggleEnabled"
          >
            <span
              class="block w-4 h-4 rounded-full bg-white shadow transition-transform duration-200"
              :class="cfg.enabled && isConfigured ? 'translate-x-5' : 'translate-x-0.5'"
            />
          </button>
        </div>
      </div>

      <div class="space-y-2 pt-1">
        <p class="text-xs font-semibold text-brand px-1">同步内容</p>

        <div
          class="flex items-center justify-between gap-3 px-4 py-3.5 rounded-2xl bg-surface-panel/85 border border-surface-border/75"
          :class="{ 'opacity-60': !canSync }"
        >
          <div class="flex items-center gap-3">
            <Clock class="w-4 h-4 text-ink-muted shrink-0" />
            <div>
              <p class="text-[13px] font-medium text-ink">观看记录</p>
              <p class="text-[11px] text-ink-faint mt-0.5">自动合并跨设备播放进度与历史记录</p>
            </div>
          </div>
          <button
            type="button"
            :disabled="!canSync"
            class="relative w-10 h-5 rounded-full transition-colors duration-200 shrink-0 cursor-pointer disabled:cursor-not-allowed"
            :class="cfg.syncHistory && canSync ? 'bg-brand' : 'bg-ink-faint/30'"
            @click="patchWebDav({ syncHistory: !cfg.syncHistory })"
          >
            <span
              class="block w-4 h-4 rounded-full bg-white shadow transition-transform duration-200"
              :class="cfg.syncHistory && canSync ? 'translate-x-5' : 'translate-x-0.5'"
            />
          </button>
        </div>

        <div
          class="flex items-center justify-between gap-3 px-4 py-3.5 rounded-2xl bg-surface-panel/85 border border-surface-border/75"
          :class="{ 'opacity-60': !canSync }"
        >
          <div class="flex items-center gap-3">
            <Heart class="w-4 h-4 text-ink-muted shrink-0" />
            <div>
              <p class="text-[13px] font-medium text-ink">收藏</p>
              <p class="text-[11px] text-ink-faint mt-0.5">在片单页同步所有追剧收藏</p>
            </div>
          </div>
          <button
            type="button"
            :disabled="!canSync"
            class="relative w-10 h-5 rounded-full transition-colors duration-200 shrink-0 cursor-pointer disabled:cursor-not-allowed"
            :class="cfg.syncFavorites && canSync ? 'bg-brand' : 'bg-ink-faint/30'"
            @click="patchWebDav({ syncFavorites: !cfg.syncFavorites })"
          >
            <span
              class="block w-4 h-4 rounded-full bg-white shadow transition-transform duration-200"
              :class="cfg.syncFavorites && canSync ? 'translate-x-5' : 'translate-x-0.5'"
            />
          </button>
        </div>

        <div
          class="flex items-center justify-between gap-3 px-4 py-3.5 rounded-2xl bg-surface-panel/85 border border-surface-border/75"
          :class="{ 'opacity-60': !canSync }"
        >
          <div class="flex items-center gap-3">
            <Filter class="w-4 h-4 text-ink-muted shrink-0" />
            <div>
              <p class="text-[13px] font-medium text-ink">弹幕屏蔽词</p>
              <p class="text-[11px] text-ink-faint mt-0.5">双向合并弹幕屏蔽关键词列表</p>
            </div>
          </div>
          <button
            type="button"
            :disabled="!canSync"
            class="relative w-10 h-5 rounded-full transition-colors duration-200 shrink-0 cursor-pointer disabled:cursor-not-allowed"
            :class="cfg.syncDanmakuBlockWords && canSync ? 'bg-brand' : 'bg-ink-faint/30'"
            @click="patchWebDav({ syncDanmakuBlockWords: !cfg.syncDanmakuBlockWords })"
          >
            <span
              class="block w-4 h-4 rounded-full bg-white shadow transition-transform duration-200"
              :class="cfg.syncDanmakuBlockWords && canSync ? 'translate-x-5' : 'translate-x-0.5'"
            />
          </button>
        </div>

        <div
          class="flex items-center justify-between gap-3 px-4 py-3.5 rounded-2xl bg-surface-panel/85 border border-surface-border/75"
          :class="{ 'opacity-60': !canSync }"
        >
          <div class="flex items-center gap-3">
            <Layers class="w-4 h-4 text-ink-muted shrink-0" />
            <div>
              <p class="text-[13px] font-medium text-ink">片源与网页规则</p>
              <p class="text-[11px] text-ink-faint mt-0.5">可选同步自定义采集站与网页规则配置</p>
            </div>
          </div>
          <button
            type="button"
            :disabled="!canSync"
            class="relative w-10 h-5 rounded-full transition-colors duration-200 shrink-0 cursor-pointer disabled:cursor-not-allowed"
            :class="cfg.syncSources && canSync ? 'bg-brand' : 'bg-ink-faint/30'"
            @click="patchWebDav({ syncSources: !cfg.syncSources })"
          >
            <span
              class="block w-4 h-4 rounded-full bg-white shadow transition-transform duration-200"
              :class="cfg.syncSources && canSync ? 'translate-x-5' : 'translate-x-0.5'"
            />
          </button>
        </div>
      </div>

      <div class="space-y-2.5 pt-1">
        <button
          type="button"
          :disabled="!canSync || Boolean(syncingScope)"
          class="w-full h-10 rounded-full text-xs font-semibold inline-flex items-center justify-center gap-2 transition"
          :class="
            canSync
              ? 'bg-brand-soft hover:brightness-95 text-brand-softText cursor-pointer'
              : 'bg-surface-subtle text-ink-faint cursor-not-allowed'
          "
          @click="triggerSync('watch')"
        >
          <Loader2 v-if="syncingScope === 'watch'" class="w-4 h-4 animate-spin" />
          <RefreshCw v-else class="w-4 h-4" />
          <span>立即同步观看记录与收藏</span>
        </button>

        <button
          type="button"
          :disabled="!canSync || Boolean(syncingScope)"
          class="w-full h-10 rounded-full text-xs font-semibold inline-flex items-center justify-center gap-2 transition"
          :class="
            canSync
              ? 'bg-brand-soft hover:brightness-95 text-brand-softText cursor-pointer'
              : 'bg-surface-subtle text-ink-faint cursor-not-allowed'
          "
          @click="triggerSync('rules')"
        >
          <Loader2 v-if="syncingScope === 'rules'" class="w-4 h-4 animate-spin" />
          <RefreshCw v-else class="w-4 h-4" />
          <span>立即同步弹幕屏蔽词与片源</span>
        </button>
      </div>
    </template>

    <!-- 视图 3：同步服务器配置表单 -->
    <template v-else>
      <div v-if="route.query.open !== 'server'" class="flex items-center gap-2.5">
        <button
          type="button"
          class="p-1.5 rounded-full hover:bg-surface-subtle text-ink-muted hover:text-ink transition cursor-pointer"
          @click="viewMode = 'detail'"
        >
          <ArrowLeft class="w-4 h-4" />
        </button>
        <h3 class="text-[15px] font-bold text-ink">同步服务器</h3>
      </div>

      <div class="flex items-center gap-3.5 px-1">
        <div
          class="w-11 h-11 rounded-2xl bg-emerald-400/25 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 flex items-center justify-center shrink-0"
        >
          <Server class="w-5 h-5" />
        </div>
        <div>
          <p class="text-base font-bold text-ink">连接 WebDAV</p>
          <p class="text-xs text-ink-muted">填写云盘或服务器提供的连接信息（支持坚果云、Alist、Nextcloud 等）。</p>
        </div>
      </div>

      <div class="rounded-3xl bg-surface-panel/85 border border-surface-border/75 p-4 space-y-3">
        <input
          v-model="serverUrl"
          type="url"
          placeholder="服务器地址（如 https://dav.jianguoyun.com/dav/）"
          class="w-full h-11 px-3.5 rounded-xl bg-surface-bg border border-surface-border text-xs text-ink placeholder-ink-faint focus:outline-none focus:border-brand transition"
        />

        <input
          v-model="username"
          type="text"
          placeholder="用户名"
          class="w-full h-11 px-3.5 rounded-xl bg-surface-bg border border-surface-border text-xs text-ink placeholder-ink-faint focus:outline-none focus:border-brand transition"
        />

        <div class="relative">
          <input
            v-model="password"
            :type="showPassword ? 'text' : 'password'"
            placeholder="密码或应用授权码"
            class="w-full h-11 pl-3.5 pr-10 rounded-xl bg-surface-bg border border-surface-border text-xs text-ink placeholder-ink-faint focus:outline-none focus:border-brand transition"
          />
          <button
            type="button"
            class="absolute right-3 top-1/2 -translate-y-1/2 p-1 text-ink-muted hover:text-ink transition cursor-pointer"
            @click="showPassword = !showPassword"
          >
            <EyeOff v-if="showPassword" class="w-4 h-4" />
            <Eye v-else class="w-4 h-4" />
          </button>
        </div>
      </div>

      <button
        type="button"
        :disabled="testing"
        class="w-full h-11 rounded-full bg-brand hover:bg-brand-hover text-white text-xs font-semibold inline-flex items-center justify-center gap-2 transition disabled:opacity-50 shadow-soft cursor-pointer"
        @click="saveAndTest"
      >
        <Loader2 v-if="testing" class="w-4 h-4 animate-spin" />
        <CloudUpload v-else class="w-4 h-4" />
        <span>{{ testing ? '正在验证连接...' : '保存并测试' }}</span>
      </button>
    </template>
  </div>
</template>
