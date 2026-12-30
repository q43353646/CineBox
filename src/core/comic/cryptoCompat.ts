import CryptoJS from 'crypto-js'

function toUint8Array(val: unknown): Uint8Array {
  if (val == null) return new Uint8Array(0)
  if (val instanceof Uint8Array) return val
  if (val instanceof ArrayBuffer) return new Uint8Array(val)
  if (ArrayBuffer.isView(val)) return new Uint8Array(val.buffer, val.byteOffset, val.byteLength)
  if (typeof val === 'string') return new TextEncoder().encode(val)
  return new Uint8Array(0)
}

function toArrayBuffer(u8: Uint8Array): ArrayBuffer {
  const out = new ArrayBuffer(u8.byteLength)
  new Uint8Array(out).set(u8)
  return out
}

function bytesToWordArray(u8: Uint8Array): CryptoJS.lib.WordArray {
  const words: number[] = []
  for (let i = 0; i < u8.length; i++) {
    words[i >>> 2] |= (u8[i] & 0xff) << (24 - (i % 4) * 8)
  }
  return CryptoJS.lib.WordArray.create(words, u8.length)
}

function wordArrayToBytes(wa: CryptoJS.lib.WordArray): Uint8Array {
  const len = Math.max(0, wa.sigBytes)
  const out = new Uint8Array(len)
  const words = wa.words
  for (let i = 0; i < len; i++) {
    out[i] = (words[i >>> 2] >>> (24 - (i % 4) * 8)) & 0xff
  }
  return out
}

export function encodeBase64Bytes(bytes: Uint8Array): string {
  if (typeof btoa === 'function') {
    let bin = ''
    const chunk = 0x8000
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode(...bytes.subarray(i, i + chunk))
    }
    return btoa(bin)
  }
  return Buffer.from(bytes).toString('base64')
}

export function decodeBase64Bytes(b64: string): Uint8Array {
  const clean = String(b64 || '')
    .trim()
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .replace(/\s+/g, '')
  const padded = clean.length % 4 === 0 ? clean : clean + '='.repeat(4 - (clean.length % 4))
  if (typeof atob === 'function') {
    const bin = atob(padded)
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
    return out
  }
  return new Uint8Array(Buffer.from(padded, 'base64'))
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = String(hex || '').replace(/\s+/g, '')
  const len = Math.floor(clean.length / 2)
  const out = new Uint8Array(len)
  for (let i = 0; i < len; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16) || 0
  }
  return out
}

export function bytesToHex(bytes: Uint8Array): string {
  const digits = '0123456789abcdef'
  let out = ''
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]
    out += digits[(b >> 4) & 0xf] + digits[b & 0xf]
  }
  return out
}

let cachedGbkDecoder: TextDecoder | null = null
function getGbkDecoder(): TextDecoder {
  if (!cachedGbkDecoder) {
    try {
      cachedGbkDecoder = new TextDecoder('gbk')
    } catch {
      cachedGbkDecoder = new TextDecoder('utf-8')
    }
  }
  return cachedGbkDecoder
}

/**
 * 纯 JS 同步 Venera Convert 实现（PC 渲染层与 Android WebView 100% 一致，零 Node 依赖）
 */
