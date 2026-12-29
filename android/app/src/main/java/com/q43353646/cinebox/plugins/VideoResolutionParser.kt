package com.q43353646.cinebox.plugins

import kotlin.math.min

/**
 * 与 src/shared/videoResolution.ts 保持 1:1 一致的纯 Kotlin 视频分辨率解析器（零 FFmpeg 依赖）：
 * 1) 解析 HLS Master Playlist 的 #EXT-X-STREAM-INF RESOLUTION=WxH
 * 2) 解析 MPEG-TS (188B) / Raw Annex-B 中的 H.264 SPS (NALU 7) 与 HEVC SPS (NALU 33)
 * 3) 解析 MP4 / ISO-BMFF 的 avcC / avc1 / hvc1 / hev1 / mp4v 盒模型
 */
internal object VideoResolutionParser {

    private val hlsResRegex = Regex("""RESOLUTION\s*=\s*(\d{3,4})x(\d{3,4})""", RegexOption.IGNORE_CASE)
    private val highProfiles = setOf(100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135)

    fun heightToLabel(height: Int): String {
        if (height <= 0) return ""
        return when {
            height >= 2000 -> "4K"
            height >= 1400 -> "2K"
            height >= 1000 -> "1080P"
            height >= 680 -> "720P"
            height >= 450 -> "480P"
            else -> "360P"
        }
    }

    fun extractExplicitLabel(raw: String?): String {
        if (raw.isNullOrBlank()) return ""
        val s = raw.uppercase()
        return when {
            Regex("""(?:\b4K\b|2160P?)""").containsMatchIn(s) -> "4K"
            Regex("""(?:\b2K\b|1440P?)""").containsMatchIn(s) -> "2K"
            Regex("""1080P?""").containsMatchIn(s) -> "1080P"
            Regex("""720P?""").containsMatchIn(s) -> "720P"
            Regex("""480P?""").containsMatchIn(s) -> "480P"
            Regex("""360P?""").containsMatchIn(s) -> "360P"
            else -> ""
        }
    }

    fun resolveQualityText(detectedHeight: Int, qualityLabel: String?, remarks: String?): String {
        val fromHeight = heightToLabel(detectedHeight)
        if (fromHeight.isNotEmpty()) return fromHeight
        val fromMeta = extractExplicitLabel(qualityLabel).ifEmpty { extractExplicitLabel(remarks) }
        if (fromMeta.isNotEmpty()) return fromMeta
        return "高清"
    }

    fun parseHlsMasterResolution(m3u8Text: String): Int {
        if (!m3u8Text.contains("#EXT-X-STREAM-INF", ignoreCase = true)) return 0
        var maxH = 0
        for (m in hlsResRegex.findAll(m3u8Text)) {
            val w = m.groupValues[1].toIntOrNull() ?: 0
            val h = m.groupValues[2].toIntOrNull() ?: 0
            if (w >= 160 && h in 120..4320 && h > maxH) {
                maxH = h
            }
        }
        return maxH
    }

    private class BitReader(private val data: ByteArray, private val length: Int = data.size) {
        private var bytePos = 0
        private var bitPos = 0

        fun remainingBits(): Int = (length - bytePos) * 8 - bitPos

        fun readBits(n: Int): Int {
            if (n <= 0 || remainingBits() < n) return 0
            var v = 0
            for (i in 0 until n) {
                v = (v shl 1) or (((data[bytePos].toInt() and 0xFF) ushr (7 - bitPos)) and 1)
                bitPos++
                if (bitPos == 8) {
                    bitPos = 0
                    bytePos++
                }
            }
            return v
        }

        fun readBit(): Int = readBits(1)

        fun skipBits(n: Int) {
            if (n <= 0) return
            val total = bytePos * 8 + bitPos + n
            bytePos = min(length, total ushr 3)
            bitPos = total and 7
        }

        fun readUE(): Int {
            var zeros = 0
            while (remainingBits() > 0 && readBit() == 0 && zeros < 31) {
                zeros++
            }
            if (zeros == 0 || zeros >= 31) return 0
            return ((1 shl zeros) - 1) + readBits(zeros)
        }

