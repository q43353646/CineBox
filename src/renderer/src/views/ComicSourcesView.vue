<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import {
  Activity,
  CheckCircle2,
  Globe,
  Loader2,
  Pencil,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Wifi,
  XCircle
} from 'lucide-vue-next'
import type { ComicSourceMeta } from '@shared/types'
import { isMobileApp } from '../bridge/env'
import { useAppStore } from '../stores/appStore'
import { useComicStore } from '../stores/comicStore'

const appStore = useAppStore()
const comicStore = useComicStore()

const testingAll = ref(false)
const testingId = ref('')
const editingId = ref('')
const domainDraft = ref('')

const directSources = computed(() => comicStore.directSources)
const proxySources = computed(() => comicStore.proxySources)
const enabledCount = computed(() => comicStore.enabledSources.length)

const regionLabels: Record<string, string> = {
  cn: '国漫',
  jp: '日漫',
  kr: '韩漫',
  other: '综合'
}

async function testOne(src: ComicSourceMeta) {
  testingId.value = src.id
  try {
    const res = await comicStore.testOneSource(src.id)
    if (res?.status === 'ok') {
      appStore.showToast(`${src.name} 正常 (${res.latencyMs}ms)`, 'success')
    } else if (res?.status === 'cf') {
      appStore.showToast(`${src.name} 触发人机验证，可点击「过盾」`, 'error')
    } else {
      appStore.showToast(`${src.name} 异常：${res?.lastError || '连接失败'}`, 'error')
    }
  } finally {
    testingId.value = ''
  }
}

async function testAll(onlyProxy?: boolean) {
  if (testingAll.value) return
  testingAll.value = true
  try {
    await comicStore.testAllSources(onlyProxy)
    appStore.showToast('图源测活完成', 'success')
  } finally {
    testingAll.value = false
  }
}

function startEditDomain(src: ComicSourceMeta) {
  if (editingId.value === src.id) {
    editingId.value = ''
    return
  }
  editingId.value = src.id
  domainDraft.value = src.customBaseUrl || src.defaultBaseUrl
}

async function saveDomain(src: ComicSourceMeta) {
  const val = domainDraft.value.trim()
  if (val && !/^https?:\/\//i.test(val)) {
    appStore.showToast('域名需以 http:// 或 https:// 开头', 'error')
    return
  }
  await comicStore.setSourceCustomDomain(src.id, val)
  editingId.value = ''
  appStore.showToast(`${src.name} 域名已更新`, 'success')
}

async function resetDomain(src: ComicSourceMeta) {
  await comicStore.setSourceCustomDomain(src.id, '')
  editingId.value = ''
  appStore.showToast(`${src.name} 已恢复默认域名`, 'success')
}

async function openBypass(src: ComicSourceMeta) {
  const target = src.customBaseUrl || src.defaultBaseUrl
  const res = await comicStore.openBypassForUrl(target)
  if (res.ok) {
    await testOne(src)
  }
}

onMounted(() => {
  comicStore.init()
})
</script>

