<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  ChevronRight,
  Cloud,
  Film,
  FolderOpen,
  Globe,
  Info,
  Keyboard,
  Layers,
  Loader2,
  MessageSquare,
  Monitor,
  Palette,
  PlayCircle,
  RefreshCw,
  RotateCcw,
  Shield,
  Sliders,
  Trash2
} from 'lucide-vue-next'
import type { AppSettings, DanmakuProviderId } from '@shared/types'
import { isMobileApp } from '../bridge/env'
import { useAppStore } from '../stores/appStore'
import { useComicStore } from '../stores/comicStore'
import { useOfflineStore } from '../stores/offlineStore'
import WebDavSettings from '../components/WebDavSettings.vue'

const SourcesView = defineAsyncComponent(() => import('./SourcesView.vue'))
const ComicSourcesView = defineAsyncComponent(() => import('./ComicSourcesView.vue'))

const route = useRoute()
const router = useRouter()
const appStore = useAppStore()
const comicStore = useComicStore()
const offlineStore = useOfflineStore()
function openOfflineDir() {
  void window.cinebox.offlineOpenDir().catch(() => {})
}
const scrollContainer = ref<HTMLElement | null>(null)
const activeAnchor = ref('playback')

const isSourceHubMode = computed(() => route.query.section === 'sourceHub')
const sourceHubTab = ref<'video' | 'comic'>(route.query.tab === 'comic' ? 'comic' : 'video')

const activeMobileSection = computed(() =>
  isMobileApp && typeof route.query.section === 'string' ? route.query.section : ''
)
const isMobileMenu = computed(() => isMobileApp && !activeMobileSection.value)
const showSection = (id: string) => (!isMobileApp ? true : activeMobileSection.value === id)

function openMobileSection(id: string) {
  router.push({ path: '/settings', query: { section: id } })
}

function openSourceHub(tab: 'video' | 'comic' = 'video') {
  sourceHubTab.value = tab
  router.push({ path: '/settings', query: { section: 'sourceHub', tab } })
}

function closeSourceHub() {
  router.replace('/settings')
}

const enabledApiCount = computed(() => appStore.sources.filter((x) => x.enabled).length)
const enabledWebRuleCount = computed(() => appStore.webRules.filter((r) => r.enabled).length)
const totalVideoSourceCount = computed(() => enabledApiCount.value + enabledWebRuleCount.value)
const enabledComicSourceCount = computed(() => comicStore.enabledSources.length)

const mobileMenuGroups = computed(() => {
  const cur = s.value
  const webdavReady = Boolean(cur?.webdav?.enabled && cur?.webdav?.serverUrl)
  return [
    {
      id: 'sourceHub',
      label: '源与图源管理',
      desc: `影视 ${totalVideoSourceCount.value} 源（${enabledApiCount.value} 采集 + ${enabledWebRuleCount.value} 网页）· 漫画 ${enabledComicSourceCount.value}/${comicStore.sources.length} 图源`,
      icon: Layers
    },
    {
      id: 'playback',
      label: '播放设置',
      desc: cur
        ? `默认 ${cur.defaultSpeed}x · 长按 ${(cur.longPressSpeed || 2).toFixed(1)}x · 去广告${cur.adFilterEnabled ? '开' : '关'}`
        : '倍速、续播、去广告与片头跳过',
      icon: PlayCircle
    },
    {
      id: 'danmaku',
      label: '弹幕设置',
      desc: '5 大直连弹幕源、字号、透明度、屏蔽词与区域',
      icon: MessageSquare
    },
    {
      id: 'sync',
      label: '同步设置',
      desc: webdavReady ? 'WebDAV 已启用 · 跨设备同步记录与收藏' : 'WebDAV 未配置 · 连接自己的云盘多设备接续看',
      icon: Cloud
    },
    {
      id: 'sources',
      label: '片源与过滤',
      desc: `纯净过滤${cur?.pureFilter ? '已开启' : '已关闭'} · 屏蔽词与订阅同步`,
      icon: Shield
    },
    {
      id: 'appearance',
      label: '外观与网络',
      desc: `${cur?.themeMode === 'dark' ? '深色护眼' : '纯白浅色'} · 代理与 GitHub 更新镜像`,
      icon: Palette
    },
    {
      id: 'storage',
      label: '存储与更新',
      desc: `当前 v${appStore.version} · 缓存清理与检查新版本`,
      icon: Sliders
    },
    {
      id: 'about',
      label: '关于 CineBox',
      desc: '版本信息与特性介绍',
      icon: Info
    }
  ]
})

const tocItems = [
  { id: 'sourceHub', label: '源与图源管理', icon: Layers },
  { id: 'playback', label: '播放设置', icon: PlayCircle },
  { id: 'danmaku', label: '弹幕设置', icon: MessageSquare },
  { id: 'shortcuts', label: '快捷键说明', icon: Keyboard },
  { id: 'sources', label: '过滤与订阅', icon: Shield },
  { id: 'appearance', label: '外观与网络', icon: Palette },
  { id: 'sync', label: '同步设置', icon: Cloud },
  { id: 'storage', label: '存储与更新', icon: Sliders },
  { id: 'about', label: '关于 CineBox', icon: Info }
]

const primaryDanmakuMeta = computed<Array<{ id: DanmakuProviderId; name: string; desc: string }>>(() => {
  const base: Array<{ id: DanmakuProviderId; name: string; desc: string }> = [
    { id: 'bilibili', name: '哔哩哔哩弹幕', desc: '番剧、国漫、新番分P与纪录片主力弹幕库' },
    { id: 'qq', name: '腾讯视频弹幕', desc: '国产剧、国漫、院线大片正片弹幕库' },
    { id: 'iqiyi', name: '爱奇艺弹幕', desc: '迷雾剧场、热播剧集正片弹幕' },
    { id: 'youku', name: '优酷弹幕', desc: '港剧、经典剧集与国漫弹幕' },
    { id: 'mgtv', name: '芒果TV弹幕', desc: '热门综艺、独播剧集与青春剧弹幕' }
  ]
  if (!isMobileApp) {
    base.push({ id: 'renren', name: '人人视频弹幕', desc: '美剧、英剧、日韩剧与海外大片弹幕' })
  }
  return base
})

const extraDanmakuMeta: Array<{ id: DanmakuProviderId; name: string; desc: string }> = [
  { id: 'sohu', name: '搜狐视频弹幕', desc: '经典国产剧、悬疑网剧与美剧补充源' },
  { id: 'migu', name: '咪咕视频弹幕', desc: '院线电影、体育纪录片与剧集补充源' },
  { id: 'leshi', name: '乐视弹幕', desc: '经典老剧与古装剧弹幕补充源' },
  { id: 'xigua', name: '西瓜视频弹幕', desc: '经典影视与纪录片补充弹幕源' },
  { id: 'maiduidui', name: '埋堆堆弹幕', desc: 'TVB 港剧与粤语影视专属弹幕源' },
  { id: 'hanjutv', name: '韩剧TV弹幕', desc: '热门韩剧与韩国综艺专属弹幕源' },
  { id: 'dongmanguo', name: '动漫共和国弹幕', desc: '日番、新番动漫扩展弹幕源' },
  { id: 'jcy', name: '囧次元弹幕', desc: '新番与剧场版动漫扩展弹幕源' },
  { id: 'bahamut', name: '巴哈姆特弹幕', desc: '台湾地区日番弹幕库（部分网络可能需代理）' },
  { id: 'custom', name: '自定义弹幕接口', desc: '可选扩展，默认关闭，支持自建弹幕服务' }
]

