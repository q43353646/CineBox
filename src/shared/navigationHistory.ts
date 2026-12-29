const MEDIA_VIEW_PATHS = new Set(['/detail', '/player'])

export function isMediaViewPath(path: string | undefined | null): boolean {
  const clean = String(path || '').split('?')[0].trim()
  return MEDIA_VIEW_PATHS.has(clean)
}

/**
 * 路由切换时更新「进入影片前的真实来源页」：
 * - 从首页/搜索/片单/片源进入详情或播放页时，记录该真实来源路径（含 query）
 * - 在详情页 <-> 播放页之间互跳时，保持原来源路径不变，防止陷入来回死循环
 */
export function resolveNextMediaOrigin(
  fromFullPath: string,
  toPath: string,
  currentOrigin: string
): string {
  if (isMediaViewPath(toPath) && !isMediaViewPath(fromFullPath)) {
    const normalized = String(fromFullPath || '').trim()
    return normalized || '/'
  }
  return currentOrigin || '/'
}

export function resolveMediaExitTarget(originFullPath: string | undefined | null): string {
  const raw = String(originFullPath || '').trim()
  if (!raw || isMediaViewPath(raw)) return '/'
  return raw
}
