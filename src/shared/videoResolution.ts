/**
 * 零外部依赖视频分辨率解析器：
 * 1) 解析 HLS Master Playlist 的 #EXT-X-STREAM-INF RESOLUTION=WxH
 * 2) 从 MPEG-TS (188B) / Raw Annex-B 字节流中解析 H.264 SPS (NALU 7) 与 HEVC SPS (NALU 33)
 * 3) 从 MP4 / ISO-BMFF 头部解析 avcC / hvcC 或 avc1 / hvc1 / hev1 / mp4v 盒模型宽高
 * 供后台 256KB 测速探针零额外流量获取真实 4K / 2K / 1080P / 720P / 480P 分辨率。
 */

export function heightToResolutionLabel(height?: number): string {
  if (!height || !Number.isFinite(height) || height <= 0) return ''
  if (height >= 2000) return '4K'
  if (height >= 1400) return '2K'
  if (height >= 1000) return '1080P'
  if (height >= 680) return '720P'
  if (height >= 450) return '480P'
  return '360P'
}

export function extractExplicitResolutionLabel(raw?: string): string {
  if (!raw) return ''
  const s = raw.toUpperCase()
  if (/(?:\b4K\b|2160P?)/.test(s)) return '4K'
  if (/(?:\b2K\b|1440P?)/.test(s)) return '2K'
  if (/1080P?/.test(s)) return '1080P'
  if (/720P?/.test(s)) return '720P'
  if (/480P?/.test(s)) return '480P'
  if (/360P?/.test(s)) return '360P'
  return ''
}

export function resolveLineQualityText(line: {
  detectedHeight?: number
  qualityLabel?: string
  remarks?: string
}): string {
  const fromHeight = heightToResolutionLabel(line.detectedHeight)
  if (fromHeight) return fromHeight
  const fromMeta =
    extractExplicitResolutionLabel(line.qualityLabel) || extractExplicitResolutionLabel(line.remarks)
  if (fromMeta) return fromMeta
  return '高清'
}

export function parseHlsMasterResolution(m3u8Text: string): number {
  if (!m3u8Text || !m3u8Text.includes('#EXT-X-STREAM-INF')) return 0
  let maxHeight = 0
  const re = /RESOLUTION\s*=\s*(\d{3,4})x(\d{3,4})/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(m3u8Text)) !== null) {
    const w = parseInt(m[1], 10)
    const h = parseInt(m[2], 10)
    if (w >= 160 && h >= 120 && h <= 4320) {
      if (h > maxHeight) maxHeight = h
    }
  }
  return maxHeight
}

class BitReader {
  private bytePos = 0
  private bitPos = 0

  constructor(private readonly data: Uint8Array) {}

  remainingBits(): number {
    return (this.data.length - this.bytePos) * 8 - this.bitPos
  }

  readBits(n: number): number {
    if (n <= 0) return 0
    if (this.remainingBits() < n) return 0
    let val = 0
    for (let i = 0; i < n; i++) {
      val = (val << 1) | ((this.data[this.bytePos] >> (7 - this.bitPos)) & 1)
      this.bitPos++
      if (this.bitPos === 8) {
        this.bitPos = 0
        this.bytePos++
      }
    }
    return val >>> 0
  }

  readBit(): number {
    return this.readBits(1)
  }

  skipBits(n: number): void {
    if (n <= 0) return
    const total = this.bytePos * 8 + this.bitPos + n
    this.bytePos = Math.min(this.data.length, total >> 3)
    this.bitPos = total & 7
  }

  readUE(): number {
    let zeros = 0
    while (this.remainingBits() > 0 && this.readBit() === 0 && zeros < 32) {
      zeros++
    }
    if (zeros === 0) return 0
    if (zeros >= 32) return 0
    return ((1 << zeros) - 1 + this.readBits(zeros)) >>> 0
  }

  readSE(): number {
    const ue = this.readUE()
    return (ue & 1) === 1 ? (ue + 1) >> 1 : -(ue >> 1)
  }
}

function removeEmulationPreventionBytes(src: Uint8Array, offset: number, length: number): Uint8Array {
  const end = Math.min(src.length, offset + length)
  const out = new Uint8Array(Math.max(0, end - offset))
  let outLen = 0
  let zeros = 0
  for (let i = offset; i < end; i++) {
    const b = src[i]
    if (zeros === 2 && b === 0x03) {
      zeros = 0
      continue
    }
    out[outLen++] = b
    zeros = b === 0 ? zeros + 1 : 0
  }
  return out.subarray(0, outLen)
}

