import { describe, expect, it } from 'vitest'
import { pickMobileApkAsset, pickTvApkAsset } from '../src/shared/releaseAssets'

describe('Release APK asset isolation (Mobile vs CineBox TV)', () => {
  const assets = [
    { name: 'CineBox-Setup-1.4.0.exe', browser_download_url: 'https://example.com/setup.exe', size: 80_000_000 },
    { name: 'CineBox-TV-1.4.0.apk', browser_download_url: 'https://example.com/tv.apk', size: 5_500_000 },
    { name: 'CineBox-Android-1.4.0.apk', browser_download_url: 'https://example.com/android.apk', size: 8_300_000 }
  ]

  it('mobile updater skips CineBox-TV APK even when TV APK appears first', () => {
    const picked = pickMobileApkAsset(assets)
    expect(picked?.name).toBe('CineBox-Android-1.4.0.apk')
  })

  it('mobile updater returns undefined when only TV APK exists', () => {
    const onlyTv = [assets[0], assets[1]]
    expect(pickMobileApkAsset(onlyTv)).toBeUndefined()
  })

  it('tv updater strictly picks CineBox-TV APK and ignores mobile APK', () => {
    const picked = pickTvApkAsset(assets)
    expect(picked?.name).toBe('CineBox-TV-1.4.0.apk')
    expect(pickTvApkAsset([assets[0], assets[2]])).toBeUndefined()
  })
})
