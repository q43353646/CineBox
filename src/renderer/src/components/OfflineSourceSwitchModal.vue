<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { AlertCircle, Check, Layers, Loader2, RefreshCw, Search, X } from 'lucide-vue-next'
import type {
  OfflineDownloadTask,
  OfflineSwitchVideoSourceRequest,
  OfflineVideoFallbackSource,
  SourceLine
} from '@shared/types'
import {
  buildFallbackSourcesForEpisode,
  isSniffTimeoutError,
  matchEpisodeInLine
} from '@shared/offlineSourceMatch'
import { useAppStore } from '../stores/appStore'
import { useOfflineStore } from '../stores/offlineStore'

const props = defineProps<{
  visible: boolean
  task: OfflineDownloadTask | null
}>()

const emit = defineEmits<{
  close: []
}>()

const appStore = useAppStore()
const offlineStore = useOfflineStore()

const searching = ref(false)
const submitting = ref(false)
const applyToSiblings = ref(true)
const liveLines = ref<SourceLine[]>([])
const liveCandidates = ref<OfflineVideoFallbackSource[]>([])
const selectedKey = ref('')

const isSniffFail = computed(() => isSniffTimeoutError(props.task?.error))

/** 同剧且同失败源的其他未完成视频任务（支持一键批量救援） */
const siblingSameSourceTasks = computed(() => {
  const t = props.task
  if (!t || t.kind !== 'video') return []
  return offlineStore.tasks.filter(
    (other) =>
      other.id !== t.id &&
      other.kind === 'video' &&
      other.groupKey === t.groupKey &&
      other.sourceId === t.sourceId &&
      other.status !== 'completed'
  )
})

/** 合并任务自带快照 + 实时补搜线路（直连推荐置顶，去重） */
const candidates = computed<OfflineVideoFallbackSource[]>(() => {
  const t = props.task
  if (!t) return []
  const merged: OfflineVideoFallbackSource[] = []
  const seen = new Set<string>()
  const pushList = (list?: OfflineVideoFallbackSource[]) => {
    if (!Array.isArray(list)) return
    for (const item of list) {
      if (!item?.episodeUrl) continue
      const k = `${item.sourceId}::${item.episodeUrl}`
      if (seen.has(k)) continue
      seen.add(k)
      merged.push(item)
    }
  }
  pushList(liveCandidates.value)
  pushList(t.meta?.fallbackSources)

  const qRank = { exact: 0, token: 1, fallback: 2 }
  return merged.sort((a, b) => {
    const aFailed = a.sourceId === t.sourceId ? 1 : 0
    const bFailed = b.sourceId === t.sourceId ? 1 : 0
    if (aFailed !== bFailed) return aFailed - bFailed
    const aWeb = a.sourceType === 'web' || a.needsSniff ? 1 : 0
    const bWeb = b.sourceType === 'web' || b.needsSniff ? 1 : 0
    if (aWeb !== bWeb) return aWeb - bWeb
    return (qRank[a.matchQuality || 'fallback'] ?? 2) - (qRank[b.matchQuality || 'fallback'] ?? 2)
  })
})

function keyOf(c: OfflineVideoFallbackSource): string {
  return `${c.sourceId}::${c.episodeUrl}`
}

const selectedCandidate = computed(
  () => candidates.value.find((c) => keyOf(c) === selectedKey.value) || null
)

async function searchMoreLines() {
  const t = props.task
  if (!t || searching.value) return
  searching.value = true
  try {
    const res = await window.cinebox.resolveLinesForTitle({
      title: t.title,
      forceRefresh: false
    })
    const lines = Array.isArray(res?.lines) ? res.lines : []
    liveLines.value = lines
    const targetName = t.meta?.episodeName || t.subTitle || ''
    const targetIdx = t.meta?.episodeIndex ?? 0
    liveCandidates.value = buildFallbackSourcesForEpisode(lines, targetName, targetIdx, t.sourceId)
    if (!selectedKey.value && candidates.value.length > 0) {
      selectedKey.value = keyOf(candidates.value[0])
    }
    if (liveCandidates.value.length === 0) {
      appStore.showToast('未搜到更多匹配线路，可尝试其它源', 'info')
    }
  } catch (err) {
    appStore.showToast(`搜源失败：${(err as Error).message || '网络异常'}`, 'error')
  } finally {
    searching.value = false
  }
}

watch(
  () => [props.visible, props.task?.id],
  ([open]) => {
    if (!open || !props.task) return
    liveLines.value = []
    liveCandidates.value = []
    applyToSiblings.value = siblingSameSourceTasks.value.length > 0
    const first = candidates.value[0]
    selectedKey.value = first ? keyOf(first) : ''
    // 如果任务里没有备选快照（例如老任务或单源详情），自动触发一次实时补搜
    if (candidates.value.length === 0) {
      void searchMoreLines()
    }
  },
  { immediate: true }
)

