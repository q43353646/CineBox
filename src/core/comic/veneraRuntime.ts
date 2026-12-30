import type { ComicHttpRequestPayload, ComicHttpResponsePayload } from '../../shared/types'
import { VeneraConvert, decodeBase64Bytes } from './cryptoCompat'

export interface ComicRuntimeTransport {
  httpRequest(payload: ComicHttpRequestPayload): Promise<ComicHttpResponsePayload>
  getCookies(url: string): Promise<Array<{ name: string; value: string; domain: string }>>
  setCookies(url: string, cookies: Array<{ name: string; value: string; domain?: string }>): Promise<void>
  deleteCookies(url: string): Promise<void>
}

export class CloudflareChallengeError extends Error {
  readonly bypassUrl: string
  constructor(url: string, message = '触发 Cloudflare 人机验证，请点击「过盾验证」后重试') {
    super(message)
    this.name = 'CloudflareChallengeError'
    this.bypassUrl = url
  }
}

export function isCloudflareBlocked(status: number, body: string): boolean {
  if (status !== 403 && status !== 503 && status !== 429) return false
  const head = String(body || '').slice(0, 4000)
  return /just a moment|cf-browser-verification|challenge-platform|cloudflare|turnstile|__cf_chl/i.test(head)
}

/**
 * 浏览器原生 DOMParser 封装的 Venera HtmlDocument / HtmlElement / HtmlNode 兼容层
 * 在 Windows (Electron 渲染层) 与 Android (Capacitor WebView) 上表现 100% 一致，零 cheerio 体积负担。
 */
export class VeneraHtmlNode {
  constructor(private readonly node: ChildNode) {}

  get text(): string {
    return this.node.textContent || ''
  }

  get type(): string {
    switch (this.node.nodeType) {
      case 3:
        return 'text'
      case 1:
        return 'element'
      case 8:
        return 'comment'
      case 9:
        return 'document'
      default:
        return 'unknown'
    }
  }

  toElement(): VeneraHtmlElement | null {
    return this.node.nodeType === 1 ? new VeneraHtmlElement(this.node as Element) : null
  }
}

export class VeneraHtmlElement {
  constructor(private readonly el: Element) {}

  get text(): string {
    return this.el.textContent || ''
  }

  get attributes(): Record<string, string> {
    const out: Record<string, string> = {}
    for (let i = 0; i < this.el.attributes.length; i++) {
      const attr = this.el.attributes[i]
      out[attr.name] = attr.value
    }
    return out
  }

  querySelector(q: string): VeneraHtmlElement | null {
    try {
      const found = this.el.querySelector(q)
      return found ? new VeneraHtmlElement(found) : null
    } catch {
      return null
    }
  }

  querySelectorAll(q: string): VeneraHtmlElement[] {
    try {
      return Array.from(this.el.querySelectorAll(q)).map((e) => new VeneraHtmlElement(e))
    } catch {
      return []
    }
  }

  get children(): VeneraHtmlElement[] {
    return Array.from(this.el.children).map((e) => new VeneraHtmlElement(e))
  }

  get nodes(): VeneraHtmlNode[] {
    return Array.from(this.el.childNodes).map((n) => new VeneraHtmlNode(n))
  }

  get innerHTML(): string {
    return this.el.innerHTML || ''
  }

  get parent(): VeneraHtmlElement | null {
    return this.el.parentElement ? new VeneraHtmlElement(this.el.parentElement) : null
  }

  get classNames(): string[] {
    return Array.from(this.el.classList || [])
  }

  get id(): string | null {
    return this.el.id || null
  }

  get localName(): string {
    return this.el.tagName.toLowerCase()
  }

  get previousElementSibling(): VeneraHtmlElement | null {
    return this.el.previousElementSibling ? new VeneraHtmlElement(this.el.previousElementSibling) : null
  }

  get nextElementSibling(): VeneraHtmlElement | null {
    return this.el.nextElementSibling ? new VeneraHtmlElement(this.el.nextElementSibling) : null
  }
}

