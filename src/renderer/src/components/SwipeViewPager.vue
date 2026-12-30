<script setup lang="ts">
import { computed, ref } from 'vue'

const props = withDefaults(
  defineProps<{
    activeIndex: number
    count: number
    disabled?: boolean
  }>(),
  {
    disabled: false
  }
)

const emit = defineEmits<{
  'update:activeIndex': [index: number]
}>()

const containerRef = ref<HTMLElement | null>(null)
const dragOffsetPx = ref(0)
const isDraggingHorizontal = ref(false)
const animateTransition = ref(true)

let startX = 0
let startY = 0
let startTime = 0
let directionLock: 'none' | 'horizontal' | 'vertical' = 'none'
let swipeIgnored = false

function isInsideHorizontalScroller(target: EventTarget | null): boolean {
  let el = target as HTMLElement | null
  while (el && el !== containerRef.value) {
    if (el.dataset?.swipeIgnore !== undefined) return true
    if (el.classList?.contains('overflow-x-auto') && el.scrollWidth > el.clientWidth + 4) {
      return true
    }
    el = el.parentElement
  }
  return false
}

function onTouchStart(evt: TouchEvent) {
  if (props.disabled || props.count <= 1 || evt.touches.length !== 1) return
  swipeIgnored = isInsideHorizontalScroller(evt.target)
  if (swipeIgnored) return
  const t = evt.touches[0]
  startX = t.clientX
  startY = t.clientY
  startTime = Date.now()
  directionLock = 'none'
  isDraggingHorizontal.value = false
  animateTransition.value = false
  dragOffsetPx.value = 0
}

function onTouchMove(evt: TouchEvent) {
  if (props.disabled || swipeIgnored || evt.touches.length !== 1) return
  if (directionLock === 'vertical') return

  const t = evt.touches[0]
  const dx = t.clientX - startX
  const dy = t.clientY - startY

  if (directionLock === 'none') {
    const absX = Math.abs(dx)
    const absY = Math.abs(dy)
    if (absX < 8 && absY < 8) return
    if (absY > absX * 0.9) {
      directionLock = 'vertical'
      return
    }
    if (absX > absY * 1.15) {
      directionLock = 'horizontal'
      isDraggingHorizontal.value = true
    } else {
      return
    }
  }

  if (directionLock === 'horizontal') {
    evt.preventDefault()
    // 边界阻尼：首屏右拉或末屏左拉柔和收窄，内部页 1:1 实时跟手平移
    let offset = dx
    if ((props.activeIndex === 0 && dx > 0) || (props.activeIndex === props.count - 1 && dx < 0)) {
      offset = dx * 0.28
    }
    dragOffsetPx.value = offset
  }
}

function finishDrag() {
  if (!isDraggingHorizontal.value) {
    animateTransition.value = true
    dragOffsetPx.value = 0
    directionLock = 'none'
    return
  }

  const width = containerRef.value?.clientWidth || window.innerWidth || 360
  const dx = dragOffsetPx.value
  const elapsed = Math.max(1, Date.now() - startTime)
  const velocity = Math.abs(dx) / elapsed // px/ms

  let nextIdx = props.activeIndex
  const passDistance = Math.abs(dx) > width * 0.24
  const passFlick = velocity > 0.32 && Math.abs(dx) > 36

  if ((passDistance || passFlick) && dx < 0 && props.activeIndex < props.count - 1) {
    nextIdx = props.activeIndex + 1
  } else if ((passDistance || passFlick) && dx > 0 && props.activeIndex > 0) {
    nextIdx = props.activeIndex - 1
  }

  isDraggingHorizontal.value = false
  animateTransition.value = true
  dragOffsetPx.value = 0
  directionLock = 'none'

  if (nextIdx !== props.activeIndex) {
    emit('update:activeIndex', nextIdx)
  }
}

const trackStyle = computed(() => {
  const basePct = -props.activeIndex * 100
  const tx = dragOffsetPx.value !== 0
    ? `calc(${basePct}% + ${dragOffsetPx.value.toFixed(1)}px)`
    : `${basePct}%`
  return {
    transform: `translate3d(${tx}, 0, 0)`,
    transition: animateTransition.value
      ? 'transform 280ms cubic-bezier(0.22, 1, 0.36, 1)'
      : 'none'
  }
})
</script>

<template>
  <div
    ref="containerRef"
    class="w-full h-full overflow-hidden relative"
    @touchstart.passive="onTouchStart"
    @touchmove="onTouchMove"
    @touchend="finishDrag"
    @touchcancel="finishDrag"
  >
    <div class="flex w-full h-full will-change-transform" :style="trackStyle">
      <slot />
    </div>
  </div>
</template>