async function confirmSwitch() {
  const t = props.task
  const chosen = selectedCandidate.value
  if (!t || !chosen || submitting.value) return
  submitting.value = true
  try {
    const reqs: OfflineSwitchVideoSourceRequest[] = [
      {
        taskId: t.id,
        sourceId: chosen.sourceId,
        sourceName: chosen.sourceName,
        sourceType: chosen.sourceType,
        episodeName: chosen.episodeName || t.subTitle,
        episodeUrl: chosen.episodeUrl,
        needsSniff: Boolean(chosen.needsSniff),
        requiresProxy: Boolean(chosen.requiresProxy),
        referer: chosen.referer || ''
      }
    ]

    let skippedSiblings = 0
    if (applyToSiblings.value && siblingSameSourceTasks.value.length > 0) {
      const targetLineObj = liveLines.value.find((ln) => ln.sourceId === chosen.sourceId)
      for (const sib of siblingSameSourceTasks.value) {
        const sibName = sib.meta?.episodeName || sib.subTitle || ''
        const sibIdx = sib.meta?.episodeIndex ?? 0
        // 1) 优先从同剧该集自身的备选快照中按目标 sourceId 查找
        const fromSnap = sib.meta?.fallbackSources?.find((f) => f.sourceId === chosen.sourceId)
        if (fromSnap?.episodeUrl) {
          reqs.push({
            taskId: sib.id,
            sourceId: fromSnap.sourceId,
            sourceName: fromSnap.sourceName,
            sourceType: fromSnap.sourceType,
            episodeName: fromSnap.episodeName || sib.subTitle,
            episodeUrl: fromSnap.episodeUrl,
            needsSniff: Boolean(fromSnap.needsSniff),
            requiresProxy: Boolean(fromSnap.requiresProxy),
            referer: fromSnap.referer || ''
          })
          continue
        }
        // 2) 若本次执行过实时补搜，直接在该源的完整剧集列表中做三级智能对齐
        if (targetLineObj && targetLineObj.episodes.length > 0) {
          const matched = matchEpisodeInLine(sibName, sibIdx, targetLineObj.episodes)
          if (matched?.episode?.url) {
            const isWeb =
              targetLineObj.kind === 'web' ||
              Boolean(targetLineObj.needsSniff || matched.episode.needsSniff)
            reqs.push({
              taskId: sib.id,
              sourceId: targetLineObj.sourceId,
              sourceName: targetLineObj.sourceName,
              sourceType: isWeb ? 'web' : 'api',
              episodeName: matched.episode.name || sib.subTitle,
              episodeUrl: matched.episode.url,
              needsSniff: Boolean(matched.episode.needsSniff || targetLineObj.needsSniff),
              requiresProxy: Boolean(targetLineObj.requiresProxy),
              referer: matched.episode.referer || targetLineObj.referer || ''
            })
            continue
          }
        }
        skippedSiblings++
      }
    }

    const ok = await offlineStore.switchVideoSourcesWithGuard(reqs, t.title)
    if (ok) {
      if (skippedSiblings > 0) {
        appStore.showToast(
          `其中 ${skippedSiblings} 集在「${chosen.sourceName}」未匹配到对应集名，已保留原任务`,
          'info'
        )
      }
      emit('close')
    }
  } finally {
    submitting.value = false
  }
}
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
      v-if="visible && task"
      class="fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-sm p-0 sm:p-4"
      @click.self="emit('close')"
    >
      <div
        class="w-full sm:max-w-lg max-h-[82vh] flex flex-col rounded-t-3xl sm:rounded-3xl bg-surface-panel border border-surface-border shadow-elevated overflow-hidden"
      >
        <!-- 头部 -->
        <div class="px-5 py-3.5 border-b border-surface-border flex items-center justify-between gap-3">
          <div class="min-w-0">
            <h3 class="text-sm font-bold text-ink truncate">
              换源重下 · {{ task.title }}
            </h3>
            <p class="text-[11px] text-ink-muted truncate mt-0.5">
              当前失败：{{ task.subTitle }} · {{ task.sourceName }}
            </p>
          </div>
          <div class="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              :disabled="searching"
              class="px-2.5 py-1.5 rounded-full bg-surface-subtle hover:bg-surface-hover text-[11px] font-medium text-ink inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
              @click="searchMoreLines"
            >
              <RefreshCw class="w-3 h-3 text-brand" :class="{ 'animate-spin': searching }" />
              <span>{{ searching ? '搜索中...' : '搜更多源' }}</span>
            </button>
            <button
              type="button"
              class="w-8 h-8 rounded-full bg-surface-subtle hover:bg-surface-hover flex items-center justify-center text-ink-muted cursor-pointer"
              @click="emit('close')"
            >
              <X class="w-4 h-4" />
            </button>
          </div>
        </div>

        <!-- 嗅探超时提示 -->
        <div
          v-if="isSniffFail"
          class="mx-5 mt-3 rounded-xl bg-amber-500/10 border border-amber-500/25 px-3 py-2 flex items-center gap-2 text-[11.5px] text-amber-600 dark:text-amber-300"
        >
          <AlertCircle class="w-3.5 h-3.5 shrink-0" />
          <span>当前网页源嗅探超时，推荐优先切换下方标有「直连推荐」的线路极速缓存。</span>
        </div>

        <!-- 线路候选列表 -->
        <div class="flex-1 min-h-0 overflow-y-auto px-5 py-3 space-y-2">
          <div
            v-if="searching && candidates.length === 0"
            class="py-12 flex flex-col items-center justify-center gap-2 text-xs text-ink-muted"
          >
            <Loader2 class="w-6 h-6 animate-spin text-brand" />
            <span>正在全网搜索「{{ task.title }}」可用线路并对齐集数...</span>
          </div>

          <div
            v-else-if="candidates.length === 0"
            class="py-10 text-center text-xs text-ink-muted space-y-3"
          >
            <Search class="w-7 h-7 mx-auto opacity-40" />
            <p>暂未找到更多可用备选线路</p>
            <button
              type="button"
              class="px-4 py-1.5 rounded-full bg-brand text-white text-xs font-semibold cursor-pointer"
              @click="searchMoreLines"
            >
              重新全网搜源
            </button>
          </div>

          <button
            v-for="cand in candidates"
            :key="keyOf(cand)"
            type="button"
            class="w-full p-3 rounded-2xl border text-left transition flex items-center justify-between gap-3 cursor-pointer"
            :class="
              selectedKey === keyOf(cand)
                ? 'bg-brand-soft/80 border-brand shadow-sm'
                : 'bg-surface-bg/75 border-surface-border/80 hover:border-brand/45'
            "
            @click="selectedKey = keyOf(cand)"
          >
            <div class="min-w-0 flex-1 space-y-1">
              <div class="flex items-center gap-1.5 flex-wrap">
                <Layers class="w-3.5 h-3.5 text-brand shrink-0" />
                <span class="text-xs font-bold text-ink truncate">{{ cand.sourceName }}</span>
                <span
                  class="px-1.5 py-0.5 rounded-full text-[10px] font-semibold shrink-0"
                  :class="
                    cand.sourceType === 'web' || cand.needsSniff
                      ? 'bg-amber-500/15 text-amber-600'
                      : 'bg-emerald-500/15 text-emerald-600'
                  "
                >
                  {{ cand.sourceType === 'web' || cand.needsSniff ? '网页嗅探' : '直连推荐' }}
                </span>
                <span
                  v-if="cand.sourceId === task.sourceId"
                  class="px-1.5 py-0.5 rounded-full text-[10px] bg-rose-500/15 text-rose-500 shrink-0"
                >
                  刚失败
                </span>
              </div>
              <div class="flex items-center gap-2 text-[11px] text-ink-muted">
                <span class="truncate">将下载：<strong class="text-ink font-medium">{{ cand.episodeName }}</strong></span>
                <span
                  v-if="cand.matchQuality === 'fallback'"
                  class="text-[10px] text-amber-600 shrink-0"
                >
                  按序号匹配
                </span>
              </div>
            </div>

            <div
              class="w-5 h-5 rounded-full border flex items-center justify-center shrink-0 transition"
              :class="
                selectedKey === keyOf(cand)
                  ? 'bg-brand border-brand text-white'
                  : 'border-surface-border bg-surface-subtle'
              "
            >
              <Check v-if="selectedKey === keyOf(cand)" class="w-3 h-3" />
            </div>
          </button>
        </div>

        <!-- 底部操作区（含同剧同源批量联动） -->
        <div class="px-5 py-3 border-t border-surface-border bg-surface-bg/75 space-y-2.5">
          <label
            v-if="siblingSameSourceTasks.length > 0"
            class="flex items-center gap-2 text-xs text-ink cursor-pointer select-none"
          >
            <input
              v-model="applyToSiblings"
              type="checkbox"
              class="w-4 h-4 rounded accent-emerald-600 cursor-pointer"
            />
            <span>
              同时将同剧其余
              <strong class="text-brand">{{ siblingSameSourceTasks.length }}</strong>
              集（同失败源）一并换到此源
            </span>
          </label>

          <div class="flex items-center justify-end gap-2">
            <button
              type="button"
              class="px-4 py-2 rounded-full bg-surface-subtle hover:bg-surface-hover text-xs font-medium text-ink-muted cursor-pointer"
              @click="emit('close')"
            >
              取消
            </button>
            <button
              type="button"
              :disabled="!selectedCandidate || submitting"
              class="px-5 py-2 rounded-full bg-brand hover:bg-brand-hover disabled:opacity-45 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer"
              @click="confirmSwitch"
            >
              <Loader2 v-if="submitting" class="w-3.5 h-3.5 animate-spin" />
              <span>
                {{
                  applyToSiblings && siblingSameSourceTasks.length > 0
                    ? `批量换源重下 (${siblingSameSourceTasks.length + 1} 集)`
                    : '立即换源重下'
                }}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  </transition>
</template>
