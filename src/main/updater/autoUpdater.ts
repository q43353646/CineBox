import { app, BrowserWindow, shell } from 'electron'
import { autoUpdater } from 'electron-updater'
import axios from 'axios'
import type { UpdateState } from '../../shared/types'
import type { LocalStore } from '../store/localStore'
import type { SystemProxyResolver } from '../services/proxyDetector'

const REPO_OWNER = 'q43353646'
const REPO_NAME = 'CineBox'
const RELEASES_API = `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/releases/latest`
const RELEASES_PAGE = `https://github.com/${REPO_OWNER}/${REPO_NAME}/releases`

function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0)
  const pb = b.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0)
  const len = Math.max(pa.length, pb.length)
  for (let i = 0; i < len; i++) {
    const da = pa[i] || 0
    const db = pb[i] || 0
    if (da > db) return 1
    if (da < db) return -1
  }
  return 0
}

export class AppUpdaterManager {
  private state: UpdateState
  private readonly isPortable: boolean
  private getWindow: () => BrowserWindow | null
  private store: LocalStore
  private proxyResolver: SystemProxyResolver
  private onBeforeQuitForInstall?: () => void

  constructor(
    store: LocalStore,
    proxyResolver: SystemProxyResolver,
    getWindow: () => BrowserWindow | null,
    onBeforeQuitForInstall?: () => void
  ) {
    this.store = store
    this.proxyResolver = proxyResolver
    this.getWindow = getWindow
    this.onBeforeQuitForInstall = onBeforeQuitForInstall
    this.isPortable = Boolean(process.env.PORTABLE_EXECUTABLE_DIR)
    this.state = {
      status: 'idle',
      currentVersion: app.getVersion(),
      releaseUrl: RELEASES_PAGE,
      isPortable: this.isPortable
    }

    autoUpdater.autoDownload = false
    autoUpdater.autoInstallOnAppQuit = true
    autoUpdater.allowPrerelease = false

    this.bindElectronUpdaterEvents()
  }

  getState(): UpdateState {
    return { ...this.state }
  }

  private emit(patch: Partial<UpdateState>): void {
    this.state = { ...this.state, ...patch }
    const win = this.getWindow()
    if (win && !win.isDestroyed()) {
      win.webContents.send('updater:state', this.getState())
    }
  }

  private applyProxyPrefix(url: string): string {
    const prefix = (this.store.getSettings().githubProxyPrefix || '').trim()
    if (!prefix) return url
    const normalized = prefix.endsWith('/') ? prefix : `${prefix}/`
    return `${normalized}${url}`
  }

  private bindElectronUpdaterEvents(): void {
    autoUpdater.on('checking-for-update', () => {
      this.emit({ status: 'checking', error: undefined })
    })

    autoUpdater.on('update-available', (info) => {
      const notes =
        typeof info.releaseNotes === 'string'
          ? info.releaseNotes
          : Array.isArray(info.releaseNotes)
            ? info.releaseNotes.map((r) => r.note || '').join('\n')
            : ''
      this.emit({
        status: 'available',
        latestVersion: info.version,
        releaseNotes: notes || '包含新功能改进与稳定性修复。',
        releaseUrl: `${RELEASES_PAGE}/tag/v${info.version}`
      })
    })

    autoUpdater.on('update-not-available', () => {
      this.emit({
        status: 'not-available',
        latestVersion: app.getVersion(),
        error: undefined
      })
    })

    autoUpdater.on('download-progress', (progress) => {
      this.emit({
        status: 'downloading',
        percent: Math.round(progress.percent * 10) / 10,
        bytesPerSecond: progress.bytesPerSecond,
        transferred: progress.transferred,
        total: progress.total
      })
    })

    autoUpdater.on('update-downloaded', (info) => {
      this.emit({
        status: 'downloaded',
        latestVersion: info.version,
        percent: 100
      })
    })

    autoUpdater.on('error', (err) => {
      this.emit({
        status: 'error',
        error: err?.message || '检查更新失败，可在设置中配置 GitHub 加速镜像后重试'
      })
    })
  }