export const VeneraConvert = {
  encodeUtf8(str: string): ArrayBuffer {
    return toArrayBuffer(new TextEncoder().encode(String(str ?? '')))
  },
  decodeUtf8(val: ArrayBuffer | Uint8Array): string {
    return new TextDecoder('utf-8').decode(toUint8Array(val))
  },
  encodeGbk(str: string): ArrayBuffer {
    return toArrayBuffer(new TextEncoder().encode(String(str ?? '')))
  },
  decodeGbk(val: ArrayBuffer | Uint8Array): string {
    return getGbkDecoder().decode(toUint8Array(val))
  },
  encodeBase64(val: ArrayBuffer | Uint8Array | string): string {
    return encodeBase64Bytes(toUint8Array(val))
  },
  decodeBase64(val: string): ArrayBuffer {
    return toArrayBuffer(decodeBase64Bytes(val))
  },
  hexEncode(val: ArrayBuffer | Uint8Array): string {
    return bytesToHex(toUint8Array(val))
  },
  md5(val: ArrayBuffer | Uint8Array | string): ArrayBuffer {
    return toArrayBuffer(wordArrayToBytes(CryptoJS.MD5(bytesToWordArray(toUint8Array(val)))))
  },
  sha1(val: ArrayBuffer | Uint8Array | string): ArrayBuffer {
    return toArrayBuffer(wordArrayToBytes(CryptoJS.SHA1(bytesToWordArray(toUint8Array(val)))))
  },
  sha256(val: ArrayBuffer | Uint8Array | string): ArrayBuffer {
    return toArrayBuffer(wordArrayToBytes(CryptoJS.SHA256(bytesToWordArray(toUint8Array(val)))))
  },
  sha512(val: ArrayBuffer | Uint8Array | string): ArrayBuffer {
    return toArrayBuffer(wordArrayToBytes(CryptoJS.SHA512(bytesToWordArray(toUint8Array(val)))))
  },
  hmac(key: ArrayBuffer | Uint8Array | string, val: ArrayBuffer | Uint8Array | string, hash: string): ArrayBuffer {
    const k = bytesToWordArray(toUint8Array(key))
    const v = bytesToWordArray(toUint8Array(val))
    const h = String(hash || 'sha256').toLowerCase()
    const wa =
      h === 'md5'
        ? CryptoJS.HmacMD5(v, k)
        : h === 'sha1'
          ? CryptoJS.HmacSHA1(v, k)
          : h === 'sha512'
            ? CryptoJS.HmacSHA512(v, k)
            : CryptoJS.HmacSHA256(v, k)
    return toArrayBuffer(wordArrayToBytes(wa))
  },
  hmacString(key: ArrayBuffer | Uint8Array | string, val: ArrayBuffer | Uint8Array | string, hash: string): string {
    return bytesToHex(new Uint8Array(this.hmac(key, val, hash)))
  },
  decryptAesEcb(val: ArrayBuffer | Uint8Array, key: ArrayBuffer | Uint8Array): ArrayBuffer {
    const cipherParams = CryptoJS.lib.CipherParams.create({
      ciphertext: bytesToWordArray(toUint8Array(val))
    })
    const dec = CryptoJS.AES.decrypt(cipherParams, bytesToWordArray(toUint8Array(key)), {
      mode: CryptoJS.mode.ECB,
      padding: CryptoJS.pad.Pkcs7
    })
    return toArrayBuffer(wordArrayToBytes(dec))
  },
  decryptAesCbc(val: ArrayBuffer | Uint8Array, key: ArrayBuffer | Uint8Array, iv: ArrayBuffer | Uint8Array): ArrayBuffer {
    const cipherParams = CryptoJS.lib.CipherParams.create({
      ciphertext: bytesToWordArray(toUint8Array(val))
    })
    const dec = CryptoJS.AES.decrypt(cipherParams, bytesToWordArray(toUint8Array(key)), {
      iv: bytesToWordArray(toUint8Array(iv)),
      mode: CryptoJS.mode.CBC,
      padding: CryptoJS.pad.Pkcs7
    })
    return toArrayBuffer(wordArrayToBytes(dec))
  },
  decryptAesCfb(val: ArrayBuffer | Uint8Array, key: ArrayBuffer | Uint8Array, _blockSize?: number): ArrayBuffer {
    const cipherParams = CryptoJS.lib.CipherParams.create({
      ciphertext: bytesToWordArray(toUint8Array(val))
    })
    const dec = CryptoJS.AES.decrypt(cipherParams, bytesToWordArray(toUint8Array(key)), {
      iv: CryptoJS.lib.WordArray.create([0, 0, 0, 0], 16),
      mode: CryptoJS.mode.CFB,
      padding: CryptoJS.pad.NoPadding
    })
    return toArrayBuffer(wordArrayToBytes(dec))
  },
  decryptAesOfb(val: ArrayBuffer | Uint8Array, key: ArrayBuffer | Uint8Array, _blockSize?: number): ArrayBuffer {
    const cipherParams = CryptoJS.lib.CipherParams.create({
      ciphertext: bytesToWordArray(toUint8Array(val))
    })
    const dec = CryptoJS.AES.decrypt(cipherParams, bytesToWordArray(toUint8Array(key)), {
      iv: CryptoJS.lib.WordArray.create([0, 0, 0, 0], 16),
      mode: CryptoJS.mode.OFB,
      padding: CryptoJS.pad.NoPadding
    })
    return toArrayBuffer(wordArrayToBytes(dec))
  }
}

/**
 * 纯同步 Dean Edwards JS Packer 解包（用于 YY漫画 / X漫画 / 漫画柜 等站点）
 */
export function unpackDeanEdwardsPacker(packedScript: string): string {
  const m = packedScript.match(
    /eval\s*\(\s*function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k\s*,\s*e\s*,\s*[dr]\s*\)[\s\S]*?\.split\(\s*['"]\|['"]\s*\)\s*,\s*0\s*,\s*\{\s*\}\s*\)\s*\)/
  )
  if (!m) return ''
  const expr = m[0].replace(/^eval\s*\(/, '(')
  try {
    const fn = new Function(`return ${expr}`)
    const out = fn()
    return typeof out === 'string' ? out : ''
  } catch {
    return ''
  }
}

/**
 * GoDa (J7r...nQ) / 嗨皮漫画 (qM9...Z7) 通用混淆图片数组解码器
 */
export function decodeObfuscatedImageArray(
  raw: string,
  prefix: string,
  suffix: string,
  marker1?: string,
  marker2?: string
): string[] | Array<{ url?: string; order?: number }> {
  if (!raw || !raw.startsWith(prefix) || !raw.endsWith(suffix)) return []
  const STD = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
  const ENC = '_-9876543210abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'
  const core = raw.slice(prefix.length, raw.length - suffix.length)
  const tot = core.length - 5
  if (tot <= 0) return []
  const p3l = Math.floor(tot / 3)
  const p1l = Math.floor((tot - p3l) / 2)
  const p2l = tot - p3l - p1l
  const p1 = core.slice(0, p1l)
  const s1 = core.slice(p1l, p1l + 2)
  const p2 = core.slice(p1l + 2, p1l + 2 + p2l)
  const s2 = core.slice(p1l + 2 + p2l, p1l + 2 + p2l + 3)
  const p3 = core.slice(p1l + 2 + p2l + 3)
  if (marker1 && s1 !== marker1) return []
  if (marker2 && s2 !== marker2) return []
  const r = p3 + p1 + p2
  let u = ''
  for (let i = 0, k = 0; i < r.length; i += 7, k++) {
    const chunk = r.slice(i, i + 7)
    u += k % 2 === 1 ? chunk.split('').reverse().join('') : chunk
  }
  let b = ''
  for (let j = 0; j < u.length; j++) {
    const idx = ENC.indexOf(u[j])
    if (idx < 0) return []
    b += STD[idx]
  }
  try {
    const jsonStr = new TextDecoder('utf-8').decode(decodeBase64Bytes(b))
    const parsed = JSON.parse(jsonStr)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}
