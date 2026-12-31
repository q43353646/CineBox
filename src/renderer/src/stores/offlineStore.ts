import { defineStore } from 'pinia'
import type {
  ComicDetail,
  ComicImagePage,
  DanmakuItem,
  NetworkStatusInfo,
  OfflineChangeDirResult,
  OfflineComicDownloadRequest,
  OfflineComicManifest,
  OfflineDownloadTask,
  OfflinePauseReason,
  OfflineStateSnapshot,
  OfflineStorageStats,
  OfflineSwitchVideoSourceRequest,
  OfflineVideoDownloadRequest
} from '@shared/types'
import { buildComicOfflineTaskId, buildVideoOfflineTaskId } from '@shared/offlineHls'
import { normalizeComicTitle } from '@shared/comicChapterMatch'
import { clonePlainData } from '@shared/offlineSourceMatch'
import { isMobileApp } from '../bridge/env'
import { useAppStore } from './appStore'
import { useComicStore } from './comicStore'

export type CellularDecision = 'cancel' | 'once' | 'always'

interface CellularPromptState {
  visible: boolean
  mode: 'confirm-download' | 'paused-by-cellular'
  title: string
  message: string
  resolver: ((decision: CellularDecision) => void) | null
}

const EMPTY_STATS: OfflineStorageStats = {
  totalUsedBytes: 0,
  videoUsedBytes: 0,
  comicUsedBytes: 0,
  freeDiskBytes: 0,
  lowDiskThresholdBytes: 500 * 1024 * 1024,
  offlineRootDir: ''
}

let unsubOffline: (() => void) | null = null
let unsubNetwork: (() => void) | null = null

