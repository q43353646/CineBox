export type ComicPageLoadStatus = 'pending' | 'loading' | 'loaded' | 'error'

export interface ComicPageBoxRect {
  idx: number
  top: number
  height: number
}

export interface ComicTailGuardState {
  /** 最后 tailWindow 页全部 loaded 时为 true */
  ready: boolean
  /** 1-based 仍在加载中的末尾页码 */
  pendingPages: number[]
  /** 1-based 加载失败的末尾页码 */
  errorPages: number[]
  /** 只要末尾存在未完成或失败页，就阻止自动切下一话 */
  blockAutoNext: boolean
}

/**
 * 根据条漫容器宽度估算单页稳定占位高度，避免未加载前塌陷为 0px
 */
export function estimateDefaultPageHeight(containerWidth: number): number {
  const safeW = Number.isFinite(containerWidth) && containerWidth > 120 ? containerWidth : 420
  return Math.round(Math.max(540, Math.min(1120, safeW * 1.42)))
}

/**
 * 判断条漫模式下某页是否应保持图片 DOM 挂载：
 * - 当前页附近 windowRadius 范围内常驻挂载
 * - 尚未测得真实高度的页面在更宽容的安全半径内不轻易卸载，防止拆装导致高度振荡
 */
export function shouldKeepPageMounted(
  idx: number,
  currentPage: number,
  hasMeasuredHeight: boolean,
  windowRadius = 10
): boolean {
  // 视口上方仅保留极近 2 页（已测高度页保留至 4 页），绝不主动触发视口上方远端未加载图片以免撑高文档顶跑当前页
  if (idx < currentPage) {
    const upDist = currentPage - idx
    if (upDist <= 2) return true
    if (hasMeasuredHeight && upDist <= 4) return true
    return false
  }
  const downDist = idx - currentPage
  if (downDist <= windowRadius) return true
  if (!hasMeasuredHeight && downDist <= windowRadius + 6) return true
  return false
}

/**
 * 图片加载完成后若位于当前阅读视口上方，返回需要补偿给 scrollTop 的像素差值，
 * 防止上方图片撑高/收缩把当前画面顶跑、导致右下角页码往回跳。
 */
export function computeScrollAnchorDelta(
  changedIdx: number,
  currentPage: number,
  pageTop: number,
  scrollTop: number,
  oldHeight: number,
  newHeight: number
): number {
  const delta = Math.round(newHeight - oldHeight)
  if (Math.abs(delta) < 2) return 0
  if (changedIdx < currentPage || pageTop + oldHeight <= scrollTop + 12) {
    return delta
  }
  return 0
}

/**
 * 稳定计算当前视口对应的条漫页索引（0-based）：
 * 优先命中阅读焦点线（视口顶部向下 35% 处），未直接命中时取距离焦点线最近的有效页。
 */
export function pickStableCurrentPage(
  rects: ComicPageBoxRect[],
  scrollTop: number,
  viewportHeight: number,
  prevPage: number
): number {
  if (rects.length === 0) return 0
  const anchorY = scrollTop + Math.max(80, viewportHeight * 0.35)
  let nearestIdx = prevPage
  let nearestDist = Number.POSITIVE_INFINITY

  for (const r of rects) {
    const h = Math.max(1, r.height)
    const bottom = r.top + h
    if (anchorY >= r.top && anchorY < bottom) {
      return r.idx
    }
    const dist = anchorY < r.top ? r.top - anchorY : anchorY - bottom
    if (dist < nearestDist) {
      nearestDist = dist
      nearestIdx = r.idx
    }
  }
  return Math.max(0, Math.min(rects[rects.length - 1].idx, nearestIdx))
}

/**
 * 章末防跳过护栏：
 * 检查章节最后 tailWindow 页（默认 3 页）的加载状态，
 * 防止最后几页未加载出来时直接显示「本话已读完 / 下一话」并跳过未读页。
 */
export function evaluateTailChapterGuard(
  statuses: ComicPageLoadStatus[],
  tailWindow = 3
): ComicTailGuardState {
  const total = statuses.length
  if (total === 0) {
    return { ready: false, pendingPages: [], errorPages: [], blockAutoNext: true }
  }
  const start = Math.max(0, total - Math.max(1, tailWindow))
  const pendingPages: number[] = []
  const errorPages: number[] = []
  for (let i = start; i < total; i++) {
    const st = statuses[i] || 'pending'
    if (st === 'error') {
      errorPages.push(i + 1)
    } else if (st !== 'loaded') {
      pendingPages.push(i + 1)
    }
  }
  const ready = pendingPages.length === 0 && errorPages.length === 0
  return {
    ready,
    pendingPages,
    errorPages,
    blockAutoNext: !ready
  }
}
