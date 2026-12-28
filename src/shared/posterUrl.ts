const LOCAL_PROXY_HOST_RE = /^(127\.0\.0\.1|localhost)$/i
const DOUBAN_IMG_HOST_RE = /(^|\.)(doubanio\.com|douban\.com)$/i

export interface ParsedLocalProxyImage {
  originalUrl: string
  referer: string
  wasProxied: boolean
}

/**
 * 解析并剥离本地 127.0.0.1:<随机端口>/proxy/image?url=... 代理包装，还原真实远程封面 URL。
 * 支持兼容历史旧数据中残留的失效端口链接，甚至嵌套多层包装的情况。
 */
export function unwrapLocalImageProxyUrl(rawUrl: string): ParsedLocalProxyImage {
  let current = String(rawUrl || '').trim()
  let referer = ''
  let wasProxied = false

  for (let depth = 0; depth < 3; depth++) {
    if (!current) break
    try {
      const u = new URL(current)
      if (LOCAL_PROXY_HOST_RE.test(u.hostname) && u.pathname.replace(/\/+$/, '') === '/proxy/image') {
        const inner = (u.searchParams.get('url') || '').trim()
        const ref = (u.searchParams.get('referer') || '').trim()
        if (ref && !referer) referer = ref
        if (inner) {
          current = inner
          wasProxied = true
          continue
        }
      }
    } catch {
      // 非标准 URL 原样保留
    }
    break
  }

  return { originalUrl: current, referer, wasProxied }
}

/**
 * 持久化存储（历史记录、追剧收藏、WebDAV 同步）前调用：
 * 剥离易失效的 127.0.0.1:<port>/proxy/image 临时前缀，仅保存真实图片 URL。
 */
export function stripLocalImageProxyUrl(rawUrl: string): string {
  return unwrapLocalImageProxyUrl(rawUrl).originalUrl
}

/**
 * 判断图片地址是否属于需要 Referer 代理防盗链的域名（如豆瓣封面）。
 */
export function needsImageProxy(rawUrl: string): boolean {
  const clean = stripLocalImageProxyUrl(rawUrl)
  if (!clean) return false
  try {
    const u = new URL(clean)
    return DOUBAN_IMG_HOST_RE.test(u.hostname)
  } catch {
    return /doubanio\.com|douban\.com/i.test(clean)
  }
}

/**
 * 渲染展示前调用：
 * 1. 先剥离任何历史残留的旧端口 127.0.0.1/proxy/image 包装；
 * 2. 若当前活跃本地代理已启动且该图曾走代理或属于防盗链域名，则使用当前活跃端口重新封装；
 * 3. 其余直连图原样返回。
 */
export function resolveRenderablePosterUrl(
  rawUrl: string,
  currentProxyBaseUrl: string,
  options?: { forceProxyAll?: boolean; defaultReferer?: string }
): string {
  const { originalUrl, referer, wasProxied } = unwrapLocalImageProxyUrl(rawUrl)
  if (!originalUrl) return ''

  const base = String(currentProxyBaseUrl || '').trim().replace(/\/+$/, '')
  if (!base) return originalUrl

  const shouldProxy = Boolean(options?.forceProxyAll) || wasProxied || needsImageProxy(originalUrl)
  if (!shouldProxy) return originalUrl

  const params = new URLSearchParams({
    url: originalUrl,
    referer: referer || options?.defaultReferer || 'https://movie.douban.com/'
  })
  return `${base}/proxy/image?${params.toString()}`
}
