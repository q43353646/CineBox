import fs from 'fs'
import path from 'path'
import { app, BrowserWindow, Menu, nativeImage, shell, Tray } from 'electron'
import { DanmakuManager } from './danmaku/manager'
import { registerIpcHandlers } from './ipc/registerIpc'
import { LocalStreamProxy } from './proxy/streamProxy'
import { CatalogService } from './services/catalogService'
import { DetailService } from './services/detailService'
import { SystemProxyResolver } from './services/proxyDetector'
import { SourceEngine } from './services/sourceEngine'
import { StreamSniffer } from './services/streamSniffer'
import { WebRuleEngine } from './services/webRuleEngine'
import { LocalStore } from './store/localStore'
import { AppUpdaterManager } from './updater/autoUpdater'

const gotTheLock = app.requestSingleInstanceLock()
if (!gotTheLock) {
  app.quit()
}

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
const proxy = new LocalStreamProxy()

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
  await proxy.start()

  const proxyResolver = new SystemProxyResolver()
  const sourceEngine = new SourceEngine()
  const webRuleEngine = new WebRuleEngine()
  const streamSniffer = new StreamSniffer()
  const catalogService = new CatalogService()
  const detailService = new DetailService()
  const danmakuManager = new DanmakuManager({
    getCustomApi: () => store.getSettings().customDanmakuApi,
    getCustomToken: () => store.getSettings().customDanmakuToken,
    getEnabledSources: () => store.getSettings().danmakuSources
  })
  const updater = new AppUpdaterManager(store, proxyResolver, () => mainWindow)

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
    updater
  })

  mainWindow = createWindow(store)
  setupTray(mainWindow)

  // 默认勾选：启动 4 秒后静默检查 GitHub Releases 更新
  if (store.getSettings().autoCheckUpdate) {
    setTimeout(() => {
      updater.checkForUpdates(true).catch(() => {})
    }, 4000)
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createWindow(store)
    }
  })
})

app.on('window-all-closed', async () => {
  await proxy.stop()
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

app.on('before-quit', () => {
  proxy.stop().catch(() => {})
})
