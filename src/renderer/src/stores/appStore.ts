import { defineStore } from 'pinia'
import type {
  AppSettings,
  FavoriteItem,
  ThemeMode,
  UpdateState,
  VideoSource,
  WatchHistoryItem,
  WebSiteRule
} from '@shared/types'

export type DiscoverTabId = 'tv' | 'movie' | 'anime' | 'show' | 'source'

export const useAppStore = defineStore('app', {
  state: () => ({
    version: '1.3.1',
    proxyBaseUrl: '',
    dataDir: '',
    isPortable: false,
    themeMode: 'light' as ThemeMode,
    discoverTab: 'tv' as DiscoverTabId,
    sources: [] as VideoSource[],
    webRules: [] as WebSiteRule[],
    history: [] as WatchHistoryItem[],
    favorites: [] as FavoriteItem[],
    settings: null as AppSettings | null,
    updateState: {
      status: 'idle',
      currentVersion: '1.3.1'
    } as UpdateState,
    showUpdateModal: false,
    toastMessage: '',
    toastType: 'info' as 'info' | 'success' | 'error'
  }),

  actions: {
    applyTheme(mode: ThemeMode) {
      this.themeMode = mode
      const root = document.documentElement
      if (mode === 'dark') {
        root.classList.add('dark')
      } else {
        root.classList.remove('dark')
      }
    },

    applyAnimations(disabled: boolean) {
      const root = document.documentElement
      if (disabled) root.classList.add('no-anim')
      else root.classList.remove('no-anim')
    },

    setDiscoverTab(tab: DiscoverTabId) {
      this.discoverTab = tab
    },

    async toggleTheme() {
      const next: ThemeMode = this.themeMode === 'dark' ? 'light' : 'dark'
      this.applyTheme(next)
      await this.updateSettings({ themeMode: next })
      this.showToast(next === 'dark' ? '已切换至深色模式' : '已切换至纯白浅色模式')
    },

    showToast(message: string, type: 'info' | 'success' | 'error' = 'info') {
      this.toastMessage = message
      this.toastType = type
      setTimeout(() => {
        if (this.toastMessage === message) {
          this.toastMessage = ''
        }
      }, 3200)
    },

    async init() {
      const [info, sources, webRules, history, favorites, settings, updateState] = await Promise.all([
        window.cinebox.getAppInfo(),
        window.cinebox.getSources(),
        window.cinebox.getWebRules(),
        window.cinebox.getHistory(),
        window.cinebox.getFavorites(),
        window.cinebox.getSettings(),
        window.cinebox.getUpdateState()
      ])
      this.version = info.version
      this.proxyBaseUrl = info.proxyBaseUrl
      this.dataDir = info.dataDir
      this.isPortable = info.isPortable
      this.sources = sources
      this.webRules = webRules
      this.history = history
      this.favorites = favorites
      this.settings = settings
      this.updateState = updateState
      this.applyTheme(settings.themeMode || 'light')
      this.applyAnimations(Boolean(settings.disableAnimations))

      window.cinebox.onUpdateState((next) => {
        const prev = this.updateState.status
        this.updateState = next
        if (
          (next.status === 'available' || next.status === 'downloaded') &&
          prev !== next.status
        ) {
          this.showUpdateModal = true
        }
      })
    },

    async refreshSources() {
      this.sources = await window.cinebox.getSources()
    },

    async saveSources(sources: VideoSource[]) {
      this.sources = await window.cinebox.saveSources(sources)
    },

    async refreshWebRules() {
      this.webRules = await window.cinebox.getWebRules()
    },

    async saveWebRules(rules: WebSiteRule[]) {
      this.webRules = await window.cinebox.saveWebRules(rules)
    },

    async refreshHistory() {
      this.history = await window.cinebox.getHistory()
    },

    async upsertHistory(item: WatchHistoryItem) {
      if (this.settings?.incognitoMode) return
      this.history = await window.cinebox.upsertHistory(item)
    },

    async removeHistory(key: string) {
      this.history = await window.cinebox.removeHistory(key)
    },

    async clearHistory() {
      this.history = await window.cinebox.clearHistory()
    },

    async toggleFavorite(item: Omit<FavoriteItem, 'addedAt'>) {
      const res = await window.cinebox.toggleFavorite(item)
      this.favorites = res.list
      this.showToast(res.favorited ? '已加入追剧收藏' : '已移出追剧收藏', 'success')
      return res.favorited
    },

    isFavorited(key: string): boolean {
      return this.favorites.some((f) => f.key === key)
    },

    async updateSettings(patch: Partial<AppSettings>) {
      this.settings = await window.cinebox.updateSettings(patch)
      if (patch.themeMode) {
        this.applyTheme(patch.themeMode)
      }
      if (typeof patch.disableAnimations === 'boolean') {
        this.applyAnimations(patch.disableAnimations)
      }
    },

    async reloadAfterSync() {
      const [sources, webRules, history, favorites, settings] = await Promise.all([
        window.cinebox.getSources(),
        window.cinebox.getWebRules(),
        window.cinebox.getHistory(),
        window.cinebox.getFavorites(),
        window.cinebox.getSettings()
      ])
      this.sources = sources
      this.webRules = webRules
      this.history = history
      this.favorites = favorites
      this.settings = settings
    },

    async checkUpdate(silent = false) {
      const st = await window.cinebox.checkForUpdates(silent)
      this.updateState = st
      if (!silent) {
        if (st.status === 'available' || st.status === 'downloaded') {
          this.showUpdateModal = true
        } else if (st.status === 'not-available') {
          this.showToast(`当前已是最新版本 v${this.version}`, 'success')
        } else if (st.status === 'error' && st.error) {
          this.showToast(st.error, 'error')
        }
      }
    }
  }
})
