import fs from 'fs'
import path from 'path'
import zlib from 'zlib'

/**
 * 从 resources/icon.png 读取图标并生成标准 Windows 多帧 icon.ico：
 * - 16 / 32 / 48 / 64 / 128 px 使用未压缩 32 位 BGRA BMP (DIB) 帧（兼容 NSIS 安装程序与 Win32 PE 图标加载器）
 * - 256 px 保留 PNG 压缩帧（Windows Vista+/10/11 原生高清显示）
 * 零外部图形依赖，保留现有 resources/icon.png 图像不变。
 */
const outDir = path.resolve(process.cwd(), 'resources')
const pngPath = path.join(outDir, 'icon.png')
const icoPath = path.join(outDir, 'icon.ico')

function paethPredictor(a, b, c) {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  if (pb <= pc) return b
  return c
}

function decodePNG(buf) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  if (buf.length < 24 || !buf.subarray(0, 8).equals(sig)) {
    throw new Error('Invalid PNG signature in resources/icon.png')
  }

  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  const idatChunks = []

  let offset = 8
  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset)
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii')
    const data = buf.subarray(offset + 8, offset + 8 + length)
    offset += 12 + length

    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      bitDepth = data[8]
      colorType = data[9]
    } else if (type === 'IDAT') {
      idatChunks.push(data)
    } else if (type === 'IEND') {
      break
    }
  }

  if (bitDepth !== 8 || (colorType !== 6 && colorType !== 2)) {
    throw new Error(`Unsupported PNG format: bitDepth=${bitDepth}, colorType=${colorType}`)
  }

  const bpp = colorType === 6 ? 4 : 3
  const stride = width * bpp
  const inflated = zlib.inflateSync(Buffer.concat(idatChunks))
  const rgba = Buffer.alloc(width * height * 4)
  const prevRow = Buffer.alloc(stride)
  const currRow = Buffer.alloc(stride)

  let inPos = 0
  for (let y = 0; y < height; y++) {
    const filter = inflated[inPos++]
    for (let x = 0; x < stride; x++) {
      const raw = inflated[inPos++]
      const a = x >= bpp ? currRow[x - bpp] : 0
      const b = prevRow[x]
      const c = x >= bpp ? prevRow[x - bpp] : 0
      let val = raw
      if (filter === 1) val = (raw + a) & 0xff
      else if (filter === 2) val = (raw + b) & 0xff
      else if (filter === 3) val = (raw + ((a + b) >> 1)) & 0xff
      else if (filter === 4) val = (raw + paethPredictor(a, b, c)) & 0xff
      currRow[x] = val
    }

    for (let x = 0; x < width; x++) {
      const dst = (y * width + x) * 4
      const src = x * bpp
      rgba[dst] = currRow[src]
      rgba[dst + 1] = currRow[src + 1]
      rgba[dst + 2] = currRow[src + 2]
      rgba[dst + 3] = bpp === 4 ? currRow[src + 3] : 255
    }
    currRow.copy(prevRow)
  }

  return { width, height, rgba }
}

function resizeRgbaArea(srcRgba, srcW, srcH, dstSize) {
  const dst = Buffer.alloc(dstSize * dstSize * 4)
  const scaleX = srcW / dstSize
  const scaleY = srcH / dstSize

  for (let y = 0; y < dstSize; y++) {
    const y0 = y * scaleY
    const y1 = Math.min(srcH, (y + 1) * scaleY)
    const iy0 = Math.floor(y0)
    const iy1 = Math.max(iy0 + 1, Math.ceil(y1))

    for (let x = 0; x < dstSize; x++) {
      const x0 = x * scaleX
      const x1 = Math.min(srcW, (x + 1) * scaleX)
      const ix0 = Math.floor(x0)
      const ix1 = Math.max(ix0 + 1, Math.ceil(x1))

      let r = 0
      let g = 0
      let b = 0
      let a = 0
      let weightSum = 0

      for (let sy = iy0; sy < iy1 && sy < srcH; sy++) {
        const wy = Math.min(sy + 1, y1) - Math.max(sy, y0)
        if (wy <= 0) continue
        for (let sx = ix0; sx < ix1 && sx < srcW; sx++) {
          const wx = Math.min(sx + 1, x1) - Math.max(sx, x0)
          if (wx <= 0) continue
          const w = wx * wy
          const idx = (sy * srcW + sx) * 4
          const alpha = srcRgba[idx + 3] / 255
          // 预乘 alpha 采样，避免边缘黑边
          r += srcRgba[idx] * alpha * w
          g += srcRgba[idx + 1] * alpha * w
          b += srcRgba[idx + 2] * alpha * w
          a += srcRgba[idx + 3] * w
          weightSum += w
        }
      }

      const outIdx = (y * dstSize + x) * 4
      if (weightSum > 0 && a > 0) {
        const outA = a / weightSum
        const norm = (outA / 255) * weightSum
        dst[outIdx] = Math.max(0, Math.min(255, Math.round(r / norm)))
        dst[outIdx + 1] = Math.max(0, Math.min(255, Math.round(g / norm)))
        dst[outIdx + 2] = Math.max(0, Math.min(255, Math.round(b / norm)))
        dst[outIdx + 3] = Math.max(0, Math.min(255, Math.round(outA)))
      }
    }
  }
  return dst
}