        fun readSE(): Int {
            val ue = readUE()
            return if ((ue and 1) == 1) (ue + 1) ushr 1 else -(ue ushr 1)
        }
    }

    private fun removeEmulationPrevention(src: ByteArray, offset: Int, len: Int): Pair<ByteArray, Int> {
        val end = min(src.size, offset + len)
        val out = ByteArray((end - offset).coerceAtLeast(0))
        var outLen = 0
        var zeros = 0
        for (i in offset until end) {
            val b = src[i].toInt() and 0xFF
            if (zeros == 2 && b == 0x03) {
                zeros = 0
                continue
            }
            out[outLen++] = b.toByte()
            zeros = if (b == 0) zeros + 1 else 0
        }
        return out to outLen
    }

    private fun skipH264ScalingList(br: BitReader, size: Int) {
        var lastScale = 8
        var nextScale = 8
        for (j in 0 until size) {
            if (nextScale != 0) {
                val delta = br.readSE()
                nextScale = (lastScale + delta + 256) % 256
            }
            lastScale = if (nextScale == 0) lastScale else nextScale
        }
    }

    fun parseH264SpsHeight(nalu: ByteArray, offset: Int = 0, len: Int = nalu.size - offset): Int {
        if (len < 5 || offset + len > nalu.size) return 0
        val nalType = nalu[offset].toInt() and 0x1F
        if (nalType != 7) return 0
        val (rbsp, rbspLen) = removeEmulationPrevention(nalu, offset + 1, min(len - 1, 256))
        if (rbspLen < 4) return 0

        val br = BitReader(rbsp, rbspLen)
        val profileIdc = br.readBits(8)
        br.skipBits(16) // constraint flags + level_idc
        br.readUE() // seq_parameter_set_id

        var chromaFormatIdc = 1
        if (profileIdc in highProfiles) {
            chromaFormatIdc = br.readUE()
            if (chromaFormatIdc == 3) br.skipBits(1)
            br.readUE()
            br.readUE()
            br.skipBits(1)
            if (br.readBit() == 1) {
                val cnt = if (chromaFormatIdc != 3) 8 else 12
                for (i in 0 until cnt) {
                    if (br.readBit() == 1) skipH264ScalingList(br, if (i < 6) 16 else 64)
                }
            }
        }

        br.readUE() // log2_max_frame_num_minus4
        val pocType = br.readUE()
        if (pocType == 0) {
            br.readUE()
        } else if (pocType == 1) {
            br.skipBits(1)
            br.readSE()
            br.readSE()
            val nCycle = br.readUE()
            if (nCycle > 256) return 0
            for (i in 0 until nCycle) br.readSE()
        }

        br.readUE() // max_num_ref_frames
        br.skipBits(1)

        val picWidthInMbsMinus1 = br.readUE()
        val picHeightInMapUnitsMinus1 = br.readUE()
        val frameMbsOnlyFlag = br.readBit()
        if (frameMbsOnlyFlag == 0) br.skipBits(1)
        br.skipBits(1)

        var cropLeft = 0
        var cropRight = 0
        var cropTop = 0
        var cropBottom = 0
        if (br.readBit() == 1) {
            cropLeft = br.readUE()
            cropRight = br.readUE()
            cropTop = br.readUE()
            cropBottom = br.readUE()
        }

        val width = (picWidthInMbsMinus1 + 1) * 16
        var height = (2 - frameMbsOnlyFlag) * (picHeightInMapUnitsMinus1 + 1) * 16
        val cropUnitY = if (chromaFormatIdc == 0) {
            2 - frameMbsOnlyFlag
        } else {
            (if (chromaFormatIdc == 1) 2 else 1) * (2 - frameMbsOnlyFlag)
        }
        height -= (cropTop + cropBottom) * cropUnitY
        val finalWidth = width - (cropLeft + cropRight) * (if (chromaFormatIdc == 1 || chromaFormatIdc == 2) 2 else 1)

        return if (finalWidth in 160..7680 && height in 120..4320) height else 0
    }