function skipH264ScalingList(br: BitReader, size: number): void {
  let lastScale = 8
  let nextScale = 8
  for (let j = 0; j < size; j++) {
    if (nextScale !== 0) {
      const delta = br.readSE()
      nextScale = (lastScale + delta + 256) % 256
    }
    lastScale = nextScale === 0 ? lastScale : nextScale
  }
}

/**
 * 解析 H.264 SPS NALU（从 header 字节后的 payload 开始）返回真实像素高度
 */
export function parseH264SpsHeight(nalu: Uint8Array): number {
  if (nalu.length < 5) return 0
  const nalType = nalu[0] & 0x1f
  if (nalType !== 7) return 0
  const rbsp = removeEmulationPreventionBytes(nalu, 1, Math.min(nalu.length - 1, 256))
  if (rbsp.length < 4) return 0

  const br = new BitReader(rbsp)
  const profileIdc = br.readBits(8)
  br.skipBits(8) // constraint flags
  br.skipBits(8) // level_idc
  br.readUE() // seq_parameter_set_id

  let chromaFormatIdc = 1
  const highProfiles = new Set([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135])
  if (highProfiles.has(profileIdc)) {
    chromaFormatIdc = br.readUE()
    if (chromaFormatIdc === 3) {
      br.skipBits(1) // separate_colour_plane_flag
    }
    br.readUE() // bit_depth_luma_minus8
    br.readUE() // bit_depth_chroma_minus8
    br.skipBits(1) // qpprime_y_zero_transform_bypass_flag
    const seqScalingMatrixPresent = br.readBit()
    if (seqScalingMatrixPresent) {
      const count = chromaFormatIdc !== 3 ? 8 : 12
      for (let i = 0; i < count; i++) {
        if (br.readBit()) {
          skipH264ScalingList(br, i < 6 ? 16 : 64)
        }
      }
    }
  }

  br.readUE() // log2_max_frame_num_minus4
  const picOrderCntType = br.readUE()
  if (picOrderCntType === 0) {
    br.readUE()
  } else if (picOrderCntType === 1) {
    br.skipBits(1)
    br.readSE()
    br.readSE()
    const numRefFramesInCycle = br.readUE()
    if (numRefFramesInCycle > 256) return 0
    for (let i = 0; i < numRefFramesInCycle; i++) br.readSE()
  }

  br.readUE() // max_num_ref_frames
  br.skipBits(1) // gaps_in_frame_num_value_allowed_flag

  const picWidthInMbsMinus1 = br.readUE()
  const picHeightInMapUnitsMinus1 = br.readUE()
  const frameMbsOnlyFlag = br.readBit()
  if (!frameMbsOnlyFlag) {
    br.skipBits(1) // mb_adaptive_frame_field_flag
  }
  br.skipBits(1) // direct_8x8_inference_flag

  let cropLeft = 0
  let cropRight = 0
  let cropTop = 0
  let cropBottom = 0
  if (br.readBit()) {
    cropLeft = br.readUE()
    cropRight = br.readUE()
    cropTop = br.readUE()
    cropBottom = br.readUE()
  }

  const width = (picWidthInMbsMinus1 + 1) * 16
  let height = (2 - frameMbsOnlyFlag) * (picHeightInMapUnitsMinus1 + 1) * 16
  const cropUnitY = chromaFormatIdc === 0 ? 2 - frameMbsOnlyFlag : (chromaFormatIdc === 1 ? 2 : 1) * (2 - frameMbsOnlyFlag)
  height -= (cropTop + cropBottom) * cropUnitY
  const finalWidth = width - (cropLeft + cropRight) * (chromaFormatIdc === 1 || chromaFormatIdc === 2 ? 2 : 1)

  if (finalWidth < 160 || finalWidth > 7680 || height < 120 || height > 4320) return 0
  return height
}

/**
 * 解析 HEVC / H.265 SPS NALU (NALU type 33) 返回真实像素高度
 */
