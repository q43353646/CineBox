<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Download, Loader2, X } from 'lucide-vue-next'
import type { ComicDetail, OfflineVideoDownloadRequest, SourceLine } from '@shared/types'
import { buildFallbackSourcesForEpisode } from '@shared/offlineSourceMatch'
import { useAppStore } from '../stores/appStore'
import { useOfflineStore } from '../stores/offlineStore'

const props = defineProps<{
  visible: boolean
  mode: 'video' | 'comic'
  // Video props
  mediaKey?: string
  mediaTitle?: string
  mediaPoster?: string
  videoLines?: SourceLine[]
  initialLineIndex?: number
  // Comic props
  comicDetail?: ComicDetail | null
}>()

const emit = defineEmits<{
  close: []
}>()

const appStore = useAppStore()
const offlineStore = useOfflineStore()

const activeLineIdx = ref(0)
const selectedIndices = ref<number[]>([])
const submitting = ref(false)
const expandAllLines = ref(false)
const lineStripRef = ref<HTMLElement | null>(null)
const canScrollLeft = ref(false)
const canScrollRight = ref(false)

function updateLineScrollButtons() {
  const el = lineStripRef.value
  if (!el) {
    canScrollLeft.value = false
    canScrollRight.value = false
    return
  }
  canScrollLeft.value = el.scrollLeft > 4
  canScrollRight.value = el.scrollLeft + el.clientWidth < el.scrollWidth - 4
}

function handleLineStripWheel(e: WheelEvent) {
  const el = lineStripRef.value
  if (!el || expandAllLines.value) return
  if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
    el.scrollLeft += e.deltaY
    updateLineScrollButtons()
  }
}

function scrollLineStrip(dir: -1 | 1) {
  const el = lineStripRef.value
  if (!el) return
  el.scrollBy({ left: dir * 240, behavior: 'smooth' })
  setTimeout(updateLineScrollButtons, 220)
}

const videoGridClass = computed(() => {
  const eps = currentVideoLine.value?.episodes || []
  if (eps.length === 0) return 'grid-cols-3 sm:grid-cols-4'
  const sample = eps.slice(0, 18)
  const maxLen = Math.max(...sample.map((e) => (e.name || '').length))
  const avgLen = sample.reduce((s, e) => s + (e.name || '').length, 0) / sample.length
  if (maxLen >= 9 || avgLen >= 6.5) return 'grid-cols-2 sm:grid-cols-3'
  return 'grid-cols-3 sm:grid-cols-4'
})

const currentVideoLine = computed(() => {
  const list = props.videoLines || []
  return list[activeLineIdx.value] || list[0] || null
})

watch(
  () => props.visible,
  (open) => {
    if (!open) return
    selectedIndices.value = []
    if (props.mode === 'video' && props.videoLines && props.videoLines.length > 0) {
      let pick = Math.min(Math.max(0, props.initialLineIndex ?? 0), props.videoLines.length - 1)
      const cur = props.videoLines[pick]
      // 默认优先推荐直连采集源，避免用户不经意用网页嗅探源批量下多集
      if (cur && (cur.kind === 'web' || cur.needsSniff)) {
        const directIdx = props.videoLines.findIndex(
          (l) => l.kind !== 'web' && !l.needsSniff && l.episodes.length > 0
        )
        if (directIdx >= 0) pick = directIdx
      }
      activeLineIdx.value = pick
    }
    expandAllLines.value = false
    void nextTick(() => updateLineScrollButtons())
  }
)

watch(activeLineIdx, () => {
  selectedIndices.value = []
})

function getVideoEpStatus(epIdx: number): string {
  if (!props.mediaKey) return ''
  return offlineStore.getVideoEpisodeTask(props.mediaKey, epIdx)?.status || ''
}

function getComicChStatus(chId: string): string {
  const d = props.comicDetail
  if (!d) return ''
  return offlineStore.getComicChapterTask(d.sourceId, d.id, chId)?.status || ''
}

function isDisabledStatus(status: string): boolean {
  return (
    status === 'completed' ||
    status === 'downloading' ||
    status === 'queued' ||
    status === 'resolving'
  )
}

function toggleIndex(idx: number, status: string) {
  if (isDisabledStatus(status)) return
  if (selectedIndices.value.includes(idx)) {
    selectedIndices.value = selectedIndices.value.filter((i) => i !== idx)
  } else {
    selectedIndices.value = [...selectedIndices.value, idx]
  }
}

