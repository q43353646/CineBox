export interface ReleaseAssetLike {
  name?: unknown
  browser_download_url?: unknown
}

/**
 * 从同一 GitHub Release 的资产列表中精准筛选 Android 手机/平板端 APK：
 * - 优先匹配含 android 且不含 tv 的 .apk（如 CineBox-Android-1.4.0.apk）
 * - 次选任何不含 tv 的 .apk
 * - 绝不误匹配 CineBox-TV-*.apk
 */
export function pickMobileApkAsset<T extends ReleaseAssetLike>(assets: T[]): T | undefined {
  const apks = assets.filter((a) => String(a.name || '').toLowerCase().endsWith('.apk'))
  if (apks.length === 0) return undefined
  const isTvName = (name: string) => /(?:^|[-_.])tv(?:[-_.]|$)/i.test(name) || name.toLowerCase().includes('cinebox-tv')
  const nonTv = apks.filter((a) => !isTvName(String(a.name || '')))
  return (
    nonTv.find((a) => String(a.name || '').toLowerCase().includes('android')) ||
    nonTv[0]
  )
}

/**
 * 精准筛选 Android TV 接收端 APK（如 CineBox-TV-1.4.0.apk）
 */
export function pickTvApkAsset<T extends ReleaseAssetLike>(assets: T[]): T | undefined {
  const apks = assets.filter((a) => String(a.name || '').toLowerCase().endsWith('.apk'))
  return apks.find((a) => {
    const n = String(a.name || '')
    return /(?:^|[-_.])tv(?:[-_.]|$)/i.test(n) || n.toLowerCase().includes('cinebox-tv')
  })
}