export function parseHevcSpsHeight(nalu: Uint8Array): number {
  if (nalu.length < 16) return 0
  const nalType = (nalu[0] >> 1) & 0x3f
  if (nalType !== 33) return 0
  const rbsp = removeEmulationPreventionBytes(nalu, 2, Math.min(nalu.length - 2, 256))
  if (rbsp.length < 14) return 0

  const br = new BitReader(rbsp)
  br.skipBits(4) // sps_video_parameter_set_id
  const maxSubLayersMinus1 = br.readBits(3)
  if (maxSubLayersMinus1 > 6) return 0
  br.skipBits(1) // sps_temporal_id_nesting_flag

  // profile_tier_level(1, maxSubLayersMinus1)
  br.skipBits(2 + 1 + 5 + 32 + 48 + 8) // general profile/flags/level = 96 bits
  const subLayerProfilePresent: number[] = []
  const subLayerLevelPresent: number[] = []
  for (let i = 0; i < maxSubLayersMinus1; i++) {
    subLayerProfilePresent.push(br.readBit())
    subLayerLevelPresent.push(br.readBit())
  }
  if (maxSubLayersMinus1 > 0) {
    for (let i = maxSubLayersMinus1; i < 8; i++) br.skipBits(2)
  }
  for (let i = 0; i < maxSubLayersMinus1; i++) {
    if (subLayerProfilePresent[i]) br.skipBits(88)
    if (subLayerLevelPresent[i]) br.skipBits(8)
  }

  br.readUE() // sps_seq_parameter_set_id
  const chromaFormatIdc = br.readUE()
  if (chromaFormatIdc === 3) br.skipBits(1)

  const picWidth = br.readUE()
  const picHeight = br.readUE()
  let cropTop = 0
  let cropBottom = 0
  if (br.readBit()) {
    br.readUE() // left
    br.readUE() // right
    cropTop = br.readUE()
    cropBottom = br.readUE()
  }
  const subHeightC = chromaFormatIdc === 1 ? 2 : 1
  const height = picHeight - (cropTop + cropBottom) * subHeightC

  if (picWidth < 160 || picWidth > 7680 || height < 120 || height > 4320) return 0
  return height
}

function scanAnnexBForHeight(buf: Uint8Array): number {
  const len = buf.length
  let i = 0
  while (i + 5 < len) {
    if (buf[i] === 0x00 && buf[i + 1] === 0x00) {
      let startCodeLen = 0
      if (buf[i + 2] === 0x01) startCodeLen = 3
      else if (buf[i + 2] === 0x00 && buf[i + 3] === 0x01) startCodeLen = 4

      if (startCodeLen > 0) {
        const nalStart = i + startCodeLen
        if (nalStart >= len) break
        const b0 = buf[nalStart]
        const h264Type = b0 & 0x1f
        const hevcType = (b0 >> 1) & 0x3f

        if (h264Type === 7 || hevcType === 33) {
          let nalEnd = Math.min(len, nalStart + 256)
          for (let j = nalStart + 2; j + 3 < nalEnd; j++) {
            if (buf[j] === 0x00 && buf[j + 1] === 0x00 && (buf[j + 2] === 0x01 || (buf[j + 2] === 0x00 && buf[j + 3] === 0x01))) {
              nalEnd = j
              break
            }
          }
          const slice = buf.subarray(nalStart, nalEnd)
          if (h264Type === 7) {
            const h = parseH264SpsHeight(slice)
            if (h > 0) return h
          }
          if (hevcType === 33) {
            const h = parseHevcSpsHeight(slice)
            if (h > 0) return h
          }
        }
        i = nalStart + 1
        continue
      }
    }
    i++
  }
  return 0
}