  async checkForUpdates(silent = false): Promise<UpdateState> {
    this.emit({ status: 'checking', error: undefined })

    // 优先通过 GitHub Releases API 探测最新 Release（智能感知系统代理，同时兼容加速镜像）
    try {
      const settings = this.store.getSettings()
      const proxyInfo = await this.proxyResolver.resolve(settings.proxyMode, settings.manualProxyUrl)
      const agent = proxyInfo.enabled ? this.proxyResolver.getAgent(proxyInfo.proxyUrl) : undefined
      const res = await axios.get(RELEASES_API, {
        timeout: 10000,
        proxy: false,
        httpsAgent: agent,
        httpAgent: agent,
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': `CineBox/${app.getVersion()}`
        }
      })
      const tagName = String(res.data?.tag_name || '')
      const latest = tagName.replace(/^v/i, '')
      const current = app.getVersion()
      const notes = String(res.data?.body || '').trim()
      const htmlUrl = String(res.data?.html_url || RELEASES_PAGE)
      const assets = Array.isArray(res.data?.assets) ? res.data.assets : []
      const targetAsset = assets.find((a: Record<string, unknown>) => {
        const name = String(a.name || '').toLowerCase()
        if (this.isPortable) return name.includes('portable') && name.endsWith('.exe')
        return name.includes('setup') && name.endsWith('.exe')
      })
      const rawDownload = String(targetAsset?.browser_download_url || htmlUrl)

      if (latest && compareSemver(latest, current) > 0) {
        const ignored = this.store.getSettings().ignoredUpdateVersion
        if (silent && ignored === latest) {
          this.emit({ status: 'idle', latestVersion: latest })
          return this.getState()
        }

        // 若当前是正式打包的安装版（非开发态且非便携版），配置好 electron-updater 源准备原生增量/安装包升级
        if (app.isPackaged && !this.isPortable) {
          const proxy = (this.store.getSettings().githubProxyPrefix || '').trim()
          if (proxy) {
            const baseReleaseUrl = `https://github.com/${REPO_OWNER}/${REPO_NAME}/releases/download/${tagName}`
            autoUpdater.setFeedURL({
              provider: 'generic',
              url: this.applyProxyPrefix(baseReleaseUrl)
            })
          }
          try {
            await autoUpdater.checkForUpdates()
          } catch {
            // 若 electron-updater 直连校验异常，保留 API 发现的可用版本与下载链接供客户端拉取
            this.emit({
              status: 'available',
              latestVersion: latest,
              releaseNotes: notes || '检测到新版本，点击即可下载安装。',
              releaseUrl: htmlUrl,
              downloadUrl: this.applyProxyPrefix(rawDownload)
            })
          }
        } else {
          this.emit({
            status: 'available',
            latestVersion: latest,
            releaseNotes: notes || '检测到新版本，点击即可前往下载。',
            releaseUrl: htmlUrl,
            downloadUrl: this.applyProxyPrefix(rawDownload)
          })
        }
        return this.getState()
      }

      this.emit({
        status: silent ? 'idle' : 'not-available',
        latestVersion: latest || current,
        releaseUrl: htmlUrl
      })
      return this.getState()
    } catch (err) {
      // GitHub API 404 通常意味着尚未发布首个 Release
      const statusCode = (err as { response?: { status?: number } })?.response?.status
      if (statusCode === 404) {
        this.emit({
          status: silent ? 'idle' : 'not-available',
          latestVersion: app.getVersion(),
          error: undefined
        })
        return this.getState()
      }

      // 回退尝试 electron-updater 原生检查
      if (app.isPackaged && !this.isPortable) {
        try {
          await autoUpdater.checkForUpdates()
          return this.getState()
        } catch {
          // ignore
        }
      }

      this.emit({
        status: silent ? 'idle' : 'error',
        error: silent
          ? undefined
          : `连接 GitHub Releases 失败（${(err as Error).message}），可在设置中填写 GitHub 加速镜像地址`
      })
      return this.getState()
    }
  }

  async downloadUpdate(): Promise<void> {
    if (app.isPackaged && !this.isPortable) {
      this.emit({ status: 'downloading', percent: 0, error: undefined })
      try {
        await autoUpdater.downloadUpdate()
        return
      } catch (err) {
        // 如果原生下载受阻但有直链，则打开下载页兜底
        if (this.state.downloadUrl) {
          await shell.openExternal(this.state.downloadUrl)
          this.emit({
            status: 'available',
            error: `内嵌下载通道受阻，已通过浏览器拉起下载（${(err as Error).message}）`
          })
          return
        }
        this.emit({ status: 'error', error: (err as Error).message })
      }
    } else {
      const target = this.state.downloadUrl || this.state.releaseUrl || RELEASES_PAGE
      await shell.openExternal(target)
    }
  }

  quitAndInstall(): void {
    try {
      this.onBeforeQuitForInstall?.()
    } catch {
      // ignore pre-install cleanup errors
    }
    // 先由 electron-updater 同步拉起 NSIS 安装进程，再立即销毁窗口并兜底强退
    autoUpdater.quitAndInstall(false, true)
    for (const win of BrowserWindow.getAllWindows()) {
      try {
        if (!win.isDestroyed()) win.destroy()
      } catch {
        // ignore
      }
    }
    setTimeout(() => {
      app.exit(0)
    }, 500).unref()
  }

  ignoreVersion(version: string): void {
    this.store.updateSettings({ ignoredUpdateVersion: version })
    this.emit({ status: 'idle' })
  }
}
