<script setup lang="ts">
import { ref } from 'vue'
import { Play, Star } from 'lucide-vue-next'
import type { MediaSummary } from '@shared/types'

defineProps<{
  item: MediaSummary
}>()

defineEmits<{
  select: [item: MediaSummary]
  play: [item: MediaSummary]
}>()

const imgError = ref(false)
</script>

<template>
  <!-- B站追番同款无边框海报卡片：圆角海报 + 底部微渐变数据 + 纯白底清晰双行标题 -->
  <div
    class="group relative flex flex-col cursor-pointer select-none"
    @click="$emit('select', item)"
  >
    <div
      class="relative aspect-[3/4] w-full rounded-xl bg-surface-subtle overflow-hidden transition-shadow duration-200 group-hover:shadow-elevated"
    >
      <img
        v-if="item.poster && !imgError"
        :src="item.poster"
        :alt="item.title"
        loading="lazy"
        class="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.04]"
        @error="imgError = true"
      />
      <div
        v-else
        class="w-full h-full flex flex-col items-center justify-center bg-surface-subtle p-3 text-center"
      >
        <span class="text-xs font-medium text-ink-muted line-clamp-3">{{ item.title }}</span>
      </div>

      <!-- 右上角评分 / 线路角标 -->
      <div class="absolute top-2 right-2 flex items-center gap-1">
        <span
          v-if="item.sourceCount && item.sourceCount > 0"
          class="px-2 py-0.5 rounded-md bg-brand text-[10px] font-semibold text-white shadow-sm"
        >
          {{ item.sourceCount }} 线路
        </span>
        <span
          v-else-if="item.rating && item.rating !== '0'"
          class="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-black/60 backdrop-blur-sm text-[11px] font-semibold text-amber-300"
        >
          <Star class="w-2.5 h-2.5 fill-amber-300" />
          {{ item.rating }}
        </span>
      </div>

      <!-- 底部备注微渐变 -->
      <div
        v-if="item.remarks || item.year"
        class="absolute bottom-0 inset-x-0 px-2.5 pt-6 pb-2 bg-gradient-to-t from-black/75 via-black/30 to-transparent"
      >
        <p class="text-[11px] text-white/95 truncate font-medium">
          {{ item.remarks || item.year }}
        </p>
      </div>

      <!-- 悬浮快捷播放按钮 -->
      <div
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

    <div class="pt-2.5 px-0.5">
      <h3
        class="text-[13px] font-medium text-ink group-hover:text-brand transition line-clamp-1 leading-snug"
        :title="item.title"
      >
        {{ item.title }}
      </h3>
      <p class="mt-0.5 text-[11px] text-ink-faint truncate">
        {{ item.typeName || item.area || (item.year ? `${item.year}年` : '高清正片') }}
        <span v-if="item.sourceName"> · {{ item.sourceName }}</span>
      </p>
    </div>
  </div>
</template>
