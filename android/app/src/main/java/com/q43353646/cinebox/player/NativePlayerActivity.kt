package com.q43353646.cinebox.player

import android.app.PictureInPictureParams
import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.res.Configuration
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.TextUtils
import android.util.Rational
import android.util.TypedValue
import android.view.GestureDetector
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.SeekBar
import android.widget.TextView
import android.widget.Toast
import androidx.annotation.OptIn
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.common.Tracks
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.exoplayer.trackselection.DefaultTrackSelector
import androidx.media3.ui.PlayerView
import com.q43353646.cinebox.plugins.AndroidStreamSniffer
import com.q43353646.cinebox.plugins.CinePlayerPlugin
import com.q43353646.cinebox.plugins.LocalStreamProxyServer
import com.q43353646.cinebox.plugins.SharedOkHttp
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.lang.ref.WeakReference
import java.net.URLEncoder
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

private data class QualityTrackOption(
    val label: String,
    val height: Int,
    val groupIndex: Int,
    val trackIndex: Int
)

private data class NativeReview(
    val author: String,
    val rating: Int,
    val createdAt: String,
    val comment: String,
    val voteCount: Int,
    val isLocal: Boolean
)

private class PlayPauseIconView(
    context: Context,
    private val isCenterBadge: Boolean
) : View(context) {

    private var playingState = false

    private val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.FILL
        color = Color.argb(190, 16, 18, 22)
    }

    private val strokePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        color = Color.argb(78, 255, 255, 255)
    }

    private val iconPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.FILL
        color = Color.WHITE
    }

    private val triPath = Path()
    private val barRect = RectF()

    fun setPlayingState(playing: Boolean) {
        if (playingState != playing) {
            playingState = playing
            invalidate()
        }
        contentDescription = if (playing) "暂停" else "播放"
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val w = width.toFloat()
        val h = height.toFloat()
        if (w <= 0f || h <= 0f) return
        val density = resources.displayMetrics.density

        if (isCenterBadge) {
            val radius = (min(w, h) / 2f) - density * 1.5f
            val cx = w / 2f
            val cy = h / 2f
            canvas.drawCircle(cx, cy, radius, bgPaint)
            strokePaint.strokeWidth = density * 1.4f
            canvas.drawCircle(cx, cy, radius, strokePaint)

            // 居中播放三角（视觉重心略向右移 6%）
            val triH = radius * 0.88f
            val triW = triH * 0.86f
            val left = cx - triW * 0.42f
            val top = cy - triH / 2f
            triPath.reset()
            triPath.moveTo(left, top)
            triPath.lineTo(left + triW, cy)
            triPath.lineTo(left, top + triH)
            triPath.close()
            canvas.drawPath(triPath, iconPaint)
            return
        }

        // 底部控制栏矢量图标（播放三角 / 暂停双竖条）
        val cx = w / 2f
        val cy = h / 2f
        if (playingState) {
            val barH = h * 0.48f
            val barW = (density * 3.1f).coerceAtMost(w * 0.14f)
            val gap = (density * 4.2f).coerceAtMost(w * 0.18f)
            val rx = density * 1.2f
            val top = cy - barH / 2f
            val left1 = cx - gap / 2f - barW
            barRect.set(left1, top, left1 + barW, top + barH)
            canvas.drawRoundRect(barRect, rx, rx, iconPaint)
            val left2 = cx + gap / 2f
            barRect.set(left2, top, left2 + barW, top + barH)
            canvas.drawRoundRect(barRect, rx, rx, iconPaint)
        } else {
            val triH = h * 0.50f
            val triW = triH * 0.86f
            val left = cx - triW * 0.40f
            val top = cy - triH / 2f
            triPath.reset()
            triPath.moveTo(left, top)
            triPath.lineTo(left + triW, cy)
            triPath.lineTo(left, top + triH)
            triPath.close()
            canvas.drawPath(triPath, iconPaint)
        }
    }
}

@OptIn(UnstableApi::class)
class NativePlayerActivity : AppCompatActivity() {

    companion object {
        const val EXTRA_PAYLOAD_FILE = "cinebox_payload_file"
        const val EXTRA_RESULT_JSON = "cinebox_result_json"

        @Volatile
        private var currentInstance: WeakReference<NativePlayerActivity>? = null

        fun deliverLiveDanmaku(itemsJson: String) {
            val act = currentInstance?.get() ?: return
            act.runOnUiThread {
                if (act.isFinishing || act.isDestroyed) return@runOnUiThread
                act.danmakuView.setItemsFromJson(itemsJson)
                act.updateDanmakuBadge()
            }
        }

        fun deliverLiveLines(payloadJson: String) {
            val act = currentInstance?.get() ?: return
            act.runOnUiThread {
                if (act.isFinishing || act.isDestroyed) return@runOnUiThread
                act.applyIncomingLinesJson(payloadJson)
            }
        }

        fun deliverLiveDetail(detailJson: String) {
            val act = currentInstance?.get() ?: return
            act.runOnUiThread {
                if (act.isFinishing || act.isDestroyed) return@runOnUiThread
                act.applyIncomingDetailJson(detailJson)
            }
        }

        @JvmStatic
        fun stopAndFinishIfRunning() {
            val act = currentInstance?.get() ?: return
            act.runOnUiThread {
                if (!act.isFinishing && !act.isDestroyed) {
                    act.forceStopAndFinish()
                }
            }
        }
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private var exoPlayer: ExoPlayer? = null
    private lateinit var trackSelector: DefaultTrackSelector

    // Theme palette (follows main app light/dark setting)
    private var isDarkMode = false
    private val colorBg get() = if (isDarkMode) Color.parseColor("#161719") else Color.parseColor("#FFFFFF")
    private val colorPanel get() = if (isDarkMode) Color.parseColor("#1F2124") else Color.parseColor("#F5F6F8")
    private val colorCard get() = if (isDarkMode) Color.parseColor("#26292E") else Color.parseColor("#F2F4F7")
    private val colorBorder get() = if (isDarkMode) Color.parseColor("#32363D") else Color.parseColor("#E6E9ED")
    private val colorText get() = if (isDarkMode) Color.parseColor("#F1F2F4") else Color.parseColor("#18191C")
    private val colorMuted get() = if (isDarkMode) Color.parseColor("#9DA3AC") else Color.parseColor("#61666D")
    private val colorFaint get() = if (isDarkMode) Color.parseColor("#737982") else Color.parseColor("#9499A0")
    private val colorBrand get() = if (isDarkMode) Color.parseColor("#22C55E") else Color.parseColor("#16A34A")
    private val colorBrandSoft get() = if (isDarkMode) Color.parseColor("#143524") else Color.parseColor("#ECFDF5")
    private val colorBrandSoftText get() = if (isDarkMode) Color.parseColor("#86EFAC") else Color.parseColor("#15803D")

    // Layout & Lifecycle state
    private var portraitDetailEnabled = true
    private var isFullscreen = false
    @Volatile
    private var isInForeground = true
    private var wasPausedByBackground = false
    private var enteredPipByUser = false
    private var resultFinished = false

    // Root & Player views
    private lateinit var rootLayout: FrameLayout
    private lateinit var mainColumn: LinearLayout
    private lateinit var statusBarSpacer: View
    private lateinit var videoStageContainer: FrameLayout
    private lateinit var playerView: PlayerView
    private lateinit var danmakuView: DanmakuCanvasView
    private lateinit var controlsOverlay: FrameLayout
    private lateinit var topBar: LinearLayout
    private lateinit var bottomBar: LinearLayout
    private lateinit var titleText: TextView
    private lateinit var subtitleText: TextView
    private lateinit var adFilterBtn: TextView
    private lateinit var pipBtn: TextView
    private lateinit var epDrawerBtn: TextView
    private lateinit var lockBtn: TextView
    private lateinit var playPauseBtn: PlayPauseIconView
    private lateinit var centerPlayBtn: PlayPauseIconView
    private lateinit var rewindBtn: TextView
    private lateinit var forwardBtn: TextView
    private lateinit var nextEpBtn: TextView
    private lateinit var timeNowText: TextView
    private lateinit var timeTotalText: TextView
    private lateinit var seekBar: SeekBar
    private lateinit var speedBtn: TextView
    private lateinit var qualityBtn: TextView
    private lateinit var danmakuToggleBtn: TextView
    private lateinit var fullscreenBtn: TextView
    private lateinit var centerHud: TextView
    private lateinit var boostBanner: TextView
    private lateinit var slowBufferBanner: TextView
    private lateinit var loadingView: LinearLayout
    private lateinit var loadingLabel: TextView

    // Portrait bottom detail views (Tencent Video style)
    private lateinit var detailSection: LinearLayout
    private lateinit var tabDetailBtn: TextView
    private lateinit var tabReviewsBtn: TextView
    private lateinit var tabDetailIndicator: View
    private lateinit var tabReviewsIndicator: View
    private lateinit var detailScrollView: ScrollView
    private lateinit var reviewsScrollView: ScrollView
    private lateinit var detailTitleView: TextView
    private lateinit var detailMetaView: TextView
    private lateinit var favToggleBtn: TextView
    private lateinit var linesHeaderLabel: TextView
    private lateinit var linesStatusBadge: TextView
    private lateinit var linesHorizontalScroll: HorizontalScrollView
    private lateinit var linesChipsRow: LinearLayout
    private lateinit var episodesHeaderLabel: TextView
    private lateinit var episodesAllBtn: TextView
    private lateinit var episodesHorizontalScroll: HorizontalScrollView
    private lateinit var episodesSquaresRow: LinearLayout
    private lateinit var introPreviewCard: LinearLayout
    private lateinit var introPreviewText: TextView
    private lateinit var tagsPreviewRow: LinearLayout
    private lateinit var reviewsListContainer: LinearLayout

    // Unified Drawer / Bottom Sheet
    private lateinit var sheetBackdrop: View
    private lateinit var sheetContainer: LinearLayout
    private lateinit var sheetTitle: TextView
    private lateinit var sheetContent: LinearLayout

    // Playback & Metadata state
    private var mediaTitle = ""
    private var mediaYear = ""
    private var mediaArea = ""
    private var mediaRating = ""
    private var mediaTypeName = ""
    private var mediaIntro = ""
    private var mediaActors = ""
    private var mediaDirector = ""
    private var mediaTags: List<String> = emptyList()
    private var reviews: List<NativeReview> = emptyList()
    private var detailLoaded = false
    private var isFavorited = false
    private var activeDetailTab = 0 // 0=详情, 1=吐槽

    private var lines: List<NativeLine> = emptyList()
    private var isLoadingLines = false
    private var playbackStarted = false
    private var userManuallySwitchedLine = false
    private var activeLineIdx = 0
    private var activeEpIdx = 0
    private var desiredEpisodeName = ""
    private var pendingResumeSecForMissingEp = 0.0
    private var lastNotifiedEpSignature = ""

    private var currentSpeed = 1.0f
    private var longPressSpeed = 2.0f
    private var seekStepSec = 15
    private var adFilterOn = true
    private var autoNextEpisode = true
    private var autoSwitchOnError = true
    private var skipIntroSec = 0
    private var skipOutroSec = 0
    private var skipIntroApplied = false
    private var skipOutroTriggered = false
    private var controlsVisible = true
    private var screenLocked = false
    private var isSeekingByBar = false
    private var lastKnownDurationSec = 0.0
    private var lastKnownPositionSec = 0.0
    private var pendingSeekSec = 0.0
    private var currentPlayableUrl = ""
    private var currentReferer = ""
    private var hlsTracks: List<QualityTrackOption> = emptyList()
    private var activeTrackHeight = -1
    private val failedLineIndices = mutableSetOf<Int>()

    // Gesture state
    private var gestureMode = 0 // 0=none, 1=brightness, 2=volume, 3=seek
    private var gestureStartX = 0f
    private var gestureStartY = 0f
    private var gestureStartBrightness = 0.5f
    private var gestureStartVolume = 0
    private var gestureStartPosMs = 0L
    private var gestureSeekTargetMs = -1L
    private var isLongPressBoosting = false
    private var speedBeforeBoost = 1.0f
    private lateinit var audioManager: AudioManager
    private lateinit var gestureDetector: GestureDetector

    private val hideControlsRunnable = Runnable { setControlsVisible(false) }
    private val hideHudRunnable = Runnable { centerHud.visibility = View.GONE }
    private var slowBufferTargetLineIdx = -1
    private var slowBufferTargetEpIdx = -1
    private val slowBufferStallRunnable = Runnable { showSlowBufferSuggestionIfAvailable() }

    private val progressTicker = object : Runnable {
        override fun run() {
            val p = exoPlayer
            if (p != null) {
                val posMs = p.currentPosition.coerceAtLeast(0L)
                val durMs = p.duration.coerceAtLeast(0L)
                lastKnownPositionSec = posMs / 1000.0
                if (durMs > 0) lastKnownDurationSec = durMs / 1000.0

                if (!isSeekingByBar) {
                    timeNowText.text = formatTime(posMs / 1000)
                    timeTotalText.text = formatTime(durMs / 1000)
                    if (durMs > 0) {
                        seekBar.max = (durMs / 1000).toInt().coerceAtLeast(1)
                        seekBar.progress = (posMs / 1000).toInt()
                    }
                }

                if (
                    autoNextEpisode &&
                    !skipOutroTriggered &&
                    skipOutroSec > 0 &&
                    durMs > (skipOutroSec + 15) * 1000L &&
                    durMs - posMs <= skipOutroSec * 1000L
                ) {
                    skipOutroTriggered = true
                    val nextEp = activeEpIdx + 1
                    val curLine = lines.getOrNull(activeLineIdx)
                    if (curLine != null && nextEp < curLine.episodes.size) {
                        showHud("已跳过片尾，自动播放下一集")
                        playEpisode(activeLineIdx, nextEp, 0.0, notifyDanmaku = true)
                    }
                }
            }
            mainHandler.postDelayed(this, 500)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // 若存在残留旧播放实例，先彻底停播销毁，防止双实例叠音
        val prev = currentInstance?.get()
        if (prev != null && prev !== this && !prev.isFinishing && !prev.isDestroyed) {
            prev.forceStopAndFinish()
        }
        currentInstance = WeakReference(this)
        isInForeground = true
        wasPausedByBackground = false
        enteredPipByUser = false
        resultFinished = false
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        audioManager = getSystemService(AUDIO_SERVICE) as AudioManager

        // 先预读 theme / mode 再搭建原生 UI
        val rawJson = readPayloadJson()
        if (rawJson.isBlank()) {
            Toast.makeText(this, "播放参数为空", Toast.LENGTH_SHORT).show()
            finish()
            return
        }
        val obj = JSONObject(rawJson)
        isDarkMode = obj.optBoolean("darkMode", false)
        portraitDetailEnabled = obj.optString("mode", "portrait-detail") != "landscape-fullscreen"
        isFullscreen = !portraitDetailEnabled

        requestedOrientation = if (isFullscreen) {
            ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        } else {
            ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
        }

        buildUi()
        applyLayoutMode()
        loadPayloadAndStart(obj)
    }

    private fun readPayloadJson(): String {
        val filePath = intent.getStringExtra(EXTRA_PAYLOAD_FILE)
        return try {
            if (!filePath.isNullOrBlank()) File(filePath).readText(Charsets.UTF_8) else ""
        } catch (_: Exception) {
            ""
        }
    }

    private fun dp(v: Int): Int =
        TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), resources.displayMetrics).toInt()

