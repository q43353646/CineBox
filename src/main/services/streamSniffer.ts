import { BrowserWindow, session } from 'electron'

export interface SniffResult {
  streamUrl: string
  referer: string
  isHls: boolean
}

const STREAM_URL_RE = /\.(m3u8|mp4|flv|webm)(\?|$)/i
const AD_HOST_RE = /(googlesyndication|doubleclick|baidustatic|cnzz|umeng|51\.la|googletagmanager|adservice)/i
const FAKE_MEDIA_RE = /(\/ad\/|\/ads\/|preview\.mp4|loading\.mp4|logo\.mp4)/i

/**
 * 基于 Electron 隐藏 BrowserWindow + webRequest 拦截的仿 Kazumi 网页视频流嗅探器
 * - 独立隔离无痕 partition，静音、禁止新弹窗
 * - 优先捕获真实 .m3u8 / .mp4 流与对应 Referer
 * - 严格超时自动销毁窗口，避免任何内存或进程泄漏
 */
export class StreamSniffer {
  private cache = new Map<string, { at: number; res: SniffResult }>()
  private activeAbortFns = new Set<() => void>()

  /**
   * 立即销毁全部正在后台运行的隐藏嗅探窗口与超时定时器（用于应用退出或更新安装前清场）
   */
  destroyAll(): void {
    const fns = Array.from(this.activeAbortFns)
    this.activeAbortFns.clear()
    for (const abort of fns) {
      try {
        abort()
      } catch {
        // ignore
      }
    }
  }

  async sniff(
    pageUrl: string,
    customReferer?: string,
    timeoutMs = 13000,
    proxyUrl?: string
  ): Promise<SniffResult> {
    const cached = this.cache.get(pageUrl)
    if (cached && Date.now() - cached.at < 20 * 60 * 1000) {
      return cached.res
    }

    // 如果传入本身已经是直链流，直接放行
    if (STREAM_URL_RE.test(pageUrl)) {
      const direct: SniffResult = {
        streamUrl: pageUrl,
        referer: customReferer || this.originOf(pageUrl),
        isHls: /\.m3u8(\?|$)/i.test(pageUrl)
      }
      return direct
    }

    const partName = `cinebox-sniff-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    const ses = session.fromPartition(partName, { cache: false })
    if (proxyUrl) {
      await ses.setProxy({ proxyRules: proxyUrl }).catch(() => {})
    } else {
      await ses.setProxy({ mode: 'direct' }).catch(() => {})
    }

    return new Promise<SniffResult>((resolve, reject) => {
      let settled = false
      let win: BrowserWindow | null = null
      let timer: ReturnType<typeof setTimeout> | null = null

      const cleanup = () => {
        this.activeAbortFns.delete(abortForQuit)
        if (timer) {
          clearTimeout(timer)
          timer = null
        }
        try {
          ses.webRequest.onBeforeRequest(null)
          ses.webRequest.onHeadersReceived(null)
        } catch {
          // ignore
        }
        if (win && !win.isDestroyed()) {
          win.destroy()
        }
        win = null
      }

      const fail = (reason: string) => {
        if (settled) return
        settled = true
        cleanup()
        reject(new Error(reason))
      }

      const abortForQuit = () => {
        fail('应用正在退出')
      }
      this.activeAbortFns.add(abortForQuit)

      const finish = (streamUrl: string, referer?: string) => {
        if (settled) return
        settled = true
        const res: SniffResult = {
          streamUrl,
          referer: referer || customReferer || pageUrl,
          isHls: /\.m3u8(\?|$)/i.test(streamUrl) || streamUrl.toLowerCase().includes('m3u8')
        }
        this.cache.set(pageUrl, { at: Date.now(), res })
        cleanup()
        resolve(res)
      }

      ses.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => {
        const u = details.url
        if (AD_HOST_RE.test(u)) {
          callback({ cancel: true })
          return
        }
        if (!settled && STREAM_URL_RE.test(u) && !FAKE_MEDIA_RE.test(u)) {
          finish(u, details.referrer || pageUrl)
          callback({ cancel: true })
          return
        }
        callback({})
      })

      ses.webRequest.onHeadersReceived({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => {
        if (!settled && details.responseHeaders) {
          const ctKey = Object.keys(details.responseHeaders).find(
            (k) => k.toLowerCase() === 'content-type'
          )
          const ctVal = ctKey ? String(details.responseHeaders[ctKey]?.[0] || '').toLowerCase() : ''
          if (
            (ctVal.includes('mpegurl') || ctVal.includes('video/mp4')) &&
            !FAKE_MEDIA_RE.test(details.url)
          ) {
            finish(details.url, pageUrl)
          }
        }
        callback({})
      })

      win = new BrowserWindow({
        width: 1280,
        height: 720,
        show: false,
        webPreferences: {
          session: ses,
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
          autoplayPolicy: 'no-user-gesture-required'
        }
      })
      win.webContents.setAudioMuted(true)
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))

      // 注入轻量脚本辅助探测 <video src> 或自动触发播放按钮
      win.webContents.on('did-finish-load', () => {
        if (!win || win.isDestroyed() || settled) return
        win.webContents
          .executeJavaScript(
            `(() => {
              const v = document.querySelector('video');
              if (v && v.src && /^https?:\\/\\//i.test(v.src)) return v.src;
              const s = document.querySelector('video source');
              if (s && s.src && /^https?:\\/\\//i.test(s.src)) return s.src;
              return '';
            })()`
          )
          .then((found: string) => {
            if (found && !FAKE_MEDIA_RE.test(found)) {
              finish(found, pageUrl)
            }
          })
          .catch(() => {})
      })

      timer = setTimeout(() => {
        fail('网页视频流嗅探超时，该线路可能存在人机校验或已失效')
      }, timeoutMs)

      win
        .loadURL(pageUrl, {
          userAgent:
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          httpReferrer: customReferer || this.originOf(pageUrl)
        })
        .catch(() => {
          // loadURL 可能在提前捕获流 destroy 窗口时 reject，忽略已 settled 的情况
          if (!settled) fail('无法打开目标在线影视播放页')
        })
    })
  }

  private originOf(url: string): string {
    try {
      const u = new URL(url)
      return `${u.protocol}//${u.host}/`
    } catch {
      return ''
    }
  }
}
