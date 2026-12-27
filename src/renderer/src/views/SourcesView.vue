<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import {
  Activity,
  CheckCircle2,
  Download,
  Globe,
  Loader2,
  Plus,
  RotateCcw,
  Server,
  ShieldAlert,
  Trash2,
  Upload,
  XCircle
} from 'lucide-vue-next'
import type { VideoSource, WebRuleCategory, WebRuleProbeResult, WebSiteRule } from '@shared/types'
import { isMobileApp, isMobileScreen } from '../bridge/env'
import { useAppStore } from '../stores/appStore'

const appStore = useAppStore()
const useCardLayout = computed(() => isMobileApp || isMobileScreen.value)
const activeTab = ref<'maccms' | 'web'>('maccms')

// MacCMS 源状态
const newName = ref('')
const newApi = ref('')
const subscriptionUrl = ref(appStore.settings?.subscriptionUrl || '')
const importText = ref('')
const showImportBox = ref(false)
const testingAll = ref(false)
const syncingSub = ref(false)
const testingId = ref('')

// 网页规则分类与代理显示状态
const webCategoryFilter = ref<'all' | WebRuleCategory>('all')
const showWebImportBox = ref(false)
const webImportText = ref('')
const showWebProbeBox = ref(false)
const webProbeText = ref('')
const webProbeCategory = ref<WebRuleCategory>('anime')
const probingWebSites = ref(false)
const webProbeResults = ref<WebRuleProbeResult[]>([])
const testingWebAll = ref(false)
const testingWebId = ref('')
const proxyStatusText = ref('检测中...')

const showProxySources = computed(() => Boolean(appStore.settings?.showProxySources))

const visibleWebRules = computed(() =>
  appStore.webRules.filter((r) => !r.requiresProxy || showProxySources.value)
)

const filteredWebRules = computed(() => {
  return visibleWebRules.value.filter((r) => {
    const cat: WebRuleCategory = r.requiresProxy ? 'proxy' : r.category || 'cinema'
    if (webCategoryFilter.value === 'all') {
      // 「全部直连」仅看直连站点，需代理站点单独在「需代理站点」分类查看
      return !r.requiresProxy
    }
    return cat === webCategoryFilter.value
  })
})

const categoryCounts = computed(() => {
  const counts = { all: 0, cinema: 0, featured: 0, anime: 0, proxy: 0 }
  for (const r of appStore.webRules) {
    if (r.requiresProxy) {
      counts.proxy++
    } else {
      counts.all++
      const c = r.category || 'cinema'
      if (c === 'featured') counts.featured++
      else if (c === 'anime') counts.anime++
      else counts.cinema++
    }
  }
  return counts
})

function categoryLabel(rule: WebSiteRule): string {
  if (rule.requiresProxy || rule.category === 'proxy') return '需代理站点'
  if (rule.category === 'featured') return '特色影视'
  if (rule.category === 'anime') return '动漫番剧'
  return '在线影院'
}

async function refreshProxyStatus() {
  try {
    const st = await window.cinebox.getProxyStatus()
    if (st.enabled) {
      proxyStatusText.value = `已就绪（${st.source === 'manual' ? '手动' : '系统代理'} ${st.proxyUrl}）`
    } else if (st.mode === 'off') {
      proxyStatusText.value = '已关闭代理'
    } else {
      proxyStatusText.value = '未检测到本机系统代理（直连模式）'
    }
  } catch {
    proxyStatusText.value = '直连模式'
  }
}

async function toggleShowProxySources() {
  const next = !showProxySources.value
  await appStore.updateSettings({ showProxySources: next })
  if (!next && webCategoryFilter.value === 'proxy') {
    webCategoryFilter.value = 'all'
  }
  await refreshProxyStatus()
  appStore.showToast(
    next ? '已开启并显示「需代理站点」分类（自动走智能分流代理）' : '已隐藏并停用需代理站点',
    'success'
  )
}

async function setCategoryAllEnabled(enable: boolean) {
  const targetIds = new Set(filteredWebRules.value.map((r) => r.id))
  const next = appStore.webRules.map((r) => (targetIds.has(r.id) ? { ...r, enabled: enable } : r))
  await appStore.saveWebRules(next)
  appStore.showToast(enable ? '已批量启用当前分类全部规则' : '已批量停用当前分类全部规则')
}

async function addSource() {
  const name = newName.value.trim()
  const api = newApi.value.trim()
  if (!name || !/^https?:\/\//i.test(api)) {
    appStore.showToast('请输入有效名称和 http/https 采集站 API 地址', 'error')
    return
  }
  const next: VideoSource[] = [
    ...appStore.sources,
    { id: `custom_${Date.now()}`, name, api, format: 'auto', enabled: true, status: 'unknown' }
  ]
  await appStore.saveSources(next)
  newName.value = ''
  newApi.value = ''
  appStore.showToast(`已添加采集源「${name}」`, 'success')
}