<template>
  <div
    class="h-full overflow-y-auto bg-surface-bg"
    :class="isMobileApp ? 'px-3 py-3 space-y-4' : 'px-5 md:px-8 py-5 space-y-6'"
  >
    <!-- 顶部概览卡片 -->
    <section
      class="rounded-3xl bg-surface-panel border border-surface-border/80 p-4 sm:p-5 flex flex-wrap items-center justify-between gap-4 shadow-soft"
    >
      <div class="space-y-1">
        <div class="flex items-center gap-2">
          <h2 class="text-base font-bold text-ink">内置精选漫画图源</h2>
          <span class="px-2.5 py-0.5 rounded-full bg-brand-soft text-brand text-[11px] font-semibold">
            纯净无 18+
          </span>
        </div>
        <p class="text-xs text-ink-muted">
          已启用 {{ enabledCount }} / {{ comicStore.sources.length }} 个图源 · 仅内置经实测验证的正规国漫、日漫、韩漫源，支持单源自定义防失联域名与交互式过盾。
        </p>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <button
          type="button"
          :disabled="testingAll"
          class="h-9 px-4 rounded-full bg-brand hover:bg-brand-hover text-white text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer disabled:opacity-60"
          @click="testAll(false)"
        >
          <Loader2 v-if="testingAll" class="w-3.5 h-3.5 animate-spin" />
          <Activity v-else class="w-3.5 h-3.5" />
          <span>测活直连源</span>
        </button>
        <button
          type="button"
          :disabled="testingAll"
          class="h-9 px-3.5 rounded-full bg-surface-subtle hover:bg-surface-hover text-ink text-xs font-medium inline-flex items-center gap-1.5 transition cursor-pointer disabled:opacity-60"
          @click="testAll()"
        >
          <span>全部测活</span>
        </button>
      </div>
    </section>

    <!-- 分组 1：国内直连主力源 -->
    <section class="space-y-3">
      <div class="flex items-center gap-2 px-1">
        <Wifi class="w-4 h-4 text-brand" />
        <h3 class="text-sm font-bold text-ink">国内直连主力源（免代理 · 默认启用）</h3>
        <span class="text-xs text-ink-faint">{{ directSources.length }} 个</span>
      </div>

      <div class="grid grid-cols-1 lg:grid-cols-2 gap-3">
        <div
          v-for="src in directSources"
          :key="src.id"
          class="rounded-2xl bg-surface-panel border border-surface-border/75 p-4 space-y-3 shadow-soft"
        >
          <div class="flex items-start justify-between gap-3">
            <div class="min-w-0 flex-1 space-y-1">
              <div class="flex flex-wrap items-center gap-1.5">
                <span class="text-sm font-bold text-ink">{{ src.name }}</span>
                <span
                  v-for="r in src.regions"
                  :key="r"
                  class="px-1.5 py-0.5 rounded bg-brand-soft/75 text-brand text-[10px] font-medium"
                >
                  {{ regionLabels[r] || r }}
                </span>

                <!-- 测活状态 -->
                <span
                  v-if="src.status === 'ok'"
                  class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 text-[10.5px] font-medium"
                >
                  <CheckCircle2 class="w-3 h-3" />
                  {{ src.latencyMs }}ms
                </span>
                <span
                  v-else-if="src.status === 'cf'"
                  class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-300 text-[10.5px] font-medium"
                >
                  <ShieldAlert class="w-3 h-3" />
                  需过盾
                </span>
                <span
                  v-else-if="src.status === 'error'"
                  class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-red-500/15 text-red-500 text-[10.5px] font-medium"
                >
                  <XCircle class="w-3 h-3" />
                  异常
                </span>
              </div>
              <p class="text-xs text-ink-muted leading-relaxed">{{ src.description }}</p>
              <p class="text-[11px] text-ink-faint truncate font-mono">
                {{ src.customBaseUrl || src.defaultBaseUrl }}
                <span v-if="src.customBaseUrl" class="text-brand ml-1">(自定义域名)</span>
              </p>
            </div>

            <!-- 启用开关 -->
            <!-- 真正的圆点滑动开关 -->
            <button
              type="button"
              role="switch"
              :aria-checked="src.enabled"
              class="relative inline-flex items-center w-12 h-6 rounded-full p-0.5 transition-colors duration-200 shrink-0 cursor-pointer border"
              :class="
                src.enabled
                  ? 'bg-brand border-brand'
                  : 'bg-surface-subtle border-surface-border dark:bg-white/15'
              "
              @click="comicStore.toggleSourceEnabled(src.id, !src.enabled)"
            >
              <span
                class="inline-block w-5 h-5 rounded-full bg-white shadow-md transition-transform duration-200"
                :class="src.enabled ? 'translate-x-5' : 'translate-x-0'"
              />
            </button>
          </div>

          <div class="flex flex-wrap items-center gap-2 pt-1 border-t border-surface-border/50">
            <button
              type="button"
              :disabled="testingId === src.id"
              class="px-3 py-1 rounded-full bg-surface-subtle hover:bg-brand-soft hover:text-brand text-[11.5px] text-ink-muted inline-flex items-center gap-1 transition cursor-pointer"
              @click="testOne(src)"
            >
              <Loader2 v-if="testingId === src.id" class="w-3 h-3 animate-spin" />
              <Activity v-else class="w-3 h-3" />
              <span>测活</span>
            </button>

            <button
              type="button"
              class="px-3 py-1 rounded-full bg-surface-subtle hover:bg-brand-soft hover:text-brand text-[11.5px] text-ink-muted inline-flex items-center gap-1 transition cursor-pointer"
              @click="startEditDomain(src)"
            >
              <Pencil class="w-3 h-3" />
              <span>改域名</span>
            </button>

            <button
              type="button"
              class="px-3 py-1 rounded-full bg-surface-subtle hover:bg-brand-soft hover:text-brand text-[11.5px] text-ink-muted inline-flex items-center gap-1 transition cursor-pointer"
              @click="openBypass(src)"
            >
              <ShieldCheck class="w-3 h-3" />
              <span>过盾</span>
            </button>
          </div>

          <!-- 改域名折叠表单 -->
          <div v-if="editingId === src.id" class="flex items-center gap-2 pt-1">
            <input
              v-model="domainDraft"
              type="text"
              :placeholder="src.defaultBaseUrl"
              class="flex-1 h-8 px-3 rounded-xl bg-surface-bg border border-surface-border text-xs text-ink outline-none focus:border-brand font-mono"
            />
            <button
              type="button"
              class="h-8 px-3 rounded-xl bg-brand text-white text-xs font-semibold cursor-pointer"
              @click="saveDomain(src)"
            >
              保存
            </button>
            <button
              v-if="src.customBaseUrl"
              type="button"
              title="恢复默认"
              class="h-8 w-8 rounded-xl bg-surface-subtle text-ink-muted hover:text-ink flex items-center justify-center cursor-pointer"
              @click="resetDomain(src)"
            >
              <RotateCcw class="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>
    </section>

    <!-- 分组 2：海外精品源（需代理） -->
    <section class="space-y-3 pb-4">
      <div class="flex flex-wrap items-center justify-between gap-2 px-1">
        <div class="flex items-center gap-2">
          <Globe class="w-4 h-4 text-amber-500" />
          <h3 class="text-sm font-bold text-ink">海外精品源（需代理 · 默认关闭按需启用）</h3>
          <span class="text-xs text-ink-faint">{{ proxySources.length }} 个</span>
        </div>
        <span class="text-[11px] text-ink-faint">自动复用「设置 → 外观与网络」中的代理配置</span>
      </div>

      <div class="grid grid-cols-1 lg:grid-cols-2 gap-3">
        <div
          v-for="src in proxySources"
          :key="src.id"
          class="rounded-2xl bg-surface-panel border border-surface-border/75 p-4 space-y-3 shadow-soft"
        >
          <div class="flex items-start justify-between gap-3">
            <div class="min-w-0 flex-1 space-y-1">
              <div class="flex flex-wrap items-center gap-1.5">
                <span class="text-sm font-bold text-ink">{{ src.name }}</span>
                <span class="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-600 dark:text-amber-300 text-[10px] font-semibold">
                  需代理
                </span>
                <span
                  v-for="r in src.regions"
                  :key="r"
                  class="px-1.5 py-0.5 rounded bg-surface-subtle text-ink-muted text-[10px] font-medium"
                >
                  {{ regionLabels[r] || r }}
                </span>

                <span
                  v-if="src.status === 'ok'"
                  class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 text-[10.5px] font-medium"
                >
                  <CheckCircle2 class="w-3 h-3" />
                  {{ src.latencyMs }}ms
                </span>
                <span
                  v-else-if="src.status === 'cf'"
                  class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-300 text-[10.5px] font-medium"
                >
                  <ShieldAlert class="w-3 h-3" />
                  需过盾
                </span>
                <span
                  v-else-if="src.status === 'error'"
                  class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-red-500/15 text-red-500 text-[10.5px] font-medium"
                >
                  <XCircle class="w-3 h-3" />
                  异常
                </span>
              </div>
              <p class="text-xs text-ink-muted leading-relaxed">{{ src.description }}</p>
              <p class="text-[11px] text-ink-faint truncate font-mono">
                {{ src.customBaseUrl || src.defaultBaseUrl }}
              </p>
            </div>

            <!-- 真正的圆点滑动开关 -->
            <button
              type="button"
              role="switch"
              :aria-checked="src.enabled"
              class="relative inline-flex items-center w-12 h-6 rounded-full p-0.5 transition-colors duration-200 shrink-0 cursor-pointer border"
              :class="
                src.enabled
                  ? 'bg-brand border-brand'
                  : 'bg-surface-subtle border-surface-border dark:bg-white/15'
              "
              @click="comicStore.toggleSourceEnabled(src.id, !src.enabled)"
            >
              <span
                class="inline-block w-5 h-5 rounded-full bg-white shadow-md transition-transform duration-200"
                :class="src.enabled ? 'translate-x-5' : 'translate-x-0'"
              />
            </button>
          </div>

          <div class="flex flex-wrap items-center gap-2 pt-1 border-t border-surface-border/50">
            <button
              type="button"
              :disabled="testingId === src.id"
              class="px-3 py-1 rounded-full bg-surface-subtle hover:bg-brand-soft hover:text-brand text-[11.5px] text-ink-muted inline-flex items-center gap-1 transition cursor-pointer"
              @click="testOne(src)"
            >
              <Loader2 v-if="testingId === src.id" class="w-3 h-3 animate-spin" />
              <Activity v-else class="w-3 h-3" />
              <span>测活</span>
            </button>

            <button
              type="button"
              class="px-3 py-1 rounded-full bg-surface-subtle hover:bg-brand-soft hover:text-brand text-[11.5px] text-ink-muted inline-flex items-center gap-1 transition cursor-pointer"
              @click="startEditDomain(src)"
            >
              <Pencil class="w-3 h-3" />
              <span>改域名</span>
            </button>

            <button
              type="button"
              class="px-3 py-1 rounded-full bg-surface-subtle hover:bg-brand-soft hover:text-brand text-[11.5px] text-ink-muted inline-flex items-center gap-1 transition cursor-pointer"
              @click="openBypass(src)"
            >
              <ShieldCheck class="w-3 h-3" />
              <span>过盾</span>
            </button>
          </div>

          <div v-if="editingId === src.id" class="flex items-center gap-2 pt-1">
            <input
              v-model="domainDraft"
              type="text"
              :placeholder="src.defaultBaseUrl"
              class="flex-1 h-8 px-3 rounded-xl bg-surface-bg border border-surface-border text-xs text-ink outline-none focus:border-brand font-mono"
            />
            <button
              type="button"
              class="h-8 px-3 rounded-xl bg-brand text-white text-xs font-semibold cursor-pointer"
              @click="saveDomain(src)"
            >
              保存
            </button>
            <button
              v-if="src.customBaseUrl"
              type="button"
              title="恢复默认"
              class="h-8 w-8 rounded-xl bg-surface-subtle text-ink-muted hover:text-ink flex items-center justify-center cursor-pointer"
              @click="resetDomain(src)"
            >
              <RotateCcw class="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>
    </section>
  </div>
</template>
