import fs from 'fs'
import path from 'path'
import { app, BrowserWindow, Menu, nativeImage, shell, Tray } from 'electron'
import { DanmakuManager } from './danmaku/manager'
import { registerIpcHandlers } from './ipc/registerIpc'
import { LocalStreamProxy } from './proxy/streamProxy'
import { CatalogService } from './services/catalogService'
import { DetailService } from './services/detailService'
import { SystemProxyResolver } from './services/proxyDetector'
import { SourceEngine, destroySourceEngineAgents } from './services/sourceEngine'
import { StreamSniffer } from './services/streamSniffer'
import { WebRuleEngine, destroyWebRuleEngineAgents } from './services/webRuleEngine'
import { LocalStore } from './store/localStore'
import { AppUpdaterManager } from './updater/autoUpdater'
import { ComicHostBridge } from './services/comicHostBridge'
import { OfflineDownloadManager } from './services/offlineDownloadManager'

const gotTheLock = app.requestSingleInstanceLock()
if (!gotTheLock) {
  app.quit()
}

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let activeStreamSniffer: StreamSniffer | null = null
let activeComicBridge: ComicHostBridge | null = null
let activeOfflineManager: OfflineDownloadManager | null = null
let autoUpdateTimer: ReturnType<typeof setTimeout> | null = null
let exitCleanedUp = false
const proxy = new LocalStreamProxy()

/**
 * 幂等同步清场：释放托盘图标、隐藏嗅探窗口、本地流代理 Keep-Alive 套接字及上游长连接池，
 * 确保应用关闭或 NSIS 覆盖安装时进程毫秒级退净，不再弹出「CineBox 无法关闭」。
 */
function cleanupBeforeExit(destroyWindows = false): void {
  if (autoUpdateTimer) {
    clearTimeout(autoUpdateTimer)
    autoUpdateTimer = null
  }
  if (tray) {
    try {
      if (!tray.isDestroyed()) tray.destroy()
    } catch {
      // ignore tray destroy error
    }
    tray = null
  }
  try {
    activeStreamSniffer?.destroyAll()
  } catch {
    // ignore
  }
  try {
    activeComicBridge?.destroy()
  } catch {
    // ignore
  }
  try {
    activeOfflineManager?.dispose()
  } catch {
    // ignore
  }
  if (!exitCleanedUp) {
    exitCleanedUp = true
    proxy.forceStop()
    destroySourceEngineAgents()
    destroyWebRuleEngineAgents()
  }
  if (destroyWindows) {
    for (const win of BrowserWindow.getAllWindows()) {
      try {
        if (!win.isDestroyed()) win.destroy()
      } catch {
        // ignore
      }
    }
    mainWindow = null
  }
}

function resolveIconPath(): string {
  const candidates = [
    path.join(process.resourcesPath || '', 'icon.png'),
    path.join(app.getAppPath(), 'resources', 'icon.png'),
    path.join(process.cwd(), 'resources', 'icon.png')
  ]
  return candidates.find((p) => p && fs.existsSync(p)) || ''
}

function createWindow(store: LocalStore): BrowserWindow {
  const settings = store.getSettings()
  const iconPath = resolveIconPath()

  const win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1040,
    minHeight: 680,
    frame: false,
    backgroundColor: settings.themeMode === 'dark' ? '#161719' : '#ffffff',
    show: true,
    alwaysOnTop: settings.alwaysOnTop,
    icon: iconPath ? nativeImage.createFromPath(iconPath) : undefined,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webSecurity: false
    }
  })

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      shell.openExternal(url)
    }
    return { action: 'deny' }
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    win.loadFile(path.join(__dirname, '../renderer/index.html'))
  }

  return win
}

function setupTray(win: BrowserWindow): void {
  const iconPath = resolveIconPath()
  if (!iconPath) return
  try {
    const img = nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 })
    tray = new Tray(img)
    tray.setToolTip('CineBox 聚合影院')
    const menu = Menu.buildFromTemplate([
      {
        label: '显示主窗口',
        click: () => {
          if (win.isMinimized()) win.restore()
          win.show()
          win.focus()
        }
      },
      { type: 'separator' },
      {
        label: '退出 CineBox',
        click: () => {
          app.quit()
        }
      }
    ])
    tray.setContextMenu(menu)
    tray.on('double-click', () => {
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
    })
  } catch {
    // ignore tray error
  }
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
  }
})

app.whenReady().then(async () => {
  app.setAppUserModelId('com.q43353646.cinebox')

  const store = new LocalStore()
  proxy.configureDiskCache(path.join(app.getPath('userData'), 'stream-cache'), 180 * 1024 * 1024)
  await proxy.start()

  const proxyResolver = new SystemProxyResolver()
  const comicBridge = new ComicHostBridge(store, proxyResolver)
  activeComicBridge = comicBridge
  proxy.attachComicBridge(comicBridge)
  const sourceEngine = new SourceEngine()
  const webRuleEngine = new WebRuleEngine()
  const streamSniffer = new StreamSniffer()
  activeStreamSniffer = streamSniffer
  const catalogService = new CatalogService()
  const detailService = new DetailService()
  const danmakuManager = new DanmakuManager({
    getCustomApi: () => store.getSettings().customDanmakuApi,
    getCustomToken: () => store.getSettings().customDanmakuToken,
    getEnabledSources: () => store.getSettings().danmakuSources
  })
  const updater = new AppUpdaterManager(store, proxyResolver, () => mainWindow, () => {
    // 仅提前释放阻塞退出的后台资源（代理套接字/托盘/嗅探窗/连接池），窗口交由 quitAndInstall 拉起安装器后立即销毁
    cleanupBeforeExit(false)
  })
  const offlineManager = new OfflineDownloadManager(app.getPath('userData'), {
    streamSniffer,
    danmakuManager,
    comicBridge,
    customRootDir: store.getSettings().offlineDownloadDir || undefined,
    onRootDirChanged: (newRootDir) => {
      proxy.configureOfflineRoot(newRootDir)
      store.updateSettings({ offlineDownloadDir: newRootDir })
    },
    onStateChange: (snapshot) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('offline:state', snapshot)
      }
    }
  })
  activeOfflineManager = offlineManager
  proxy.configureOfflineRoot(offlineManager.getOfflineRootDir())

  registerIpcHandlers({
    getWindow: () => mainWindow,
    store,
    proxy,
    proxyResolver,
    sourceEngine,
    webRuleEngine,
    streamSniffer,
    catalogService,
    detailService,
    danmakuManager,
    updater,
    comicBridge,
    offlineManager
  })

  mainWindow = createWindow(store)
  mainWindow.on('closed', () => {
    mainWindow = null
    // 主窗口关闭（含 NSIS 覆盖安装发送 WM_CLOSE）时同步销毁隐藏嗅探窗口，确保立即触发退出
    activeStreamSniffer?.destroyAll()
  })
  setupTray(mainWindow)

  // 默认勾选：启动 4 秒后静默检查 GitHub Releases 更新
  if (store.getSettings().autoCheckUpdate) {
    autoUpdateTimer = setTimeout(() => {
      autoUpdateTimer = null
      updater.checkForUpdates(true).catch(() => {})
    }, 4000)
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createWindow(store)
    }
  })
})

app.on('window-all-closed', () => {
  cleanupBeforeExit(false)
  if (process.platform !== 'darwin') {
    app.quit()
    setTimeout(() => {
      app.exit(0)
    }, 600).unref()
  }
})

app.on('before-quit', () => {
  cleanupBeforeExit(false)
})

app.on('will-quit', () => {
  cleanupBeforeExit(true)
})