async function toggleEnabled(src: VideoSource) {
  const next = appStore.sources.map((s) => (s.id === src.id ? { ...s, enabled: !s.enabled } : s))
  await appStore.saveSources(next)
}

async function deleteSource(id: string) {
  const next = appStore.sources.filter((s) => s.id !== id)
  await appStore.saveSources(next)
  appStore.showToast('已删除该采集源')
}

async function testSingle(src: VideoSource) {
  testingId.value = src.id
  try {
    const res = await window.cinebox.testSource({ ...src })
    await appStore.refreshSources()
    appStore.showToast(
      res.status === 'ok' ? `${res.name} 可用（${res.latencyMs}ms）` : `${res.name} 连接超时或异常`,
      res.status === 'ok' ? 'success' : 'error'
    )
  } finally {
    testingId.value = ''
  }
}

async function testAll() {
  testingAll.value = true
  try {
    const list = await window.cinebox.testAllSources()
    appStore.sources = list
    const okCount = list.filter((s) => s.status === 'ok').length
    appStore.showToast(`测活完成：${okCount} / ${list.length} 个采集源可用`, 'success')
  } finally {
    testingAll.value = false
  }
}

async function syncSub() {
  const url = subscriptionUrl.value.trim()
  if (!/^https?:\/\//i.test(url)) {
    appStore.showToast('请输入有效的远程 JSON 订阅链接', 'error')
    return
  }
  syncingSub.value = true
  try {
    const res = await window.cinebox.syncSubscription(url)
    appStore.sources = res.sources
    appStore.showToast(`订阅同步成功：新增 ${res.added} 个源`, 'success')
  } catch (err) {
    appStore.showToast(`订阅拉取失败：${(err as Error).message}`, 'error')
  } finally {
    syncingSub.value = false
  }
}

async function handleImportJson() {
  try {
    const res = await window.cinebox.importSourcesJson(importText.value)
    appStore.sources = res.sources
    showImportBox.value = false
    importText.value = ''
    appStore.showToast(`导入成功：新增 ${res.added} 个源`, 'success')
  } catch (err) {
    appStore.showToast(`JSON 解析失败：${(err as Error).message}`, 'error')
  }
}

function exportJson() {
  const data = activeTab.value === 'maccms' ? appStore.sources : visibleWebRules.value
  const name = activeTab.value === 'maccms' ? 'cinebox-sources.json' : 'cinebox-web-rules.json'
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  URL.revokeObjectURL(url)
  appStore.showToast(`已导出 ${name}`, 'success')
}

async function resetDefaults() {
  appStore.sources = await window.cinebox.resetDefaultSources()
  appStore.showToast('已恢复默认预置高速源列表', 'success')
}

async function toggleWebRule(rule: WebSiteRule) {
  const next = appStore.webRules.map((r) => (r.id === rule.id ? { ...r, enabled: !r.enabled } : r))
  await appStore.saveWebRules(next)
}

async function deleteWebRule(id: string) {
  const next = appStore.webRules.filter((r) => r.id !== id)
  await appStore.saveWebRules(next)
  appStore.showToast('已删除该网页规则')
}

async function testSingleWebRule(rule: WebSiteRule) {
  testingWebId.value = rule.id
  try {
    const res = await window.cinebox.testWebRule({ ...rule })
    await appStore.refreshWebRules()
    appStore.showToast(
      res.status === 'ok'
        ? `网页规则「${res.name}」正常（${res.latencyMs}ms）`
        : `网页规则「${res.name}」当前不可达`,
      res.status === 'ok' ? 'success' : 'error'
    )
  } finally {
    testingWebId.value = ''
  }
}

async function testCurrentCategoryWebRules() {
  testingWebAll.value = true
  try {
    appStore.webRules = await window.cinebox.testAllWebRules(webCategoryFilter.value)
    const ok = filteredWebRules.value.filter((r) => r.status === 'ok').length
    appStore.showToast(`当前分组检测完成：${ok} / ${filteredWebRules.value.length} 可用`, 'success')
  } finally {
    testingWebAll.value = false
  }
}

async function handleImportWebRules() {
  try {
    const res = await window.cinebox.importWebRulesJson(webImportText.value)
    appStore.webRules = res.rules
    showWebImportBox.value = false
    webImportText.value = ''
    appStore.showToast(`导入成功：新增 ${res.added} 条网页影视规则`, 'success')
  } catch (err) {
    appStore.showToast(`规则 JSON 格式无效：${(err as Error).message}`, 'error')
  }
}

async function handleImportWebRulesFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  try {
    const text = await file.text()
    const res = await window.cinebox.importWebRulesJson(text)
    appStore.webRules = res.rules
    showWebImportBox.value = false
    webImportText.value = ''
    appStore.showToast(`文件导入成功：新增 ${res.added} 条网页影视规则`, 'success')
  } catch (err) {
    appStore.showToast(`文件解析失败：${(err as Error).message}`, 'error')
  } finally {
    input.value = ''
  }
}