function parseMpegTsHeight(buf: Uint8Array): number {
  let syncOffset = -1
  const maxProbe = Math.min(buf.length - 376, 1024)
  for (let i = 0; i <= maxProbe; i++) {
    if (buf[i] === 0x47 && buf[i + 188] === 0x47 && buf[i + 376] === 0x47) {
      syncOffset = i
      break
    }
  }
  if (syncOffset < 0) return 0

  // 按 PID 拼装视频 PES 载荷（每个 PID 最多采 64KB，足以包含首个 SPS）
  const pidChunks = new Map<number, Uint8Array[]>()
  const pidSizes = new Map<number, number>()
  const MAX_PER_PID = 64 * 1024

  for (let pos = syncOffset; pos + 188 <= buf.length; pos += 188) {
    if (buf[pos] !== 0x47) continue
    const pid = ((buf[pos + 1] & 0x1f) << 8) | buf[pos + 2]
    if (pid === 0 || pid === 0x1fff) continue
    const afc = (buf[pos + 3] >> 4) & 0x03
    if ((afc & 0x01) === 0) continue

    let payloadStart = pos + 4
    if ((afc & 0x02) !== 0) {
      const afLen = buf[payloadStart]
      payloadStart += 1 + afLen
    }
    if (payloadStart >= pos + 188) continue

    const pusi = (buf[pos + 1] & 0x40) !== 0
    if (pusi && payloadStart + 9 < pos + 188) {
      // PES header: 00 00 01 <stream_id>
      if (buf[payloadStart] === 0x00 && buf[payloadStart + 1] === 0x00 && buf[payloadStart + 2] === 0x01) {
        const streamId = buf[payloadStart + 3]
        // 仅采视频流 PES (0xE0..0xEF)
        if (streamId < 0xe0 || streamId > 0xef) continue
        const pesHdrLen = buf[payloadStart + 8]
        payloadStart += 9 + pesHdrLen
        if (payloadStart >= pos + 188) continue
      } else {
        continue
      }
    }

    const curSize = pidSizes.get(pid) || 0
    if (curSize >= MAX_PER_PID) continue
    const chunk = buf.subarray(payloadStart, pos + 188)
    let list = pidChunks.get(pid)
    if (!list) {
      list = []
      pidChunks.set(pid, list)
    }
    list.push(chunk)
    pidSizes.set(pid, curSize + chunk.length)
  }

  for (const [pid, chunks] of pidChunks.entries()) {
    const total = pidSizes.get(pid) || 0
    if (total < 16) continue
    const merged = new Uint8Array(total)
    let off = 0
    for (const c of chunks) {
      merged.set(c, off)
      off += c.length
    }
    const h = scanAnnexBForHeight(merged)
    if (h > 0) return h
  }
  return 0
}

function parseMp4Height(buf: Uint8Array): number {
  const len = buf.length
  if (len < 32) return 0

  // 扫描视频 SampleEntry (avc1 / hvc1 / hev1 / mp4v) 及 avcC box
  for (let i = 4; i + 36 < len; i++) {
    const b0 = buf[i]
    const b1 = buf[i + 1]
    const b2 = buf[i + 2]
    const b3 = buf[i + 3]

    // 'avcC' -> 内部直接包含 H.264 SPS
    if (b0 === 0x61 && b1 === 0x76 && b2 === 0x63 && b3 === 0x43 && i + 14 < len) {
      const spsCount = buf[i + 9] & 0x1f
      if (spsCount >= 1) {
        const spsLen = (buf[i + 10] << 8) | buf[i + 11]
        if (spsLen >= 5 && i + 12 + spsLen <= len) {
          const h = parseH264SpsHeight(buf.subarray(i + 12, i + 12 + spsLen))
          if (h > 0) return h
        }
      }
    }

    // 'avc1' / 'hvc1' / 'hev1' / 'mp4v' SampleEntry: 4B type + 6B reserved + 2B dataRefIdx + 16B predef/res + 2B width + 2B height
    const isAvc1 = b0 === 0x61 && b1 === 0x76 && b2 === 0x63 && b3 === 0x31
    const isHvc1 = b0 === 0x68 && b1 === 0x76 && b2 === 0x63 && b3 === 0x31
    const isHev1 = b0 === 0x68 && b1 === 0x65 && b2 === 0x76 && b3 === 0x31
    const isMp4v = b0 === 0x6d && b1 === 0x70 && b2 === 0x34 && b3 === 0x76
    if ((isAvc1 || isHvc1 || isHev1 || isMp4v) && i + 32 <= len) {
      const w = (buf[i + 28] << 8) | buf[i + 29]
      const h = (buf[i + 30] << 8) | buf[i + 31]
      if (w >= 160 && w <= 7680 && h >= 120 && h <= 4320) {
        return h
      }
    }
  }
  return 0
}

/**
 * 从任意视频样本前 256KB 字节中解析真实视频像素高度（自动识别 MPEG-TS / MP4 / Raw Annex-B）
 */
export function parseVideoHeightFromBytes(buf: Uint8Array): number {
  if (!buf || buf.length < 16) return 0
  // 1. 优先判断 MPEG-TS (188 字节同步头 0x47)
  const tsHeight = parseMpegTsHeight(buf)
  if (tsHeight > 0) return tsHeight
  // 2. MP4 / ISO-BMFF
  const mp4Height = parseMp4Height(buf)
  if (mp4Height > 0) return mp4Height
  // 3. 兜底 Raw Annex-B 裸流扫描
  return scanAnnexBForHeight(buf)
}
