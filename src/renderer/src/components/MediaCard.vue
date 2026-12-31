<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Play, Star } from 'lucide-vue-next'
import type { MediaSummary } from '@shared/types'

const props = defineProps<{
  item: MediaSummary
  compact?: boolean
  eager?: boolean
}>()

defineEmits<{
  select: [item: MediaSummary]
  play: [item: MediaSummary]
}>()

const imgError = ref(false)
const imgLoaded = ref(false)
const retryCount = ref(0)

watch(
  () => props.item.poster,
  () => {
    imgError.value = false
    imgLoaded.value = false
    retryCount.value = 0
  }
)

const resolvedSrc = computed(() => {
  const base = props.item.poster || ''
  if (!base) return ''
  if (retryCount.value === 0) return base
  const sep = base.includes('?') ? '&' : '?'
  return `${base}${sep}_r=${retryCount.value}`
})

function onImgError() {
  if (retryCount.value < 1) {
    retryCount.value += 1
    return
  }
  imgError.value = true
}
</script>

<template>
  <!-- B站追番同款无边框海报卡片：圆角海报 + 底部微渐变数据 + 纯白底清晰双行标题 -->
  <div
    class="group relative flex flex-col cursor-pointer select-none"
    @click="$emit('select', item)"
  >
    <div
      class="relative w-full bg-surface-subtle overflow-hidden transition-shadow duration-200 group-hover:shadow-elevated"
      :class="compact ? 'aspect-[2/3] rounded-lg' : 'aspect-[3/4] rounded-xl'"
    >
      <img
        v-if="resolvedSrc && !imgError"
        :src="resolvedSrc"
        :alt="item.title"
        :loading="eager ? 'eager' : 'lazy'"
        :fetchpriority="eager ? 'high' : 'auto'"
        decoding="async"
        class="w-full h-full object-cover transition-all duration-300 group-hover:scale-[1.04]"
        :class="imgLoaded ? 'opacity-100' : 'opacity-0'"
        @load="imgLoaded = true"
        @error="onImgError"
      />
      <div
        v-if="resolvedSrc && !imgError && !imgLoaded"
        class="absolute inset-0 bg-surface-subtle animate-pulse pointer-events-none"
      />
      <div
        v-else
        class="w-full h-full flex flex-col items-center justify-center bg-surface-subtle p-2 text-center"
      >
        <span class="font-medium text-ink-muted line-clamp-3" :class="compact ? 'text-[11px]' : 'text-xs'">
          {{ item.title }}
        </span>
      </div>

      <!-- 右上角评分 / 线路角标 -->
      <div class="absolute flex items-center gap-1" :class="compact ? 'top-1.5 right-1.5' : 'top-2 right-2'">
        <span
          v-if="item.sourceCount && item.sourceCount > 0"
          class="rounded bg-brand font-semibold text-white shadow-sm"
          :class="compact ? 'px-1.5 py-0.5 text-[9px]' : 'px-2 py-0.5 rounded-md text-[10px]'"
        >
          {{ item.sourceCount }} 线路
        </span>
        <span
          v-else-if="item.rating && item.rating !== '0'"
          class="inline-flex items-center gap-0.5 rounded bg-black/60 backdrop-blur-sm font-semibold text-amber-300"
          :class="compact ? 'px-1 py-0.5 text-[10px]' : 'px-1.5 py-0.5 rounded-md text-[11px]'"
        >
          <Star :class="compact ? 'w-2 h-2 fill-amber-300' : 'w-2.5 h-2.5 fill-amber-300'" />
          {{ item.rating }}
        </span>
      </div>

      <!-- 底部备注微渐变 -->
      <div
        v-if="item.remarks || item.year"
        class="absolute bottom-0 inset-x-0 bg-gradient-to-t from-black/75 via-black/30 to-transparent"
        :class="compact ? 'px-1.5 pt-4 pb-1' : 'px-2.5 pt-6 pb-2'"
      >
        <p class="text-white/95 truncate font-medium" :class="compact ? 'text-[10px]' : 'text-[11px]'">
          {{ item.remarks || item.year }}
        </p>
      </div>

      <!-- 悬浮快捷播放按钮（仅桌面端） -->
      <div
        v-if="!compact"
        class="absolute inset-0 bg-black/15 opacity-0 group-hover:opacity-100 transition-opacity duration-200 flex items-end justify-end p-2.5"
      >
        <button
          type="button"
          title="直接播放"
          class="w-9 h-9 rounded-full bg-brand hover:bg-brand-hover text-white flex items-center justify-center shadow-lg scale-90 group-hover:scale-100 transition-all"
          @click.stop="$emit('play', item)"
        >
          <Play class="w-4 h-4 fill-current ml-0.5" />
        </button>
      </div>
    </div>

    <div :class="compact ? 'pt-1.5 px-0.5' : 'pt-2.5 px-0.5'">
      <h3
        class="font-medium text-ink group-hover:text-brand transition line-clamp-1 leading-snug"
        :class="compact ? 'text-[12px]' : 'text-[13px]'"
        :title="item.title"
      >
        {{ item.title }}
      </h3>
      <p
        v-if="!compact"
        class="mt-0.5 text-[11px] text-ink-faint truncate"
      >
        {{ item.typeName || item.area || (item.year ? `${item.year}年` : '高清正片') }}
        <span v-if="item.sourceName"> · {{ item.sourceName }}</span>
      </p>
      <p
        v-else-if="item.typeName || item.area"
        class="mt-0.5 text-[10px] text-ink-faint truncate"
      >
        {{ item.typeName || item.area }}
      </p>
    </div>
  </div>
</template>