const speedSteps = [0.5, 0.75, 1.0, 1.25, 1.5, 1.75, 2.0, 2.5, 3.0]
const longPressSteps = [1.5, 2.0, 2.5, 3.0, 4.0]
const seekSteps = [5, 10, 15, 20, 30]
const hideSteps = [2, 3, 4, 5, 6, 8, 10]
const areaSteps = [25, 40, 55, 70, 80, 90, 100]
const durationSteps = [4, 6, 8, 10, 12, 14, 16]
const fontWeightSteps = [400, 500, 600, 700, 800]

const s = computed<AppSettings | null>(() => appStore.settings)

// 表单可编辑文本状态
const danmakuBlockText = ref('')
const blockedKeywordsText = ref('')
const customDanmakuApi = ref('')
const customDanmakuToken = ref('')
const subscriptionUrl = ref('')
const externalPlayerPath = ref('')
const manualProxyUrl = ref('')
const githubProxyPrefix = ref('')
const syncingSub = ref(false)
const checkingUpdate = ref(false)
const proxyInfo = ref<{
  enabled: boolean
  proxyUrl: string
  source: string
  systemProxyUrl: string
} | null>(null)

function syncLocalRefsFromStore() {
  if (!appStore.settings) return
  danmakuBlockText.value = (appStore.settings.danmakuBlockWords || []).join(', ')
  blockedKeywordsText.value = (appStore.settings.blockedKeywords || []).join(', ')
  customDanmakuApi.value = appStore.settings.customDanmakuApi || ''
  customDanmakuToken.value = appStore.settings.customDanmakuToken || ''
  subscriptionUrl.value = appStore.settings.subscriptionUrl || ''
  externalPlayerPath.value = appStore.settings.externalPlayerPath || ''
  manualProxyUrl.value = appStore.settings.manualProxyUrl || ''
  githubProxyPrefix.value = appStore.settings.githubProxyPrefix || ''
}

async function patch(data: Partial<AppSettings>, toast?: string) {
  await appStore.updateSettings(data)
  if (toast) appStore.showToast(toast, 'success')
}

async function toggleDanmakuSource(id: DanmakuProviderId) {
  if (!s.value) return
  const cur = Boolean(s.value.danmakuSources?.[id])
  await patch({
    danmakuSources: {
      ...s.value.danmakuSources,
      [id]: !cur
    }
  })
}

async function saveDanmakuBlockWords() {
  const words = danmakuBlockText.value
    .split(/[,，\n]/)
    .map((w) => w.trim())
    .filter(Boolean)
  await patch({ danmakuBlockWords: words }, '弹幕关键词屏蔽列表已保存')
}

async function saveBlockedKeywords() {
  const words = blockedKeywordsText.value
    .split(/[,，\n]/)
    .map((w) => w.trim())
    .filter(Boolean)
  await patch({ blockedKeywords: words }, '内容过滤屏蔽词已保存')
}

async function saveCustomDanmakuConfig() {
  await patch(
    {
      customDanmakuApi: customDanmakuApi.value.trim(),
      customDanmakuToken: customDanmakuToken.value.trim()
    },
    '自定义弹幕接口配置已保存'
  )
}

async function resetDanmakuDefaults() {
  await patch(
    {
      danmakuEnabled: true,
      danmakuOpacity: 0.85,
      danmakuFontSize: 22,
      danmakuFontWeight: 600,
      danmakuDurationSec: 8,
      danmakuAreaPercent: 80,
      danmakuLineHeight: 1.4,
      danmakuMassiveMode: false,
      danmakuFollowSpeed: true,
      danmakuShowTop: true,
      danmakuShowBottom: true,
      danmakuShowScroll: true,
      danmakuDedup: true,
      danmakuStroke: true,
      danmakuStrokeWidth: 1.5,
      danmakuColorEnabled: true,
      danmakuConvertMode: 'none'
    },
    '已恢复弹幕默认参数'
  )
}

async function pickExternalPlayer() {
  const picked = await window.cinebox.pickExternalPlayerExe()
  if (!picked) return
  externalPlayerPath.value = picked
  await patch({ externalPlayerPath: picked }, '已设置外部播放器路径')
}

async function syncSubscription() {
  const u = subscriptionUrl.value.trim()
  if (!/^https?:\/\//i.test(u)) {
    appStore.showToast('请输入有效的 http/https 订阅地址', 'error')
    return
  }
  syncingSub.value = true
  try {
    const res = await window.cinebox.syncSubscription(u)
    await appStore.refreshSources()
    appStore.showToast(`同步完成：新增 ${res.added} 个采集源，当前共 ${res.total} 个`, 'success')
  } catch (err) {
    appStore.showToast((err as Error).message || '订阅同步失败', 'error')
  } finally {
    syncingSub.value = false
  }
}

async function refreshProxyStatus() {
  try {
    proxyInfo.value = await window.cinebox.getProxyStatus()
  } catch {
    proxyInfo.value = null
  }
}

async function clearLinesCache() {
  await window.cinebox.clearLineCache()
  appStore.showToast('已清理本地线路缓存', 'success')
}

async function clearDanmakuCache() {
  await window.cinebox.clearDanmakuCache()
  appStore.showToast('已清理弹幕内存缓存', 'success')
}

async function clearComicImageCache() {
  const bytes = await comicStore.clearComicImageCache()
  const mb = (bytes / 1024 / 1024).toFixed(1)
  appStore.showToast(bytes > 0 ? `已清理漫画图片缓存（释放 ${mb} MB）` : '已清理漫画图片缓存', 'success')
}

async function clearWatchHistory() {
  await appStore.clearHistory()
  appStore.showToast('已清空所有观看历史', 'success')
}

async function openDataDir() {
  await window.cinebox.openDataDir()
}

async function manualCheckUpdate() {
  checkingUpdate.value = true
  try {
    await appStore.checkUpdate(false)
  } finally {
    checkingUpdate.value = false
  }
}

function scrollToSection(id: string) {
  activeAnchor.value = id
  const el = document.getElementById(`sec-${id}`)
  if (el) {
    el.scrollIntoView({ behavior: 'smooth', block: 'start' })
  } else if (id === 'sourceHub') {
    openSourceHub(sourceHubTab.value)
  }
}

function onScroll() {
  const container = scrollContainer.value
  if (!container) return
  const top = container.scrollTop + 100
  for (let i = tocItems.length - 1; i >= 0; i--) {
    const el = document.getElementById(`sec-${tocItems[i].id}`)
    if (el && el.offsetTop <= top) {
      activeAnchor.value = tocItems[i].id
      break
    }
  }
}

watch(
  () => [route.query.section, route.query.tab],
  async ([sec, tab]) => {
    if (tab === 'comic' || tab === 'video') {
      sourceHubTab.value = tab
    }
    if (!isMobileApp && typeof sec === 'string' && sec && sec !== 'sourceHub') {
      await nextTick()
      scrollToSection(sec)
    }
  },
  { immediate: true }
)

onMounted(async () => {
  if (!appStore.settings) {
    await appStore.init()
  }
  comicStore.init()
  syncLocalRefsFromStore()
  refreshProxyStatus()
  if (!isMobileApp && typeof route.query.section === 'string' && route.query.section !== 'sourceHub') {
    await nextTick()
    scrollToSection(route.query.section)
  }
})
</script>

