export interface HttpRequestOptions {
  url: string
  method?: string
  headers?: Record<string, string>
  params?: Record<string, string | number | boolean | undefined>
  body?: string
  responseType?: 'text' | 'json' | 'base64'
  timeoutMs?: number
  requiresProxy?: boolean
  manualProxyUrl?: string
}

export interface HttpResponse {
  status: number
  headers: Record<string, string>
  text: string
  base64?: string
  json?: unknown
}

export interface HttpTransport {
  request(options: HttpRequestOptions): Promise<HttpResponse>
}

export function buildUrlWithParams(
  rawUrl: string,
  params?: Record<string, string | number | boolean | undefined>
): string {
  if (!params) return rawUrl
  const u = new URL(rawUrl)
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') {
      u.searchParams.set(k, String(v))
    }
  }
  return u.toString()
}

export function decodeBase64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/\s+/g, '')
  if (typeof atob === 'function') {
    const bin = atob(clean)
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i)
    }
    return out
  }
  // Node.js fallback
  const buf = Buffer.from(clean, 'base64')
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
}

export function encodeUtf8Base64(input: string): string {
  if (typeof btoa === 'function' && typeof TextEncoder !== 'undefined') {
    const bytes = new TextEncoder().encode(input)
    let bin = ''
    for (let i = 0; i < bytes.length; i++) {
      bin += String.fromCharCode(bytes[i])
    }
    return btoa(bin)
  }
  return Buffer.from(input, 'utf8').toString('base64')
}