/**
 * 编码为标准 32 位 BGRA BMP (DIB) 帧（不含 14 字节 BITMAPFILEHEADER，直接嵌入 ICO）
 */
function encodeIcoBmpDib(size, rgba) {
  const headerSize = 40
  const xorSize = size * size * 4
  const andRowBytes = Math.ceil(size / 32) * 4
  const andSize = andRowBytes * size
  const buf = Buffer.alloc(headerSize + xorSize + andSize)

  // BITMAPINFOHEADER
  buf.writeUInt32LE(40, 0) // biSize
  buf.writeInt32LE(size, 4) // biWidth
  buf.writeInt32LE(size * 2, 8) // biHeight (XOR + AND)
  buf.writeUInt16LE(1, 12) // biPlanes
  buf.writeUInt16LE(32, 14) // biBitCount (32-bit BGRA)
  buf.writeUInt32LE(0, 16) // biCompression = BI_RGB
  buf.writeUInt32LE(xorSize + andSize, 20) // biSizeImage
  buf.writeInt32LE(0, 24)
  buf.writeInt32LE(0, 28)
  buf.writeUInt32LE(0, 32)
  buf.writeUInt32LE(0, 36)

  // XOR bitmap (bottom-up BGRA)
  let pos = headerSize
  for (let y = size - 1; y >= 0; y--) {
    for (let x = 0; x < size; x++) {
      const src = (y * size + x) * 4
      buf[pos++] = rgba[src + 2] // B
      buf[pos++] = rgba[src + 1] // G
      buf[pos++] = rgba[src] // R
      buf[pos++] = rgba[src + 3] // A
    }
  }

  // AND mask (bottom-up 1-bpp, 1 = transparent)
  const andStart = headerSize + xorSize
  for (let y = size - 1; y >= 0; y--) {
    const rowOffset = andStart + (size - 1 - y) * andRowBytes
    for (let x = 0; x < size; x++) {
      const alpha = rgba[(y * size + x) * 4 + 3]
      if (alpha < 128) {
        buf[rowOffset + (x >> 3)] |= 0x80 >> (x & 7)
      }
    }
  }

  return buf
}

function main() {
  if (!fs.existsSync(pngPath)) {
    throw new Error(`Missing source PNG: ${pngPath}`)
  }

  const pngBytes = fs.readFileSync(pngPath)
  const decoded = decodePNG(pngBytes)

  const bmpSizes = [16, 32, 48, 64, 128]
  const frames = bmpSizes.map((sz) => ({
    sz,
    kind: 'BMP-DIB',
    data: encodeIcoBmpDib(sz, resizeRgbaArea(decoded.rgba, decoded.width, decoded.height, sz))
  }))

  // 256x256 帧直接嵌入原始高清 PNG
  frames.push({
    sz: 256,
    kind: 'PNG',
    data: pngBytes
  })

  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0) // reserved
  header.writeUInt16LE(1, 2) // type: icon
  header.writeUInt16LE(frames.length, 4)

  let offset = 6 + frames.length * 16
  const entries = []
  for (const frame of frames) {
    const entry = Buffer.alloc(16)
    entry[0] = frame.sz >= 256 ? 0 : frame.sz
    entry[1] = frame.sz >= 256 ? 0 : frame.sz
    entry[2] = 0
    entry[3] = 0
    entry.writeUInt16LE(1, 4)
    entry.writeUInt16LE(32, 6)
    entry.writeUInt32LE(frame.data.length, 8)
    entry.writeUInt32LE(offset, 12)
    offset += frame.data.length
    entries.push(entry)
  }

  const icoBuf = Buffer.concat([header, ...entries, ...frames.map((f) => f.data)])
  fs.writeFileSync(icoPath, icoBuf)

  console.log(
    `Generated standard Windows resources/icon.ico (${icoBuf.length} bytes) from resources/icon.png (${decoded.width}x${decoded.height}):`
  )
  for (const f of frames) {
    console.log(`  - ${f.sz}x${f.sz} [${f.kind}] ${f.data.length} bytes`)
  }
}

main()
