import { createApp } from 'vue'
import { createPinia } from 'pinia'
import { Capacitor } from '@capacitor/core'
import { App as CapApp } from '@capacitor/app'
import { StatusBar, Style } from '@capacitor/status-bar'
import App from './App.vue'
import { router } from './router'
import { createAndroidCineBoxApi } from './bridge/androidBridge'
import './style.css'

// 非 Electron 环境（Android Capacitor APK / 移动端浏览器预览）自动挂载跨平台桥接实现
if (typeof window !== 'undefined' && !window.cinebox) {
  window.cinebox = createAndroidCineBoxApi()
}

if (Capacitor.isNativePlatform()) {
  StatusBar.setOverlaysWebView({ overlay: false }).catch(() => {})
  StatusBar.setStyle({ style: Style.Light }).catch(() => {})

  let lastBackAt = 0
  CapApp.addListener('backButton', () => {
    const cur = router.currentRoute.value
    const path = cur.path
    // 设置页二级子页：先退回设置一级列表
    if (path === '/settings' && cur.query.section) {
      router.back()
      return
    }
    // 非四大根 Tab 页（如详情页、片源管理、设置一级页）：一律返回上一页
    if (path !== '/' && path !== '/search' && path !== '/library' && path !== '/me') {
      if (window.history.length > 1) {
        router.back()
      } else {
        router.replace(path === '/sources' || path === '/settings' ? '/me' : '/')
      }
      return
    }
    // 在搜索/片单/我的根页按返回键 -> 回到发现首页
    if (path !== '/') {
      router.push('/')
      return
    }
    // 在发现首页双击退出
    const now = Date.now()
    if (now - lastBackAt < 1800) {
      CapApp.exitApp()
    } else {
      lastBackAt = now
    }
  }).catch(() => {})
}

const app = createApp(App)
app.use(createPinia())
app.use(router)
app.mount('#app')
