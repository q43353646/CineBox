package com.q43353646.cinebox.player

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.util.AttributeSet
import android.util.TypedValue
import android.view.View
import org.json.JSONArray
import kotlin.math.max
import kotlin.math.min

data class NativeDanmakuItem(
    val timeSec: Double,
    val text: String,
    val mode: Int, // 0=scroll, 1=top, 2=bottom
    val color: Int
)

private data class ActiveDanmaku(
    val item: NativeDanmakuItem,
    val track: Int,
    var x: Float,
    val y: Float,
    val textWidth: Float,
    val speedPxPerSec: Float,
    var remainingSec: Float
)

/**
 * 60fps 原生硬件加速 Canvas 弹幕层（零 WebView 叠加开销，与 Media3 ExoPlayer 实时同步）
 */
class DanmakuCanvasView @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null
) : View(context, attrs) {

    private var allItems: List<NativeDanmakuItem> = emptyList()
    private val activeList = mutableListOf<ActiveDanmaku>()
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
            field = value.coerceIn(0.10f, 1.0f)
            updatePaints()
            invalidate()
        }
    var fontSizeSp: Float = 18f
        set(value) {
            field = value.coerceIn(12f, 32f)
            updatePaints()
            invalidate()
        }
    var displayAreaRatio: Float = 0.75f
        set(value) {
            field = value.coerceIn(0.25f, 1.0f)
            pruneOutOfBoundsActive()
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
        set(value) {
            field = value
            applyFilterImmediately()
        }
    var showTop: Boolean = true
        set(value) {
            field = value
            applyFilterImmediately()
        }
    var showBottom: Boolean = true
        set(value) {
            field = value
            applyFilterImmediately()
        }
    var colorEnabled: Boolean = true
        set(value) {
            field = value
            invalidate()
        }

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
        strokePaint.strokeWidth = max(2.5f, px * 0.11f)
        val alphaInt = (opacity * 255).toInt().coerceIn(25, 255)
        fillPaint.alpha = alphaInt
        strokePaint.alpha = alphaInt
    }

    private fun isModeAllowed(mode: Int): Boolean = when (mode) {
        0 -> showScroll
        1 -> showTop
        2 -> showBottom
        else -> showScroll
    }

    private fun applyFilterImmediately() {
        activeList.removeAll { !isModeAllowed(it.item.mode) }
        invalidate()
    }

    private fun pruneOutOfBoundsActive() {
        val h = height.toFloat()
        if (h <= 0f) return
        val maxY = h * displayAreaRatio + fillPaint.textSize
        activeList.removeAll { it.item.mode != 2 && it.y > maxY }
    }

    fun setItemsFromJson(jsonStr: String) {
        val parsed = mutableListOf<NativeDanmakuItem>()
        try {
            val arr = JSONArray(jsonStr)
            for (i in 0 until arr.length()) {
                val obj = arr.optJSONObject(i) ?: continue
                val text = obj.optString("text", "").trim()
                val time = obj.optDouble("time", -1.0)
                if (text.isEmpty() || time < 0) continue
                val mode = obj.optInt("mode", 0)
                val colorStr = obj.optString("color", "#ffffff")
                val colorInt = try {
                    Color.parseColor(colorStr)
                } catch (_: Exception) {
                    Color.WHITE
                }
                parsed.add(NativeDanmakuItem(time, text, mode, colorInt))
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

    fun adjustOffset(deltaSec: Float) {
        offsetSec = (offsetSec + deltaSec).coerceIn(-60f, 60f)
        seekTo(currentPositionProvider?.invoke() ?: 0.0)
    }

    fun resetOffset() {
        offsetSec = 0f
        seekTo(currentPositionProvider?.invoke() ?: 0.0)
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        if (!isDanmakuEnabled) return

        val nowNs = System.nanoTime()
        val dtSec = if (lastFrameNs == 0L) 0.016f else ((nowNs - lastFrameNs) / 1_000_000_000f).coerceIn(0f, 0.1f)
        lastFrameNs = nowNs

        val videoSec = currentPositionProvider?.invoke() ?: lastVideoSec.coerceAtLeast(0.0)
        if (lastVideoSec >= 0 && kotlin.math.abs(videoSec - lastVideoSec) > 2.5) {
            seekTo(videoSec)
        }
        lastVideoSec = videoSec

        val w = width.toFloat()
        val h = height.toFloat()
        if (w <= 0f || h <= 0f) return

        val lineHeight = fillPaint.textSize * lineHeightScale
        val topMargin = max(lineHeight, h * 0.05f)
        val areaBudget = max(lineHeight * 2f, (h - topMargin) * displayAreaRatio)
        val maxTracks = max(2, (areaBudget / lineHeight).toInt())

        if (isPlaying) {
            val shiftedNow = videoSec - offsetSec
            var spawnedThisFrame = 0
            while (nextCursor < allItems.size && allItems[nextCursor].timeSec <= shiftedNow) {
                val item = allItems[nextCursor++]
                if (!isModeAllowed(item.mode)) continue
                // 丢弃超过 2.5 秒的过期弹幕，避免卡顿或刚起播时刷屏
                if (shiftedNow - item.timeSec > 2.5) continue
                if (activeList.size >= 60 || spawnedThisFrame >= 6) continue

                val tw = fillPaint.measureText(item.text)
                val track = pickTrack(item.mode, maxTracks, w, tw)
                if (track < 0) continue

                val y = if (item.mode == 2) {
                    h - lineHeight * (track + 1) - h * 0.08f
                } else {
                    topMargin + lineHeight * track
                }

                val duration = 7.5f / speedFactor.coerceIn(0.5f, 1.8f)
                val speed = (w + tw) / duration
                val startX = if (item.mode == 0) w + 12f else (w - tw) / 2f
                activeList.add(
                    ActiveDanmaku(
                        item = item,
                        track = track,
                        x = startX,
                        y = y,
                        textWidth = tw,
                        speedPxPerSec = speed,
                        remainingSec = 3.8f
                    )
                )
                spawnedThisFrame++
            }
        }

        val alphaInt = (opacity * 255).toInt().coerceIn(25, 255)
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
                    if (dm.x + dm.textWidth < -24f) {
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
                // 滚动弹幕：前一条尚未完全进入屏幕右侧则换轨道
                if (dm.x + dm.textWidth + 36f > viewWidth) {
                    occupied = true
                    break
                }
                // 防止更快的新长弹幕追尾前一条
                val remainDist = dm.x + dm.textWidth
                val newSpeed = (viewWidth + newWidth) / 7.5f
                if (newSpeed > dm.speedPxPerSec && remainDist > viewWidth * 0.55f) {
                    occupied = true
                    break
                }
            }
            if (!occupied) return t
        }
        return -1
    }
}