    private fun getStatusBarHeightPx(): Int {
        val resId = resources.getIdentifier("status_bar_height", "dimen", "android")
        return if (resId > 0) resources.getDimensionPixelSize(resId) else dp(28)
    }

    private fun pillBg(color: Int, radiusDp: Int = 20, strokeColor: Int = 0, strokeDp: Int = 1): GradientDrawable {
        return GradientDrawable().apply {
            setColor(color)
            cornerRadius = dp(radiusDp).toFloat()
            if (strokeColor != 0) setStroke(dp(strokeDp), strokeColor)
        }
    }

    private fun topRoundedBg(color: Int, radiusDp: Int = 18): GradientDrawable {
        val r = dp(radiusDp).toFloat()
        return GradientDrawable().apply {
            setColor(color)
            cornerRadii = floatArrayOf(r, r, r, r, 0f, 0f, 0f, 0f)
        }
    }

    private fun buildUi() {
        rootLayout = FrameLayout(this).apply {
            setBackgroundColor(colorBg)
        }

        mainColumn = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        }

        // 状态栏黑底垫片（竖屏态防遮挡刘海，横屏全屏隐藏）
        statusBarSpacer = View(this).apply {
            setBackgroundColor(Color.BLACK)
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                getStatusBarHeightPx()
            )
        }
        mainColumn.addView(statusBarSpacer)

        // ========== 上半屏 / 全屏：视频播放画布容器 ==========
        videoStageContainer = FrameLayout(this).apply {
            setBackgroundColor(Color.BLACK)
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                computePortraitVideoHeight()
            )
        }

        playerView = PlayerView(this).apply {
            useController = false
            setBackgroundColor(Color.BLACK)
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        }
        videoStageContainer.addView(playerView)

        danmakuView = DanmakuCanvasView(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        }
        videoStageContainer.addView(danmakuView)

        val touchLayer = View(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        }
        setupGestures(touchLayer)
        videoStageContainer.addView(touchLayer)

        centerHud = TextView(this).apply {
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
            typeface = Typeface.DEFAULT_BOLD
            gravity = Gravity.CENTER
            background = pillBg(Color.argb(215, 18, 22, 26), 14)
            setPadding(dp(14), dp(7), dp(14), dp(7))
            visibility = View.GONE
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.TOP or Gravity.CENTER_HORIZONTAL
            ).apply {
                topMargin = dp(48)
                marginStart = dp(24)
                marginEnd = dp(24)
            }
        }
        videoStageContainer.addView(centerHud)

        boostBanner = TextView(this).apply {
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            typeface = Typeface.DEFAULT_BOLD
            background = pillBg(Color.argb(220, 22, 163, 74), 18)
            setPadding(dp(12), dp(5), dp(12), dp(5))
            visibility = View.GONE
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.TOP or Gravity.CENTER_HORIZONTAL
            ).apply { topMargin = dp(18) }
        }
        videoStageContainer.addView(boostBanner)

        slowBufferBanner = TextView(this).apply {
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            typeface = Typeface.DEFAULT_BOLD
            background = pillBg(Color.argb(230, 180, 83, 9), 18, Color.argb(110, 255, 255, 255))
            setPadding(dp(12), dp(6), dp(12), dp(6))
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            visibility = View.GONE
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.TOP or Gravity.CENTER_HORIZONTAL
            ).apply {
                topMargin = dp(48)
                marginStart = dp(20)
                marginEnd = dp(20)
            }
            setOnClickListener { acceptSlowBufferSwitch() }
        }
        videoStageContainer.addView(slowBufferBanner)

        loadingView = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
            background = pillBg(Color.argb(200, 16, 18, 20), 16)
            setPadding(dp(14), dp(8), dp(14), dp(8))
            visibility = View.GONE
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.CENTER
            )
            addView(ProgressBar(this@NativePlayerActivity).apply {
                layoutParams = LinearLayout.LayoutParams(dp(20), dp(20)).apply { marginEnd = dp(8) }
            })
            loadingLabel = TextView(this@NativePlayerActivity).apply {
                text = "正在加载高清视频流..."
                setTextColor(Color.WHITE)
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            }
            addView(loadingLabel)
        }
        videoStageContainer.addView(loadingView)

        buildControlsOverlay()
        videoStageContainer.addView(controlsOverlay)

        centerPlayBtn = PlayPauseIconView(this, isCenterBadge = true).apply {
            visibility = View.GONE
            contentDescription = "继续播放"
            layoutParams = FrameLayout.LayoutParams(
                dp(64),
                dp(64),
                Gravity.CENTER
            )
            setOnClickListener {
                val p = exoPlayer ?: return@setOnClickListener
                if (p.playbackState == Player.STATE_ENDED) {
                    p.seekTo(0L)
                }
                p.play()
                updatePlayButton()
                scheduleAutoHide()
            }
        }
        videoStageContainer.addView(centerPlayBtn)

        mainColumn.addView(videoStageContainer)

        // ========== 下半屏：腾讯视频风紧凑详情/线路/选集/吐槽区 ==========
        buildPortraitDetailSection()
        mainColumn.addView(detailSection)

        rootLayout.addView(mainColumn)

        // ========== 统一抽屉容器（竖屏底部抽屉 / 横屏右侧抽屉） ==========
        buildSheetOverlay()
        setContentView(rootLayout)
    }

    private fun computePortraitVideoHeight(): Int {
        val dm = resources.displayMetrics
        val shortSide = min(dm.widthPixels, dm.heightPixels)
        val longSide = max(dm.widthPixels, dm.heightPixels)
        val ratio16x9 = (shortSide * 9) / 16
        val maxHeight = (longSide * 0.36f).toInt()
        return min(ratio16x9, maxHeight).coerceAtLeast(dp(200))
    }

    private fun buildControlsOverlay() {
        controlsOverlay = FrameLayout(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        }

        // Top Bar
        topBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            background = GradientDrawable(
                GradientDrawable.Orientation.TOP_BOTTOM,
                intArrayOf(Color.argb(205, 0, 0, 0), Color.TRANSPARENT)
            )
            setPadding(dp(10), dp(10), dp(10), dp(16))
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.TOP
            )
        }

        val backBtn = makeVideoChip("返回") { handleBackAction() }
        topBar.addView(backBtn)

        val titleCol = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                marginStart = dp(6)
                marginEnd = dp(6)
            }
        }
        titleText = TextView(this).apply {
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13.5f)
            typeface = Typeface.DEFAULT_BOLD
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
        }
        subtitleText = TextView(this).apply {
            setTextColor(Color.argb(205, 220, 232, 224))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 10.5f)
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
        }
        titleCol.addView(titleText)
        titleCol.addView(subtitleText)
        topBar.addView(titleCol)

        adFilterBtn = makeVideoChip("去广告:开") {
            adFilterOn = !adFilterOn
            updateTopBadges()
            val keepSec = lastKnownPositionSec
            showHud(if (adFilterOn) "已开启 HLS 智能去广告" else "已关闭去广告")
            playEpisode(activeLineIdx, activeEpIdx, keepSec, notifyDanmaku = false)
        }
        topBar.addView(adFilterBtn)

        pipBtn = makeVideoChip("画中画") { enterPipMode() }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) pipBtn.visibility = View.GONE
        topBar.addView(pipBtn)

        epDrawerBtn = makeVideoChip("选集/线路") { openFullscreenEpisodeSheet() }
        topBar.addView(epDrawerBtn)
        controlsOverlay.addView(topBar)

        // Left Lock Button (Fullscreen only)
        lockBtn = makeVideoChip("锁屏") {
            screenLocked = !screenLocked
            lockBtn.text = if (screenLocked) "解锁" else "锁屏"
            topBar.visibility = if (screenLocked) View.GONE else View.VISIBLE
            bottomBar.visibility = if (screenLocked) View.GONE else View.VISIBLE
            updateCenterPlayIndicator()
            showHud(if (screenLocked) "已锁定屏幕，点击左侧解锁" else "已解锁屏幕")
            scheduleAutoHide()
        }.apply {
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.START or Gravity.CENTER_VERTICAL
            ).apply { marginStart = dp(12) }
        }
        controlsOverlay.addView(lockBtn)

        // Bottom Bar
        bottomBar = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = GradientDrawable(
                GradientDrawable.Orientation.BOTTOM_TOP,
                intArrayOf(Color.argb(215, 0, 0, 0), Color.TRANSPARENT)
            )
            setPadding(dp(10), dp(14), dp(10), dp(8))
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM
            )
        }

        // Progress Row
        val progressRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        timeNowText = TextView(this).apply {
            text = "00:00"
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 10.5f)
            typeface = Typeface.MONOSPACE
        }
        timeTotalText = TextView(this).apply {
            text = "00:00"
            setTextColor(Color.argb(200, 230, 235, 230))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 10.5f)
            typeface = Typeface.MONOSPACE
        }
        seekBar = SeekBar(this).apply {
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                marginStart = dp(6)
                marginEnd = dp(6)
            }
            thumbTintList = android.content.res.ColorStateList.valueOf(Color.parseColor("#22c55e"))
            progressTintList = android.content.res.ColorStateList.valueOf(Color.parseColor("#16a34a"))
            setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
                override fun onProgressChanged(sb: SeekBar?, progress: Int, fromUser: Boolean) {
                    if (fromUser) timeNowText.text = formatTime(progress.toLong())
                }
                override fun onStartTrackingTouch(sb: SeekBar?) {
                    isSeekingByBar = true
                    mainHandler.removeCallbacks(hideControlsRunnable)
                }
                override fun onStopTrackingTouch(sb: SeekBar?) {
                    isSeekingByBar = false
                    val sec = sb?.progress?.toLong() ?: 0L
                    exoPlayer?.seekTo(sec * 1000L)
                    danmakuView.seekTo(sec.toDouble())
                    scheduleAutoHide()
                }
            })
        }
        progressRow.addView(timeNowText)
        progressRow.addView(seekBar)
        progressRow.addView(timeTotalText)
        bottomBar.addView(progressRow)

        // Action Row: 左侧可横向滚动播控按钮 + 最右侧固定「全屏/退出全屏」按钮（位置恒定不漂移）
        val actionBarContainer = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(4) }
        }
        val actionScroll = HorizontalScrollView(this).apply {
            isHorizontalScrollBarEnabled = false
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }
        val actionRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }

        playPauseBtn = PlayPauseIconView(this, isCenterBadge = false).apply {
            background = pillBg(Color.argb(150, 24, 28, 32), 14, Color.argb(70, 255, 255, 255))
            layoutParams = LinearLayout.LayoutParams(dp(40), dp(28)).apply { marginEnd = dp(6) }
            setPlayingState(false)
            setOnClickListener {
                val p = exoPlayer ?: return@setOnClickListener
                if (p.isPlaying) {
                    p.pause()
                } else {
                    if (p.playbackState == Player.STATE_ENDED) {
                        p.seekTo(0L)
                    }
                    p.play()
                }
                updatePlayButton()
                scheduleAutoHide()
            }
        }
        rewindBtn = makeVideoChip("-${seekStepSec}s") { seekBySeconds(-seekStepSec) }
        forwardBtn = makeVideoChip("+${seekStepSec}s") { seekBySeconds(seekStepSec) }
        nextEpBtn = makeVideoChip("下一集") {
            val curLine = lines.getOrNull(activeLineIdx)
            if (curLine != null && activeEpIdx + 1 < curLine.episodes.size) {
                playEpisode(activeLineIdx, activeEpIdx + 1, 0.0, notifyDanmaku = true)
            } else {
                showHud("已经是最后一集了")
            }
        }
        danmakuToggleBtn = makeVideoChip("弹幕:开") { openDanmakuSheet() }
        qualityBtn = makeVideoChip("清晰度") { openQualitySheet() }
        speedBtn = makeVideoChip("倍速") { openSpeedSheet() }
        fullscreenBtn = makeVideoChip("全屏") { toggleFullscreen() }.apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply {
                marginStart = dp(6)
                marginEnd = 0
            }
        }

        listOf(
            playPauseBtn, rewindBtn, forwardBtn, nextEpBtn,
            danmakuToggleBtn, qualityBtn, speedBtn
        ).forEach { actionRow.addView(it) }
        actionScroll.addView(actionRow)
        actionBarContainer.addView(actionScroll)
        actionBarContainer.addView(fullscreenBtn)
        bottomBar.addView(actionBarContainer)

        controlsOverlay.addView(bottomBar)
    }

    private fun buildPortraitDetailSection() {
        detailSection = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(colorBg)
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                0,
                1f
            )
        }

        // 顶部 2-Tab 切换条：详情 | 吐槽
        val tabBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setBackgroundColor(colorBg)
            setPadding(dp(16), 0, dp(16), 0)
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(42)
            )
        }

        fun makeTabCol(title: String, onTap: () -> Unit): Pair<TextView, View> {
            val col = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                gravity = Gravity.CENTER
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                    ViewGroup.LayoutParams.MATCH_PARENT
                ).apply { marginEnd = dp(24) }
                setOnClickListener { onTap() }
            }
            val tv = TextView(this).apply {
                text = title
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 14.5f)
                gravity = Gravity.CENTER
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                    0,
                    1f
                )
            }
            val indicator = View(this).apply {
                background = pillBg(colorBrand, 2)
                layoutParams = LinearLayout.LayoutParams(dp(22), dp(3))
            }
            col.addView(tv)
            col.addView(indicator)
            tabBar.addView(col)
            return tv to indicator
        }

        val (dBtn, dInd) = makeTabCol("详情") { switchDetailTab(0) }
        val (rBtn, rInd) = makeTabCol("吐槽") { switchDetailTab(1) }
        tabDetailBtn = dBtn
        tabDetailIndicator = dInd
        tabReviewsBtn = rBtn
        tabReviewsIndicator = rInd

        detailSection.addView(tabBar)

        // 分割线
        detailSection.addView(View(this).apply {
            setBackgroundColor(colorBorder)
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1))
        })

        // 内容堆叠容器
        val tabBodyContainer = FrameLayout(this).apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                0,
                1f
            )
        }

        // ---- Tab 0: 详情（首屏可见：标题+简介> / 元数据+追剧 / 单行横向线路 / 单行横向选集） ----
        detailScrollView = ScrollView(this).apply {
            isVerticalScrollBarEnabled = false
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        }
        val detailCol = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(14), dp(12), dp(14), dp(24))
        }

        // 1. 标题行 + 简介 >
        val titleRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
        }
        detailTitleView = TextView(this).apply {
            setTextColor(colorText)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 18f)
            typeface = Typeface.DEFAULT_BOLD
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                marginEnd = dp(8)
            }
        }
        val introBtn = TextView(this).apply {
            text = "简介 >"
            setTextColor(colorMuted)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
            setPadding(dp(6), dp(4), dp(2), dp(4))
            setOnClickListener { openIntroSheet() }
        }
        titleRow.addView(detailTitleView)
        titleRow.addView(introBtn)
        detailCol.addView(titleRow)

        // 2. 元数据 + 追剧按钮行
        val metaRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(6) }
        }
        detailMetaView = TextView(this).apply {
            setTextColor(colorMuted)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                marginEnd = dp(8)
            }
        }
        favToggleBtn = TextView(this).apply {
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            typeface = Typeface.DEFAULT_BOLD
            setPadding(dp(12), dp(5), dp(12), dp(5))
            setOnClickListener {
                isFavorited = !isFavorited
                updateFavButton()
                Toast.makeText(
                    this@NativePlayerActivity,
                    if (isFavorited) "已加入追剧片单" else "已取消追剧",
                    Toast.LENGTH_SHORT
                ).show()
            }
        }
        metaRow.addView(detailMetaView)
        metaRow.addView(favToggleBtn)
        detailCol.addView(metaRow)

        // 3. 播放线路区（单行横向可滚 + 源名·XX集 + 缺当前集排尾置灰 + 全部线路 >）
        val linesHeader = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(14) }
        }
        linesHeaderLabel = TextView(this).apply {
            text = "播放线路"
            setTextColor(colorText)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            typeface = Typeface.DEFAULT_BOLD
        }
        linesStatusBadge = TextView(this).apply {
            setTextColor(colorBrand)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f)
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                marginStart = dp(8)
            }
        }
        val allLinesBtn = TextView(this).apply {
            text = "全部线路 >"
            setTextColor(colorMuted)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            setPadding(dp(6), dp(4), 0, dp(4))
            setOnClickListener { openAllLinesSheet() }
        }
        linesHeader.addView(linesHeaderLabel)
        linesHeader.addView(linesStatusBadge)
        linesHeader.addView(allLinesBtn)
        detailCol.addView(linesHeader)

        linesHorizontalScroll = HorizontalScrollView(this).apply {
            isHorizontalScrollBarEnabled = false
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(8) }
        }
        linesChipsRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        linesHorizontalScroll.addView(linesChipsRow)
        detailCol.addView(linesHorizontalScroll)

        // 4. 选集区（单行横向方格 + 共 XX 集 · 全部 > 30集分组抽屉）
        val epsHeader = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(14) }
        }
        episodesHeaderLabel = TextView(this).apply {
            text = "选集"
            setTextColor(colorText)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            typeface = Typeface.DEFAULT_BOLD
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }
        episodesAllBtn = TextView(this).apply {
            text = "全部 >"
            setTextColor(colorMuted)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            setPadding(dp(6), dp(4), 0, dp(4))
            setOnClickListener { openPaginatedEpisodesSheet() }
        }
        epsHeader.addView(episodesHeaderLabel)
        epsHeader.addView(episodesAllBtn)
        detailCol.addView(epsHeader)

        episodesHorizontalScroll = HorizontalScrollView(this).apply {
            isHorizontalScrollBarEnabled = false
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(8) }
        }
        episodesSquaresRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        episodesHorizontalScroll.addView(episodesSquaresRow)
        detailCol.addView(episodesHorizontalScroll)

        // 5. 紧凑简介预览卡片（轻滑可见，不挤占首屏）
        introPreviewCard = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = pillBg(colorPanel, 12, colorBorder)
            setPadding(dp(12), dp(10), dp(12), dp(10))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(14) }
            setOnClickListener { openIntroSheet() }
        }
        val introCardTitle = TextView(this).apply {
            text = "剧情简介"
            setTextColor(colorText)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            typeface = Typeface.DEFAULT_BOLD
        }
        introPreviewText = TextView(this).apply {
            text = "正在加载剧情简介..."
            setTextColor(colorMuted)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            maxLines = 3
            ellipsize = TextUtils.TruncateAt.END
            setLineSpacing(dp(3).toFloat(), 1f)
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(6) }
        }
        val tagsScroll = HorizontalScrollView(this).apply {
            isHorizontalScrollBarEnabled = false
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(8) }
        }
        tagsPreviewRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
        }
        tagsScroll.addView(tagsPreviewRow)
        introPreviewCard.addView(introCardTitle)
        introPreviewCard.addView(introPreviewText)
        introPreviewCard.addView(tagsScroll)
        detailCol.addView(introPreviewCard)

        detailScrollView.addView(detailCol)
        tabBodyContainer.addView(detailScrollView)

        // ---- Tab 1: 吐槽短评区 ----
        reviewsScrollView = ScrollView(this).apply {
            visibility = View.GONE
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        }
        reviewsListContainer = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(14), dp(10), dp(14), dp(24))
        }
        reviewsScrollView.addView(reviewsListContainer)
        tabBodyContainer.addView(reviewsScrollView)

        detailSection.addView(tabBodyContainer)
        switchDetailTab(0)
    }

    private fun buildSheetOverlay() {
        sheetBackdrop = View(this).apply {
            setBackgroundColor(Color.argb(130, 0, 0, 0))
            visibility = View.GONE
            setOnClickListener { closeSheet() }
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        }
        rootLayout.addView(sheetBackdrop)

        sheetContainer = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            visibility = View.GONE
        }

        val header = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(16), dp(14), dp(14), dp(10))
        }
        sheetTitle = TextView(this).apply {
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
            typeface = Typeface.DEFAULT_BOLD
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }
        val closeBtn = TextView(this).apply {
            text = "关闭"
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
            typeface = Typeface.DEFAULT_BOLD
            setPadding(dp(10), dp(5), dp(10), dp(5))
            setOnClickListener { closeSheet() }
        }
        header.addView(sheetTitle)
        header.addView(closeBtn)
        sheetContainer.addView(header)

        val scroll = ScrollView(this).apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                0,
                1f
            )
        }
        sheetContent = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(2), dp(16), dp(20))
        }
        scroll.addView(sheetContent)
        sheetContainer.addView(scroll)
        rootLayout.addView(sheetContainer)
    }

    private fun makeVideoChip(label: String, onClick: () -> Unit): TextView {
        return TextView(this).apply {
            text = label
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f)
            typeface = Typeface.DEFAULT_BOLD
            background = pillBg(Color.argb(150, 24, 28, 32), 14, Color.argb(70, 255, 255, 255))
            setPadding(dp(9), dp(5), dp(9), dp(5))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { marginEnd = dp(6) }
            setOnClickListener { onClick() }
        }
    }

    private fun switchDetailTab(index: Int) {
        activeDetailTab = index
        tabDetailBtn.setTextColor(if (index == 0) colorBrand else colorMuted)
        tabDetailBtn.typeface = if (index == 0) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
        tabDetailIndicator.visibility = if (index == 0) View.VISIBLE else View.INVISIBLE

        tabReviewsBtn.setTextColor(if (index == 1) colorBrand else colorMuted)
        tabReviewsBtn.typeface = if (index == 1) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
        tabReviewsIndicator.visibility = if (index == 1) View.VISIBLE else View.INVISIBLE

        detailScrollView.visibility = if (index == 0) View.VISIBLE else View.GONE
        reviewsScrollView.visibility = if (index == 1) View.VISIBLE else View.GONE
    }

    private fun applyLayoutMode() {
        val inPip = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && isInPictureInPictureMode
        if (inPip) {
            statusBarSpacer.visibility = View.GONE
            detailSection.visibility = View.GONE
            controlsOverlay.visibility = View.GONE
            videoStageContainer.layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
            updateCenterPlayIndicator()
            return
        }

        if (isFullscreen) {
            statusBarSpacer.visibility = View.GONE
            detailSection.visibility = View.GONE
            videoStageContainer.layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
            lockBtn.visibility = View.VISIBLE
            epDrawerBtn.visibility = View.VISIBLE
            rewindBtn.visibility = View.VISIBLE
            forwardBtn.visibility = View.VISIBLE
            nextEpBtn.visibility = View.VISIBLE
            fullscreenBtn.text = if (portraitDetailEnabled) "退出全屏" else "竖屏"
            applySystemBars(immersive = true)
        } else {
            screenLocked = false
            lockBtn.text = "锁屏"
            lockBtn.visibility = View.GONE
            statusBarSpacer.visibility = View.VISIBLE
            detailSection.visibility = View.VISIBLE
            videoStageContainer.layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                computePortraitVideoHeight()
            )
            epDrawerBtn.visibility = View.GONE
            rewindBtn.visibility = View.GONE
            forwardBtn.visibility = View.GONE
            nextEpBtn.visibility = View.GONE
            fullscreenBtn.text = "全屏"
            applySystemBars(immersive = false)
            mainHandler.postDelayed({ rebuildPortraitLinesAndEpisodes() }, 100)
        }
        closeSheet()
        updateCenterPlayIndicator()
    }

    private fun toggleFullscreen() {
        isFullscreen = !isFullscreen
        requestedOrientation = if (isFullscreen) {
            ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        } else {
            ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
        }
        applyLayoutMode()
        scheduleAutoHide()
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && isInPictureInPictureMode) return
        if (!isFullscreen) {
            videoStageContainer.layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                computePortraitVideoHeight()
            )
        }
    }

    private fun applySystemBars(immersive: Boolean) {
        WindowCompat.setDecorFitsSystemWindows(window, false)
        val controller = WindowInsetsControllerCompat(window, rootLayout)
        if (immersive) {
            controller.hide(WindowInsetsCompat.Type.systemBars())
            controller.systemBarsBehavior =
                WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        } else {
            controller.show(WindowInsetsCompat.Type.systemBars())
            controller.isAppearanceLightStatusBars = false
            controller.isAppearanceLightNavigationBars = !isDarkMode
            @Suppress("DEPRECATION")
            window.statusBarColor = Color.BLACK
            @Suppress("DEPRECATION")
            window.navigationBarColor = colorBg
        }
    }

    private fun setupGestures(targetView: View) {
        gestureDetector = GestureDetector(this, object : GestureDetector.SimpleOnGestureListener() {
            override fun onSingleTapConfirmed(e: MotionEvent): Boolean {
                if (sheetContainer.visibility == View.VISIBLE) {
                    closeSheet()
                    return true
                }
                setControlsVisible(!controlsVisible)
                return true
            }

            override fun onDoubleTap(e: MotionEvent): Boolean {
                if (screenLocked) return true
                val p = exoPlayer ?: return true
                if (p.isPlaying) {
                    p.pause()
                    showHud("已暂停")
                } else {
                    p.play()
                    showHud("继续播放")
                }
                updatePlayButton()
                return true
            }

            override fun onLongPress(e: MotionEvent) {
                if (screenLocked) return
                val p = exoPlayer ?: return
                if (!p.isPlaying) return
                speedBeforeBoost = currentSpeed
                isLongPressBoosting = true
                p.playbackParameters = PlaybackParameters(longPressSpeed)
                danmakuView.playbackSpeed = longPressSpeed
                boostBanner.text = "${longPressSpeed}x 倍速播放中 >>"
                boostBanner.visibility = View.VISIBLE
            }
        })

        targetView.setOnTouchListener { v, event ->
            gestureDetector.onTouchEvent(event)
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    v.parent?.requestDisallowInterceptTouchEvent(true)
                    gestureMode = 0
                    gestureStartX = event.x
                    gestureStartY = event.y
                    gestureSeekTargetMs = -1L
                    gestureStartBrightness = window.attributes.screenBrightness.let { if (it < 0f) 0.5f else it }
                    gestureStartVolume = audioManager.getStreamVolume(AudioManager.STREAM_MUSIC)
                    gestureStartPosMs = exoPlayer?.currentPosition ?: 0L
                }
                MotionEvent.ACTION_MOVE -> {
                    if (screenLocked || isLongPressBoosting) return@setOnTouchListener true
                    val dx = event.x - gestureStartX
                    val dy = gestureStartY - event.y
                    val slop = dp(18).toFloat()
                    if (gestureMode == 0 && (abs(dx) > slop || abs(dy) > slop)) {
                        gestureMode = if (abs(dx) > abs(dy)) {
                            3
                        } else if (gestureStartX < v.width / 2f) {
                            1
                        } else {
                            2
                        }
                    }
                    when (gestureMode) {
                        1 -> {
                            val delta = dy / (v.height * 0.7f)
                            val next = (gestureStartBrightness + delta).coerceIn(0.05f, 1.0f)
                            val lp = window.attributes
                            lp.screenBrightness = next
                            window.attributes = lp
                            showHud("亮度 ${(next * 100).toInt()}%")
                        }
                        2 -> {
                            val maxVol = audioManager.getStreamMaxVolume(AudioManager.STREAM_MUSIC).coerceAtLeast(1)
                            val delta = ((dy / (v.height * 0.65f)) * maxVol).toInt()
                            val next = (gestureStartVolume + delta).coerceIn(0, maxVol)
                            audioManager.setStreamVolume(AudioManager.STREAM_MUSIC, next, 0)
                            showHud("音量 ${(next * 100 / maxVol)}%")
                        }
                        3 -> {
                            val dur = exoPlayer?.duration ?: 0L
                            if (dur > 0) {
                                val offsetMs = ((dx / v.width) * min(dur, 180_000L)).toLong()
                                gestureSeekTargetMs = (gestureStartPosMs + offsetMs).coerceIn(0L, dur)
                                val sign = if (offsetMs >= 0) "+" else "-"
                                showHud("${formatTime(gestureSeekTargetMs / 1000)} / ${formatTime(dur / 1000)} ($sign${abs(offsetMs / 1000)}s)")
                            }
                        }
                    }
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    if (isLongPressBoosting) {
                        isLongPressBoosting = false
                        exoPlayer?.playbackParameters = PlaybackParameters(speedBeforeBoost)
                        danmakuView.playbackSpeed = speedBeforeBoost
                        boostBanner.visibility = View.GONE
                    }
                    if (gestureMode == 3 && gestureSeekTargetMs >= 0L) {
                        exoPlayer?.seekTo(gestureSeekTargetMs)
                        danmakuView.seekTo(gestureSeekTargetMs / 1000.0)
                    }
                    gestureMode = 0
                }
            }
            true
        }
    }

    private fun parseLinesArray(linesArr: JSONArray?): List<NativeLine> {
        val parsed = mutableListOf<NativeLine>()
        if (linesArr == null) return parsed
        for (i in 0 until linesArr.length()) {
            val lObj = linesArr.optJSONObject(i) ?: continue
            val epsArr = lObj.optJSONArray("episodes") ?: JSONArray()
            val eps = mutableListOf<NativeEpisode>()
            for (j in 0 until epsArr.length()) {
                val eObj = epsArr.optJSONObject(j) ?: continue
                eps.add(
                    NativeEpisode(
                        name = eObj.optString("name", "第${j + 1}集"),
                        url = eObj.optString("url", ""),
                        index = eObj.optInt("index", j),
                        needsSniff = eObj.optBoolean("needsSniff", lObj.optBoolean("needsSniff", false)),
                        referer = eObj.optString("referer", lObj.optString("referer", ""))
                    )
                )
            }
            if (eps.isNotEmpty()) {
                val cleanSourceName = lObj.optString("sourceName", "线路${i + 1}")
                    .replace(Regex("[\\uE000-\\uF8FF]"), "")
                    .replace(Regex("\\s+"), " ")
                    .trim()
                parsed.add(
                    NativeLine(
                        sourceId = lObj.optString("sourceId", ""),
                        sourceName = cleanSourceName.ifBlank { "线路${i + 1}" },
                        vodId = lObj.optString("vodId", ""),
                        playFrom = lObj.optString("playFrom", ""),
                        qualityLabel = lObj.optString("qualityLabel", "高清"),
                        remarks = lObj.optString("remarks", ""),
                        latencyMs = lObj.optInt("latencyMs", 0),
                        kind = lObj.optString("kind", "maccms"),
                        needsSniff = lObj.optBoolean("needsSniff", false),
                        referer = lObj.optString("referer", ""),
                        episodes = eps
                    )
                )
            }
        }
        return parsed
    }

    private fun loadPayloadAndStart(obj: JSONObject) {
        mediaTitle = obj.optString("title", "CineBox")
        mediaYear = obj.optString("year", "")
        mediaArea = obj.optString("area", "")
        mediaRating = obj.optString("rating", "")
        mediaTypeName = obj.optString("typeName", "")
        mediaIntro = obj.optString("description", "")
        mediaActors = obj.optString("actors", "")
        mediaDirector = obj.optString("director", "")
        isFavorited = obj.optBoolean("isFavorited", false)
        isLoadingLines = obj.optBoolean("loadingLines", false)
        desiredEpisodeName = obj.optString("targetEpisodeName", "")
        autoSwitchOnError = obj.optBoolean("autoSwitchOnError", true)

        activeLineIdx = obj.optInt("lineIndex", 0)
        activeEpIdx = obj.optInt("episodeIndex", 0)
        pendingSeekSec = obj.optDouble("positionSec", 0.0)
        currentSpeed = obj.optDouble("speed", 1.0).toFloat().coerceIn(0.5f, 3.0f)
        longPressSpeed = obj.optDouble("longPressSpeed", 2.0).toFloat().coerceIn(1.5f, 4.0f)
        seekStepSec = obj.optInt("seekStepSec", 15).coerceIn(5, 60)
        adFilterOn = obj.optBoolean("adFilter", true)
        autoNextEpisode = obj.optBoolean("autoNextEpisode", true)
        currentPlayableUrl = obj.optString("playableUrl", "")
        currentReferer = obj.optString("referer", "")

        rewindBtn.text = "-${seekStepSec}s"
        forwardBtn.text = "+${seekStepSec}s"

        val skipObj = obj.optJSONObject("skipConfig")
        skipIntroSec = skipObj?.optInt("introSec", 0) ?: 0
        skipOutroSec = skipObj?.optInt("outroSec", 0) ?: 0

        danmakuView.isDanmakuEnabled = obj.optBoolean("danmakuEnabled", true)
        danmakuView.opacity = obj.optDouble("danmakuOpacity", 0.85).toFloat()
        danmakuView.fontSizeSp = obj.optDouble("danmakuFontSize", 18.0).toFloat().coerceIn(14f, 26f)
        danmakuView.offsetSec = obj.optDouble("danmakuOffsetSec", 0.0).toFloat()

        val dmArr = obj.optJSONArray("danmakuItems")
        if (dmArr != null && dmArr.length() > 0) {
            danmakuView.setItemsFromJson(dmArr.toString())
        }

        lines = parseLinesArray(obj.optJSONArray("lines"))
        activeLineIdx = activeLineIdx.coerceIn(0, max(0, lines.size - 1))

        initExoPlayer()
        updatePortraitDetailHeader()
        updateFavButton()
        rebuildPortraitLinesAndEpisodes()
        rebuildReviewsList()
        updateTopBadges()
        updateDanmakuBadge()
        speedBtn.text = if (currentSpeed == 1.0f) "倍速" else "${currentSpeed}x"

        if (lines.isNotEmpty()) {
            val curLine = lines[activeLineIdx]
            activeEpIdx = activeEpIdx.coerceIn(0, max(0, curLine.episodes.size - 1))
            val curEp = curLine.episodes.getOrNull(activeEpIdx)
            if (desiredEpisodeName.isBlank() && curEp != null) {
                desiredEpisodeName = curEp.name
            }
            playbackStarted = true
            if (currentPlayableUrl.isNotBlank()) {
                lastNotifiedEpSignature = "${activeEpIdx}:${curEp?.name.orEmpty()}"
                startMediaUrl(currentPlayableUrl, currentReferer, pendingSeekSec)
            } else {
                playEpisode(activeLineIdx, activeEpIdx, pendingSeekSec, notifyDanmaku = true)
            }
        } else if (isLoadingLines) {
            showLoading("正在聚合全网高清播放线路...")
        } else {
            showHud("暂未匹配到可播放线路")
        }

        mainHandler.post(progressTicker)
        scheduleAutoHide()
    }

    private fun applyIncomingLinesJson(payloadJson: String) {
        val obj = try {
            JSONObject(payloadJson)
        } catch (_: Exception) {
            return
        }
        val incoming = parseLinesArray(obj.optJSONArray("lines"))
        val done = obj.optBoolean("done", false)
        isLoadingLines = !done

        if (incoming.isEmpty()) {
            if (done && lines.isEmpty()) {
                hideLoading()
                showHud("暂未匹配到可播放线路，可返回搜索页手动筛选")
            }
            rebuildPortraitLinesAndEpisodes()
            return
        }

        val currentLineKey = lines.getOrNull(activeLineIdx)?.lineKey.orEmpty()
        val currentEpName = lines.getOrNull(activeLineIdx)?.episodes?.getOrNull(activeEpIdx)?.name.orEmpty()
        val currentLen = lines.getOrNull(activeLineIdx)?.episodes?.size ?: 0
        lines = incoming

        // 1. 尚未起播：第一批源到达立即秒播（若已退到后台则仅准备不自动出声）
        if (!playbackStarted) {
            playbackStarted = true
            var chosenLine = 0
            if (desiredEpisodeName.isNotBlank()) {
                val withDesired = lines.indexOfFirst {
                    NativeEpisodeMatcher.matchEpisodeIndex(it, desiredEpisodeName) >= 0
                }
                if (withDesired >= 0) chosenLine = withDesired
            }
            val lineObj = lines[chosenLine]
            val byName = if (desiredEpisodeName.isNotBlank()) {
                NativeEpisodeMatcher.matchEpisodeIndex(lineObj, desiredEpisodeName)
            } else -1
            val chosenEp = if (byName >= 0) {
                byName
            } else {
                activeEpIdx.coerceIn(0, max(0, lineObj.episodes.size - 1))
            }
            val matchedDesired = desiredEpisodeName.isBlank() ||
                NativeEpisodeMatcher.matchEpisodeIndex(lineObj, desiredEpisodeName) == chosenEp
            val startAt = if (matchedDesired) pendingSeekSec else 0.0
            pendingResumeSecForMissingEp = if (matchedDesired) 0.0 else pendingSeekSec
            if (desiredEpisodeName.isBlank()) {
                desiredEpisodeName = lineObj.episodes.getOrNull(chosenEp)?.name.orEmpty()
            }
            playEpisode(chosenLine, chosenEp, startAt, notifyDanmaku = true)
            rebuildPortraitLinesAndEpisodes()
            return
        }

        // 2. 已在播放：同步当前播放线路在重排列表中的索引
        val newCurIdx = lines.indexOfFirst { it.lineKey == currentLineKey }
        if (newCurIdx >= 0) {
            activeLineIdx = newCurIdx
        } else {
            activeLineIdx = activeLineIdx.coerceIn(0, max(0, lines.size - 1))
        }

        // 3. 全量排序完成：按规则 A 仅在「包含当前集」的源里顺延优选自动切换（退到后台时不触发后台偷播）
        if (done && !userManuallySwitchedLine && canAutoStartPlayback()) {
            val targetEp = desiredEpisodeName.ifBlank { currentEpName }
            val currentHasTarget = targetEp.isBlank() ||
                NativeEpisodeMatcher.matchEpisodeIndex(lines.getOrNull(activeLineIdx), targetEp, currentLen) >= 0

            val decision = NativeEpisodeMatcher.pickBestAutoSwitchTarget(
                lines = lines,
                currentLineKey = currentLineKey,
                targetEpName = targetEp,
                currentLineLength = currentLen,
                failedIndices = failedLineIndices
            )
            if (decision != null) {
                val isUpgradingMissing = !currentHasTarget
                val keepSec = if (isUpgradingMissing) pendingResumeSecForMissingEp else lastKnownPositionSec
                showHud(
                    if (isUpgradingMissing) "已找到含 $targetEp 的源「${decision.line.sourceName}」，切换中..."
                    else "已发现更优源「${decision.line.sourceName}」，自动切换..."
                )
                pendingResumeSecForMissingEp = 0.0
                playEpisode(decision.lineIndex, decision.episodeIndex, keepSec, notifyDanmaku = isUpgradingMissing)
            }
        }

        rebuildPortraitLinesAndEpisodes()
        updateTopBadges()
    }

    private fun applyIncomingDetailJson(detailJson: String) {
        val obj = try {
            JSONObject(detailJson)
        } catch (_: Exception) {
            return
        }
        detailLoaded = true
        val ratingVal = obj.optDouble("rating", 0.0)
        if (ratingVal > 0) mediaRating = String.format("%.1f", ratingVal)
        obj.optString("year").takeIf { it.isNotBlank() }?.let { mediaYear = it }
        obj.optString("intro").takeIf { it.isNotBlank() }?.let { mediaIntro = it }

        val countriesArr = obj.optJSONArray("countries")
        if (countriesArr != null && countriesArr.length() > 0) {
            mediaArea = (0 until min(2, countriesArr.length())).mapNotNull { countriesArr.optString(it).takeIf { s -> s.isNotBlank() } }.joinToString("/")
        }
        val genresArr = obj.optJSONArray("genres")
        if (genresArr != null && genresArr.length() > 0) {
            mediaTypeName = (0 until min(3, genresArr.length())).mapNotNull { genresArr.optString(it).takeIf { s -> s.isNotBlank() } }.joinToString(" · ")
        }
        val tagsArr = obj.optJSONArray("tags")
        if (tagsArr != null) {
            val tList = mutableListOf<String>()
            for (i in 0 until min(10, tagsArr.length())) {
                val tName = tagsArr.optJSONObject(i)?.optString("name").orEmpty()
                if (tName.isNotBlank()) tList.add(tName)
            }
            if (tList.isNotEmpty()) mediaTags = tList
        }
        val creditsArr = obj.optJSONArray("credits")
        if (creditsArr != null) {
            val dirs = mutableListOf<String>()
            val acts = mutableListOf<String>()
            for (i in 0 until creditsArr.length()) {
                val c = creditsArr.optJSONObject(i) ?: continue
                val n = c.optString("name")
                if (n.isBlank()) continue
                if (c.optString("category") == "director") dirs.add(n) else if (acts.size < 8) acts.add(n)
            }
            if (dirs.isNotEmpty()) mediaDirector = dirs.joinToString(" / ")
            if (acts.isNotEmpty()) mediaActors = acts.joinToString(" / ")
        }

        val revArr = obj.optJSONArray("reviews")
        if (revArr != null) {
            val parsed = mutableListOf<NativeReview>()
            for (i in 0 until revArr.length()) {
                val r = revArr.optJSONObject(i) ?: continue
                val comment = r.optString("comment").trim()
                if (comment.isBlank()) continue
                parsed.add(
                    NativeReview(
                        author = r.optString("author", "豆瓣网友"),
                        rating = r.optInt("rating", 0),
                        createdAt = r.optString("createdAt", ""),
                        comment = comment,
                        voteCount = r.optInt("voteCount", 0),
                        isLocal = r.optBoolean("isLocal", false)
                    )
                )
            }
            reviews = parsed
        }

        updatePortraitDetailHeader()
        rebuildReviewsList()
    }

    private fun updatePortraitDetailHeader() {
        detailTitleView.text = mediaTitle
        val parts = mutableListOf<String>()
        if (mediaRating.isNotBlank() && mediaRating != "0" && mediaRating != "0.0") {
            parts.add("评分 $mediaRating")
        }
        if (mediaYear.isNotBlank()) parts.add(mediaYear)
        if (mediaArea.isNotBlank()) parts.add(mediaArea)
        if (mediaTypeName.isNotBlank()) parts.add(mediaTypeName)
        detailMetaView.text = if (parts.isNotEmpty()) parts.joinToString(" · ") else "全网高清多源聚合"

        introPreviewText.text = when {
            mediaIntro.isNotBlank() -> mediaIntro
            detailLoaded -> "暂无剧情简介"
            else -> "正在加载豆瓣剧情简介与热门短评..."
        }

        tagsPreviewRow.removeAllViews()
        mediaTags.forEach { tag ->
            val chip = TextView(this).apply {
                text = tag
                setTextColor(colorMuted)
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f)
                background = pillBg(colorBg, 8, colorBorder)
                setPadding(dp(8), dp(3), dp(8), dp(3))
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                ).apply { marginEnd = dp(6) }
            }
            tagsPreviewRow.addView(chip)
        }
        tabReviewsBtn.text = if (reviews.isNotEmpty()) "吐槽 (${reviews.size})" else "吐槽"
    }

    private fun updateFavButton() {
        if (isFavorited) {
            favToggleBtn.text = "已追剧"
            favToggleBtn.setTextColor(colorBrandSoftText)
            favToggleBtn.background = pillBg(colorBrandSoft, 16, colorBrand)
        } else {
            favToggleBtn.text = "+ 追剧"
            favToggleBtn.setTextColor(Color.WHITE)
            favToggleBtn.background = pillBg(colorBrand, 16)
        }
    }

    private fun rebuildPortraitLinesAndEpisodes() {
        val curLine = lines.getOrNull(activeLineIdx)
        val curEp = curLine?.episodes?.getOrNull(activeEpIdx)
        val curLen = curLine?.episodes?.size ?: 0

        linesHeaderLabel.text = "播放线路 (${lines.size})"
        linesStatusBadge.text = if (isLoadingLines) "后台持续补源中..." else ""

        // 1. 单行横向线路胶囊：源名 · XX集；含当前集靠前，缺当前集排末尾置灰
        linesChipsRow.removeAllViews()
        if (lines.isEmpty()) {
            linesChipsRow.addView(TextView(this).apply {
                text = if (isLoadingLines) "正在并发检索全网高速片源..." else "暂无可用线路"
                setTextColor(colorMuted)
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
                setPadding(dp(4), dp(8), dp(4), dp(8))
            })
        } else {
            val ordered = NativeEpisodeMatcher.orderLinesForDisplay(lines, curEp?.name, curLen)
            var activeChipView: View? = null
            for (item in ordered) {
                val isCur = item.originalIndex == activeLineIdx
                val label = if (item.hasCurrentEpisode) {
                    "${item.line.sourceName} · ${item.line.episodes.size}集"
                } else {
                    "${item.line.sourceName} · ${item.line.episodes.size}集 · 缺当前集"
                }
                val chip = TextView(this).apply {
                    text = label
                    setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
                    typeface = if (isCur) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
                    maxLines = 1
                    setTextColor(
                        when {
                            isCur -> Color.WHITE
                            item.hasCurrentEpisode -> colorText
                            else -> colorFaint
                        }
                    )
                    background = when {
                        isCur -> pillBg(colorBrand, 12)
                        item.hasCurrentEpisode -> pillBg(colorCard, 12, colorBorder)
                        else -> pillBg(colorPanel, 12, colorBorder)
                    }
                    alpha = if (!isCur && !item.hasCurrentEpisode) 0.58f else 1.0f
                    setPadding(dp(11), dp(7), dp(11), dp(7))
                    layoutParams = LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.WRAP_CONTENT,
                        ViewGroup.LayoutParams.WRAP_CONTENT
                    ).apply { marginEnd = dp(8) }
                    setOnClickListener { switchLineManually(item.originalIndex) }
                }
                if (isCur) activeChipView = chip
                linesChipsRow.addView(chip)
            }
            activeChipView?.let { target ->
                linesHorizontalScroll.post {
                    val scrollX = (target.left - dp(24)).coerceAtLeast(0)
                    linesHorizontalScroll.smoothScrollTo(scrollX, 0)
                }
            }
        }

        // 2. 单行横向选集方格（腾讯视频风）
        episodesSquaresRow.removeAllViews()
        if (curLine == null || curLine.episodes.isEmpty()) {
            episodesHeaderLabel.text = "选集"
            episodesAllBtn.text = ""
            episodesSquaresRow.addView(TextView(this).apply {
                text = if (isLoadingLines) "等待线路返回选集..." else "暂无分集"
                setTextColor(colorMuted)
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
                setPadding(dp(4), dp(8), dp(4), dp(8))
            })
        } else {
            val rem = curLine.remarks.takeIf { it.isNotBlank() }?.let { " · $it" } ?: ""
            episodesHeaderLabel.text = "选集$rem"
            episodesAllBtn.text = "共 ${curLine.episodes.size} 集 · 全部 >"
            var activeEpView: View? = null
            curLine.episodes.forEachIndexed { idx, ep ->
                val isCur = idx == activeEpIdx
                val shortLabel = NativeEpisodeMatcher.shortEpisodeLabel(ep.name, idx)
                val box = TextView(this).apply {
                    text = shortLabel
                    gravity = Gravity.CENTER
                    maxLines = 1
                    minWidth = dp(48)
                    setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
                    typeface = if (isCur) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
                    setTextColor(if (isCur) colorBrandSoftText else colorText)
                    background = if (isCur) {
                        pillBg(colorBrandSoft, 10, colorBrand, strokeDp = 1)
                    } else {
                        pillBg(colorCard, 10, colorBorder)
                    }
                    setPadding(dp(12), dp(10), dp(12), dp(10))
                    layoutParams = LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.WRAP_CONTENT,
                        dp(42)
                    ).apply { marginEnd = dp(8) }
                    setOnClickListener {
                        if (idx != activeEpIdx) {
                            desiredEpisodeName = ep.name
                            pendingResumeSecForMissingEp = 0.0
                            playEpisode(activeLineIdx, idx, 0.0, notifyDanmaku = true)
                        }
                    }
                }
                if (isCur) activeEpView = box
                episodesSquaresRow.addView(box)
            }
            activeEpView?.let { target ->
                episodesHorizontalScroll.postDelayed({
                    if (!isFinishing && !isDestroyed && detailSection.visibility == View.VISIBLE) {
                        val scrollX = (target.left - dp(40)).coerceAtLeast(0)
                        episodesHorizontalScroll.smoothScrollTo(scrollX, 0)
                    }
                }, 60)
            }
        }
    }

    private fun rebuildReviewsList() {
        reviewsListContainer.removeAllViews()
        if (reviews.isEmpty()) {
            reviewsListContainer.addView(TextView(this).apply {
                text = if (detailLoaded) "暂无豆瓣热门吐槽" else "正在加载热门短评..."
                setTextColor(colorMuted)
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
                gravity = Gravity.CENTER
                setPadding(0, dp(36), 0, dp(36))
            })
            return
        }

        reviews.forEach { rev ->
            val card = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                background = pillBg(colorPanel, 12, colorBorder)
                setPadding(dp(12), dp(10), dp(12), dp(10))
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                ).apply { bottomMargin = dp(10) }
            }
            val head = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
            }
            val authorTv = TextView(this).apply {
                text = if (rev.isLocal) "${rev.author} [本地]" else rev.author
                setTextColor(colorText)
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
                typeface = Typeface.DEFAULT_BOLD
                maxLines = 1
                ellipsize = TextUtils.TruncateAt.END
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
            }
            val metaStr = buildString {
                if (rev.rating > 0) append("${rev.rating}星")
                if (rev.voteCount > 0) {
                    if (isNotEmpty()) append(" · ")
                    append("赞 ${rev.voteCount}")
                }
            }
            val rightTv = TextView(this).apply {
                text = metaStr
                setTextColor(colorBrand)
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f)
            }
            head.addView(authorTv)
            head.addView(rightTv)
            card.addView(head)

            if (rev.createdAt.isNotBlank()) {
                card.addView(TextView(this).apply {
                    text = rev.createdAt
                    setTextColor(colorFaint)
                    setTextSize(TypedValue.COMPLEX_UNIT_SP, 10.5f)
                    layoutParams = LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.WRAP_CONTENT,
                        ViewGroup.LayoutParams.WRAP_CONTENT
                    ).apply { topMargin = dp(2) }
                })
            }

            card.addView(TextView(this).apply {
                text = rev.comment
                setTextColor(colorText)
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
                setLineSpacing(dp(3).toFloat(), 1f)
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                ).apply { topMargin = dp(6) }
            })
            reviewsListContainer.addView(card)
        }
    }

    private fun switchLineManually(targetLineIdx: Int) {
        val targetLine = lines.getOrNull(targetLineIdx) ?: return
        if (targetLineIdx == activeLineIdx) return
        userManuallySwitchedLine = true

        val curLine = lines.getOrNull(activeLineIdx)
        val curEp = curLine?.episodes?.getOrNull(activeEpIdx)
        val curLen = curLine?.episodes?.size ?: 0
        val matchedEpIdx = NativeEpisodeMatcher.matchEpisodeIndex(targetLine, curEp?.name, curLen)

        if (matchedEpIdx >= 0) {
            val keepSec = lastKnownPositionSec
            desiredEpisodeName = targetLine.episodes[matchedEpIdx].name
            pendingResumeSecForMissingEp = 0.0
            playEpisode(targetLineIdx, matchedEpIdx, keepSec, notifyDanmaku = false)
            showHud("已无缝切至 ${targetLine.sourceName}")
        } else {
            val fallbackEpIdx = (targetLine.episodes.size - 1).coerceAtLeast(0)
            val fallbackEp = targetLine.episodes[fallbackEpIdx]
            desiredEpisodeName = fallbackEp.name
            pendingResumeSecForMissingEp = 0.0
            playEpisode(targetLineIdx, fallbackEpIdx, 0.0, notifyDanmaku = true)
            Toast.makeText(
                this,
                "「${targetLine.sourceName}」暂缺 ${curEp?.name ?: "当前集"}，已切至 ${fallbackEp.name}",
                Toast.LENGTH_SHORT
            ).show()
        }
    }

    private fun initExoPlayer() {
        trackSelector = DefaultTrackSelector(this)
        val dataSourceFactory = OkHttpDataSource.Factory(SharedOkHttp.client)
            .setUserAgent("Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36")

        val audioAttributes = AudioAttributes.Builder()
            .setUsage(C.USAGE_MEDIA)
            .setContentType(C.AUDIO_CONTENT_TYPE_MOVIE)
            .build()

        val loadControl = DefaultLoadControl.Builder()
            .setBufferDurationsMs(
                25_000,
                90_000,
                1_500,
                3_500
            )
            .setPrioritizeTimeOverSizeThresholds(true)
            .build()

        exoPlayer = ExoPlayer.Builder(this)
            .setTrackSelector(trackSelector)
            .setLoadControl(loadControl)
            .setMediaSourceFactory(DefaultMediaSourceFactory(dataSourceFactory))
            .setAudioAttributes(audioAttributes, true)
            .setHandleAudioBecomingNoisy(true)
            .build().also { player ->
                playerView.player = player
                danmakuView.currentPositionProvider = { (player.currentPosition.coerceAtLeast(0L)) / 1000.0 }
                player.addListener(object : Player.Listener {
                    override fun onPlaybackStateChanged(state: Int) {
                        when (state) {
                            Player.STATE_BUFFERING -> {
                                showLoading("正在缓冲视频流...")
                                scheduleStallWatcher()
                            }
                            Player.STATE_READY -> {
                                hideLoading()
                                clearStallWatcher()
                                if (pendingSeekSec > 3.0) {
                                    player.seekTo((pendingSeekSec * 1000).toLong())
                                    danmakuView.seekTo(pendingSeekSec)
                                    showHud("已续播至 ${formatTime(pendingSeekSec.toLong())}")
                                    pendingSeekSec = 0.0
                                    skipIntroApplied = true
                                } else if (!skipIntroApplied && skipIntroSec > 0 && player.duration > (skipIntroSec + 10) * 1000L) {
                                    player.seekTo(skipIntroSec * 1000L)
                                    danmakuView.seekTo(skipIntroSec.toDouble())
                                    showHud("已自动跳过片头 ${skipIntroSec}s")
                                    skipIntroApplied = true
                                }
                                player.playbackParameters = PlaybackParameters(currentSpeed)
                                danmakuView.playbackSpeed = currentSpeed
                            }
                            Player.STATE_ENDED -> {
                                hideLoading()
                                clearStallWatcher()
                                if (autoNextEpisode) {
                                    val curLine = lines.getOrNull(activeLineIdx)
                                    if (curLine != null && activeEpIdx + 1 < curLine.episodes.size) {
                                        val nextEp = activeEpIdx + 1
                                        desiredEpisodeName = curLine.episodes[nextEp].name
                                        playEpisode(activeLineIdx, nextEp, 0.0, notifyDanmaku = true)
                                    }
                                }
                            }
                        }
                        updatePlayButton()
                    }

                    override fun onIsPlayingChanged(isPlaying: Boolean) {
                        danmakuView.isPlaying = isPlaying
                        if (isPlaying) {
                            danmakuView.postInvalidateOnAnimation()
                            clearStallWatcher()
                        } else if (player.playWhenReady == false) {
                            clearStallWatcher()
                        }
                        updatePlayButton()
                    }

                    override fun onTracksChanged(tracks: Tracks) {
                        extractHlsQualities(tracks)
                    }

                    override fun onPlayerError(error: PlaybackException) {
                        hideLoading()
                        clearStallWatcher()
                        if (!canAutoStartPlayback()) return
                        failedLineIndices.add(activeLineIdx)
                        if (!autoSwitchOnError) {
                            showHud("播放失败（${error.errorCodeName}），请切换其他线路")
                            return
                        }
                        val curLine = lines.getOrNull(activeLineIdx)
                        val curEpName = curLine?.episodes?.getOrNull(activeEpIdx)?.name
                        val fallback = NativeEpisodeMatcher.pickFallbackLineForError(
                            lines = lines,
                            currentLineIdx = activeLineIdx,
                            currentEpName = curEpName,
                            currentLineLength = curLine?.episodes?.size ?: 0,
                            failedIndices = failedLineIndices
                        )
                        if (fallback != null) {
                            showHud("当前线路异常，自动切换至「${fallback.line.sourceName}」...")
                            playEpisode(fallback.lineIndex, fallback.episodeIndex, lastKnownPositionSec, notifyDanmaku = false)
                        } else {
                            showHud("当前线路异常，其余备用线路暂缺当前集，请手动选源")
                        }
                    }
                })
            }
    }

    private fun extractHlsQualities(tracks: Tracks) {
        val list = mutableListOf<QualityTrackOption>()
        tracks.groups.forEachIndexed { gIdx, group ->
            if (group.type == C.TRACK_TYPE_VIDEO) {
                for (tIdx in 0 until group.length) {
                    val fmt = group.getTrackFormat(tIdx)
                    val h = fmt.height
                    if (h > 0) {
                        val label = when {
                            h >= 2000 -> "4K 超清"
                            h >= 1400 -> "2K 高清"
                            h >= 1000 -> "1080P 蓝光"
                            h >= 680 -> "720P 高清"
                            else -> "${h}P"
                        }
                        if (list.none { it.height == h }) {
                            list.add(QualityTrackOption(label, h, gIdx, tIdx))
                        }
                    }
                }
            }
        }
        hlsTracks = list.sortedByDescending { it.height }
        val activeFmt = exoPlayer?.videoFormat
        if (activeFmt != null && activeFmt.height > 0) {
            qualityBtn.text = when {
                activeFmt.height >= 2000 -> "4K"
                activeFmt.height >= 1000 -> "1080P"
                activeFmt.height >= 680 -> "720P"
                else -> "${activeFmt.height}P"
            }
        }
    }

    private fun playEpisode(lineIdx: Int, epIdx: Int, seekSec: Double, notifyDanmaku: Boolean) {
        val line = lines.getOrNull(lineIdx) ?: return
        val safeEpIdx = epIdx.coerceIn(0, max(0, line.episodes.size - 1))
        val ep = line.episodes.getOrNull(safeEpIdx) ?: return

        clearStallWatcher()
        LocalStreamProxyServer.clearPrefetchCache()
        activeLineIdx = lineIdx
        activeEpIdx = safeEpIdx
        pendingSeekSec = seekSec
        skipIntroApplied = false
        skipOutroTriggered = false
        hlsTracks = emptyList()
        activeTrackHeight = -1
        updateTopBadges()
        rebuildPortraitLinesAndEpisodes()

        val sig = "$safeEpIdx:${ep.name}"
        if (notifyDanmaku && sig != lastNotifiedEpSignature) {
            lastNotifiedEpSignature = sig
            danmakuView.setItemsFromJson("[]")
            updateDanmakuBadge()
            CinePlayerPlugin.emitEpisodeChanged(lineIdx, safeEpIdx, ep.name)
        }

        val ref = ep.referer.ifBlank { line.referer }
        if (ep.needsSniff || line.needsSniff) {
            showLoading("正在嗅探高清播放流...")
            AndroidStreamSniffer.sniff(this, ep.url, ref, 13000L) { streamUrl, finalRef, err ->
                if (isFinishing || isDestroyed) return@sniff
                if (!streamUrl.isNullOrBlank()) {
                    startMediaUrl(wrapViaLocalProxy(streamUrl, finalRef), finalRef, seekSec)
                } else {
                    hideLoading()
                    if (!canAutoStartPlayback()) return@sniff
                    failedLineIndices.add(activeLineIdx)
                    val fallback = if (autoSwitchOnError) {
                        NativeEpisodeMatcher.pickFallbackLineForError(
                            lines = lines,
                            currentLineIdx = activeLineIdx,
                            currentEpName = ep.name,
                            currentLineLength = line.episodes.size,
                            failedIndices = failedLineIndices
                        )
                    } else null
                    if (fallback != null) {
                        showHud("流嗅探超时，自动切换至「${fallback.line.sourceName}」...")
                        playEpisode(fallback.lineIndex, fallback.episodeIndex, seekSec, notifyDanmaku = false)
                    } else {
                        showHud(err ?: "流嗅探超时，请尝试其他线路")
                    }
                }
            }
        } else {
            startMediaUrl(wrapViaLocalProxy(ep.url, ref), ref, seekSec)
        }
    }

    private fun wrapViaLocalProxy(rawUrl: String, referer: String): String {
        val isHls = rawUrl.contains(".m3u8", ignoreCase = true) || rawUrl.contains("m3u8", ignoreCase = true)
        if (!isHls) return rawUrl
        val port = LocalStreamProxyServer.start()
        val encUrl = URLEncoder.encode(rawUrl, "UTF-8")
        val refPart = if (referer.isNotBlank()) "&referer=${URLEncoder.encode(referer, "UTF-8")}" else ""
        return "http://127.0.0.1:$port/proxy/index.m3u8?url=$encUrl&adFilter=${if (adFilterOn) "1" else "0"}$refPart"
    }

    private fun startMediaUrl(url: String, referer: String, seekSec: Double) {
        currentPlayableUrl = url
        currentReferer = referer
        pendingSeekSec = seekSec
        showLoading("正在缓冲视频流...")

        val p = exoPlayer ?: return
        val isHls = url.contains(".m3u8", ignoreCase = true) ||
            url.contains("/proxy/m3u8", ignoreCase = true) ||
            url.contains("m3u8", ignoreCase = true)
        val builder = MediaItem.Builder().setUri(Uri.parse(url))
        if (isHls) {
            builder.setMimeType(MimeTypes.APPLICATION_M3U8)
        }
        val shouldPlay = canAutoStartPlayback() && !wasPausedByBackground
        p.setMediaItem(builder.build())
        p.prepare()
        p.playWhenReady = shouldPlay
        if (!shouldPlay) {
            p.pause()
            danmakuView.isPlaying = false
            updatePlayButton()
        }
        danmakuView.seekTo(seekSec)
    }

    private fun canAutoStartPlayback(): Boolean {
        if (isFinishing || isDestroyed) return false
        val inPip = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && isInPictureInPictureMode
        return isInForeground || inPip
    }

    private fun pauseAndSilence() {
        clearStallWatcher()
        exoPlayer?.let { p ->
            p.playWhenReady = false
            p.pause()
        }
        danmakuView.isPlaying = false
        updatePlayButton()
    }

    private fun forceStopAndFinish() {
        isInForeground = false
        enteredPipByUser = false
        clearStallWatcher()
        LocalStreamProxyServer.clearPrefetchCache()
        exoPlayer?.let { p ->
            p.playWhenReady = false
            p.pause()
            p.stop()
            p.release()
        }
        exoPlayer = null
        danmakuView.isPlaying = false
        finishWithResult()
    }

    private fun seekBySeconds(deltaSec: Int) {
        val p = exoPlayer ?: return
        val dur = p.duration.coerceAtLeast(0L)
        val target = (p.currentPosition + deltaSec * 1000L).coerceIn(0L, if (dur > 0) dur else Long.MAX_VALUE)
        p.seekTo(target)
        danmakuView.seekTo(target / 1000.0)
        showHud(if (deltaSec > 0) "快进 ${deltaSec}s" else "后退 ${abs(deltaSec)}s")
        scheduleAutoHide()
    }

    private fun enterPipMode() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            enteredPipByUser = true
            setControlsVisible(false)
            closeSheet()
            val aspect = Rational(16, 9)
            val params = PictureInPictureParams.Builder().setAspectRatio(aspect).build()
            val entered = try {
                enterPictureInPictureMode(params)
            } catch (_: Exception) {
                false
            }
            if (!entered) {
                enteredPipByUser = false
                setControlsVisible(true)
            }
        }
    }

    override fun onPictureInPictureModeChanged(isInPictureInPictureMode: Boolean, newConfig: Configuration) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig)
        applyLayoutMode()
        if (!isInPictureInPictureMode) {
            // 如果是因为关闭小窗离开 PiP（Activity 未处于 RESUMED / STARTED 前台态），立刻强制静音停播
            if (!lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.STARTED)) {
                pauseAndSilence()
            } else {
                enteredPipByUser = false
                setControlsVisible(true)
            }
        }
    }

    private fun updateTopBadges() {
        val curLine = lines.getOrNull(activeLineIdx)
        val curEp = curLine?.episodes?.getOrNull(activeEpIdx)
        titleText.text = if (curEp != null) "$mediaTitle · ${curEp.name}" else mediaTitle
        subtitleText.text = curLine?.let { "${it.sourceName} · ${it.episodes.size}集" } ?: ""
        adFilterBtn.text = if (adFilterOn) "去广告:开" else "去广告:关"
        qualityBtn.text = curLine?.qualityLabel?.take(6) ?: "清晰度"
    }

    private fun updateDanmakuBadge() {
        val count = danmakuView.getTotalCount()
        danmakuToggleBtn.text = if (danmakuView.isDanmakuEnabled) {
            if (count > 0) "弹幕($count)" else "弹幕:开"
        } else {
            "弹幕:关"
        }
    }

    private fun updatePlayButton() {
        val playing = exoPlayer?.isPlaying == true
        playPauseBtn.setPlayingState(playing)
        updateCenterPlayIndicator()
    }

    private fun updateCenterPlayIndicator() {
        if (!::centerPlayBtn.isInitialized) return
        val p = exoPlayer
        val inPip = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && isInPictureInPictureMode
        val isPausedOrEnded = p != null &&
            !p.isPlaying &&
            ((p.playbackState == Player.STATE_READY && !p.playWhenReady) || p.playbackState == Player.STATE_ENDED)
        val shouldShow = isPausedOrEnded &&
            loadingView.visibility != View.VISIBLE &&
            !screenLocked &&
            !inPip
        centerPlayBtn.visibility = if (shouldShow) View.VISIBLE else View.GONE
    }

    private fun scheduleStallWatcher() {
        clearStallWatcher()
        val p = exoPlayer ?: return
        if (!canAutoStartPlayback() || !p.playWhenReady) return
        mainHandler.postDelayed(slowBufferStallRunnable, 10_000L)
    }

    private fun clearStallWatcher() {
        mainHandler.removeCallbacks(slowBufferStallRunnable)
        slowBufferTargetLineIdx = -1
        slowBufferTargetEpIdx = -1
        if (::slowBufferBanner.isInitialized) {
            slowBufferBanner.visibility = View.GONE
        }
    }

    private fun findFasterCompatibleLine(): Pair<Int, Int>? {
        val curLine = lines.getOrNull(activeLineIdx) ?: return null
        val curEpName = curLine.episodes.getOrNull(activeEpIdx)?.name
        val curLatency = if (curLine.latencyMs > 0) curLine.latencyMs else Int.MAX_VALUE

        var bestLineIdx = -1
        var bestEpIdx = -1
        var bestLatency = Int.MAX_VALUE

        for (i in lines.indices) {
            if (i == activeLineIdx || failedLineIndices.contains(i)) continue
            val candidate = lines[i]
            val matchedEp = NativeEpisodeMatcher.matchEpisodeIndex(candidate, curEpName, curLine.episodes.size)
            if (matchedEp < 0) continue
            val lat = if (candidate.latencyMs > 0) candidate.latencyMs else 2500
            if (lat < bestLatency) {
                bestLatency = lat
                bestLineIdx = i
                bestEpIdx = matchedEp
            }
        }
        if (bestLineIdx < 0) return null
        // 若候选线路比当前更快，或当前源本身延迟偏高 / 未知，则建议切换
        if (bestLatency < curLatency || curLatency > 1200) {
            return Pair(bestLineIdx, bestEpIdx)
        }
        return Pair(bestLineIdx, bestEpIdx)
    }

    private fun showSlowBufferSuggestionIfAvailable() {
        val p = exoPlayer ?: return
        if (!canAutoStartPlayback() || !p.playWhenReady || p.playbackState != Player.STATE_BUFFERING) {
            return
        }
        val candidate = findFasterCompatibleLine() ?: return
        val targetLine = lines.getOrNull(candidate.first) ?: return
        slowBufferTargetLineIdx = candidate.first
        slowBufferTargetEpIdx = candidate.second
        val latHint = if (targetLine.latencyMs > 0) " · ${targetLine.latencyMs}ms" else ""
        slowBufferBanner.text = "当前源缓冲较慢 · 点此切至「${targetLine.sourceName}$latHint」"
        slowBufferBanner.visibility = View.VISIBLE
    }

    private fun acceptSlowBufferSwitch() {
        val tLine = slowBufferTargetLineIdx
        val tEp = slowBufferTargetEpIdx
        clearStallWatcher()
        if (tLine < 0 || tEp < 0) return
        val targetLine = lines.getOrNull(tLine) ?: return
        showHud("正在无缝切至低延迟同集源「${targetLine.sourceName}」...")
        playEpisode(tLine, tEp, lastKnownPositionSec, notifyDanmaku = false)
    }

    private fun setControlsVisible(show: Boolean) {
        controlsVisible = show
        controlsOverlay.visibility = if (show) View.VISIBLE else View.GONE
        if (show) {
            topBar.visibility = if (screenLocked) View.GONE else View.VISIBLE
            bottomBar.visibility = if (screenLocked) View.GONE else View.VISIBLE
            scheduleAutoHide()
        } else {
            mainHandler.removeCallbacks(hideControlsRunnable)
        }
    }

    private fun scheduleAutoHide() {
        mainHandler.removeCallbacks(hideControlsRunnable)
        if (sheetContainer.visibility == View.VISIBLE) return
        mainHandler.postDelayed(hideControlsRunnable, 4200)
    }

    private fun showHud(msg: String) {
        centerHud.text = msg
        centerHud.visibility = View.VISIBLE
        mainHandler.removeCallbacks(hideHudRunnable)
        mainHandler.postDelayed(hideHudRunnable, 1500)
    }

    private fun showLoading(msg: String) {
        loadingLabel.text = msg
        loadingView.visibility = View.VISIBLE
        updateCenterPlayIndicator()
    }

    private fun hideLoading() {
        loadingView.visibility = View.GONE
        updateCenterPlayIndicator()
    }

    // ========== 统一 Sheet 抽屉（竖屏底部 Sheet / 横屏右侧 Drawer） ==========
    private fun openSheet(title: String, builder: (LinearLayout, Boolean) -> Unit) {
        mainHandler.removeCallbacks(hideControlsRunnable)
        val useDarkSheet = isFullscreen || isDarkMode
        val sheetBg = if (isFullscreen) Color.argb(242, 22, 25, 28) else colorBg
        val titleColor = if (useDarkSheet) Color.WHITE else colorText

        if (isFullscreen) {
            sheetContainer.background = GradientDrawable().apply { setColor(sheetBg) }
            sheetContainer.layoutParams = FrameLayout.LayoutParams(
                dp(320),
                ViewGroup.LayoutParams.MATCH_PARENT,
                Gravity.END
            )
        } else {
            val maxH = (resources.displayMetrics.heightPixels * 0.62f).toInt()
            sheetContainer.background = topRoundedBg(sheetBg, 18)
            sheetContainer.layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                maxH,
                Gravity.BOTTOM
            )
        }

        sheetTitle.text = title
        sheetTitle.setTextColor(titleColor)
        val headerView = sheetContainer.getChildAt(0) as? LinearLayout
        val closeTv = headerView?.getChildAt(1) as? TextView
        closeTv?.setTextColor(if (useDarkSheet) Color.argb(210, 230, 235, 232) else colorMuted)
        closeTv?.background = pillBg(
            if (useDarkSheet) Color.argb(45, 255, 255, 255) else colorCard,
            12
        )

        sheetContent.removeAllViews()
        builder(sheetContent, useDarkSheet)
        sheetBackdrop.visibility = View.VISIBLE
        sheetContainer.visibility = View.VISIBLE
    }

    private fun closeSheet() {
        sheetBackdrop.visibility = View.GONE
        sheetContainer.visibility = View.GONE
        scheduleAutoHide()
    }

    private fun makeSheetSection(textStr: String, dark: Boolean): TextView {
        return TextView(this).apply {
            text = textStr
            setTextColor(if (dark) Color.argb(190, 175, 205, 185) else colorMuted)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f)
            typeface = Typeface.DEFAULT_BOLD
            setPadding(dp(2), dp(8), 0, dp(6))
        }
    }

    private fun makeSheetRow(label: String, active: Boolean, dark: Boolean, dimmed: Boolean = false, onClick: () -> Unit): TextView {
        return TextView(this).apply {
            text = label
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            typeface = if (active) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
            setTextColor(
                when {
                    active -> if (dark) Color.parseColor("#4ADE80") else colorBrandSoftText
                    dimmed -> if (dark) Color.argb(120, 220, 225, 228) else colorFaint
                    else -> if (dark) Color.WHITE else colorText
                }
            )
            background = when {
                active -> pillBg(
                    if (dark) Color.argb(65, 22, 163, 74) else colorBrandSoft,
                    12,
                    colorBrand
                )
                else -> pillBg(
                    if (dark) Color.argb(36, 255, 255, 255) else colorCard,
                    12,
                    if (dark) 0 else colorBorder
                )
            }
            alpha = if (dimmed && !active) 0.65f else 1f
            setPadding(dp(12), dp(10), dp(12), dp(10))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { bottomMargin = dp(8) }
            setOnClickListener { onClick() }
        }
    }

    private fun openIntroSheet() {
        openSheet(mediaTitle) { box, dark ->
            val infoParts = mutableListOf<String>()
            if (mediaRating.isNotBlank()) infoParts.add("豆瓣评分：$mediaRating")
            if (mediaYear.isNotBlank()) infoParts.add("年份：$mediaYear")
            if (mediaArea.isNotBlank()) infoParts.add("地区：$mediaArea")
            if (mediaTypeName.isNotBlank()) infoParts.add("类型：$mediaTypeName")
            if (infoParts.isNotEmpty()) {
                box.addView(TextView(this).apply {
                    text = infoParts.joinToString("\n")
                    setTextColor(if (dark) Color.argb(220, 230, 235, 232) else colorMuted)
                    setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
                    setLineSpacing(dp(4).toFloat(), 1f)
                    setPadding(0, 0, 0, dp(10))
                })
            }
            if (mediaDirector.isNotBlank()) {
                box.addView(makeSheetSection("导演", dark))
                box.addView(TextView(this).apply {
                    text = mediaDirector
                    setTextColor(if (dark) Color.WHITE else colorText)
                    setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
                    setPadding(0, 0, 0, dp(8))
                })
            }
            if (mediaActors.isNotBlank()) {
                box.addView(makeSheetSection("主演", dark))
                box.addView(TextView(this).apply {
                    text = mediaActors
                    setTextColor(if (dark) Color.WHITE else colorText)
                    setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
                    setLineSpacing(dp(3).toFloat(), 1f)
                    setPadding(0, 0, 0, dp(8))
                })
            }
            box.addView(makeSheetSection("剧情简介", dark))
            box.addView(TextView(this).apply {
                text = mediaIntro.ifBlank { "暂无剧情简介" }
                setTextColor(if (dark) Color.argb(230, 235, 238, 240) else colorText)
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
                setLineSpacing(dp(5).toFloat(), 1f)
            })
        }
    }

    private fun openAllLinesSheet() {
        openSheet("全部播放线路 (${lines.size})") { box, dark ->
            val curLine = lines.getOrNull(activeLineIdx)
            val curEp = curLine?.episodes?.getOrNull(activeEpIdx)
            val ordered = NativeEpisodeMatcher.orderLinesForDisplay(lines, curEp?.name, curLine?.episodes?.size ?: 0)
            box.addView(makeSheetSection("含当前集的线路排在前面（切线保持秒数）", dark))
            ordered.forEach { item ->
                val isCur = item.originalIndex == activeLineIdx
                val suffix = if (item.hasCurrentEpisode) {
                    "${item.line.episodes.size}集 · ${item.line.qualityLabel}"
                } else {
                    "${item.line.episodes.size}集 · 缺当前集"
                }
                box.addView(
                    makeSheetRow("${item.line.sourceName} · $suffix", isCur, dark, dimmed = !item.hasCurrentEpisode) {
                        closeSheet()
                        switchLineManually(item.originalIndex)
                    }
                )
            }
        }
    }

    private fun openPaginatedEpisodesSheet(initialGroupIdx: Int = -1) {
        val curLine = lines.getOrNull(activeLineIdx) ?: return
        val total = curLine.episodes.size
        val pageSize = 30
        val totalGroups = ((total - 1) / pageSize) + 1
        val selectedGroup = if (initialGroupIdx in 0 until totalGroups) {
            initialGroupIdx
        } else {
            (activeEpIdx / pageSize).coerceIn(0, totalGroups - 1)
        }

        openSheet("全部选集 · 共 $total 集（${curLine.sourceName}）") { box, dark ->
            // 分组分页胶囊条（30集一组）
            if (totalGroups > 1) {
                val grpScroll = HorizontalScrollView(this).apply {
                    isHorizontalScrollBarEnabled = false
                    layoutParams = LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.WRAP_CONTENT
                    ).apply { bottomMargin = dp(10) }
                }
                val grpRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
                for (g in 0 until totalGroups) {
                    val start = g * pageSize + 1
                    val end = min(total, (g + 1) * pageSize)
                    val activeGrp = g == selectedGroup
                    val chip = TextView(this).apply {
                        text = "$start-$end"
                        setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
                        typeface = if (activeGrp) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
                        setTextColor(if (activeGrp) Color.WHITE else if (dark) Color.WHITE else colorText)
                        background = pillBg(
                            if (activeGrp) colorBrand else if (dark) Color.argb(40, 255, 255, 255) else colorCard,
                            14
                        )
                        setPadding(dp(12), dp(6), dp(12), dp(6))
                        layoutParams = LinearLayout.LayoutParams(
                            ViewGroup.LayoutParams.WRAP_CONTENT,
                            ViewGroup.LayoutParams.WRAP_CONTENT
                        ).apply { marginEnd = dp(8) }
                        setOnClickListener { openPaginatedEpisodesSheet(g) }
                    }
                    grpRow.addView(chip)
                }
                grpScroll.addView(grpRow)
                box.addView(grpScroll)
            }

            val startIdx = selectedGroup * pageSize
            val endIdx = min(total, startIdx + pageSize)
            val cols = if (isFullscreen) 4 else 5
            var row: LinearLayout? = null
            for (offset in 0 until (endIdx - startIdx)) {
                val realIdx = startIdx + offset
                val ep = curLine.episodes[realIdx]
                if (offset % cols == 0) {
                    row = LinearLayout(this).apply {
                        orientation = LinearLayout.HORIZONTAL
                        layoutParams = LinearLayout.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT,
                            ViewGroup.LayoutParams.WRAP_CONTENT
                        ).apply { bottomMargin = dp(8) }
                    }
                    box.addView(row)
                }
                val isCur = realIdx == activeEpIdx
                val cell = TextView(this).apply {
                    text = NativeEpisodeMatcher.shortEpisodeLabel(ep.name, realIdx)
                    gravity = Gravity.CENTER
                    maxLines = 1
                    ellipsize = TextUtils.TruncateAt.END
                    setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
                    typeface = if (isCur) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
                    setTextColor(
                        if (isCur) Color.WHITE
                        else if (dark) Color.argb(235, 235, 240, 238)
                        else colorText
                    )
                    background = pillBg(
                        if (isCur) colorBrand else if (dark) Color.argb(40, 255, 255, 255) else colorCard,
                        10,
                        if (!isCur && !dark) colorBorder else 0
                    )
                    setPadding(dp(4), dp(10), dp(4), dp(10))
                    layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                        marginEnd = if (offset % cols < cols - 1) dp(6) else 0
                    }
                    setOnClickListener {
                        closeSheet()
                        desiredEpisodeName = ep.name
                        pendingResumeSecForMissingEp = 0.0
                        playEpisode(activeLineIdx, realIdx, 0.0, notifyDanmaku = true)
                    }
                }
                row?.addView(cell)
            }
            // 补齐末尾空占位让网格对齐
            val rem = (endIdx - startIdx) % cols
            if (rem != 0 && row != null) {
                for (k in rem until cols) {
                    row.addView(View(this).apply {
                        layoutParams = LinearLayout.LayoutParams(0, 1, 1f).apply {
                            marginEnd = if (k < cols - 1) dp(6) else 0
                        }
                    })
                }
            }
        }
    }

    private fun openFullscreenEpisodeSheet() {
        openSheet("选集与线路") { box, dark ->
            val curLine = lines.getOrNull(activeLineIdx)
            val curEp = curLine?.episodes?.getOrNull(activeEpIdx)
            val ordered = NativeEpisodeMatcher.orderLinesForDisplay(lines, curEp?.name, curLine?.episodes?.size ?: 0)
            box.addView(makeSheetSection("播放线路（含当前集靠前）", dark))
            ordered.forEach { item ->
                val isCur = item.originalIndex == activeLineIdx
                val desc = if (item.hasCurrentEpisode) {
                    "${item.line.sourceName} · ${item.line.episodes.size}集"
                } else {
                    "${item.line.sourceName} · ${item.line.episodes.size}集 · 缺当前集"
                }
                box.addView(makeSheetRow(desc, isCur, dark, dimmed = !item.hasCurrentEpisode) {
                    closeSheet()
                    switchLineManually(item.originalIndex)
                })
            }

            if (curLine != null) {
                box.addView(makeSheetSection("分集列表（共 ${curLine.episodes.size} 集）", dark))
                var row: LinearLayout? = null
                curLine.episodes.forEachIndexed { idx, ep ->
                    if (idx % 3 == 0) {
                        row = LinearLayout(this).apply {
                            orientation = LinearLayout.HORIZONTAL
                            layoutParams = LinearLayout.LayoutParams(
                                ViewGroup.LayoutParams.MATCH_PARENT,
                                ViewGroup.LayoutParams.WRAP_CONTENT
                            ).apply { bottomMargin = dp(8) }
                        }
                        box.addView(row)
                    }
                    val active = idx == activeEpIdx
                    val btn = TextView(this).apply {
                        text = ep.name
                        gravity = Gravity.CENTER
                        maxLines = 1
                        ellipsize = TextUtils.TruncateAt.END
                        setTextColor(if (active) Color.WHITE else Color.argb(230, 230, 235, 232))
                        setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
                        typeface = if (active) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
                        background = pillBg(
                            if (active) colorBrand else Color.argb(45, 255, 255, 255),
                            10
                        )
                        setPadding(dp(6), dp(9), dp(6), dp(9))
                        layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                            marginEnd = if (idx % 3 < 2) dp(6) else 0
                        }
                        setOnClickListener {
                            closeSheet()
                            desiredEpisodeName = ep.name
                            playEpisode(activeLineIdx, idx, 0.0, notifyDanmaku = true)
                        }
                    }
                    row?.addView(btn)
                }
            }
        }
    }

    private fun openQualitySheet() {
        openSheet("清晰度与高清线路") { box, dark ->
            if (hlsTracks.size > 1) {
                box.addView(makeSheetSection("当前流多码率轨道", dark))
                box.addView(makeSheetRow("自动清晰度（自适应网络）", activeTrackHeight == -1, dark) {
                    activeTrackHeight = -1
                    trackSelector.parameters = trackSelector.buildUponParameters()
                        .clearOverridesOfType(C.TRACK_TYPE_VIDEO)
                        .build()
                    closeSheet()
                    showHud("已切回自动清晰度")
                })
                for (opt in hlsTracks) {
                    box.addView(makeSheetRow(opt.label, activeTrackHeight == opt.height, dark) {
                        val tracks = exoPlayer?.currentTracks ?: return@makeSheetRow
                        val group = tracks.groups.getOrNull(opt.groupIndex) ?: return@makeSheetRow
                        activeTrackHeight = opt.height
                        trackSelector.parameters = trackSelector.buildUponParameters()
                            .setOverrideForType(TrackSelectionOverride(group.mediaTrackGroup, opt.trackIndex))
                            .build()
                        qualityBtn.text = opt.label
                        closeSheet()
                        showHud("已切换至 ${opt.label}")
                    })
                }
            }

            // 清晰度菜单严格过滤：仅展示包含当前集数的线路（不显示缺当前集的源）
            val curLine = lines.getOrNull(activeLineIdx)
            val curEp = curLine?.episodes?.getOrNull(activeEpIdx)
            val curLen = curLine?.episodes?.size ?: 0
            val compatible = lines.mapIndexedNotNull { idx, line ->
                val matched = if (idx == activeLineIdx) activeEpIdx
                else NativeEpisodeMatcher.matchEpisodeIndex(line, curEp?.name, curLen)
                if (matched >= 0) Triple(idx, line, matched) else null
            }

            box.addView(makeSheetSection("含当前集的高清片源（共 ${compatible.size} 条，切线保持进度）", dark))
            compatible.forEach { (idx, line, matchedEpIdx) ->
                box.addView(
                    makeSheetRow(
                        "${line.sourceName} · ${line.qualityLabel} (${line.episodes.size}集)",
                        idx == activeLineIdx,
                        dark
                    ) {
                        closeSheet()
                        if (idx != activeLineIdx) {
                            userManuallySwitchedLine = true
                            playEpisode(idx, matchedEpIdx, lastKnownPositionSec, notifyDanmaku = false)
                            showHud("已无缝切换至 ${line.sourceName}")
                        }
                    }
                )
            }
        }
    }

    private fun openSpeedSheet() {
        val speeds = listOf(0.5f, 0.75f, 1.0f, 1.25f, 1.5f, 2.0f, 3.0f)
        openSheet("播放倍速") { box, dark ->
            for (sp in speeds) {
                val label = if (sp == 1.0f) "1.0x（正常）" else "${sp}x"
                box.addView(makeSheetRow(label, abs(currentSpeed - sp) < 0.01f, dark) {
                    currentSpeed = sp
                    exoPlayer?.playbackParameters = PlaybackParameters(sp)
                    danmakuView.playbackSpeed = sp
                    speedBtn.text = if (sp == 1.0f) "倍速" else "${sp}x"
                    closeSheet()
                    showHud("倍速已设为 ${sp}x")
                })
            }
        }
    }

    private fun openDanmakuSheet() {
        openSheet("弹幕与片头片尾设置") { box, dark ->
            box.addView(makeSheetSection("弹幕控制（当前已加载 ${danmakuView.getTotalCount()} 条）", dark))
            box.addView(makeSheetRow(if (danmakuView.isDanmakuEnabled) "关闭弹幕显示" else "开启弹幕显示", danmakuView.isDanmakuEnabled, dark) {
                danmakuView.isDanmakuEnabled = !danmakuView.isDanmakuEnabled
                updateDanmakuBadge()
                closeSheet()
            })

            box.addView(makeSheetSection("弹幕时间轴微调（当前 ${String.format("%.1f", danmakuView.offsetSec)}s）", dark))
            val offsetRow = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
                    .apply { bottomMargin = dp(10) }
            }
            listOf("-5s" to -5f, "-1s" to -1f, "归零" to 0f, "+1s" to 1f, "+5s" to 5f).forEach { (lbl, delta) ->
                offsetRow.addView(makeVideoChip(lbl) {
                    if (delta == 0f) danmakuView.resetOffset() else danmakuView.adjustOffset(delta)
                    showHud("弹幕偏移：${String.format("%.1f", danmakuView.offsetSec)}s")
                    openDanmakuSheet()
                })
            }
            box.addView(offsetRow)

            box.addView(makeSheetSection("弹幕字号（当前 ${danmakuView.fontSizeSp.toInt()}sp）", dark))
            val sizeRow = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
                    .apply { bottomMargin = dp(10) }
            }
            listOf("小" to 15f, "中" to 18f, "大" to 22f, "超大" to 26f).forEach { (lbl, sz) ->
                sizeRow.addView(makeVideoChip(lbl) {
                    danmakuView.fontSizeSp = sz
                    showHud("弹幕字号：$lbl")
                })
            }
            box.addView(sizeRow)

            box.addView(makeSheetSection("跳过片头片尾（片头 ${skipIntroSec}s / 片尾 ${skipOutroSec}s）", dark))
            box.addView(makeSheetRow("设当前位置为跳过片头 (${lastKnownPositionSec.toInt()}s)", skipIntroSec > 0, dark) {
                skipIntroSec = lastKnownPositionSec.toInt().coerceAtLeast(0)
                showHud("已记忆跳过片头 ${skipIntroSec}s")
                closeSheet()
            })
            box.addView(makeSheetRow("设剩余时长为跳过片尾", skipOutroSec > 0, dark) {
                val rem = (lastKnownDurationSec - lastKnownPositionSec).toInt().coerceAtLeast(0)
                skipOutroSec = rem
                showHud("已记忆跳过片尾 ${skipOutroSec}s")
                closeSheet()
            })
            if (skipIntroSec > 0 || skipOutroSec > 0) {
                box.addView(makeSheetRow("清除片头片尾记忆", false, dark) {
                    skipIntroSec = 0
                    skipOutroSec = 0
                    showHud("已清除跳过配置")
                    closeSheet()
                })
            }
        }
    }

    private fun formatTime(sec: Long): String {
        val s = sec.coerceAtLeast(0L)
        val h = s / 3600
        val m = (s % 3600) / 60
        val r = s % 60
        return if (h > 0) String.format("%d:%02d:%02d", h, m, r) else String.format("%02d:%02d", m, r)
    }

    private fun handleBackAction() {
        if (sheetContainer.visibility == View.VISIBLE) {
            closeSheet()
            return
        }
        if (isFullscreen && portraitDetailEnabled) {
            toggleFullscreen()
            return
        }
        finishWithResult()
    }

    private fun finishWithResult() {
        if (resultFinished) return
        resultFinished = true
        pauseAndSilence()
        val curLine = lines.getOrNull(activeLineIdx)
        val curEp = curLine?.episodes?.getOrNull(activeEpIdx)
        val resObj = JSONObject().apply {
            put("lineIndex", activeLineIdx)
            put("episodeIndex", activeEpIdx)
            if (curLine != null) {
                put("sourceId", curLine.sourceId)
                put("sourceName", curLine.sourceName)
                put("vodId", curLine.vodId)
                put("playFrom", curLine.playFrom)
            }
            if (curEp != null) {
                put("episodeName", curEp.name)
            }
            put("positionSec", lastKnownPositionSec)
            put("durationSec", lastKnownDurationSec)
            put("speed", currentSpeed.toDouble())
            put("adFilter", adFilterOn)
            put("skipConfig", JSONObject().apply {
                put("introSec", skipIntroSec)
                put("outroSec", skipOutroSec)
            })
            put("danmakuEnabled", danmakuView.isDanmakuEnabled)
            put("danmakuOffsetSec", danmakuView.offsetSec.toDouble())
            put("isFavorited", isFavorited)
        }
        val data = Intent().putExtra(EXTRA_RESULT_JSON, resObj.toString())
        setResult(RESULT_OK, data)
        finish()
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        handleBackAction()
    }

    override fun onResume() {
        super.onResume()
        isInForeground = true
        val inPip = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && isInPictureInPictureMode
        if (!inPip) {
            enteredPipByUser = false
        }
        if (wasPausedByBackground) {
            // 切后台自动暂停后再切回播放页：保持暂停静音，显出控制栏让用户手动点「播放」继续
            wasPausedByBackground = false
            pauseAndSilence()
            setControlsVisible(true)
        }
    }

    override fun onPause() {
        super.onPause()
        val inPip = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && isInPictureInPictureMode
        if (inPip && enteredPipByUser) {
            return
        }
        isInForeground = false
        wasPausedByBackground = true
        pauseAndSilence()
    }

    override fun onStop() {
        super.onStop()
        isInForeground = false
        wasPausedByBackground = true
        // 无论普通切后台还是用户关闭画中画小窗（点 × / 拖走），onStop 一律无条件强制停播静音
        pauseAndSilence()
        val inPip = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && isInPictureInPictureMode
        if (enteredPipByUser && !inPip && !isChangingConfigurations) {
            // 画中画小窗已被关闭，彻底释放播放器并保存进度，绝不留幽灵后台实例
            enteredPipByUser = false
            forceStopAndFinish()
        }
    }

    override fun onDestroy() {
        isInForeground = false
        clearStallWatcher()
        LocalStreamProxyServer.clearPrefetchCache()
        mainHandler.removeCallbacksAndMessages(null)
        exoPlayer?.let { p ->
            p.playWhenReady = false
            p.pause()
            p.stop()
            p.release()
        }
        exoPlayer = null
        if (currentInstance?.get() === this) {
            currentInstance = null
        }
        super.onDestroy()
    }
}