<template>
  <!-- 独立满高二级子视图：源与图源管理（PC 与移动端统一零双滚动条） -->
  <div v-if="isSourceHubMode" class="h-full flex flex-col bg-surface-bg overflow-hidden">
    <div
      class="shrink-0 px-4 md:px-7 py-2.5 border-b border-surface-border bg-surface-panel/90 flex items-center gap-3"
      :class="isMobileApp ? 'justify-center' : 'justify-between'"
    >
      <button
        v-if="!isMobileApp"
        type="button"
        class="h-8 px-3 rounded-full bg-surface-bg border border-surface-border hover:border-brand text-xs font-medium text-ink inline-flex items-center gap-1.5 transition cursor-pointer shrink-0"
        @click="closeSourceHub"
      >
        <ArrowLeft class="w-3.5 h-3.5" />
        <span>返回设置</span>
      </button>

      <div class="inline-flex items-center p-1 rounded-full bg-surface-subtle border border-surface-border/75">
        <button
          type="button"
          class="px-3.5 py-1 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer"
          :class="
            sourceHubTab === 'video'
              ? 'bg-brand text-white shadow-soft'
              : 'text-ink-muted hover:text-ink'
          "
          @click="sourceHubTab = 'video'"
        >
          <Film class="w-3.5 h-3.5" />
          <span>影视频源</span>
        </button>
        <button
          type="button"
          class="px-3.5 py-1 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer"
          :class="
            sourceHubTab === 'comic'
              ? 'bg-brand text-white shadow-soft'
              : 'text-ink-muted hover:text-ink'
          "
          @click="sourceHubTab = 'comic'"
        >
          <BookOpen class="w-3.5 h-3.5" />
          <span>漫画图源</span>
        </button>
      </div>
    </div>

    <div class="flex-1 min-h-0 overflow-hidden">
      <SourcesView v-if="sourceHubTab === 'video'" />
      <ComicSourcesView v-else />
    </div>
  </div>

  <!-- Android 移动端与平板：设置一级分类导航菜单（点进对应精简二级子页） -->
  <div v-else-if="s && isMobileMenu" class="h-full overflow-y-auto bg-surface-bg px-4 py-4">
    <div class="max-w-2xl mx-auto space-y-2.5 pb-10">
      <button
        v-for="group in mobileMenuGroups"
        :key="group.id"
        type="button"
        class="w-full flex items-center justify-between gap-3.5 px-4 py-3.5 rounded-2xl bg-surface-panel/85 border border-surface-border/75 active:bg-surface-hover/50 transition text-left"
        @click="openMobileSection(group.id)"
      >
        <div class="flex items-center gap-3.5 min-w-0">
          <div
            class="w-10 h-10 rounded-xl bg-brand-soft text-brand flex items-center justify-center shrink-0"
          >
            <component :is="group.icon" class="w-5 h-5" />
          </div>
          <div class="min-w-0">
            <p class="text-sm font-semibold text-ink">{{ group.label }}</p>
            <p class="text-[11px] text-ink-muted truncate mt-0.5">{{ group.desc }}</p>
          </div>
        </div>
        <ChevronRight class="w-4 h-4 text-ink-faint shrink-0" />
      </button>
    </div>
  </div>

  <!-- 桌面端全量设置页 / Android 二级子页 -->
  <div v-else-if="s" class="h-full flex bg-surface-bg overflow-hidden">
    <!-- 左侧主滚动区（纯白极简分组，B站桌面端同款清晰层级） -->
    <div
      ref="scrollContainer"
      class="flex-1 min-w-0 h-full overflow-y-auto px-4 md:px-8 lg:px-12 py-5 md:py-7 scroll-smooth"
      @scroll="onScroll"
    >
      <div :class="isMobileApp ? 'max-w-2xl mx-auto space-y-6 pb-12' : 'max-w-3xl space-y-10 pb-16'">
        <!-- 0. PC 桌面端最显眼第一屏：分开显示的影视频源与漫画图源管理入口（点击进各自二级菜单） -->
        <section v-if="!isMobileApp" id="sec-sourceHub" class="space-y-3.5">
          <div class="flex items-center justify-between pb-2 border-b border-surface-border">
            <h2 class="text-[16px] font-bold text-ink">源与图源管理</h2>
            <span class="text-xs text-ink-muted">点击卡片进入对应二级管理页</span>
          </div>

          <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
            <button
              type="button"
              class="group text-left rounded-2xl bg-surface-panel border border-surface-border/80 hover:border-brand p-4 flex items-center justify-between gap-3 shadow-soft transition cursor-pointer"
              @click="openSourceHub('video')"
            >
              <div class="flex items-center gap-3.5 min-w-0">
                <div class="w-11 h-11 rounded-2xl bg-brand-soft text-brand flex items-center justify-center shrink-0">
                  <Film class="w-5 h-5" />
                </div>
                <div class="min-w-0">
                  <p class="text-sm font-bold text-ink group-hover:text-brand transition">
                    影视频源与网页规则
                  </p>
                  <p class="text-xs text-ink-muted mt-0.5 truncate">
                    共启用 <strong class="text-ink">{{ totalVideoSourceCount }}</strong> 源（{{ enabledApiCount }} 采集 + {{ enabledWebRuleCount }} 网页）
                  </p>
                </div>
              </div>
              <div class="inline-flex items-center gap-1 text-xs font-semibold text-brand shrink-0">
                <span>管理</span>
                <ChevronRight class="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
              </div>
            </button>

            <button
              type="button"
              class="group text-left rounded-2xl bg-surface-panel border border-surface-border/80 hover:border-brand p-4 flex items-center justify-between gap-3 shadow-soft transition cursor-pointer"
              @click="openSourceHub('comic')"
            >
              <div class="flex items-center gap-3.5 min-w-0">
                <div class="w-11 h-11 rounded-2xl bg-teal-500/15 text-teal-600 dark:text-teal-300 flex items-center justify-center shrink-0">
                  <BookOpen class="w-5 h-5" />
                </div>
                <div class="min-w-0">
                  <p class="text-sm font-bold text-ink group-hover:text-brand transition">
                    漫画图源管理
                  </p>
                  <p class="text-xs text-ink-muted mt-0.5 truncate">
                    已启用 <strong class="text-ink">{{ enabledComicSourceCount }} / {{ comicStore.sources.length }}</strong> 源 · 测活 / 改域名 / 过盾
                  </p>
                </div>
              </div>
              <div class="inline-flex items-center gap-1 text-xs font-semibold text-brand shrink-0">
                <span>管理</span>
                <ChevronRight class="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
              </div>
            </button>
          </div>
        </section>

        <!-- 1. 播放设置 -->
        <section v-if="showSection('playback')" id="sec-playback" class="space-y-4">
          <div v-if="!isMobileApp" class="flex items-center justify-between pb-2 border-b border-surface-border">
            <h2 class="text-[16px] font-bold text-ink">播放设置</h2>
          </div>

          <div class="space-y-2.5">
            <!-- 开关卡片组 -->
            <div class="setting-row">
              <div>
                <p class="setting-title">自动续播</p>
                <p class="setting-desc">打开影片时自动跳转到上次观看位置</p>
              </div>
              <button
                type="button"
                class="toggle-btn"
                :class="s.autoResume ? 'toggle-on' : 'toggle-off'"
                @click="patch({ autoResume: !s.autoResume })"
              >
                <span class="toggle-knob" :class="s.autoResume ? 'translate-x-5' : 'translate-x-0.5'" />
              </button>
            </div>

            <div class="setting-row">
              <div>
                <p class="setting-title">自动连播下一集</p>
                <p class="setting-desc">当前剧集播放完毕或触发跳过片尾后自动续播下一集</p>
              </div>
              <button
                type="button"
                class="toggle-btn"
                :class="s.autoNextEpisode ? 'toggle-on' : 'toggle-off'"
                @click="patch({ autoNextEpisode: !s.autoNextEpisode })"
              >
                <span class="toggle-knob" :class="s.autoNextEpisode ? 'translate-x-5' : 'translate-x-0.5'" />
              </button>
            </div>

            <div class="setting-row">
              <div>
                <p class="setting-title">线路异常自动无缝切源</p>
                <p class="setting-desc">遇到播放失败或卡死时自动切至下一条高速线路并继承进度</p>
              </div>
              <button
                type="button"
                class="toggle-btn"
                :class="s.autoSwitchOnError ? 'toggle-on' : 'toggle-off'"
                @click="patch({ autoSwitchOnError: !s.autoSwitchOnError })"
              >
                <span class="toggle-knob" :class="s.autoSwitchOnError ? 'translate-x-5' : 'translate-x-0.5'" />
              </button>
            </div>

            <div class="setting-row">
              <div>
                <p class="setting-title">智能 HLS 广告过滤</p>
                <p class="setting-desc">通过本地流代理自动识别并剔除 m3u8 插播广告切片</p>
              </div>
              <button
                type="button"
                class="toggle-btn"
                :class="s.adFilterEnabled ? 'toggle-on' : 'toggle-off'"
                @click="patch({ adFilterEnabled: !s.adFilterEnabled })"
              >
                <span class="toggle-knob" :class="s.adFilterEnabled ? 'translate-x-5' : 'translate-x-0.5'" />
              </button>
            </div>

            <div class="setting-row">
              <div>
                <p class="setting-title">无痕观影模式</p>
                <p class="setting-desc">开启后不再写入本地观看历史记录</p>
              </div>
              <button
                type="button"
                class="toggle-btn"
                :class="s.incognitoMode ? 'toggle-on' : 'toggle-off'"
                @click="patch({ incognitoMode: !s.incognitoMode })"
              >
                <span class="toggle-knob" :class="s.incognitoMode ? 'translate-x-5' : 'translate-x-0.5'" />
              </button>
            </div>

            <!-- 滑块参数组 -->
            <div class="setting-slider-card">
              <div class="flex items-center justify-between">
                <div>
                  <p class="setting-title">默认倍速</p>
                  <p class="setting-desc">新开播影片时的初始播放速率</p>
                </div>
                <span class="value-pill">{{ s.defaultSpeed.toFixed(2).replace(/\.00$/, '.0') }}x</span>
              </div>
              <div class="flex flex-wrap items-center gap-1.5 pt-1">
                <button
                  v-for="v in speedSteps"
                  :key="v"
                  type="button"
                  class="step-chip"
                  :class="s.defaultSpeed === v ? 'step-chip-active' : 'step-chip-idle'"
                  @click="patch({ defaultSpeed: v })"
                >
                  {{ v }}x
                </button>
              </div>
            </div>

            <div class="setting-slider-card">
              <div class="flex items-center justify-between gap-2">
                <div class="min-w-0">
                  <p class="setting-title">长按倍速</p>
                  <p class="setting-desc">
                    {{
                      isMobileApp
                        ? '播放页长按屏幕任意处时的临时加速倍率，松手恢复'
                        : '播放页按住右方向键（→）时的临时加速倍率'
                    }}
                  </p>
                </div>
                <span class="value-pill">{{ (s.longPressSpeed || 2).toFixed(1) }}x</span>
              </div>
              <div class="flex flex-wrap items-center gap-1.5 pt-1">
                <button
                  v-for="v in longPressSteps"
                  :key="v"
                  type="button"
                  class="step-chip"
                  :class="(s.longPressSpeed || 2) === v ? 'step-chip-active' : 'step-chip-idle'"
                  @click="patch({ longPressSpeed: v })"
                >
                  {{ v.toFixed(1) }}x
                </button>
              </div>
            </div>

            <div class="setting-slider-card">
              <div class="flex items-center justify-between gap-2">
                <div class="min-w-0">
                  <p class="setting-title">{{ isMobileApp ? '快进 / 快退步长' : '方向键跳转时长' }}</p>
                  <p class="setting-desc">
                    {{
                      isMobileApp
                        ? '点按播放器快进 / 后退按钮单次跳转的秒数'
                        : '轻按左 / 右方向键单次快退与快进的秒数'
                    }}
                  </p>
                </div>
                <span class="value-pill">{{ s.seekStepSec || 10 }} 秒</span>
              </div>
              <div class="flex flex-wrap items-center gap-1.5 pt-1">
                <button
                  v-for="v in seekSteps"
                  :key="v"
                  type="button"
                  class="step-chip"
                  :class="(s.seekStepSec || 10) === v ? 'step-chip-active' : 'step-chip-idle'"
                  @click="patch({ seekStepSec: v })"
                >
                  {{ v }} 秒
                </button>
              </div>
            </div>

            <div class="setting-row">
              <div class="min-w-0">
                <p class="setting-title">全局默认跳过片头（秒）</p>
                <p class="setting-desc">当单部影片未单独配置片头时长时生效（设为 0 表示不跳过）</p>
              </div>
              <input
                :value="s.defaultSkipIntroSec || 0"
                type="number"
                min="0"
                max="300"
                class="w-24 h-8 px-3 rounded-lg bg-surface-bg border border-surface-border text-xs text-ink text-right font-mono focus:outline-none focus:border-brand shrink-0"
                @change="(e) => patch({ defaultSkipIntroSec: Math.max(0, Number((e.target as HTMLInputElement).value) || 0) })"
              />
            </div>

            <div v-if="!isMobileApp" class="setting-slider-card">
              <div class="flex items-center justify-between">
                <div>
                  <p class="setting-title">控制栏自动隐藏时间</p>
                  <p class="setting-desc">鼠标静止后播放器底部控制栏自动收起的停留秒数</p>
                </div>
                <span class="value-pill">{{ s.controlHideSec || 4 }} 秒</span>
              </div>
              <div class="flex flex-wrap items-center gap-1.5 pt-1">
                <button
                  v-for="v in hideSteps"
                  :key="v"
                  type="button"
                  class="step-chip"
                  :class="(s.controlHideSec || 4) === v ? 'step-chip-active' : 'step-chip-idle'"
                  @click="patch({ controlHideSec: v })"
                >
                  {{ v }} 秒
                </button>
              </div>
            </div>

            <div v-if="!isMobileApp" class="setting-row">
              <div>
                <p class="setting-title">默认视频画面比例</p>
                <p class="setting-desc">新开播视频的默认缩放比例</p>
              </div>
              <select
                :value="s.defaultAspectRatio || 'default'"
                class="h-8 px-3 rounded-lg bg-surface-bg border border-surface-border text-xs text-ink focus:outline-none focus:border-brand"
                @change="(e) => patch({ defaultAspectRatio: (e.target as HTMLSelectElement).value as AppSettings['defaultAspectRatio'] })"
              >
                <option value="default">自动（原始比例）</option>
                <option value="16:9">16:9 宽屏</option>
                <option value="4:3">4:3 经典</option>
                <option value="fill">铺满画面</option>
              </select>
            </div>

            <div v-if="!isMobileApp" class="setting-slider-card">
              <div class="flex items-center justify-between">
                <div>
                  <p class="setting-title">本地外部播放器路径</p>
                  <p class="setting-desc">配置 PotPlayer / MPV / VLC 可执行文件，播放页一键拉起</p>
                </div>
                <button
                  type="button"
                  class="px-3 py-1.5 rounded-lg bg-surface-bg border border-surface-border hover:border-brand text-xs text-ink transition cursor-pointer"
                  @click="pickExternalPlayer"
                >
                  浏览选择 .exe
                </button>
              </div>
              <input
                v-model="externalPlayerPath"
                type="text"
                placeholder="例如：C:\Program Files\DAUM\PotPlayer\PotPlayerMini64.exe"
                class="w-full h-8 px-3 rounded-lg bg-surface-bg border border-surface-border text-xs text-ink font-mono focus:outline-none focus:border-brand"
                @blur="patch({ externalPlayerPath: externalPlayerPath.trim() })"
              />
            </div>
          </div>
        </section>

        <!-- 2. 弹幕设置 -->
        <section v-if="showSection('danmaku')" id="sec-danmaku" class="space-y-4">
          <div class="flex items-center justify-between pb-2 border-b border-surface-border">
            <h2 class="text-[16px] font-bold text-ink">弹幕设置</h2>
            <button
              type="button"
              class="inline-flex items-center gap-1 text-xs text-ink-muted hover:text-brand transition cursor-pointer"
              @click="resetDanmakuDefaults"
            >
              <RotateCcw class="w-3.5 h-3.5" />
              恢复弹幕默认
            </button>
          </div>

          <!-- 常用国内直连弹幕源 -->
          <div class="space-y-3">
            <div class="space-y-2">
              <p class="text-xs font-semibold text-brand">国内弹幕源</p>
              <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div
                  v-for="ch in primaryDanmakuMeta"
                  :key="ch.id"
                  class="setting-row !py-3"
                >
                  <div class="min-w-0 pr-2">
                    <p class="setting-title">{{ ch.name }}</p>
                    <p class="setting-desc truncate">{{ ch.desc }}</p>
                  </div>
                  <button
                    type="button"
                    class="toggle-btn shrink-0"
                    :class="Boolean(s.danmakuSources?.[ch.id]) ? 'toggle-on' : 'toggle-off'"
                    @click="toggleDanmakuSource(ch.id)"
                  >
                    <span
                      class="toggle-knob"
                      :class="Boolean(s.danmakuSources?.[ch.id]) ? 'translate-x-5' : 'translate-x-0.5'"
                    />
                  </button>
                </div>
              </div>
            </div>

            <div v-if="!isMobileApp" class="space-y-2 pt-1">
              <p class="text-xs font-semibold text-ink-muted">扩展弹幕源</p>
              <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div
                  v-for="ch in extraDanmakuMeta"
                  :key="ch.id"
                  class="setting-row !py-3"
                >
                  <div class="min-w-0 pr-2">
                    <p class="setting-title">{{ ch.name }}</p>
                    <p class="setting-desc truncate">{{ ch.desc }}</p>
                  </div>
                  <button
                    type="button"
                    class="toggle-btn shrink-0"
                    :class="Boolean(s.danmakuSources?.[ch.id]) ? 'toggle-on' : 'toggle-off'"
                    @click="toggleDanmakuSource(ch.id)"
                  >
                    <span
                      class="toggle-knob"
                      :class="Boolean(s.danmakuSources?.[ch.id]) ? 'translate-x-5' : 'translate-x-0.5'"
                    />
                  </button>
                </div>
              </div>
            </div>

            <!-- 自定义弹幕接口配置 -->
            <div class="setting-slider-card">
              <div>
                <p class="setting-title">自定义弹幕接口</p>
                <p class="setting-desc">自建弹幕服务地址与密钥</p>
              </div>
              <div class="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <input
                  v-model="customDanmakuApi"
                  type="text"
                  placeholder="弹幕服务地址，如 http://127.0.0.1:9321"
                  class="sm:col-span-2 h-8 px-3 rounded-lg bg-surface-bg border border-surface-border text-xs text-ink font-mono focus:outline-none focus:border-brand"
                />
                <input
                  v-model="customDanmakuToken"
                  type="text"
                  placeholder="访问密钥（可选）"
                  class="h-8 px-3 rounded-lg bg-surface-bg border border-surface-border text-xs text-ink font-mono focus:outline-none focus:border-brand"
                />
              </div>
              <div class="flex justify-end">
                <button
                  type="button"
                  class="px-3.5 py-1.5 rounded-lg bg-brand hover:bg-brand-hover text-xs font-medium text-white transition cursor-pointer"
                  @click="saveCustomDanmakuConfig"
                >
                  保存弹幕接口
                </button>
              </div>
            </div>
          </div>

          <!-- 弹幕过滤与转换 -->
          <div class="space-y-2.5 pt-2">
            <p class="text-xs font-semibold text-brand">屏蔽与文本处理</p>

            <div class="setting-slider-card">
              <div class="flex items-center justify-between">
                <div>
                  <p class="setting-title">弹幕关键词屏蔽</p>
                  <p class="setting-desc">逗号分隔，命中任意词条的弹幕将自动隐藏</p>
                </div>
                <button
                  type="button"
                  class="px-3 py-1 rounded-lg bg-brand-soft text-brand text-xs font-medium hover:brightness-95 transition cursor-pointer"
                  @click="saveDanmakuBlockWords"
                >
                  保存屏蔽词
                </button>
              </div>
              <input
                v-model="danmakuBlockText"
                type="text"
                placeholder="例如：剧透, 广告, 刷屏"
                class="w-full h-8 px-3 rounded-lg bg-surface-bg border border-surface-border text-xs text-ink focus:outline-none focus:border-brand"
              />
            </div>

            <div class="setting-row">
              <div>
                <p class="setting-title">简繁转换</p>
                <p class="setting-desc">对弹幕文本进行实时繁简转换</p>
              </div>
              <select
                :value="s.danmakuConvertMode || 'none'"
                class="h-8 px-3 rounded-lg bg-surface-bg border border-surface-border text-xs text-ink focus:outline-none focus:border-brand"
                @change="(e) => patch({ danmakuConvertMode: (e.target as HTMLSelectElement).value as AppSettings['danmakuConvertMode'] })"
              >
                <option value="none">不转换</option>
                <option value="t2s">繁体转简体</option>
                <option value="s2t">简体转繁体</option>
              </select>
            </div>

            <div class="setting-row">
              <div>
                <p class="setting-title">弹幕去重</p>
                <p class="setting-desc">短时间内相同内容的刷屏弹幕自动合并为一条</p>
              </div>
              <button
                type="button"
                class="toggle-btn"
                :class="s.danmakuDedup ? 'toggle-on' : 'toggle-off'"
                @click="patch({ danmakuDedup: !s.danmakuDedup })"
              >
                <span class="toggle-knob" :class="s.danmakuDedup ? 'translate-x-5' : 'translate-x-0.5'" />
              </button>
            </div>
          </div>

          <!-- 弹幕显示与样式 -->
          <div class="space-y-2.5 pt-2">
            <p class="text-xs font-semibold text-brand">显示区域、运动与样式</p>

            <div class="setting-slider-card">
              <div class="flex items-center justify-between">
                <p class="setting-title">弹幕显示区域</p>
                <span class="value-pill">{{ s.danmakuAreaPercent ?? 80 }}%</span>
              </div>
              <div class="flex flex-wrap items-center gap-1.5 pt-1">
                <button
                  v-for="v in areaSteps"
                  :key="v"
                  type="button"
                  class="step-chip"
                  :class="(s.danmakuAreaPercent ?? 80) === v ? 'step-chip-active' : 'step-chip-idle'"
                  @click="patch({ danmakuAreaPercent: v, danmakuMarginBottom: `${100 - v}%` })"
                >
                  {{ v }}%
                </button>
              </div>
            </div>

            <div class="setting-slider-card">
              <div class="flex items-center justify-between gap-2">
                <div class="min-w-0">
                  <p class="setting-title">弹幕持续时间</p>
                  <p class="setting-desc">数值越小弹幕滚动越快，数值越大停留越久</p>
                </div>
                <span class="value-pill">{{ s.danmakuDurationSec ?? 8 }} 秒</span>
              </div>
              <div class="flex flex-wrap items-center gap-1.5 pt-1">
                <button
                  v-for="v in durationSteps"
                  :key="v"
                  type="button"
                  class="step-chip"
                  :class="(s.danmakuDurationSec ?? 8) === v ? 'step-chip-active' : 'step-chip-idle'"
                  @click="patch({ danmakuDurationSec: v, danmakuSpeed: v })"
                >
                  {{ v }} 秒
                </button>
              </div>
            </div>

            <div class="setting-slider-card">
              <div class="flex items-center justify-between">
                <p class="setting-title">弹幕行高</p>
                <span class="value-pill">{{ (s.danmakuLineHeight ?? 1.4).toFixed(1) }}</span>
              </div>
              <input
                :value="s.danmakuLineHeight ?? 1.4"
                type="range"
                min="1.0"
                max="2.2"
                step="0.1"
                class="w-full accent-brand cursor-pointer"
                @input="(e) => patch({ danmakuLineHeight: Number((e.target as HTMLInputElement).value) })"
              />
            </div>

            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div class="setting-row !py-3">
                <div>
                  <p class="setting-title">跟随视频倍速</p>
                  <p class="setting-desc">倍速播放时同步调整弹幕速度</p>
                </div>
                <button
                  type="button"
                  class="toggle-btn shrink-0"
                  :class="s.danmakuFollowSpeed ? 'toggle-on' : 'toggle-off'"
                  @click="patch({ danmakuFollowSpeed: !s.danmakuFollowSpeed })"
                >
                  <span class="toggle-knob" :class="s.danmakuFollowSpeed ? 'translate-x-5' : 'translate-x-0.5'" />
                </button>
              </div>

              <div class="setting-row !py-3">
                <div>
                  <p class="setting-title">海量弹幕叠加</p>
                  <p class="setting-desc">弹幕过多时允许叠加绘制</p>
                </div>
                <button
                  type="button"
                  class="toggle-btn shrink-0"
                  :class="s.danmakuMassiveMode ? 'toggle-on' : 'toggle-off'"
                  @click="patch({ danmakuMassiveMode: !s.danmakuMassiveMode, danmakuAntiOverlap: s.danmakuMassiveMode })"
                >
                  <span class="toggle-knob" :class="s.danmakuMassiveMode ? 'translate-x-5' : 'translate-x-0.5'" />
                </button>
              </div>

              <div class="setting-row !py-3">
                <p class="setting-title">顶部弹幕</p>
                <button
                  type="button"
                  class="toggle-btn shrink-0"
                  :class="s.danmakuShowTop ? 'toggle-on' : 'toggle-off'"
                  @click="patch({ danmakuShowTop: !s.danmakuShowTop })"
                >
                  <span class="toggle-knob" :class="s.danmakuShowTop ? 'translate-x-5' : 'translate-x-0.5'" />
                </button>
              </div>

              <div class="setting-row !py-3">
                <p class="setting-title">底部弹幕</p>
                <button
                  type="button"
                  class="toggle-btn shrink-0"
                  :class="s.danmakuShowBottom ? 'toggle-on' : 'toggle-off'"
                  @click="patch({ danmakuShowBottom: !s.danmakuShowBottom })"
                >
                  <span class="toggle-knob" :class="s.danmakuShowBottom ? 'translate-x-5' : 'translate-x-0.5'" />
                </button>
              </div>

              <div class="setting-row !py-3">
                <p class="setting-title">滚动弹幕</p>
                <button
                  type="button"
                  class="toggle-btn shrink-0"
                  :class="s.danmakuShowScroll ? 'toggle-on' : 'toggle-off'"
                  @click="patch({ danmakuShowScroll: !s.danmakuShowScroll })"
                >
                  <span class="toggle-knob" :class="s.danmakuShowScroll ? 'translate-x-5' : 'translate-x-0.5'" />
                </button>
              </div>

              <div class="setting-row !py-3">
                <p class="setting-title">彩色弹幕</p>
                <button
                  type="button"
                  class="toggle-btn shrink-0"
                  :class="s.danmakuColorEnabled ? 'toggle-on' : 'toggle-off'"
                  @click="patch({ danmakuColorEnabled: !s.danmakuColorEnabled })"
                >
                  <span class="toggle-knob" :class="s.danmakuColorEnabled ? 'translate-x-5' : 'translate-x-0.5'" />
                </button>
              </div>
            </div>

            <div class="setting-row">
              <div>
                <p class="setting-title">弹幕描边</p>
                <p class="setting-desc">在亮色画面下提升文字可读性</p>
              </div>
              <button
                type="button"
                class="toggle-btn"
                :class="s.danmakuStroke ? 'toggle-on' : 'toggle-off'"
                @click="patch({ danmakuStroke: !s.danmakuStroke })"
              >
                <span class="toggle-knob" :class="s.danmakuStroke ? 'translate-x-5' : 'translate-x-0.5'" />
              </button>
            </div>

            <div v-if="s.danmakuStroke" class="setting-slider-card">
              <div class="flex items-center justify-between">
                <p class="setting-title">描边粗细</p>
                <span class="value-pill">{{ (s.danmakuStrokeWidth ?? 1.5).toFixed(1) }}</span>
              </div>
              <input
                :value="s.danmakuStrokeWidth ?? 1.5"
                type="range"
                min="0.5"
                max="3.0"
                step="0.25"
                class="w-full accent-brand cursor-pointer"
                @input="(e) => patch({ danmakuStrokeWidth: Number((e.target as HTMLInputElement).value) })"
              />
            </div>

            <div class="setting-slider-card">
              <div class="flex items-center justify-between">
                <p class="setting-title">字体大小</p>
                <span class="value-pill">{{ s.danmakuFontSize }} px</span>
              </div>
              <input
                :value="s.danmakuFontSize"
                type="range"
                min="14"
                max="36"
                step="1"
                class="w-full accent-brand cursor-pointer"
                @input="(e) => patch({ danmakuFontSize: Number((e.target as HTMLInputElement).value) })"
              />
            </div>

            <div class="setting-slider-card">
              <div class="flex items-center justify-between">
                <p class="setting-title">字体字重</p>
                <span class="value-pill">{{ s.danmakuFontWeight ?? 600 }}</span>
              </div>
              <div class="flex flex-wrap items-center gap-1.5 pt-1">
                <button
                  v-for="v in fontWeightSteps"
                  :key="v"
                  type="button"
                  class="step-chip"
                  :class="(s.danmakuFontWeight ?? 600) === v ? 'step-chip-active' : 'step-chip-idle'"
                  @click="patch({ danmakuFontWeight: v })"
                >
                  {{ v }}
                </button>
              </div>
            </div>

            <div class="setting-slider-card">
              <div class="flex items-center justify-between">
                <p class="setting-title">弹幕不透明度</p>
                <span class="value-pill">{{ Math.round((s.danmakuOpacity ?? 0.85) * 100) }}%</span>
              </div>
              <input
                :value="s.danmakuOpacity ?? 0.85"
                type="range"
                min="0.2"
                max="1.0"
                step="0.05"
                class="w-full accent-brand cursor-pointer"
                @input="(e) => patch({ danmakuOpacity: Number((e.target as HTMLInputElement).value) })"
              />
            </div>
          </div>
        </section>

        <!-- 3. 快捷键说明（仅 PC 桌面端显示） -->
        <section v-if="!isMobileApp" id="sec-shortcuts" class="space-y-4">
          <div class="pb-2 border-b border-surface-border">
            <h2 class="text-[16px] font-bold text-ink">快捷键说明</h2>
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
            <div class="setting-row !py-3">
              <span class="text-ink">播放 / 暂停</span>
              <kbd class="kbd-badge">Space</kbd>
            </div>
            <div class="setting-row !py-3">
              <span class="text-ink">快退 / 快进 {{ s.seekStepSec || 10 }} 秒</span>
              <kbd class="kbd-badge">← / →</kbd>
            </div>
            <div class="setting-row !py-3">
              <span class="text-ink">临时 {{ (s.longPressSpeed || 2).toFixed(1) }}x 倍速</span>
              <kbd class="kbd-badge">长按 →</kbd>
            </div>
            <div class="setting-row !py-3">
              <span class="text-ink">音量增减</span>
              <kbd class="kbd-badge">↑ / ↓</kbd>
            </div>
            <div class="setting-row !py-3">
              <span class="text-ink">进入 / 退出全屏</span>
              <kbd class="kbd-badge">F</kbd>
            </div>
          </div>
        </section>

        <!-- 4. 片源与过滤 -->
        <section v-if="showSection('sources')" id="sec-sources" class="space-y-4">
          <div v-if="!isMobileApp" class="pb-2 border-b border-surface-border">
            <h2 class="text-[16px] font-bold text-ink">片源与过滤</h2>
          </div>

          <div class="space-y-2.5">
            <div class="setting-row">
              <div>
                <p class="setting-title">纯净内容过滤</p>
                <p class="setting-desc">自动屏蔽低质擦边分类、解说与预告片</p>
              </div>
              <button
                type="button"
                class="toggle-btn"
                :class="s.pureFilter ? 'toggle-on' : 'toggle-off'"
                @click="patch({ pureFilter: !s.pureFilter })"
              >
                <span class="toggle-knob" :class="s.pureFilter ? 'translate-x-5' : 'translate-x-0.5'" />
              </button>
            </div>

            <div class="setting-row">
              <div>
                <p class="setting-title">启用需代理海外片源</p>
                <p class="setting-desc">无代理时建议关闭</p>
              </div>
              <button
                type="button"
                class="toggle-btn"
                :class="s.showProxySources ? 'toggle-on' : 'toggle-off'"
                @click="patch({ showProxySources: !s.showProxySources })"
              >
                <span class="toggle-knob" :class="s.showProxySources ? 'translate-x-5' : 'translate-x-0.5'" />
              </button>
            </div>

            <div class="setting-slider-card">
              <div class="flex items-center justify-between">
                <p class="setting-title">影片屏蔽关键词</p>
                <button
                  type="button"
                  class="px-3 py-1 rounded-lg bg-brand-soft text-brand text-xs font-medium hover:brightness-95 transition cursor-pointer"
                  @click="saveBlockedKeywords"
                >
                  保存
                </button>
              </div>
              <textarea
                v-model="blockedKeywordsText"
                rows="2"
                class="w-full p-2.5 rounded-lg bg-surface-bg border border-surface-border text-xs text-ink focus:outline-none focus:border-brand"
              />
            </div>

            <div class="setting-slider-card">
              <div>
                <p class="setting-title">远端采集源订阅同步</p>
                <p class="setting-desc">填入 JSON 订阅地址，一键合并新采集源</p>
              </div>
              <div class="flex gap-2">
                <input
                  v-model="subscriptionUrl"
                  type="text"
                  placeholder="https://example.com/sources.json"
                  class="flex-1 h-8 px-3 rounded-lg bg-surface-bg border border-surface-border text-xs text-ink font-mono focus:outline-none focus:border-brand"
                />
                <button
                  type="button"
                  :disabled="syncingSub"
                  class="inline-flex items-center gap-1.5 px-3.5 h-8 rounded-lg bg-brand hover:bg-brand-hover text-xs font-medium text-white transition disabled:opacity-50 cursor-pointer"
                  @click="syncSubscription"
                >
                  <Loader2 v-if="syncingSub" class="w-3.5 h-3.5 animate-spin" />
                  <span>同步</span>
                </button>
              </div>
            </div>
          </div>
        </section>

        <!-- 5. 外观与网络 -->
        <section v-if="showSection('appearance')" id="sec-appearance" class="space-y-4">
          <div v-if="!isMobileApp" class="pb-2 border-b border-surface-border">
            <h2 class="text-[16px] font-bold text-ink">外观与网络</h2>
          </div>

          <div class="space-y-2.5">
            <div class="setting-row">
              <div>
                <p class="setting-title">主界面颜色模式</p>
                <p class="setting-desc">支持纯白浅色模式与深炭黑暗色模式实时切换</p>
              </div>
              <select
                :value="s.themeMode"
                class="h-8 px-3 rounded-lg bg-surface-bg border border-surface-border text-xs text-ink focus:outline-none focus:border-brand"
                @change="(e) => patch({ themeMode: (e.target as HTMLSelectElement).value as AppSettings['themeMode'] })"
              >
                <option value="light">纯白浅色模式</option>
                <option value="dark">深色护眼模式</option>
              </select>
            </div>

            <div class="setting-row">
              <div>
                <p class="setting-title">禁用界面过渡动画</p>
                <p class="setting-desc">关闭悬停与切页动效，低配设备更顺滑</p>
              </div>
              <button
                type="button"
                class="toggle-btn"
                :class="s.disableAnimations ? 'toggle-on' : 'toggle-off'"
                @click="patch({ disableAnimations: !s.disableAnimations })"
              >
                <span class="toggle-knob" :class="s.disableAnimations ? 'translate-x-5' : 'translate-x-0.5'" />
              </button>
            </div>

            <div class="setting-slider-card">
              <div class="flex items-center justify-between">
                <div>
                  <p class="setting-title">网络代理模式</p>
                  <p class="setting-desc">
                    {{
                      proxyInfo?.enabled
                        ? `当前已生效：${proxyInfo.proxyUrl}（${proxyInfo.source}）`
                        : '当前为直连模式，未启用代理'
                    }}
                  </p>
                </div>
                <select
                  :value="s.proxyMode"
                  class="h-8 px-3 rounded-lg bg-surface-bg border border-surface-border text-xs text-ink focus:outline-none focus:border-brand"
                  @change="async (e) => { await patch({ proxyMode: (e.target as HTMLSelectElement).value as AppSettings['proxyMode'] }); refreshProxyStatus() }"
                >
                  <option value="auto">自动检测系统代理</option>
                  <option value="manual">手动指定代理</option>
                  <option value="off">始终直连</option>
                </select>
              </div>

              <div v-if="s.proxyMode === 'manual'" class="flex gap-2">
                <input
                  v-model="manualProxyUrl"
                  type="text"
                  placeholder="http://127.0.0.1:7890"
                  class="flex-1 h-8 px-3 rounded-lg bg-surface-bg border border-surface-border text-xs text-ink font-mono focus:outline-none focus:border-brand"
                />
                <button
                  type="button"
                  class="px-3.5 h-8 rounded-lg bg-brand text-xs text-white cursor-pointer"
                  @click="async () => { await patch({ manualProxyUrl: manualProxyUrl.trim() }, '手动代理已保存'); refreshProxyStatus() }"
                >
                  保存
                </button>
              </div>
            </div>

            <div class="setting-slider-card">
              <div>
                <p class="setting-title">GitHub 更新加速前缀</p>
                <p class="setting-desc">留空使用官方地址</p>
              </div>
              <div class="flex gap-2">
                <input
                  v-model="githubProxyPrefix"
                  type="text"
                  placeholder="例如：https://ghfast.top/"
                  class="flex-1 h-8 px-3 rounded-lg bg-surface-bg border border-surface-border text-xs text-ink font-mono focus:outline-none focus:border-brand"
                />
                <button
                  type="button"
                  class="px-3.5 h-8 rounded-lg bg-surface-bg border border-surface-border hover:border-brand text-xs text-ink cursor-pointer"
                  @click="patch({ githubProxyPrefix: githubProxyPrefix.trim() }, '更新加速前缀已保存')"
                >
                  保存
                </button>
              </div>
            </div>
          </div>
        </section>

        <!-- 5.5 同步设置（WebDAV 多设备同步） -->
        <section v-if="showSection('sync')" id="sec-sync" class="space-y-4">
          <div v-if="!isMobileApp" class="pb-2 border-b border-surface-border">
            <h2 class="text-[16px] font-bold text-ink">同步设置</h2>
          </div>
          <WebDavSettings />
        </section>

        <!-- 6. 存储与更新 -->
        <section v-if="showSection('storage')" id="sec-storage" class="space-y-4">
          <div v-if="!isMobileApp" class="pb-2 border-b border-surface-border">
            <h2 class="text-[16px] font-bold text-ink">存储与更新</h2>
          </div>

          <div class="space-y-2.5">
            <!-- PC 端专属：自定义离线缓存保存目录（防塞满 C 盘，自动隔离迁移） -->
            <div v-if="!isMobileApp" class="setting-row">
              <div class="min-w-0 pr-3">
                <p class="setting-title">离线缓存保存目录</p>
                <p class="setting-desc font-mono truncate">
                  {{ offlineStore.stats.offlineRootDir || s.offlineDownloadDir || '默认用户数据目录' }}
                </p>
              </div>
              <div class="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  :disabled="offlineStore.migratingDir"
                  class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-brand-soft hover:bg-brand text-brand hover:text-white text-xs font-semibold transition cursor-pointer disabled:opacity-55"
                  @click="offlineStore.pickAndChangeDir()"
                >
                  <Loader2 v-if="offlineStore.migratingDir" class="w-3.5 h-3.5 animate-spin" />
                  <FolderOpen v-else class="w-3.5 h-3.5" />
                  <span>{{ offlineStore.migratingDir ? '迁移中...' : '更改目录' }}</span>
                </button>
                <button
                  type="button"
                  class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-surface-bg border border-surface-border hover:border-brand text-xs text-ink transition cursor-pointer"
                  @click="openOfflineDir"
                >
                  打开目录
                </button>
              </div>
            </div>

            <div class="setting-row">
              <div>
                <p class="setting-title">启动时自动检查新版本</p>
                <p class="setting-desc">当前版本 v{{ appStore.version }}</p>
              </div>
              <div class="flex items-center gap-3">
                <button
                  type="button"
                  :disabled="checkingUpdate"
                  class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-surface-bg border border-surface-border hover:border-brand text-xs text-ink transition cursor-pointer"
                  @click="manualCheckUpdate"
                >
                  <RefreshCw class="w-3.5 h-3.5" :class="{ 'animate-spin text-brand': checkingUpdate }" />
                  检查更新
                </button>
                <button
                  type="button"
                  class="toggle-btn"
                  :class="s.autoCheckUpdate ? 'toggle-on' : 'toggle-off'"
                  @click="patch({ autoCheckUpdate: !s.autoCheckUpdate })"
                >
                  <span class="toggle-knob" :class="s.autoCheckUpdate ? 'translate-x-5' : 'translate-x-0.5'" />
                </button>
              </div>
            </div>

            <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <button
                type="button"
                class="action-card"
                @click="clearLinesCache"
              >
                <RefreshCw class="w-4 h-4 text-brand" />
                <span>清理线路缓存</span>
              </button>
              <button
                type="button"
                class="action-card"
                @click="clearDanmakuCache"
              >
                <MessageSquare class="w-4 h-4 text-brand" />
                <span>清理弹幕缓存</span>
              </button>
              <button
                type="button"
                class="action-card"
                @click="clearComicImageCache"
              >
                <BookOpen class="w-4 h-4 text-brand" />
                <span>清理漫画缓存</span>
              </button>
              <button
                type="button"
                class="action-card hover:!border-rose-400"
                @click="clearWatchHistory"
              >
                <Trash2 class="w-4 h-4 text-rose-500" />
                <span>清空观看历史</span>
              </button>
              <button
                v-if="!isMobileApp"
                type="button"
                class="action-card"
                @click="openDataDir"
              >
                <FolderOpen class="w-4 h-4 text-brand" />
                <span>打开数据目录</span>
              </button>
            </div>
          </div>
        </section>

        <!-- 7. 关于 -->
        <section v-if="showSection('about')" id="sec-about" class="space-y-3">
          <div v-if="!isMobileApp" class="pb-2 border-b border-surface-border">
            <h2 class="text-[16px] font-bold text-ink">关于 CineBox</h2>
          </div>
          <div class="rounded-xl bg-surface-panel p-4 space-y-2 text-xs text-ink-muted">
            <div class="flex items-center gap-2 text-ink font-semibold text-sm">
              <CheckCircle2 class="w-4 h-4 text-brand" />
              <span>CineBox {{ isMobileApp ? '移动聚合影院' : '桌面聚合影院' }} v{{ appStore.version }}</span>
              <span v-if="!isMobileApp" class="px-2 py-0.5 rounded bg-brand-soft text-brand text-[10px]">
                {{ appStore.isPortable ? '便携版' : '安装版' }}
              </span>
            </div>
            <p v-if="!isMobileApp" class="flex items-center gap-1.5">
              <Monitor class="w-3.5 h-3.5 shrink-0" />
              <span>数据目录：{{ appStore.dataDir || '-' }}</span>
            </p>
          </div>
        </section>
      </div>
    </div>

    <!-- 右侧悬浮目录锚点（仅 PC 桌面端显示） -->
    <aside v-if="!isMobileApp" class="hidden md:flex w-44 shrink-0 flex-col pt-8 pr-6 pl-2 select-none">
      <nav class="sticky top-6 space-y-1">
        <button
          v-for="item in tocItems"
          :key="item.id"
          type="button"
          class="relative w-full text-left pl-4 py-2 text-[13px] transition cursor-pointer"
          :class="
            activeAnchor === item.id
              ? 'text-brand font-semibold'
              : 'text-ink-muted hover:text-ink'
          "
          @click="scrollToSection(item.id)"
        >
          <span
            v-if="activeAnchor === item.id"
            class="absolute left-0 top-1/2 -translate-y-1/2 w-[3px] h-4 rounded-full bg-brand"
          />
          {{ item.label }}
        </button>
      </nav>
    </aside>
  </div>