export const useOfflineStore = defineStore('offline', {
  state: () => ({
    initialized: false,
    tasks: [] as OfflineDownloadTask[],
    stats: { ...EMPTY_STATS } as OfflineStorageStats,
    network: { type: 'wifi', isWifi: true, isMetered: false } as NetworkStatusInfo,
    preparingComics: false,
    migratingDir: false,
    cellularPrompt: {
      visible: false,
      mode: 'confirm-download',
      title: '',
      message: '',
      resolver: null
    } as CellularPromptState
  }),

  getters: {
    activeQueueTasks: (state) =>
      state.tasks.filter((t) => t.status !== 'completed'),
    runningCount: (state) =>
      state.tasks.filter(
        (t) => t.status === 'downloading' || t.status === 'resolving' || t.status === 'queued'
      ).length,
    completedVideoTasks: (state) =>
      state.tasks.filter((t) => t.kind === 'video' && t.status === 'completed'),
    completedComicTasks: (state) =>
      state.tasks.filter((t) => t.kind === 'comic' && t.status === 'completed'),
    completedCount: (state) =>
      state.tasks.filter((t) => t.status === 'completed').length
  },

  actions: {
    applySnapshot(snap: OfflineStateSnapshot | null | undefined) {
      if (!snap) return
      if (Array.isArray(snap.tasks)) this.tasks = snap.tasks
      if (snap.stats) this.stats = snap.stats
      if (snap.network) this.network = snap.network
    },

    async init(force = false) {
      if (this.initialized && !force) return
      this.initialized = true
      const appStore = useAppStore()
      try {
        const allow = Boolean(appStore.settings?.allowCellularDownload)
        await window.cinebox.offlineSetAllowCellular(allow).catch(() => {})
        const snap = await window.cinebox.offlineGetState()
        this.applySnapshot(snap)
      } catch {
        // ignore
      }

      if (!unsubOffline) {
        unsubOffline = window.cinebox.onOfflineStateChange((snap) => {
          this.applySnapshot(snap)
        })
      }
      if (!unsubNetwork && isMobileApp) {
        unsubNetwork = window.cinebox.onNetworkStatusChange((ev) => {
          if (ev?.network) this.network = ev.network
          if (ev?.pausedByCellular) {
            this.openPausedByCellularNotice()
          }
        })
      }
    },

    async refresh() {
      try {
        const snap = await window.cinebox.offlineGetState()
        this.applySnapshot(snap)
      } catch {
        // ignore
      }
    },

    async setAllowCellular(allow: boolean) {
      const appStore = useAppStore()
      await appStore.updateSettings({ allowCellularDownload: allow })
      await window.cinebox.offlineSetAllowCellular(allow).catch(() => {})
    },

    openPausedByCellularNotice() {
      if (this.cellularPrompt.visible) return
      this.cellularPrompt = {
        visible: true,
        mode: 'paused-by-cellular',
        title: '已切换至移动网络',
        message: '检测到 Wi-Fi 已断开并切换为移动流量，正在进行的离线缓存已自动暂停以防偷跑流量。是否使用移动流量继续下载？',
        resolver: async (decision) => {
          if (decision === 'always') {
            await this.setAllowCellular(true)
            const snap = await window.cinebox.offlineResumeAll(true)
            this.applySnapshot(snap)
          } else if (decision === 'once') {
            const snap = await window.cinebox.offlineResumeAll(true)
            this.applySnapshot(snap)
          }
        }
      }
    },

    resolveCellularPrompt(decision: CellularDecision) {
      const cb = this.cellularPrompt.resolver
      this.cellularPrompt = {
        visible: false,
        mode: 'confirm-download',
        title: '',
        message: '',
        resolver: null
      }
      if (cb) cb(decision)
    },

    async ensureNetworkPermission(itemCount: number, label: string): Promise<{ ok: boolean; allowCellularOnce: boolean }> {
      // PC 桌面端无蜂窝流量概念，直接放行，绝不弹出流量/Wi-Fi 确认窗
      if (!isMobileApp) {
        return { ok: true, allowCellularOnce: false }
      }
      const appStore = useAppStore()
      const net = await window.cinebox.offlineGetNetworkStatus().catch(() => this.network)
      this.network = net

      if (net.type === 'none') {
        appStore.showToast('当前无网络连接，无法开始缓存下载', 'error')
        return { ok: false, allowCellularOnce: false }
      }
      if (net.isWifi || appStore.settings?.allowCellularDownload) {
        return { ok: true, allowCellularOnce: Boolean(appStore.settings?.allowCellularDownload) }
      }

      const decision = await new Promise<CellularDecision>((resolve) => {
        this.cellularPrompt = {
          visible: true,
          mode: 'confirm-download',
          title: '当前未连接 Wi-Fi',
          message: `你正在使用移动网络，缓存「${label}」（共 ${itemCount} 项）将消耗移动流量，是否继续下载？`,
          resolver: resolve
        }
      })

      if (decision === 'cancel') {
        return { ok: false, allowCellularOnce: false }
      }
      if (decision === 'always') {
        await this.setAllowCellular(true)
        return { ok: true, allowCellularOnce: true }
      }
      return { ok: true, allowCellularOnce: true }
    },

    async enqueueVideosWithGuard(
      requests: OfflineVideoDownloadRequest[],
      displayTitle?: string
    ): Promise<boolean> {
      if (!requests.length) return false
      await this.init()
      const perm = await this.ensureNetworkPermission(
        requests.length,
        displayTitle || requests[0].title || '影视剧集'
      )
      if (!perm.ok) return false

      const appStore = useAppStore()
      try {
        const finalReqs = clonePlainData(
          requests.map((r) => ({
            ...r,
            allowCellular: perm.allowCellularOnce
          }))
        )
        const snap = await window.cinebox.offlineEnqueueVideos(finalReqs)
        this.applySnapshot(snap)
        const lowDisk = snap.tasks.some((t) => t.pausedReason === 'low-disk')
        if (lowDisk) {
          appStore.showToast('设备可用空间不足 500 MB，任务已暂停，请先清理空间', 'error')
        } else {
          appStore.showToast(`已添加 ${requests.length} 集至离线缓存队列`, 'success')
        }
        return true
      } catch (err) {
        appStore.showToast(`添加离线缓存失败：${(err as Error).message || '未知错误'}`, 'error')
        return false
      }
    },

    async enqueueComicsWithGuard(
      detail: ComicDetail,
      chapters: Array<{ id: string; title: string; index: number }>
    ): Promise<boolean> {
      if (!chapters.length) return false
      await this.init()
      const perm = await this.ensureNetworkPermission(chapters.length, detail.title || '漫画章节')
      if (!perm.ok) return false

      const appStore = useAppStore()
      const comicStore = useComicStore()
      const src = comicStore.getSourceById(detail.sourceId)
      const manualProxy =
        appStore.settings?.proxyMode === 'manual' ? appStore.settings.manualProxyUrl : undefined

      this.preparingComics = true
      const comicKey = normalizeComicTitle(detail.title) || `${detail.sourceId}:${detail.id}`
      const requests: OfflineComicDownloadRequest[] = []
      let failedChapters = 0

      try {
        // 逐话解析图片列表（复用已有 chapterPagesCache，并发 2 路避免触发漫画站限流）
        let cursor = 0
        const workers = Array.from({ length: Math.min(2, chapters.length) }, async () => {
          while (cursor < chapters.length) {
            const ch = chapters[cursor++]
            try {
              const pages = await comicStore.loadChapterImages(
                detail.sourceId,
                detail.id,
                ch.id,
                detail.extra
              )
              if (pages.length > 0) {
                requests.push({
                  comicKey,
                  sourceId: detail.sourceId,
                  sourceName: detail.sourceName,
                  comicId: detail.id,
                  title: detail.title,
                  cover: detail.cover,
                  coverReferer: detail.coverReferer,
                  chapterId: ch.id,
                  chapterTitle: ch.title,
                  chapterIndex: ch.index,
                  totalChapters: detail.chapters.length,
                  extra: detail.extra,
                  pages,
                  requiresProxy: Boolean(src?.requiresProxy),
                  manualProxyUrl: manualProxy,
                  allowCellular: perm.allowCellularOnce
                })
              } else {
                failedChapters++
              }
            } catch {
              failedChapters++
            }
          }
        })
        await Promise.all(workers)
      } finally {
        this.preparingComics = false
      }

      if (requests.length === 0) {
        appStore.showToast('未能获取所选章节图片清单，请稍后重试或换源', 'error')
        return false
      }

      try {
        // 深度脱壳剥离 Vue 3 Reactive Proxy，杜绝 Electron IPC Structured Clone 抛出 "An object could not be cloned"
        const plainRequests = clonePlainData(requests)
        const snap = await window.cinebox.offlineEnqueueComics(plainRequests)
        this.applySnapshot(snap)
        const lowDisk = snap.tasks.some((t) => t.pausedReason === 'low-disk')
        if (lowDisk) {
          appStore.showToast('设备可用空间不足 500 MB，任务已暂停，请先清理空间', 'error')
        } else if (failedChapters > 0) {
          appStore.showToast(
            `已加入 ${requests.length} 话至缓存队列（${failedChapters} 话解析失败）`,
            'info'
          )
        } else {
          appStore.showToast(`已添加 ${requests.length} 话至离线缓存队列`, 'success')
        }
        return true
      } catch (err) {
        appStore.showToast(`漫画加入缓存失败：${(err as Error).message || '未知错误'}`, 'error')
        return false
      }
    },

    async switchVideoSourcesWithGuard(
      requests: OfflineSwitchVideoSourceRequest[],
      displayTitle?: string
    ): Promise<boolean> {
      if (!requests.length) return false
      await this.init()
      const perm = await this.ensureNetworkPermission(
        requests.length,
        displayTitle || '换源重下'
      )
      if (!perm.ok) return false

      const appStore = useAppStore()
      try {
        const plainReqs = clonePlainData(
          requests.map((r) => ({
            ...r,
            allowCellular: perm.allowCellularOnce
          }))
        )
        const snap = await window.cinebox.offlineSwitchVideoSources(plainReqs)
        this.applySnapshot(snap)
        appStore.showToast(
          requests.length > 1
            ? `已将 ${requests.length} 集切换至「${requests[0].sourceName}」重新缓存`
            : `已切换至「${requests[0].sourceName}」重新缓存`,
          'success'
        )
        return true
      } catch (err) {
        appStore.showToast(`换源重下失败：${(err as Error).message || '未知错误'}`, 'error')
        return false
      }
    },

    async pickAndChangeDir(): Promise<OfflineChangeDirResult> {
      if (isMobileApp) {
        return { ok: false, error: '移动端使用应用私有目录存储' }
      }
      if (this.migratingDir) {
        return { ok: false, error: '正在迁移缓存目录，请稍候' }
      }
      const appStore = useAppStore()
      this.migratingDir = true
      try {
        const res = await window.cinebox.offlinePickAndChangeDir()
        if (res.cancelled) return res
        if (res.snapshot) {
          this.applySnapshot(res.snapshot)
        }
        if (res.ok) {
          if (res.newRootDir && appStore.settings) {
            appStore.settings = { ...appStore.settings, offlineDownloadDir: res.newRootDir }
          }
          if (res.warning) {
            appStore.showToast(res.warning, 'info')
          } else {
            const extras: string[] = []
            if (res.migratedCount) extras.push(`迁移 ${res.migratedCount} 项`)
            if (res.mergedCount) extras.push(`合并历史 ${res.mergedCount} 项`)
            appStore.showToast(
              extras.length > 0
                ? `缓存目录已更新（${extras.join('，')}）`
                : '缓存目录已更新',
              'success'
            )
          }
        } else if (res.error) {
          appStore.showToast(res.error, 'error')
        }
        return res
      } catch (err) {
        const msg = (err as Error).message || '切换缓存目录失败'
        appStore.showToast(msg, 'error')
        return { ok: false, error: msg }
      } finally {
        this.migratingDir = false
      }
    },

    async pauseTask(taskId: string, reason: OfflinePauseReason = 'user') {
      const snap = await window.cinebox.offlinePauseTask(taskId, reason)
      this.applySnapshot(snap)
    },

    async pauseAll(reason: OfflinePauseReason = 'user') {
      const snap = await window.cinebox.offlinePauseAll(reason)
      this.applySnapshot(snap)
    },

    async resumeTaskWithGuard(taskId: string) {
      const task = this.tasks.find((t) => t.id === taskId)
      const perm = await this.ensureNetworkPermission(1, task ? `${task.title} ${task.subTitle}` : '缓存任务')
      if (!perm.ok) return
      const snap = await window.cinebox.offlineResumeTask(taskId, perm.allowCellularOnce)
      this.applySnapshot(snap)
    },

    async resumeAllWithGuard() {
      const paused = this.tasks.filter((t) => t.status === 'paused' || t.status === 'error')
      if (paused.length === 0) return
      const perm = await this.ensureNetworkPermission(paused.length, '全部暂停任务')
      if (!perm.ok) return
      const snap = await window.cinebox.offlineResumeAll(perm.allowCellularOnce)
      this.applySnapshot(snap)
    },

    async removeTask(taskId: string) {
      const snap = await window.cinebox.offlineRemoveTask(taskId)
      this.applySnapshot(snap)
    },

    async removeGroup(kind: 'video' | 'comic', groupKey: string) {
      const snap = await window.cinebox.offlineRemoveGroup(kind, groupKey)
      this.applySnapshot(snap)
    },

    async clearAll(kind?: 'video' | 'comic') {
      const snap = await window.cinebox.offlineClearAll(kind)
      this.applySnapshot(snap)
    },

    buildOfflineUrl(relPath?: string): string {
      if (!relPath) return ''
      const appStore = useAppStore()
      if (!appStore.proxyBaseUrl) return ''
      const encoded = relPath
        .split('/')
        .map((seg) => encodeURIComponent(seg))
        .join('/')
      return `${appStore.proxyBaseUrl}/offline/${encoded}`
    },

    getVideoEpisodeTask(mediaKey: string, episodeIndex: number): OfflineDownloadTask | undefined {
      if (!mediaKey) return undefined
      const id = buildVideoOfflineTaskId(mediaKey, episodeIndex)
      return this.tasks.find((t) => t.id === id)
    },

    findCompletedVideo(
      mediaKey: string,
      episodeIndex: number
    ): {
      task: OfflineDownloadTask
      localPlayUrl: string
      danmakuUrl: string
      isHls: boolean
    } | null {
      const task = this.getVideoEpisodeTask(mediaKey, episodeIndex)
      if (!task || task.status !== 'completed' || !task.localRelPath) return null
      const localPlayUrl = this.buildOfflineUrl(task.localRelPath)
      if (!localPlayUrl) return null
      return {
        task,
        localPlayUrl,
        danmakuUrl: task.danmakuRelPath ? this.buildOfflineUrl(task.danmakuRelPath) : '',
        isHls: task.isHls ?? task.localRelPath.toLowerCase().endsWith('.m3u8')
      }
    },

    async loadOfflineVideoDanmaku(task: OfflineDownloadTask): Promise<DanmakuItem[]> {
      if (!task.danmakuRelPath) return []
      const url = this.buildOfflineUrl(task.danmakuRelPath)
      if (!url) return []
      try {
        const resp = await fetch(url)
        if (!resp.ok) return []
        const list = (await resp.json()) as DanmakuItem[]
        return Array.isArray(list) ? list : []
      } catch {
        return []
      }
    },

    getComicChapterTask(
      sourceId: string,
      comicId: string,
      chapterId: string
    ): OfflineDownloadTask | undefined {
      const id = buildComicOfflineTaskId(sourceId, comicId, chapterId)
      return this.tasks.find((t) => t.id === id)
    },

    findCompletedComicChapter(
      sourceId: string,
      comicId: string,
      chapterId: string
    ): OfflineDownloadTask | null {
      const task = this.getComicChapterTask(sourceId, comicId, chapterId)
      if (!task || task.status !== 'completed' || !task.localRelPath) return null
      return task
    },

    async loadOfflineComicPages(task: OfflineDownloadTask): Promise<ComicImagePage[] | null> {
      if (!task.localRelPath) return null
      const manifestUrl = this.buildOfflineUrl(task.localRelPath)
      if (!manifestUrl) return null
      try {
        const resp = await fetch(manifestUrl)
        if (!resp.ok) return null
        const manifest = (await resp.json()) as OfflineComicManifest
        if (!Array.isArray(manifest.pages) || manifest.pages.length === 0) return null
        const dirRel = task.localRelPath.replace(/\/[^/]+$/, '')
        return manifest.pages.map((p) => ({
          url: this.buildOfflineUrl(`${dirRel}/${p.fileName}`),
          modifyImageScript: p.modifyImageScript
        }))
      } catch {
        return null
      }
    }
  }
})
