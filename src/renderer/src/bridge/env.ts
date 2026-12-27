import { Capacitor } from '@capacitor/core'
import { ref } from 'vue'

export function isNativeAndroid(): boolean {
  try {
    return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android'
  } catch {
    return false
  }
}

export function isNativeMobile(): boolean {
  try {
    return Capacitor.isNativePlatform()
  } catch {
    return false
  }
}

/**
 * 平台级界面模式判定：
 * - Android APK（无论手机竖屏还是平板横屏）恒为 true，彻底使用移动端界面体系
 * - Windows Electron 桌面端恒为 false，保持桌面布局零回归
 */
export const isMobileApp = isNativeMobile()

export function isElectronDesktop(): boolean {
  return typeof window !== 'undefined' && !isMobileApp && Boolean((window as any).cinebox)
}

export const isMobileScreen = ref(
  typeof window !== 'undefined' ? isMobileApp || window.innerWidth < 768 : false
)

if (typeof window !== 'undefined') {
  const onResize = () => {
    isMobileScreen.value = isMobileApp || window.innerWidth < 768
  }
  window.addEventListener('resize', onResize, { passive: true })
}