</template>

<style scoped>
.setting-row {
  @apply flex items-center justify-between gap-4 px-4 py-3.5 rounded-xl bg-surface-panel/75 border border-surface-border/70 transition;
}
.setting-slider-card {
  @apply flex flex-col gap-2.5 px-4 py-3.5 rounded-xl bg-surface-panel/75 border border-surface-border/70 transition;
}
.setting-title {
  @apply text-[13px] font-medium text-ink;
}
.setting-desc {
  @apply text-[11px] text-ink-faint mt-0.5;
}
.value-pill {
  @apply px-2.5 py-0.5 rounded-md bg-brand-soft text-brand text-xs font-mono font-semibold shrink-0;
}
.toggle-btn {
  @apply relative w-10 h-5 rounded-full transition-colors duration-200 cursor-pointer shrink-0;
}
.toggle-on {
  @apply bg-brand;
}
.toggle-off {
  @apply bg-ink-faint/30;
}
.toggle-knob {
  @apply block w-4 h-4 rounded-full bg-white shadow transition-transform duration-200;
}
.step-chip {
  @apply px-2.5 py-1 rounded-md text-xs font-mono whitespace-nowrap shrink-0 transition cursor-pointer;
}
.step-chip-active {
  @apply bg-brand text-white font-semibold shadow-sm;
}
.step-chip-idle {
  @apply bg-surface-bg border border-surface-border text-ink-muted hover:text-ink hover:border-brand/40;
}
.kbd-badge {
  @apply px-2.5 py-0.5 rounded-md bg-surface-bg border border-surface-border text-[11px] font-mono text-ink-muted;
}
.action-card {
  @apply flex flex-col items-center justify-center gap-1.5 py-3 px-2 rounded-xl bg-surface-panel/75 border border-surface-border/80 hover:border-brand/50 text-xs text-ink transition cursor-pointer;
}
</style>