function selectAllAvailable() {
  const out: number[] = []
  if (props.mode === 'video') {
    const eps = currentVideoLine.value?.episodes || []
    eps.forEach((_ep, idx) => {
      if (!isDisabledStatus(getVideoEpStatus(idx))) out.push(idx)
    })
  } else if (props.comicDetail) {
    props.comicDetail.chapters.forEach((ch, idx) => {
      if (!isDisabledStatus(getComicChStatus(ch.id))) out.push(idx)
    })
  }
  selectedIndices.value = out
}

function selectNextBatchComics(count: number) {
  const d = props.comicDetail
  if (!d) return
  const out: number[] = []
  for (let i = 0; i < d.chapters.length && out.length < count; i++) {
    if (!isDisabledStatus(getComicChStatus(d.chapters[i].id))) {
      out.push(i)
    }
  }
  selectedIndices.value = out
}

async function handleConfirm() {
  if (selectedIndices.value.length === 0 || submitting.value) return
  submitting.value = true
  try {
    if (props.mode === 'video') {
      const line = currentVideoLine.value
      if (!line || !props.mediaKey) return
      const sorted = [...selectedIndices.value].sort((a, b) => a - b)
      const reqs: OfflineVideoDownloadRequest[] = []
      for (const idx of sorted) {
        const ep = line.episodes[idx]
        if (!ep) continue
        reqs.push({
          mediaKey: props.mediaKey,
          title: props.mediaTitle || '未命名影片',
          poster: props.mediaPoster || '',
          sourceId: line.sourceId,
          sourceName: line.sourceName,
          sourceType: line.kind === 'web' || line.needsSniff ? 'web' : 'api',
          episodeIndex: idx,
          episodeName: ep.name,
          episodeUrl: ep.url,
          needsSniff: Boolean(ep.needsSniff || line.needsSniff),
          requiresProxy: Boolean(line.requiresProxy),
          referer: ep.referer || line.referer || '',
          adFilter: appStore.settings?.adFilterEnabled ?? true,
          episodeNumber: idx + 1,
          fallbackSources: buildFallbackSourcesForEpisode(
            props.videoLines || [],
            ep.name,
            idx,
            line.sourceId
          )
        })
      }
      const ok = await offlineStore.enqueueVideosWithGuard(reqs, props.mediaTitle)
      if (ok) emit('close')
    } else if (props.comicDetail) {
      const d = props.comicDetail
      const sorted = [...selectedIndices.value].sort((a, b) => a - b)
      const chapters = sorted
        .map((i) => d.chapters[i])
        .filter(Boolean)
        .map((ch) => ({ id: ch.id, title: ch.title, index: ch.index }))
      const ok = await offlineStore.enqueueComicsWithGuard(d, chapters)
      if (ok) emit('close')
    }
  } catch (err) {
    appStore.showToast(`缓存提交失败：${(err as Error).message || '未知错误'}`, 'error')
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
      v-if="visible"
      class="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-sm p-0 sm:p-4"
      @click.self="emit('close')"
    >
      <div
        class="w-full sm:max-w-xl max-h-[82vh] flex flex-col rounded-t-3xl sm:rounded-3xl bg-surface-panel border border-surface-border shadow-elevated overflow-hidden"
      >
        <!-- 头部 -->
        <div class="px-5 py-3.5 border-b border-surface-border flex items-center justify-between gap-3">
          <div class="min-w-0">
            <h3 class="text-sm font-bold text-ink truncate">
              离线缓存 · {{ mode === 'video' ? mediaTitle : comicDetail?.title }}
            </h3>
            <p class="text-[11px] text-ink-muted mt-0.5">
              {{
                mode === 'video'
                  ? '优先推荐直连采集线路，缓存后断网亦可秒播并保留弹幕'
                  : '缓存整话高清原图至本地，断网秒开并精确记忆页码'
              }}
            </p>
          </div>
          <button
            type="button"
            class="w-8 h-8 rounded-full bg-surface-subtle hover:bg-surface-hover flex items-center justify-center text-ink-muted cursor-pointer shrink-0"
            @click="emit('close')"
          >
            <X class="w-4 h-4" />
          </button>
        </div>

        <!-- 影视线路选择条（支持鼠标滚轮横滑 + 左右箭头 + 一键展开全部线路） -->
        <div
          v-if="mode === 'video' && videoLines && videoLines.length > 0"
          class="px-5 py-2.5 border-b border-surface-border/70 shrink-0 space-y-2"
        >
          <div class="flex items-center justify-between gap-2 text-[11px] text-ink-muted">
            <span>选择线路（共 {{ videoLines.length }} 条，支持滚轮左右滑动）</span>
            <button
              v-if="videoLines.length > 4"
              type="button"
              class="inline-flex items-center gap-0.5 text-brand hover:underline cursor-pointer shrink-0"
              @click="expandAllLines = !expandAllLines"
            >
              <span>{{ expandAllLines ? '收起单行' : '展开全部' }}</span>
              <ChevronUp v-if="expandAllLines" class="w-3.5 h-3.5" />
              <ChevronDown v-else class="w-3.5 h-3.5" />
            </button>
          </div>

          <div v-if="expandAllLines" class="flex flex-wrap items-center gap-1.5 max-h-36 overflow-y-auto pr-1">
            <button
              v-for="(ln, idx) in videoLines"
              :key="`exp-${ln.sourceId}-${ln.vodId}-${ln.playFrom}-${idx}`"
              type="button"
              class="px-2.5 py-1.5 rounded-full text-[11px] font-medium whitespace-nowrap transition cursor-pointer inline-flex items-center gap-1"
              :class="
                activeLineIdx === idx
                  ? 'bg-brand text-white'
                  : 'bg-surface-subtle text-ink-muted hover:text-ink'
              "
              @click="activeLineIdx = idx"
            >
              <span>{{ ln.sourceName }}</span>
              <span
                class="px-1.5 py-0.5 rounded-full text-[9.5px]"
                :class="
                  activeLineIdx === idx
                    ? 'bg-white/20 text-white'
                    : ln.kind === 'web' || ln.needsSniff
                      ? 'bg-amber-500/15 text-amber-600'
                      : 'bg-brand/15 text-brand'
                "
              >
                {{ ln.kind === 'web' || ln.needsSniff ? '网页嗅探' : '直连推荐' }}
              </span>
            </button>
          </div>

          <div v-else class="relative flex items-center gap-1.5">
            <button
              v-if="canScrollLeft"
              type="button"
              title="向左查看线路"
              class="w-7 h-7 rounded-full bg-surface-subtle hover:bg-surface-hover border border-surface-border/80 flex items-center justify-center text-ink-muted hover:text-ink shrink-0 cursor-pointer transition"
              @click="scrollLineStrip(-1)"
            >
              <ChevronLeft class="w-4 h-4" />
            </button>

            <div
              ref="lineStripRef"
              class="flex-1 min-w-0 flex items-center gap-2 overflow-x-auto no-scrollbar py-0.5"
              @scroll="updateLineScrollButtons"
              @wheel.prevent="handleLineStripWheel"
            >
              <button
                v-for="(ln, idx) in videoLines"
                :key="`${ln.sourceId}-${ln.vodId}-${ln.playFrom}-${idx}`"
                type="button"
                class="px-3 py-1.5 rounded-full text-[11px] font-medium whitespace-nowrap transition cursor-pointer shrink-0 inline-flex items-center gap-1"
                :class="
                  activeLineIdx === idx
                    ? 'bg-brand text-white'
                    : 'bg-surface-subtle text-ink-muted hover:text-ink'
                "
                @click="activeLineIdx = idx"
              >
                <span>{{ ln.sourceName }}</span>
                <span
                  class="px-1.5 py-0.5 rounded-full text-[9.5px]"
                  :class="
                    activeLineIdx === idx
                      ? 'bg-white/20 text-white'
                      : ln.kind === 'web' || ln.needsSniff
                        ? 'bg-amber-500/15 text-amber-600'
                        : 'bg-brand/15 text-brand'
                  "
                >
                  {{ ln.kind === 'web' || ln.needsSniff ? '网页嗅探' : '直连推荐' }}
                </span>
              </button>
            </div>

            <button
              v-if="canScrollRight"
              type="button"
              title="向右查看线路"
              class="w-7 h-7 rounded-full bg-surface-subtle hover:bg-surface-hover border border-surface-border/80 flex items-center justify-center text-ink-muted hover:text-ink shrink-0 cursor-pointer transition"
              @click="scrollLineStrip(1)"
            >
              <ChevronRight class="w-4 h-4" />
            </button>
          </div>
        </div>

        <!-- 选集 / 选话网格 -->
        <div class="flex-1 min-h-0 overflow-y-auto px-5 py-4">
          <div
            v-if="mode === 'video'"
            class="grid gap-2"
            :class="videoGridClass"
          >
            <button
              v-for="(ep, idx) in currentVideoLine?.episodes || []"
              :key="`${idx}-${ep.name}`"
              type="button"
              :disabled="isDisabledStatus(getVideoEpStatus(idx))"
              class="relative px-2.5 py-2.5 rounded-xl text-xs font-medium border transition text-center truncate"
              :class="
                getVideoEpStatus(idx) === 'completed'
                  ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-600 cursor-default'
                  : isDisabledStatus(getVideoEpStatus(idx))
                    ? 'bg-amber-500/10 border-amber-500/30 text-amber-600 cursor-default'
                    : selectedIndices.includes(idx)
                      ? 'bg-brand border-brand text-white cursor-pointer'
                      : 'bg-surface-subtle border-transparent text-ink hover:border-brand/40 cursor-pointer'
              "
              @click="toggleIndex(idx, getVideoEpStatus(idx))"
            >
              <span class="truncate block">{{ ep.name }}</span>
              <span
                v-if="getVideoEpStatus(idx) === 'completed'"
                class="block text-[9.5px] mt-0.5 opacity-90"
              >
                已离线
              </span>
              <span
                v-else-if="isDisabledStatus(getVideoEpStatus(idx))"
                class="block text-[9.5px] mt-0.5 opacity-90"
              >
                缓存中
              </span>
              <Check
                v-else-if="selectedIndices.includes(idx)"
                class="w-3 h-3 absolute top-1.5 right-1.5"
              />
            </button>
          </div>

          <div
            v-else-if="comicDetail"
            class="grid grid-cols-2 sm:grid-cols-3 gap-2"
          >
            <button
              v-for="(ch, idx) in comicDetail.chapters"
              :key="ch.id"
              type="button"
              :disabled="isDisabledStatus(getComicChStatus(ch.id))"
              class="relative px-3 py-2.5 rounded-xl text-xs font-medium border transition text-left truncate"
              :class="
                getComicChStatus(ch.id) === 'completed'
                  ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-600 cursor-default'
                  : isDisabledStatus(getComicChStatus(ch.id))
                    ? 'bg-amber-500/10 border-amber-500/30 text-amber-600 cursor-default'
                    : selectedIndices.includes(idx)
                      ? 'bg-brand border-brand text-white cursor-pointer'
                      : 'bg-surface-subtle border-transparent text-ink hover:border-brand/40 cursor-pointer'
              "
              @click="toggleIndex(idx, getComicChStatus(ch.id))"
            >
              <span class="truncate block pr-4">{{ ch.title }}</span>
              <span
                v-if="getComicChStatus(ch.id) === 'completed'"
                class="block text-[9.5px] mt-0.5 opacity-90"
              >
                已离线
              </span>
              <span
                v-else-if="isDisabledStatus(getComicChStatus(ch.id))"
                class="block text-[9.5px] mt-0.5 opacity-90"
              >
                缓存中
              </span>
              <Check
                v-else-if="selectedIndices.includes(idx)"
                class="w-3.5 h-3.5 absolute top-2.5 right-2"
              />
            </button>
          </div>
        </div>

        <!-- 底部操作条 -->
        <div class="px-5 py-3 border-t border-surface-border flex flex-wrap items-center justify-between gap-2 bg-surface-bg/70">
          <div class="flex items-center gap-2">
            <button
              type="button"
              class="px-3 py-1.5 rounded-lg bg-surface-subtle hover:bg-surface-hover text-xs font-medium text-ink cursor-pointer"
              @click="selectAllAvailable"
            >
              全选未缓存
            </button>
            <button
              v-if="mode === 'comic'"
              type="button"
              class="px-2.5 py-1.5 rounded-lg bg-surface-subtle hover:bg-surface-hover text-xs text-ink-muted cursor-pointer"
              @click="selectNextBatchComics(10)"
            >
              前 10 话
            </button>
            <button
              v-if="selectedIndices.length > 0"
              type="button"
              class="px-2.5 py-1.5 rounded-lg text-xs text-ink-muted hover:text-ink cursor-pointer"
              @click="selectedIndices = []"
            >
              清空
            </button>
          </div>

          <button
            type="button"
            :disabled="selectedIndices.length === 0 || submitting || offlineStore.preparingComics"
            class="px-5 py-2 rounded-full bg-brand hover:bg-brand-hover disabled:opacity-45 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer"
            @click="handleConfirm"
          >
            <Loader2 v-if="submitting || offlineStore.preparingComics" class="w-3.5 h-3.5 animate-spin" />
            <Download v-else class="w-3.5 h-3.5" />
            <span>
              {{
                offlineStore.preparingComics
                  ? '正在解析章节...'
                  : selectedIndices.length > 0
                    ? `开始缓存 (${selectedIndices.length}${mode === 'video' ? '集' : '话'})`
                    : '请选择项目'
              }}
            </span>
          </button>
        </div>
      </div>
    </div>
  </transition>
</template>