    fun parseHevcSpsHeight(nalu: ByteArray, offset: Int = 0, len: Int = nalu.size - offset): Int {
        if (len < 16 || offset + len > nalu.size) return 0
        val nalType = ((nalu[offset].toInt() and 0xFF) ushr 1) and 0x3F
        if (nalType != 33) return 0
        val (rbsp, rbspLen) = removeEmulationPrevention(nalu, offset + 2, min(len - 2, 256))
        if (rbspLen < 14) return 0

        val br = BitReader(rbsp, rbspLen)
        br.skipBits(4)
        val maxSubLayersMinus1 = br.readBits(3)
        if (maxSubLayersMinus1 > 6) return 0
        br.skipBits(1)

        br.skipBits(96)
        val subProfile = IntArray(maxSubLayersMinus1)
        val subLevel = IntArray(maxSubLayersMinus1)
        for (i in 0 until maxSubLayersMinus1) {
            subProfile[i] = br.readBit()
            subLevel[i] = br.readBit()
        }
        if (maxSubLayersMinus1 > 0) {
            for (i in maxSubLayersMinus1 until 8) br.skipBits(2)
        }
        for (i in 0 until maxSubLayersMinus1) {
            if (subProfile[i] == 1) br.skipBits(88)
            if (subLevel[i] == 1) br.skipBits(8)
        }

        br.readUE()
        val chromaFormatIdc = br.readUE()
        if (chromaFormatIdc == 3) br.skipBits(1)

        val picWidth = br.readUE()
        val picHeight = br.readUE()
        var cropTop = 0
        var cropBottom = 0
        if (br.readBit() == 1) {
            br.readUE()
            br.readUE()
            cropTop = br.readUE()
            cropBottom = br.readUE()
        }
        val subHeightC = if (chromaFormatIdc == 1) 2 else 1
        val height = picHeight - (cropTop + cropBottom) * subHeightC

        return if (picWidth in 160..7680 && height in 120..4320) height else 0
    }