function openWebProbeBox() {
  showWebImportBox.value = false
  showWebProbeBox.value = !showWebProbeBox.value
  if (showWebProbeBox.value && webCategoryFilter.value !== 'all' && webCategoryFilter.value !== 'proxy') {
    webProbeCategory.value = webCategoryFilter.value
  }
}

async function handleProbeAndAddWebRules() {
  const text = webProbeText.value.trim()
  if (!text) {
    appStore.showToast('请先粘贴至少一条站点网址', 'error')
    return
  }
  probingWebSites.value = true
  webProbeResults.value = []
  try {
    const res = await window.cinebox.probeAndAddWebRules({
      rawText: text,
      category: webProbeCategory.value
    })
    webProbeResults.value = res.results
    appStore.webRules = res.rules
    if (res.added > 0) {
      appStore.showToast(`探测完成：成功新增 ${res.added} 个直连可用片源`, 'success')
    } else if (res.results.length === 0) {
      appStore.showToast('未识别到有效网址，请确认包含 http:// 或 https://', 'error')
    } else {
      appStore.showToast('探测完成，暂无新增可用片源（详见下方逐站原因）', 'info')
    }
  } catch (err) {
    appStore.showToast(`自动探测失败：${(err as Error).message}`, 'error')
  } finally {
    probingWebSites.value = false
  }
}

async function resetDefaultWebRules() {
  appStore.webRules = await window.cinebox.resetDefaultWebRules()
  appStore.showToast('已恢复默认实测网页规则库', 'success')
}

onMounted(() => {
  refreshProxyStatus()
})
</script>