export class VeneraHtmlDocument {
  private readonly doc: Document

  constructor(html: string) {
    const parser = new DOMParser()
    this.doc = parser.parseFromString(String(html || ''), 'text/html')
  }

  querySelector(q: string): VeneraHtmlElement | null {
    try {
      const found = this.doc.querySelector(q)
      return found ? new VeneraHtmlElement(found) : null
    } catch {
      return null
    }
  }

  querySelectorAll(q: string): VeneraHtmlElement[] {
    try {
      return Array.from(this.doc.querySelectorAll(q)).map((e) => new VeneraHtmlElement(e))
    } catch {
      return []
    }
  }

  getElementById(id: string): VeneraHtmlElement | null {
    const found = this.doc.getElementById(id)
    return found ? new VeneraHtmlElement(found) : null
  }

  dispose(): void {
    // browser GC handles Document lifecycle
  }
}

/**
 * 实例化一个标准 Venera ComicSource 脚本（安全运行在渲染层，无 Node 权限），支持自定义域名热覆盖。
 */
export function instantiateVeneraScript(
  scriptCode: string,
  transport: ComicRuntimeTransport,
  options: {
    requiresProxy?: boolean
    defaultBaseUrl?: string
    customBaseUrl?: string
  } = {}
): Record<string, any> {
  const dataStore = new Map<string, unknown>()
  const rewriteUrl = (rawUrl: string): string => {
    const defBase = (options.defaultBaseUrl || '').replace(/\/+$/, '')
    const customBase = (options.customBaseUrl || '').replace(/\/+$/, '')
    if (!defBase || !customBase || defBase === customBase) return rawUrl
    if (rawUrl.startsWith(defBase)) return customBase + rawUrl.slice(defBase.length)
    return rawUrl
  }

  const sendHttp = async (
    method: string,
    rawUrl: string,
    headers: Record<string, string> = {},
    data?: unknown,
    asBytes = false
  ) => {
    const url = rewriteUrl(String(rawUrl || ''))
    const body =
      data === undefined || data === null
        ? undefined
        : typeof data === 'string'
          ? data
          : JSON.stringify(data)
    const res = await transport.httpRequest({
      url,
      method,
      headers,
      body,
      responseType: asBytes ? 'base64' : 'text',
      requiresProxy: Boolean(options.requiresProxy)
    })
    if (!asBytes && isCloudflareBlocked(res.status, res.text)) {
      throw new CloudflareChallengeError(url)
    }
    return {
      status: res.status,
      headers: res.headers,
      body: asBytes ? decodeBase64Bytes(res.base64 || '').buffer : res.text
    }
  }

  const Network = {
    fetchBytes: (m: string, u: string, h?: Record<string, string>, d?: unknown) =>
      sendHttp(m, u, h, d, true),
    sendRequest: (m: string, u: string, h?: Record<string, string>, d?: unknown) =>
      sendHttp(m, u, h, d, false),
    get: (u: string, h?: Record<string, string>) => sendHttp('GET', u, h, undefined, false),
    post: (u: string, h?: Record<string, string>, d?: unknown) => sendHttp('POST', u, h, d, false),
    put: (u: string, h?: Record<string, string>, d?: unknown) => sendHttp('PUT', u, h, d, false),
    patch: (u: string, h?: Record<string, string>, d?: unknown) => sendHttp('PATCH', u, h, d, false),
    delete: (u: string, h?: Record<string, string>) => sendHttp('DELETE', u, h, undefined, false),
    setCookies: (u: string, list: Array<{ name: string; value: string; domain?: string }>) => {
      void transport.setCookies(rewriteUrl(u), list)
    },
    getCookies: (u: string) => transport.getCookies(rewriteUrl(u)),
    deleteCookies: (u: string) => {
      void transport.deleteCookies(rewriteUrl(u))
    }
  }

  function Cookie(this: Record<string, unknown>, opts: { name: string; value: string; domain?: string }) {
    this.name = opts.name
    this.value = opts.value
    this.domain = opts.domain
  }
  function Comic(this: Record<string, unknown>, o: Record<string, unknown>) {
    Object.assign(this, o)
  }
  function ComicDetails(this: Record<string, unknown>, o: Record<string, unknown>) {
    Object.assign(this, o)
    if (this.subtitle == null && o?.subTitle != null) this.subtitle = o.subTitle
  }
  function Comment(this: Record<string, unknown>, o: Record<string, unknown>) {
    Object.assign(this, o)
  }
  function ImageLoadingConfig(this: Record<string, unknown>, o: Record<string, unknown>) {
    Object.assign(this, o)
  }

  class ComicSource {
    name = ''
    key = ''
    version = '1.0.0'
    minAppVersion = '1.6.0'
    url = ''
    translation: Record<string, Record<string, string>> = {}
    settings?: Record<string, { default?: unknown }>
    loadData(k: string) {
      return dataStore.get(`${this.key}:${k}`)
    }
    saveData(k: string, v: unknown) {
      dataStore.set(`${this.key}:${k}`, v)
    }
    deleteData(k: string) {
      dataStore.delete(`${this.key}:${k}`)
    }
    loadSetting(k: string) {
      return this.settings?.[k]?.default
    }
    get isLogged() {
      return false
    }
    translate(k: string) {
      return this.translation?.['zh_CN']?.[k] ?? k
    }
    init() {}
    static sources: Record<string, unknown> = {}
  }

  const APP = { version: '1.6.0', locale: 'zh_CN', platform: 'android' }
  const UI = {
    showMessage: () => {},
    showDialog: async () => {},
    launchUrl: () => {},
    showLoading: () => 0,
    cancelLoading: () => {},
    showInputDialog: async () => null,
    showSelectDialog: async () => null
  }
  const fetchShim = async (url: string, opts?: { method?: string; headers?: Record<string, string>; body?: unknown }) => {
    const r = await Network.fetchBytes(opts?.method || 'GET', url, opts?.headers, opts?.body)
    return {
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      statusText: '',
      headers: r.headers,
      arrayBuffer: async () => r.body as ArrayBuffer,
      text: async () => VeneraConvert.decodeUtf8(r.body as ArrayBuffer),
      json: async () => JSON.parse(VeneraConvert.decodeUtf8(r.body as ArrayBuffer))
    }
  }

  const match = scriptCode.match(/class\s+([A-Za-z0-9_$]+)\s+extends\s+ComicSource/)
  if (!match) {
    throw new Error('Invalid Venera script: ComicSource subclass not found')
  }
  const clsName = match[1]
  const bindings: Record<string, unknown> = {
    Convert: VeneraConvert,
    Network,
    Cookie,
    HtmlDocument: VeneraHtmlDocument,
    HtmlElement: VeneraHtmlElement,
    HtmlNode: VeneraHtmlNode,
    Comic,
    ComicDetails,
    Comment,
    ImageLoadingConfig,
    ComicSource,
    APP,
    UI,
    fetch: fetchShim,
    createUuid: () =>
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `cb-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    randomInt: (min: number, max: number) => Math.floor(Math.random() * (max - min + 1)) + min,
    randomDouble: (min: number, max: number) => Math.random() * (max - min) + min,
    compute: async (fnStr: string, ...args: unknown[]) => {
      const fn = new Function(`return (${fnStr})`)()
      return fn(...args)
    },
    log: () => {},
    console: { log: () => {}, warn: () => {}, error: () => {} }
  }

  const argNames = Object.keys(bindings)
  const argVals = argNames.map((k) => bindings[k])
  const factory = new Function(...argNames, `${scriptCode}\n;return new ${clsName}();`)
  const instance = factory(...argVals)
  try {
    const initRet = instance.init?.()
    if (initRet && typeof initRet.catch === 'function') {
      initRet.catch(() => {})
    }
  } catch {
    // ignore non-fatal source init errors
  }
  return instance
}
