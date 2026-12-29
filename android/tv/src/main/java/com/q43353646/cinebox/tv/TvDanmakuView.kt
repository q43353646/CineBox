package com.q43353646.cinebox.tv

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.util.AttributeSet
import android.util.TypedValue
import android.view.View
import org.json.JSONArray
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

data class TvDanmakuItem(
    val timeSec: Double,
    val text: String,
    val mode: Int, // 0=scroll, 1=top, 2=bottom
    val color: Int
)

private data class TvActiveDanmaku(
    val item: TvDanmakuItem,
    val track: Int,
    var x: Float,
    val y: Float,
    val textWidth: Float,
    val speedPxPerSec: Float,
    var remainingSec: Float
)

/**
 * 60fps TV 大屏原生硬件加速 Canvas 弹幕层（零 WebView 开销，针对 1080P/4K 客厅大屏优化描边与轨道间距）
 */
class TvDanmakuView @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null
) : View(context, attrs) {

    private var allItems: List<TvDanmakuItem> = emptyList()
    private val activeList = mutableListOf<TvActiveDanmaku>()
    private var nextCursor = 0
    private var lastVideoSec = -1.0
    private var lastFrameNs = 0L

    @Volatile
    var isDanmakuEnabled: Boolean = true
        set(value) {
            field = value
            visibility = if (value) VISIBLE else INVISIBLE
            if (value) invalidate()
        }

    var isPlaying: Boolean = false
        set(value) {
            val changed = field != value
            field = value
            if (value) {
                lastFrameNs = System.nanoTime()
                postInvalidateOnAnimation()
            } else if (changed) {
                invalidate()
            }
        }
    var playbackSpeed: Float = 1.0f
    var offsetSec: Float = 0.0f
    var opacity: Float = 0.85f
        set(value) {
            field = value.coerceIn(0.15f, 1.0f)
            updatePaints()
            invalidate()
        }
    var fontSizeSp: Float = 22f
        set(value) {
            field = value.coerceIn(14f, 36f)
            updatePaints()
            invalidate()
        }
    var displayAreaRatio: Float = 0.75f
        set(value) {
            field = value.coerceIn(0.25f, 1.0f)
            invalidate()
        }
    var lineHeightScale: Float = 1.35f
        set(value) {
            field = value.coerceIn(1.05f, 2.2f)
            invalidate()
        }
    var speedFactor: Float = 1.0f
        set(value) {
            field = value.coerceIn(0.5f, 1.8f)
            invalidate()
        }
    var showScroll: Boolean = true
    var showTop: Boolean = true
    var showBottom: Boolean = true
    var colorEnabled: Boolean = true

    var currentPositionProvider: (() -> Double)? = null

    private val fillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
    }

    private val strokePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        color = Color.BLACK
        typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
    }

    init {
        setWillNotDraw(false)
        updatePaints()
    }

    private fun updatePaints() {
        val px = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, fontSizeSp, resources.displayMetrics)
        fillPaint.textSize = px
        strokePaint.textSize = px
        strokePaint.strokeWidth = max(3.0f, px * 0.12f)
        val alphaInt = (opacity * 255).toInt().coerceIn(30, 255)
        fillPaint.alpha = alphaInt
        strokePaint.alpha = alphaInt
    }

    private fun isModeAllowed(mode: Int): Boolean = when (mode) {
        0 -> showScroll
        1 -> showTop
        2 -> showBottom
        else -> showScroll
    }

    fun applyConfig(payload: TvCastPayload) {
        isDanmakuEnabled = payload.danmakuEnabled
        opacity = payload.danmakuOpacity
        // 电视端在手机字号基础上适当放大 2sp，保证远距离清晰可读
        fontSizeSp = (payload.danmakuFontSize + 2f).coerceIn(18f, 34f)
        displayAreaRatio = (payload.danmakuAreaPercent / 100f).coerceIn(0.25f, 1.0f)
        lineHeightScale = payload.danmakuLineHeight
        speedFactor = payload.danmakuSpeed
        showScroll = payload.danmakuShowScroll
        showTop = payload.danmakuShowTop
        showBottom = payload.danmakuShowBottom
        colorEnabled = payload.danmakuColorEnabled
    }

    fun setItemsFromJson(jsonStr: String) {
        val parsed = mutableListOf<TvDanmakuItem>()
        try {
            val arr = JSONArray(jsonStr)
            for (i in 0 until arr.length()) {
                val obj = arr.optJSONObject(i) ?: continue
                val text = obj.optString("text", "").trim()
                val time = obj.optDouble("time", -1.0)
                if (text.isEmpty() || time < 0.0) continue
                val mode = obj.optInt("mode", 0)
                val colorStr = obj.optString("color", "#ffffff")
                val colorInt = try {
                    Color.parseColor(colorStr)
                } catch (_: Exception) {
                    Color.WHITE
                }
                parsed.add(TvDanmakuItem(time, text, mode, colorInt))
            }
        } catch (_: Exception) {
            // ignore malformed json
        }
        parsed.sortBy { it.timeSec }
        allItems = parsed
        seekTo(currentPositionProvider?.invoke() ?: 0.0)
    }

    fun getTotalCount(): Int = allItems.size

    fun seekTo(videoSec: Double) {
        activeList.clear()
        val shifted = max(0.0, videoSec - offsetSec)
        var lo = 0
        var hi = allItems.size
        while (lo < hi) {
            val mid = (lo + hi) ushr 1
            if (allItems[mid].timeSec < shifted) lo = mid + 1 else hi = mid
        }
        nextCursor = lo
        lastVideoSec = videoSec
        lastFrameNs = System.nanoTime()
        invalidate()
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        if (!isDanmakuEnabled) return

        val nowNs = System.nanoTime()
        val dtSec = if (lastFrameNs == 0L) 0.016f else ((nowNs - lastFrameNs) / 1_000_000_000f).coerceIn(0f, 0.1f)
        lastFrameNs = nowNs

        val videoSec = currentPositionProvider?.invoke() ?: lastVideoSec.coerceAtLeast(0.0)
        if (lastVideoSec >= 0.0 && abs(videoSec - lastVideoSec) > 2.5) {
            seekTo(videoSec)
        }
        lastVideoSec = videoSec

        val w = width.toFloat()
        val h = height.toFloat()
        if (w <= 0f || h <= 0f) return

        val lineHeight = fillPaint.textSize * lineHeightScale
        val topMargin = max(lineHeight * 1.1f, h * 0.055f)
        val areaBudget = max(lineHeight * 2f, (h - topMargin) * displayAreaRatio)
        val maxTracks = max(2, (areaBudget / lineHeight).toInt())

        if (isPlaying) {
            val shiftedNow = videoSec - offsetSec
            var spawned = 0
            while (nextCursor < allItems.size && allItems[nextCursor].timeSec <= shiftedNow) {
                val item = allItems[nextCursor++]
                if (!isModeAllowed(item.mode)) continue
                if (shiftedNow - item.timeSec > 2.5) continue
                if (activeList.size >= 64 || spawned >= 6) continue

                val tw = fillPaint.measureText(item.text)
                val track = pickTrack(item.mode, maxTracks, w, tw)
                if (track < 0) continue

                val y = if (item.mode == 2) {
                    h - lineHeight * (track + 1) - h * 0.08f
                } else {
                    topMargin + lineHeight * track
                }
                val duration = 8.5f / speedFactor.coerceIn(0.5f, 1.8f)
                val speed = (w + tw) / duration
                val startX = if (item.mode == 0) w + 16f else (w - tw) / 2f
                activeList.add(
                    TvActiveDanmaku(
                        item = item,
                        track = track,
                        x = startX,
                        y = y,
                        textWidth = tw,
                        speedPxPerSec = speed,
                        remainingSec = 4.0f
                    )
                )
                spawned++
            }
        }

        val alphaInt = (opacity * 255).toInt().coerceIn(30, 255)
        val iter = activeList.iterator()
        while (iter.hasNext()) {
            val dm = iter.next()
            if (!isModeAllowed(dm.item.mode)) {
                iter.remove()
                continue
            }
            if (isPlaying) {
                if (dm.item.mode == 0) {
                    dm.x -= dm.speedPxPerSec * dtSec * playbackSpeed.coerceIn(0.5f, 3.0f)
                    if (dm.x + dm.textWidth < -28f) {
                        iter.remove()
                        continue
                    }
                } else {
                    dm.remainingSec -= dtSec * playbackSpeed.coerceIn(0.5f, 3.0f)
                    if (dm.remainingSec <= 0f) {
                        iter.remove()
                        continue
                    }
                }
            }
            strokePaint.alpha = alphaInt
            fillPaint.color = if (colorEnabled) dm.item.color else Color.WHITE
            fillPaint.alpha = alphaInt
            canvas.drawText(dm.item.text, dm.x, dm.y, strokePaint)
            canvas.drawText(dm.item.text, dm.x, dm.y, fillPaint)
        }

        if (isPlaying || activeList.isNotEmpty()) {
            postInvalidateOnAnimation()
        }
    }

    private fun pickTrack(mode: Int, maxTracks: Int, viewWidth: Float, newWidth: Float): Int {
        val limit = if (mode == 0) maxTracks else min(4, maxTracks)
        for (t in 0 until limit) {
            var occupied = false
            for (dm in activeList) {
                if (dm.item.mode != mode || dm.track != t) continue
                if (mode != 0) {
                    occupied = true
                    break
                }
                if (dm.x + dm.textWidth + 44f > viewWidth) {
                    occupied = true
                    break
                }
                val remain = dm.x + dm.textWidth
                val newSpeed = (viewWidth + newWidth) / 8.5f
                if (newSpeed > dm.speedPxPerSec && remain > viewWidth * 0.55f) {
                    occupied = true
                    break
                }
            }
            if (!occupied) return t
        }
        return -1
    }
}