<template>
  <div class="h-full overflow-y-auto px-3.5 sm:px-6 py-4 sm:py-5 pb-10 space-y-4 sm:space-y-5">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div v-if="!isMobileApp">
        <h1 class="text-base font-bold text-ink">片源与网页规则管理中心</h1>
        <p class="text-xs text-ink-muted mt-0.5">
          双轨并行：标准高速采集 API + 全量实测在线影视网页规则（按类型智能路由、不卡顿）
        </p>
      </div>

      <div
        class="w-full sm:w-auto grid grid-cols-2 sm:inline-flex items-center p-1 rounded-2xl bg-surface-panel border border-surface-border/80 shadow-soft gap-1"
      >
        <button
          class="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold whitespace-nowrap transition"
          :class="
            activeTab === 'maccms'
              ? 'bg-brand text-white shadow-soft'
              : 'text-ink-muted hover:text-ink hover:bg-surface-subtle/70'
          "
          @click="activeTab = 'maccms'"
        >
          <Server class="w-3.5 h-3.5 shrink-0" />
          <span>采集源</span>
          <span
            class="px-1.5 py-0.2 rounded-full text-[10px] font-mono"
            :class="activeTab === 'maccms' ? 'bg-white/20 text-white' : 'bg-surface-subtle text-ink-faint'"
          >
            {{ appStore.sources.length }}
          </span>
        </button>

        <button
          class="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold whitespace-nowrap transition"
          :class="
            activeTab === 'web'
              ? 'bg-brand text-white shadow-soft'
              : 'text-ink-muted hover:text-ink hover:bg-surface-subtle/70'
          "
          @click="activeTab = 'web'"
        >
          <Globe class="w-3.5 h-3.5 shrink-0" />
          <span>网页规则</span>
          <span
            class="px-1.5 py-0.2 rounded-full text-[10px] font-mono"
            :class="activeTab === 'web' ? 'bg-white/20 text-white' : 'bg-surface-subtle text-ink-faint'"
          >
            {{ visibleWebRules.length }}
          </span>
        </button>
      </div>
    </div>

    <!-- Tab 1: MacCMS 采集源 -->
    <template v-if="activeTab === 'maccms'">
      <div class="flex flex-wrap items-center gap-2">
        <button
          :disabled="testingAll"
          class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-brand hover:bg-brand-hover text-xs font-medium text-white whitespace-nowrap transition disabled:opacity-50 shadow-soft"
          @click="testAll"
        >
          <Loader2 v-if="testingAll" class="w-3.5 h-3.5 animate-spin shrink-0" />
          <Activity v-else class="w-3.5 h-3.5 shrink-0" />
          {{ testingAll ? '并发测速中...' : '一键测活排序' }}
        </button>

        <button
          class="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-surface-panel border border-surface-border hover:border-brand text-xs text-ink whitespace-nowrap transition"
          @click="showImportBox = !showImportBox"
        >
          <Upload class="w-3.5 h-3.5 shrink-0" />
          导入 JSON
        </button>

        <button
          class="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-surface-panel border border-surface-border hover:border-brand text-xs text-ink whitespace-nowrap transition"
          @click="exportJson"
        >
          <Download class="w-3.5 h-3.5 shrink-0" />
          导出 JSON
        </button>

        <button
          class="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-surface-panel border border-surface-border hover:border-brand text-xs text-ink-muted hover:text-ink whitespace-nowrap transition"
          @click="resetDefaults"
        >
          <RotateCcw class="w-3.5 h-3.5 shrink-0" />
          恢复默认源
        </button>
      </div>

      <div class="grid grid-cols-1 lg:grid-cols-2 gap-3 sm:gap-4">
        <div class="rounded-2xl bg-surface-panel border border-surface-border/75 p-3.5 sm:p-4 space-y-2.5 shadow-soft min-w-0">
          <div class="flex items-center gap-1.5 text-xs font-semibold text-ink">
            <Globe class="w-3.5 h-3.5 text-brand" />
            远程片源订阅链接
          </div>
          <div class="flex flex-col sm:flex-row gap-2">
            <input
              v-model="subscriptionUrl"
              type="text"
              placeholder="https://raw.githubusercontent.com/.../sources.json"
              class="w-full sm:flex-1 min-w-0 h-9 px-3 rounded-xl bg-surface-subtle border border-surface-border text-xs text-ink placeholder-ink-faint focus:outline-none focus:border-brand"
            />
            <button
              :disabled="syncingSub"
              class="w-full sm:w-auto px-4 h-9 rounded-xl bg-brand-soft text-brand-softText font-medium text-xs hover:brightness-95 transition disabled:opacity-50 shrink-0"
              @click="syncSub"
            >
              {{ syncingSub ? '同步中...' : '同步更新' }}
            </button>
          </div>
        </div>

        <div class="rounded-2xl bg-surface-panel border border-surface-border/75 p-3.5 sm:p-4 space-y-2.5 shadow-soft min-w-0">
          <div class="flex items-center gap-1.5 text-xs font-semibold text-ink">
            <Plus class="w-3.5 h-3.5 text-brand" />
            手动添加单个苹果 CMS 接口
          </div>
          <div class="flex flex-col sm:flex-row gap-2">
            <input
              v-model="newName"
              type="text"
              placeholder="源名称"
              class="w-full sm:w-28 h-9 px-3 rounded-xl bg-surface-subtle border border-surface-border text-xs text-ink placeholder-ink-faint focus:outline-none focus:border-brand shrink-0"
            />
            <input
              v-model="newApi"
              type="text"
              placeholder="https://example.com/api.php/provide/vod/"
              class="w-full sm:flex-1 min-w-0 h-9 px-3 rounded-xl bg-surface-subtle border border-surface-border text-xs text-ink placeholder-ink-faint focus:outline-none focus:border-brand"
            />
            <button
              class="w-full sm:w-auto px-4 h-9 rounded-xl bg-brand hover:bg-brand-hover text-xs text-white font-medium transition shrink-0"
              @click="addSource"
            >
              添加
            </button>
          </div>
        </div>
      </div>

      <div v-if="showImportBox" class="rounded-2xl bg-surface-panel border border-brand/40 p-4 space-y-2.5">
        <textarea
          v-model="importText"
          rows="5"
          placeholder='[{"name":"示例资源","api":"https://example.com/api.php/provide/vod/"}]'
          class="w-full p-3 rounded-xl bg-surface-subtle border border-surface-border text-xs font-mono text-ink focus:outline-none focus:border-brand"
        />
        <div class="flex justify-end gap-2">
          <button class="px-3 py-1.5 text-xs text-ink-muted" @click="showImportBox = false">取消</button>
          <button
            class="px-4 py-1.5 rounded-full bg-brand text-xs text-white font-medium"
            @click="handleImportJson"
          >
            确认解析并导入
          </button>
        </div>
      </div>

      <!-- 移动端与平板：MacCMS 采集源卡片流（手机单列 / 平板双列，无挤字无溢出） -->
      <div v-if="useCardLayout" class="grid grid-cols-1 md:grid-cols-2 gap-3 pb-4">
        <div
          v-for="src in appStore.sources"
          :key="src.id"
          class="rounded-2xl bg-surface-panel border border-surface-border/80 p-3.5 space-y-2.5 shadow-soft min-w-0"
        >
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2 min-w-0">
              <span class="text-sm font-semibold text-ink truncate">{{ src.name }}</span>
              <span
                v-if="src.status === 'ok'"
                class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 font-mono text-[10px] shrink-0"
              >
                <CheckCircle2 class="w-3 h-3" />
                {{ src.latencyMs }}ms
              </span>
              <span
                v-else-if="src.status === 'error'"
                class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-500 text-[10px] shrink-0"
              >
                <XCircle class="w-3 h-3" />
                不可用
              </span>
              <span
                v-else
                class="px-2 py-0.5 rounded-full bg-surface-subtle text-ink-faint text-[10px] shrink-0"
              >
                未检测
              </span>
            </div>

            <button
              type="button"
              class="relative w-10 h-5 rounded-full transition-colors duration-200 shrink-0"
              :class="src.enabled ? 'bg-brand' : 'bg-ink-faint/30'"
              @click="toggleEnabled(src)"
            >
              <span
                class="block w-4 h-4 rounded-full bg-white shadow transition-transform duration-200"
                :class="src.enabled ? 'translate-x-5' : 'translate-x-0.5'"
              />
            </button>
          </div>

          <p class="font-mono text-[11px] text-ink-muted truncate">{{ src.api }}</p>

          <div class="flex items-center justify-end gap-2 pt-2 border-t border-surface-border/60">
            <button
              type="button"
              :disabled="testingId === src.id"
              class="px-3 py-1 rounded-lg bg-surface-subtle text-xs text-ink transition active:scale-95 disabled:opacity-50"
              @click="testSingle(src)"
            >
              {{ testingId === src.id ? '测速中...' : '测速' }}
            </button>
            <button
              type="button"
              class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs text-rose-500 bg-rose-500/10 transition active:scale-95"
              @click="deleteSource(src.id)"
            >
              <Trash2 class="w-3.5 h-3.5" />
              删除
            </button>
          </div>
        </div>
      </div>

      <!-- 桌面端：保留完整 MacCMS 表格视图 -->
      <div v-else class="rounded-2xl bg-surface-panel border border-surface-border/75 overflow-hidden shadow-soft">
        <table class="w-full text-left border-collapse">
          <thead>
            <tr class="border-b border-surface-border text-[11px] text-ink-faint bg-surface-subtle/60">
              <th class="py-3 px-4 w-14">启用</th>
              <th class="py-3 px-4 w-36">源名称</th>
              <th class="py-3 px-4">采集接口 API</th>
              <th class="py-3 px-4 w-32">连通状态</th>
              <th class="py-3 px-4 w-32 text-right">操作</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-surface-border/60 text-xs">
            <tr v-for="src in appStore.sources" :key="src.id" class="hover:bg-surface-subtle/50 transition">
              <td class="py-3 px-4">
                <input
                  type="checkbox"
                  :checked="src.enabled"
                  class="accent-brand w-4 h-4 cursor-pointer"
                  @change="toggleEnabled(src)"
                />
              </td>
              <td class="py-3 px-4 font-semibold text-ink">{{ src.name }}</td>
              <td class="py-3 px-4 font-mono text-[11px] text-ink-muted truncate max-w-[380px]">
                {{ src.api }}
              </td>
              <td class="py-3 px-4">
                <span
                  v-if="src.status === 'ok'"
                  class="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-mono text-[11px]"
                >
                  <CheckCircle2 class="w-3.5 h-3.5" />
                  {{ src.latencyMs }} ms
                </span>
                <span
                  v-else-if="src.status === 'error'"
                  class="inline-flex items-center gap-1 text-rose-500 text-[11px]"
                >
                  <XCircle class="w-3.5 h-3.5" />
                  不可用
                </span>
                <span v-else class="text-ink-faint text-[11px]">未检测</span>
              </td>
              <td class="py-3 px-4 text-right space-x-2">
                <button
                  :disabled="testingId === src.id"
                  class="px-2.5 py-1 rounded-lg bg-surface-subtle hover:bg-surface-hover text-[11px] text-ink transition"
                  @click="testSingle(src)"
                >
                  {{ testingId === src.id ? '测速中' : '测速' }}
                </button>
                <button
                  title="删除"
                  class="p-1.5 rounded-lg text-ink-faint hover:text-rose-500 transition align-middle"
                  @click="deleteSource(src.id)"
                >
                  <Trash2 class="w-3.5 h-3.5" />
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>

    <!-- Tab 2: 在线影视网页规则（按分类分组 + 需代理站点默认隐藏开关） -->
    <template v-else>
      <!-- 需代理站点独立开关条（默认关闭，关闭时工具内完全隐藏需代理分类与规则） -->
      <div
        class="rounded-2xl bg-surface-panel border border-surface-border/75 p-4 flex flex-wrap items-center justify-between gap-3 shadow-soft"
      >
        <div class="space-y-0.5">
          <div class="flex items-center gap-2 text-xs font-semibold text-ink">
            <ShieldAlert class="w-4 h-4 text-brand" />
            显示并加载「需代理站点」分类（默认关闭）
          </div>
          <p class="text-[11px] text-ink-muted">
            当前代理状态：{{ proxyStatusText }} · 仅需代理站点走代理，直连源与弹幕永不消耗代理流量
          </p>
        </div>

        <label class="inline-flex items-center gap-2 cursor-pointer text-xs font-medium text-ink">
          <input
            type="checkbox"
            :checked="showProxySources"
            class="accent-brand w-4 h-4 cursor-pointer"
            @change="toggleShowProxySources"
          />
          <span>{{ showProxySources ? '已开启' : '已隐藏' }}</span>
        </label>
      </div>

      <!-- 分类筛选胶囊（需代理分类仅在用户打开开关后才显示；移动端横滑不拥挤） -->
      <div class="flex flex-col sm:flex-row sm:flex-wrap sm:items-center sm:justify-between gap-2.5">
        <div class="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
          <button
            class="px-3.5 py-1.5 rounded-full text-xs font-medium whitespace-nowrap shrink-0 transition"
            :class="
              webCategoryFilter === 'all'
                ? 'bg-brand text-white shadow-soft'
                : 'bg-surface-panel border border-surface-border text-ink-muted hover:text-ink'
            "
            @click="webCategoryFilter = 'all'"
          >
            全部直连（{{ categoryCounts.all }}）
          </button>
          <button
            class="px-3.5 py-1.5 rounded-full text-xs font-medium whitespace-nowrap shrink-0 transition"
            :class="
              webCategoryFilter === 'cinema'
                ? 'bg-brand text-white shadow-soft'
                : 'bg-surface-panel border border-surface-border text-ink-muted hover:text-ink'
            "
            @click="webCategoryFilter = 'cinema'"
          >
            在线影院（{{ categoryCounts.cinema }}）
          </button>
          <button
            class="px-3.5 py-1.5 rounded-full text-xs font-medium whitespace-nowrap shrink-0 transition"
            :class="
              webCategoryFilter === 'featured'
                ? 'bg-brand text-white shadow-soft'
                : 'bg-surface-panel border border-surface-border text-ink-muted hover:text-ink'
            "
            @click="webCategoryFilter = 'featured'"
          >
            特色影视（{{ categoryCounts.featured }}）
          </button>
          <button
            class="px-3.5 py-1.5 rounded-full text-xs font-medium whitespace-nowrap shrink-0 transition"
            :class="
              webCategoryFilter === 'anime'
                ? 'bg-brand text-white shadow-soft'
                : 'bg-surface-panel border border-surface-border text-ink-muted hover:text-ink'
            "
            @click="webCategoryFilter = 'anime'"
          >
            动漫番剧（{{ categoryCounts.anime }}）
          </button>
          <button
            v-if="showProxySources"
            class="px-3.5 py-1.5 rounded-full text-xs font-medium whitespace-nowrap shrink-0 transition"
            :class="
              webCategoryFilter === 'proxy'
                ? 'bg-amber-600 text-white shadow-soft'
                : 'bg-amber-500/10 border border-amber-500/30 text-amber-700 dark:text-amber-300 hover:bg-amber-500/20'
            "
            @click="webCategoryFilter = 'proxy'"
          >
            需代理站点（{{ categoryCounts.proxy }}）
          </button>
        </div>

        <div class="flex flex-wrap items-center gap-1.5">
          <button
            class="px-3 py-1.5 rounded-full bg-surface-panel border border-surface-border hover:border-brand text-xs text-ink transition"
            @click="setCategoryAllEnabled(true)"
          >
            全选本组
          </button>
          <button
            class="px-3 py-1.5 rounded-full bg-surface-panel border border-surface-border hover:border-brand text-xs text-ink-muted hover:text-ink transition"
            @click="setCategoryAllEnabled(false)"
          >
            停用本组
          </button>
          <button
            :disabled="testingWebAll"
            class="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-brand hover:bg-brand-hover text-xs font-medium text-white transition disabled:opacity-50"
            @click="testCurrentCategoryWebRules"
          >
            <Loader2 v-if="testingWebAll" class="w-3.5 h-3.5 animate-spin" />
            <Activity v-else class="w-3.5 h-3.5" />
            {{ testingWebAll ? '检测中...' : '测活本组' }}
          </button>
          <button
            class="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-emerald-500/10 border border-emerald-500/35 hover:border-brand text-xs font-medium text-emerald-700 dark:text-emerald-300 transition"
            @click="openWebProbeBox"
          >
            <Plus class="w-3.5 h-3.5" />
            网址探测添加
          </button>
          <button
            class="px-3 py-1.5 rounded-full bg-surface-panel border border-surface-border hover:border-brand text-xs text-ink transition"
            @click="showWebProbeBox = false; showWebImportBox = !showWebImportBox"
          >
            导入规则
          </button>
          <button
            class="px-3 py-1.5 rounded-full bg-surface-panel border border-surface-border hover:border-brand text-xs text-ink transition"
            @click="exportJson"
          >
            导出
          </button>
          <button
            class="px-3 py-1.5 rounded-full bg-surface-panel border border-surface-border hover:border-brand text-xs text-ink-muted transition"
            @click="resetDefaultWebRules"
          >
            恢复预置
          </button>
        </div>
      </div>

      <div v-if="showWebProbeBox" class="rounded-2xl bg-surface-panel border border-brand/45 p-4 space-y-3 shadow-soft">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div class="text-xs font-semibold text-ink">批量粘贴网址 · 自动探测并添加</div>
            <p class="text-[11px] text-ink-muted mt-0.5">
              每行一个站点，支持「名称：网址」或纯网址；程序将直连探测搜索与选集，自动跳过无法直连或带验证码站点
            </p>
          </div>
          <div class="flex items-center gap-1.5 text-xs">
            <span class="text-ink-muted">归入分类：</span>
            <select
              v-model="webProbeCategory"
              class="px-2.5 py-1 rounded-lg bg-surface-subtle border border-surface-border text-xs text-ink focus:outline-none focus:border-brand"
            >
              <option value="anime">动漫番剧</option>
              <option value="cinema">在线影院</option>
              <option value="featured">特色影视</option>
            </select>
          </div>
        </div>

        <textarea
          v-model="webProbeText"
          rows="5"
          placeholder="每行粘贴一个站点，例如：&#10;站点名称：https://example.com/"
          class="w-full p-3 rounded-xl bg-surface-subtle border border-surface-border text-xs font-mono text-ink focus:outline-none focus:border-brand"
        />

        <div class="flex items-center justify-end gap-2">
          <button
            class="px-3 py-1.5 text-xs text-ink-muted hover:text-ink"
            @click="showWebProbeBox = false"
          >
            收起
          </button>
          <button
            :disabled="probingWebSites"
            class="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full bg-brand hover:bg-brand-hover text-xs text-white font-medium transition disabled:opacity-50"
            @click="handleProbeAndAddWebRules"
          >
            <Loader2 v-if="probingWebSites" class="w-3.5 h-3.5 animate-spin" />
            {{ probingWebSites ? '正在逐站探测中...' : '开始探测并自动添加' }}
          </button>
        </div>

        <div v-if="webProbeResults.length > 0" class="pt-2 border-t border-surface-border/70 space-y-1.5">
          <div class="text-[11px] font-medium text-ink-muted">探测结果（共 {{ webProbeResults.length }} 站）：</div>
          <div
            v-for="(item, idx) in webProbeResults"
            :key="idx"
            class="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-surface-subtle/70 text-xs"
          >
            <div class="flex items-center gap-2 min-w-0">
              <span
                class="px-2 py-0.5 rounded-full text-[10px] font-medium shrink-0"
                :class="
                  item.ok
                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                    : item.status === 'duplicate'
                      ? 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                      : 'bg-rose-500/15 text-rose-600 dark:text-rose-300'
                "
              >
                {{ item.ok ? '已添加' : item.status === 'duplicate' ? '已存在' : '未通过' }}
              </span>
              <span class="font-medium text-ink truncate">{{ item.name }}</span>
              <span class="text-[11px] font-mono text-ink-faint truncate">{{ item.finalUrl || item.inputUrl }}</span>
            </div>
            <div class="text-[11px] text-ink-muted shrink-0">
              {{ item.reason }}<span v-if="item.latencyMs > 0" class="ml-1.5 font-mono">{{ item.latencyMs }}ms</span>
            </div>
          </div>
        </div>
      </div>

      <div v-if="showWebImportBox" class="rounded-2xl bg-surface-panel border border-brand/40 p-4 space-y-2.5">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="text-[11px] text-ink-muted">
            支持直接粘贴或选择本地规则 JSON 文件导入（自动识别 CSS、XPath 与 API 规则格式）
          </div>
          <label
            class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-emerald-500/10 border border-emerald-500/35 hover:border-brand text-xs font-medium text-emerald-700 dark:text-emerald-300 cursor-pointer transition"
          >
            <Upload class="w-3.5 h-3.5" />
            选择本地 JSON 文件
            <input type="file" accept=".json,application/json" class="hidden" @change="handleImportWebRulesFile" />
          </label>
        </div>
        <textarea
          v-model="webImportText"
          rows="5"
          placeholder='支持粘贴规则 JSON 数组或选择本地规则 JSON 文件（自动识别 CSS / XPath / API 模式，需验证码源默认关闭）'
          class="w-full p-3 rounded-xl bg-surface-subtle border border-surface-border text-xs font-mono text-ink focus:outline-none focus:border-brand"
        />
        <div class="flex justify-end gap-2">
          <button class="px-3 py-1.5 text-xs text-ink-muted" @click="showWebImportBox = false">取消</button>
          <button
            class="px-4 py-1.5 rounded-full bg-brand text-xs text-white font-medium"
            @click="handleImportWebRules"
          >
            确认导入规则
          </button>
        </div>
      </div>

      <!-- 移动端与平板：网页规则卡片流（手机单列 / 平板双列） -->
      <div v-if="useCardLayout" class="grid grid-cols-1 md:grid-cols-2 gap-3 pb-4">
        <div
          v-for="rule in filteredWebRules"
          :key="rule.id"
          class="rounded-2xl bg-surface-panel border border-surface-border/80 p-3.5 space-y-2.5 shadow-soft min-w-0"
        >
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-1.5 min-w-0">
              <span class="text-sm font-semibold text-ink truncate">{{ rule.name }}</span>
              <span
                class="px-2 py-0.5 rounded-full text-[10px] font-medium shrink-0"
                :class="
                  rule.requiresProxy
                    ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                    : 'bg-brand-soft text-brand-softText'
                "
              >
                {{ categoryLabel(rule) }}
              </span>
            </div>

            <button
              type="button"
              class="relative w-10 h-5 rounded-full transition-colors duration-200 shrink-0"
              :class="rule.enabled ? 'bg-brand' : 'bg-ink-faint/30'"
              @click="toggleWebRule(rule)"
            >
              <span
                class="block w-4 h-4 rounded-full bg-white shadow transition-transform duration-200"
                :class="rule.enabled ? 'translate-x-5' : 'translate-x-0.5'"
              />
            </button>
          </div>

          <div class="space-y-0.5">
            <p class="font-mono text-[11px] text-ink-muted truncate">{{ rule.baseUrl }}</p>
            <div class="flex items-center gap-2 text-[10px] text-ink-faint">
              <span>{{ rule.qualityHint || '高清网页源' }}</span>
              <span v-if="rule.status === 'ok'" class="text-emerald-600 dark:text-emerald-400 font-mono">
                · {{ rule.latencyMs }}ms
              </span>
              <span v-else-if="rule.status === 'error'" class="text-rose-500">· 不可用</span>
            </div>
          </div>

          <div class="flex items-center justify-end gap-2 pt-2 border-t border-surface-border/60">
            <button
              type="button"
              :disabled="testingWebId === rule.id"
              class="px-3 py-1 rounded-lg bg-surface-subtle text-xs text-ink transition active:scale-95 disabled:opacity-50"
              @click="testSingleWebRule(rule)"
            >
              {{ testingWebId === rule.id ? '检测中...' : '测试' }}
            </button>
            <button
              type="button"
              class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs text-rose-500 bg-rose-500/10 transition active:scale-95"
              @click="deleteWebRule(rule.id)"
            >
              <Trash2 class="w-3.5 h-3.5" />
              删除
            </button>
          </div>
        </div>
      </div>

      <!-- 桌面端：保留完整网页规则表格 -->
      <div v-else class="rounded-2xl bg-surface-panel border border-surface-border/75 overflow-hidden shadow-soft">
        <table class="w-full text-left border-collapse">
          <thead>
            <tr class="border-b border-surface-border text-[11px] text-ink-faint bg-surface-subtle/60">
              <th class="py-3 px-4 w-14">启用</th>
              <th class="py-3 px-4 w-40">站点名称</th>
              <th class="py-3 px-4 w-28">分类</th>
              <th class="py-3 px-4">网址与画质标签</th>
              <th class="py-3 px-4 w-32">实测状态</th>
              <th class="py-3 px-4 w-32 text-right">操作</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-surface-border/60 text-xs">
            <tr
              v-for="rule in filteredWebRules"
              :key="rule.id"
              class="hover:bg-surface-subtle/50 transition"
            >
              <td class="py-3 px-4">
                <input
                  type="checkbox"
                  :checked="rule.enabled"
                  class="accent-brand w-4 h-4 cursor-pointer"
                  @change="toggleWebRule(rule)"
                />
              </td>
              <td class="py-3 px-4 font-semibold text-ink">{{ rule.name }}</td>
              <td class="py-3 px-4">
                <span
                  class="px-2 py-0.5 rounded-full text-[10px] font-medium"
                  :class="
                    rule.requiresProxy
                      ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                      : 'bg-brand-soft text-brand-softText'
                  "
                >
                  {{ categoryLabel(rule) }}
                </span>
              </td>
              <td class="py-3 px-4">
                <p class="font-mono text-[11px] text-ink-muted truncate max-w-[320px]">{{ rule.baseUrl }}</p>
                <span class="text-[10px] text-ink-faint">{{ rule.qualityHint || '高清网页源' }}</span>
              </td>
              <td class="py-3 px-4">
                <span
                  v-if="rule.status === 'ok'"
                  class="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-mono text-[11px]"
                >
                  <CheckCircle2 class="w-3.5 h-3.5" />
                  {{ rule.latencyMs }} ms
                </span>
                <span
                  v-else-if="rule.status === 'error'"
                  class="inline-flex items-center gap-1 text-rose-500 text-[11px]"
                >
                  <XCircle class="w-3.5 h-3.5" />
                  不可用
                </span>
                <span v-else class="text-ink-faint text-[11px]">未检测</span>
              </td>
              <td class="py-3 px-4 text-right space-x-2">
                <button
                  :disabled="testingWebId === rule.id"
                  class="px-2.5 py-1 rounded-lg bg-surface-subtle hover:bg-surface-hover text-[11px] text-ink transition"
                  @click="testSingleWebRule(rule)"
                >
                  {{ testingWebId === rule.id ? '检测中' : '测试' }}
                </button>
                <button
                  title="删除"
                  class="p-1.5 rounded-lg text-ink-faint hover:text-rose-500 transition align-middle"
                  @click="deleteWebRule(rule.id)"
                >
                  <Trash2 class="w-3.5 h-3.5" />
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
  </div>
</template>