    private fun scanAnnexBForHeight(buf: ByteArray, length: Int = buf.size): Int {
        var i = 0
        while (i + 5 < length) {
            if (buf[i].toInt() == 0 && buf[i + 1].toInt() == 0) {
                val startLen = when {
                    buf[i + 2].toInt() == 1 -> 3
                    buf[i + 2].toInt() == 0 && buf[i + 3].toInt() == 1 -> 4
                    else -> 0
                }
                if (startLen > 0) {
                    val nalStart = i + startLen
                    if (nalStart >= length) break
                    val b0 = buf[nalStart].toInt() and 0xFF
                    val h264Type = b0 and 0x1F
                    val hevcType = (b0 ushr 1) and 0x3F
                    if (h264Type == 7 || hevcType == 33) {
                        var nalEnd = min(length, nalStart + 256)
                        var j = nalStart + 2
                        while (j + 3 < nalEnd) {
                            if (buf[j].toInt() == 0 && buf[j + 1].toInt() == 0 &&
                                (buf[j + 2].toInt() == 1 || (buf[j + 2].toInt() == 0 && buf[j + 3].toInt() == 1))
                            ) {
                                nalEnd = j
                                break
                            }
                            j++
                        }
                        if (h264Type == 7) {
                            val h = parseH264SpsHeight(buf, nalStart, nalEnd - nalStart)
                            if (h > 0) return h
                        }
                        if (hevcType == 33) {
                            val h = parseHevcSpsHeight(buf, nalStart, nalEnd - nalStart)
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

    private fun parseMpegTsHeight(buf: ByteArray, length: Int): Int {
        var syncOffset = -1
        val maxProbe = min(length - 376, 1024)
        for (i in 0..maxProbe) {
            if ((buf[i].toInt() and 0xFF) == 0x47 &&
                (buf[i + 188].toInt() and 0xFF) == 0x47 &&
                (buf[i + 376].toInt() and 0xFF) == 0x47
            ) {
                syncOffset = i
                break
            }
        }
        if (syncOffset < 0) return 0

        val pidBuffers = mutableMapOf<Int, java.io.ByteArrayOutputStream>()
        val maxPerPid = 64 * 1024

        var pos = syncOffset
        while (pos + 188 <= length) {
            if ((buf[pos].toInt() and 0xFF) != 0x47) {
                pos += 188
                continue
            }
            val b1 = buf[pos + 1].toInt() and 0xFF
            val b2 = buf[pos + 2].toInt() and 0xFF
            val pid = ((b1 and 0x1F) shl 8) or b2
            if (pid == 0 || pid == 0x1FFF) {
                pos += 188
                continue
            }
            val afc = ((buf[pos + 3].toInt() and 0xFF) ushr 4) and 0x03
            if ((afc and 0x01) == 0) {
                pos += 188
                continue
            }
            var payloadStart = pos + 4
            if ((afc and 0x02) != 0) {
                val afLen = buf[payloadStart].toInt() and 0xFF
                payloadStart += 1 + afLen
            }
            if (payloadStart >= pos + 188) {
                pos += 188
                continue
            }
            val pusi = (b1 and 0x40) != 0
            if (pusi && payloadStart + 9 < pos + 188) {
                if (buf[payloadStart].toInt() == 0 && buf[payloadStart + 1].toInt() == 0 && buf[payloadStart + 2].toInt() == 1) {
                    val streamId = buf[payloadStart + 3].toInt() and 0xFF
                    if (streamId !in 0xE0..0xEF) {
                        pos += 188
                        continue
                    }
                    val pesHdrLen = buf[payloadStart + 8].toInt() and 0xFF
                    payloadStart += 9 + pesHdrLen
                    if (payloadStart >= pos + 188) {
                        pos += 188
                        continue
                    }
                } else {
                    pos += 188
                    continue
                }
            }

            val baos = pidBuffers.getOrPut(pid) { java.io.ByteArrayOutputStream(8192) }
            if (baos.size() < maxPerPid) {
                baos.write(buf, payloadStart, (pos + 188) - payloadStart)
            }
            pos += 188
        }

        for (baos in pidBuffers.values) {
            val arr = baos.toByteArray()
            if (arr.size < 16) continue
            val h = scanAnnexBForHeight(arr, arr.size)
            if (h > 0) return h
        }
        return 0
    }

    private fun parseMp4Height(buf: ByteArray, length: Int): Int {
        if (length < 32) return 0
        for (i in 4 until length - 36) {
            val b0 = buf[i].toInt() and 0xFF
            val b1 = buf[i + 1].toInt() and 0xFF
            val b2 = buf[i + 2].toInt() and 0xFF
            val b3 = buf[i + 3].toInt() and 0xFF

            if (b0 == 0x61 && b1 == 0x76 && b2 == 0x63 && b3 == 0x43 && i + 14 < length) {
                val spsCount = buf[i + 9].toInt() and 0x1F
                if (spsCount >= 1) {
                    val spsLen = ((buf[i + 10].toInt() and 0xFF) shl 8) or (buf[i + 11].toInt() and 0xFF)
                    if (spsLen >= 5 && i + 12 + spsLen <= length) {
                        val h = parseH264SpsHeight(buf, i + 12, spsLen)
                        if (h > 0) return h
                    }
                }
            }

            val isSample = (b0 == 0x61 && b1 == 0x76 && b2 == 0x63 && b3 == 0x31) || // avc1
                (b0 == 0x68 && b1 == 0x76 && b2 == 0x63 && b3 == 0x31) || // hvc1
                (b0 == 0x68 && b1 == 0x65 && b2 == 0x76 && b3 == 0x31) || // hev1
                (b0 == 0x6D && b1 == 0x70 && b2 == 0x34 && b3 == 0x76)    // mp4v
            if (isSample && i + 32 <= length) {
                val w = ((buf[i + 28].toInt() and 0xFF) shl 8) or (buf[i + 29].toInt() and 0xFF)
                val h = ((buf[i + 30].toInt() and 0xFF) shl 8) or (buf[i + 31].toInt() and 0xFF)
                if (w in 160..7680 && h in 120..4320) return h
            }
        }
        return 0
    }

    fun parseVideoHeightFromBytes(buf: ByteArray, length: Int = buf.size): Int {
        if (length < 16) return 0
        val tsH = parseMpegTsHeight(buf, length)
        if (tsH > 0) return tsH
        val mp4H = parseMp4Height(buf, length)
        if (mp4H > 0) return mp4H
        return scanAnnexBForHeight(buf, length)
    }
}
