package com.q43353646.cinebox.player

import android.app.Dialog
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ActivityInfo
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.media.AudioManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.BatteryManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.InputType
import android.text.TextUtils
import android.util.TypedValue
import android.view.GestureDetector
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.Window
import android.view.WindowManager
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.SeekBar
import android.widget.TextView
import android.widget.Toast
import androidx.annotation.OptIn
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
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
import androidx.media3.common.VideoSize
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.exoplayer.trackselection.DefaultTrackSelector
import androidx.media3.ui.PlayerView
import com.getcapacitor.JSObject
import com.q43353646.cinebox.cast.CastKeepAliveService
import com.q43353646.cinebox.cast.CineCastClient
import com.q43353646.cinebox.cast.CineCastDevice
import com.q43353646.cinebox.cast.CineCastPrefs
import com.q43353646.cinebox.cast.DlnaController
import com.q43353646.cinebox.cast.DlnaDevice
import com.q43353646.cinebox.cast.DlnaDiscovery
import com.q43353646.cinebox.cast.DlnaProtocolUtils
import com.q43353646.cinebox.download.OfflineDownloadEngine
import com.q43353646.cinebox.plugins.AndroidStreamSniffer
import com.q43353646.cinebox.plugins.CinePlayerPlugin
import com.q43353646.cinebox.plugins.LocalStreamProxyServer
import com.q43353646.cinebox.plugins.SharedOkHttp
import com.q43353646.cinebox.plugins.StreamProbeCandidateItem
import com.q43353646.cinebox.plugins.VideoResolutionParser
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.lang.ref.WeakReference
import java.net.URLDecoder
import java.net.URLEncoder
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger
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

        // 底部控制栏矢量图标（无厚重外框，对齐腾讯视频极简白标：播放三角 / 暂停双竖条）
        val cx = w / 2f
        val cy = h / 2f
        if (playingState) {
            val barH = h * 0.56f
            val barW = (density * 3.2f).coerceAtMost(w * 0.16f)
            val gap = (density * 4.4f).coerceAtMost(w * 0.20f)
            val rx = density * 1.2f
            val top = cy - barH / 2f
            val left1 = cx - gap / 2f - barW
            barRect.set(left1, top, left1 + barW, top + barH)
            canvas.drawRoundRect(barRect, rx, rx, iconPaint)
            val left2 = cx + gap / 2f
            barRect.set(left2, top, left2 + barW, top + barH)
            canvas.drawRoundRect(barRect, rx, rx, iconPaint)
        } else {
            val triH = h * 0.58f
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

private enum class PlayerGlyphType {
    BACK,
    NEXT,
    LOCK,
    UNLOCK,
    FULLSCREEN,
    TV_CAST
}

/**
 * 原生抗锯齿矢量图标控件（对齐腾讯视频风格：< 返回、▶| 下一集、锁屏/解锁挂锁、四角全屏）
 */
private class PlayerGlyphView(
    context: Context,
    private var glyph: PlayerGlyphType
) : View(context) {

    private val strokePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
        color = Color.WHITE
    }

    private val fillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.FILL
        color = Color.WHITE
    }

    private val path = Path()
    private val rect = RectF()

    fun setGlyph(type: PlayerGlyphType) {
        if (glyph != type) {
            glyph = type
            invalidate()
        }
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val w = width.toFloat()
        val h = height.toFloat()
        if (w <= 0f || h <= 0f) return
        val d = resources.displayMetrics.density
        val cx = w / 2f
        val cy = h / 2f

        when (glyph) {
            PlayerGlyphType.BACK -> {
                strokePaint.strokeWidth = d * 2.2f
                val arm = min(w, h) * 0.25f
                path.reset()
                path.moveTo(cx + arm * 0.45f, cy - arm)
                path.lineTo(cx - arm * 0.55f, cy)
                path.lineTo(cx + arm * 0.45f, cy + arm)
                canvas.drawPath(path, strokePaint)
            }

            PlayerGlyphType.NEXT -> {
                val triH = h * 0.52f
                val triW = triH * 0.78f
                val barW = d * 2.5f
                val gap = d * 2.0f
                val totalW = triW + gap + barW
                val left = cx - totalW / 2f
                val top = cy - triH / 2f
                path.reset()
                path.moveTo(left, top)
                path.lineTo(left + triW, cy)
                path.lineTo(left, top + triH)
                path.close()
                canvas.drawPath(path, fillPaint)
                val barLeft = left + triW + gap
                rect.set(barLeft, top, barLeft + barW, top + triH)
                canvas.drawRoundRect(rect, d * 1.1f, d * 1.1f, fillPaint)
            }

            PlayerGlyphType.LOCK, PlayerGlyphType.UNLOCK -> {
                strokePaint.strokeWidth = d * 1.8f
                val bodyW = d * 14f
                val bodyH = d * 10.5f
                val bodyLeft = cx - bodyW / 2f
                val bodyTop = cy - d * 1.0f
                rect.set(bodyLeft, bodyTop, bodyLeft + bodyW, bodyTop + bodyH)
                canvas.drawRoundRect(rect, d * 2.2f, d * 2.2f, strokePaint)

                // 锁环（UNLOCK 状态右侧抬起开口）
                val shackleR = d * 4.4f
                val shackleLeft = cx - shackleR
                val shackleTop = bodyTop - shackleR * 1.45f
                rect.set(shackleLeft, shackleTop, shackleLeft + shackleR * 2f, shackleTop + shackleR * 2f)
                if (glyph == PlayerGlyphType.LOCK) {
                    canvas.drawArc(rect, 180f, 180f, false, strokePaint)
                    canvas.drawLine(shackleLeft, shackleTop + shackleR, shackleLeft, bodyTop, strokePaint)
                    canvas.drawLine(shackleLeft + shackleR * 2f, shackleTop + shackleR, shackleLeft + shackleR * 2f, bodyTop, strokePaint)
                } else {
                    canvas.drawArc(rect, 180f, 145f, false, strokePaint)
                    canvas.drawLine(shackleLeft, shackleTop + shackleR, shackleLeft, bodyTop, strokePaint)
                }
                // 锁孔小圆点
                canvas.drawCircle(cx, bodyTop + bodyH * 0.52f, d * 1.3f, fillPaint)
            }

            PlayerGlyphType.FULLSCREEN -> {
                strokePaint.strokeWidth = d * 2.0f
                val half = min(w, h) * 0.27f
                val seg = half * 0.65f
                // 左上
                path.reset()
                path.moveTo(cx - half, cy - half + seg)
                path.lineTo(cx - half, cy - half)
                path.lineTo(cx - half + seg, cy - half)
                // 右上
                path.moveTo(cx + half - seg, cy - half)
                path.lineTo(cx + half, cy - half)
                path.lineTo(cx + half, cy - half + seg)
                // 右下
                path.moveTo(cx + half, cy + half - seg)
                path.lineTo(cx + half, cy + half)
                path.lineTo(cx + half - seg, cy + half)
                // 左下
                path.moveTo(cx - half + seg, cy + half)
                path.lineTo(cx - half, cy + half)
                path.lineTo(cx - half, cy + half - seg)
                canvas.drawPath(path, strokePaint)
            }

            PlayerGlyphType.TV_CAST -> {
                strokePaint.strokeWidth = d * 1.75f
                val boxW = d * 20f
                val boxH = d * 14f
                val left = cx - boxW / 2f
                val top = cy - boxH / 2f - d * 1.2f
                rect.set(left, top, left + boxW, top + boxH)
                canvas.drawRoundRect(rect, d * 2.4f, d * 2.4f, strokePaint)
                // 底部短支架线
                val standY = top + boxH + d * 2.8f
                canvas.drawLine(cx - d * 5.2f, standY, cx + d * 5.2f, standY, strokePaint)
                // 内部矢量 T + V 字母
                strokePaint.strokeWidth = d * 1.55f
                val ty = top + d * 4.2f
                val by = top + boxH - d * 3.8f
                // T
                val tCx = cx - d * 3.4f
                canvas.drawLine(tCx - d * 2.6f, ty, tCx + d * 2.6f, ty, strokePaint)
                canvas.drawLine(tCx, ty, tCx, by, strokePaint)
                // V
                val vCx = cx + d * 3.5f
                path.reset()
                path.moveTo(vCx - d * 2.5f, ty)
                path.lineTo(vCx, by)
                path.lineTo(vCx + d * 2.5f, ty)
                canvas.drawPath(path, strokePaint)
            }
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
                act.lastDanmakuItemsJson = itemsJson
                act.danmakuView.setItemsFromJson(itemsJson)
                act.updateDanmakuBadge()
                act.forwardLiveDanmakuToCineTvIfActive(itemsJson)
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

    // 异形屏（挖孔/刘海）与系统栏实时安全区边距
    private var cutoutLeftPx = 0
    private var cutoutRightPx = 0
    private var cutoutTopPx = 0
    private var cutoutBottomPx = 0
    private var statusBarTopPx = 0
    private var navBarBottomPx = 0

    // Root & Player views
    private lateinit var rootLayout: FrameLayout
    private lateinit var mainColumn: LinearLayout
    private lateinit var statusBarSpacer: View
    private lateinit var videoStageContainer: FrameLayout
    private lateinit var playerView: PlayerView
    private lateinit var danmakuView: DanmakuCanvasView
    private lateinit var controlsOverlay: FrameLayout
    private lateinit var topHeaderContainer: LinearLayout
    private lateinit var statusHeaderBar: FrameLayout
    private lateinit var statusClockText: TextView
    private lateinit var statusNetBadge: TextView
    private lateinit var statusBatteryText: TextView
    private lateinit var statusBatteryIcon: BatteryIconView
    private lateinit var topBar: LinearLayout
    private lateinit var bottomBar: LinearLayout
    private lateinit var titleText: TextView
    private lateinit var subtitleText: TextView
    private lateinit var castBtn: PlayerGlyphView
    private lateinit var adFilterBtn: TextView
    private lateinit var epDrawerBtn: TextView
    private lateinit var lockBtn: PlayerGlyphView
    private lateinit var playPauseBtn: PlayPauseIconView
    private lateinit var centerPlayBtn: PlayPauseIconView
    private lateinit var nextEpBtn: PlayerGlyphView
    private lateinit var timeCombinedText: TextView
    private lateinit var seekBar: SeekBar
    private lateinit var speedBtn: TextView
    private lateinit var qualityBtn: TextView
    private lateinit var danmakuToggleBtn: TextView
    private lateinit var fullscreenBtn: PlayerGlyphView
    private lateinit var centerHud: TextView
    private lateinit var boostBanner: TextView
    private lateinit var slowBufferBanner: TextView
    private lateinit var loadingView: LinearLayout
    private lateinit var loadingLabel: TextView

    // 原地电视投屏遥控层（投屏时覆盖 videoStageContainer，普通播放时 GONE）
    private lateinit var castRemoteOverlay: LinearLayout
    private lateinit var castRemoteDeviceText: TextView
    private lateinit var castRemoteModeBadge: TextView
    private lateinit var castRemoteTitleText: TextView
    private lateinit var castRemoteStateText: TextView
    private lateinit var castRemoteSeekBar: SeekBar
    private lateinit var castRemoteTimeText: TextView
    private lateinit var castRemotePlayPauseBtn: TextView
    private lateinit var castRemoteSpeedBtn: TextView
    private lateinit var castRemoteDanmakuBtn: TextView

    // 双模投屏状态（CineBox TV + 传统 DLNA）
    private var dlnaDiscovery: DlnaDiscovery? = null
    private var cancelCineCastScan: (() -> Unit)? = null
    private val castExecutor = Executors.newSingleThreadExecutor()
    @Volatile
    private var activeCastDevice: DlnaDevice? = null
    @Volatile
    private var activeCineCastDevice: CineCastDevice? = null
    private val isCasting: Boolean get() = activeCastDevice != null || activeCineCastDevice != null
    private var castUseProxy = true
    private var castIsPlaying = false
    private var castPositionSec = 0L
    private var castDurationSec = 0L
    private var castTvSpeed = 1.0f
    private var castTvDanmakuEnabled = true
    private var castLastHandledPhoneNextIdx = -1
    private var castSeekingByBar = false
    private var currentRawMediaUrl = ""
    private var lastDanmakuItemsJson = "[]"
    private var githubProxyPrefix = ""
    private var episodesDescending = false
    private val castStatusPoller = object : Runnable {
        override fun run() {
            pollCastStatusFromTv()
        }
    }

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

    // Custom Branded Floating Banner Toast (replaces ugly system Toast with Android icon)
    private var bannerToastView: LinearLayout? = null
    private var bannerIconView: TextView? = null
    private var bannerTextView: TextView? = null
    private var bannerActionView: TextView? = null
    private var bannerActionCallback: (() -> Unit)? = null
    private val hideBannerToastRunnable = Runnable {
        bannerToastView?.let { v ->
            v.animate()
                .alpha(0f)
                .translationY(dp(14).toFloat())
                .setDuration(180)
                .withEndAction { v.visibility = View.GONE }
                .start()
        }
    }

    // Playback & Metadata state
    private var mediaKey = ""
    private var mediaTitle = ""
    private var mediaPoster = ""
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
    private var hasRenderedCurrentSessionFrame = false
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
    private val stalledLineIndices = mutableSetOf<Int>()
    private val probedKbpsByLineKey = ConcurrentHashMap<String, Double>()
    private val probedHeightByLineKey = ConcurrentHashMap<String, Int>()
    private val probeGeneration = AtomicInteger(0)
    private val stallDetector = NativeStallDetector()
    private var lastObservedThroughputSeq = -1L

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

    private var statusReceiverRegistered = false
    private var networkCallbackRegistered = false
    private var connectivityManagerRef: ConnectivityManager? = null
    private var networkCallbackRef: ConnectivityManager.NetworkCallback? = null
    private var batteryLevelPct = 100
    private var batteryIsCharging = false
    private val clockFormat = SimpleDateFormat("HH:mm", Locale.getDefault())

    private val systemStatusReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            when (intent?.action) {
                Intent.ACTION_BATTERY_CHANGED -> {
                    updateBatteryFromIntent(intent)
                    refreshSystemStatusBar()
                }
                Intent.ACTION_TIME_TICK,
                Intent.ACTION_TIME_CHANGED,
                Intent.ACTION_TIMEZONE_CHANGED -> {
                    refreshSystemStatusBar()
                }
            }
        }
    }

    private val hideControlsRunnable = Runnable { setControlsVisible(false) }
    private val hideHudRunnable = Runnable { centerHud.visibility = View.GONE }
    private var slowBufferTargetLineIdx = -1
    private var slowBufferTargetEpIdx = -1

    private val progressTicker = object : Runnable {
        override fun run() {
            val p = exoPlayer
            if (p != null) {
                val posMs = p.currentPosition.coerceAtLeast(0L)
                val durMs = p.duration.coerceAtLeast(0L)
                lastKnownPositionSec = posMs / 1000.0
                if (durMs > 0) lastKnownDurationSec = durMs / 1000.0

                if (!isSeekingByBar) {
                    timeCombinedText.text = "${formatTime(posMs / 1000)} / ${formatTime(durMs / 1000)}"
                    if (durMs > 0) {
                        seekBar.max = (durMs / 1000).toInt().coerceAtLeast(1)
                        seekBar.progress = (posMs / 1000).toInt()
                    }
                }

                if (canAutoStartPlayback() && p.playWhenReady && !isCasting) {
                    evaluatePlaybackStallHealth(p)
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
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            window.attributes = window.attributes.apply {
                layoutInDisplayCutoutMode =
                    WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
            }
        }
        audioManager = getSystemService(AUDIO_SERVICE) as AudioManager
        OfflineDownloadEngine.init(this, this)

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
        registerSystemStatusMonitors()
        installCutoutInsetsListener()
        applyLayoutMode()
        loadPayloadAndStart(obj)
    }

    private fun updateBatteryFromIntent(intent: Intent?) {
        if (intent == null) return
        val level = intent.getIntExtra(BatteryManager.EXTRA_LEVEL, -1)
        val scale = intent.getIntExtra(BatteryManager.EXTRA_SCALE, 100)
        if (level >= 0 && scale > 0) {
            batteryLevelPct = ((level * 100f) / scale).toInt().coerceIn(0, 100)
        }
        val status = intent.getIntExtra(BatteryManager.EXTRA_STATUS, -1)
        batteryIsCharging =
            status == BatteryManager.BATTERY_STATUS_CHARGING || status == BatteryManager.BATTERY_STATUS_FULL
    }

    private fun resolveNetworkLabel(): String {
        val cm = connectivityManagerRef
            ?: (getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager)
            ?: return "网络"
        return try {
            val active = cm.activeNetwork ?: return "无网络"
            val caps = cm.getNetworkCapabilities(active) ?: return "无网络"
            when {
                caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> {
                    LocalStreamProxyServer.setMeteredNetwork(false)
                    "Wi-Fi"
                }
                caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> {
                    LocalStreamProxyServer.setMeteredNetwork(false)
                    "有线网络"
                }
                caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> {
                    LocalStreamProxyServer.setMeteredNetwork(true)
                    "移动网络"
                }
                caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) -> "VPN"
                else -> "已联网"
            }
        } catch (_: Exception) {
            "网络"
        }
    }

    private fun refreshSystemStatusBar() {
        if (!::statusClockText.isInitialized) return
        statusClockText.text = clockFormat.format(Date())
        statusNetBadge.text = resolveNetworkLabel()
        statusBatteryText.text = "${batteryLevelPct}%"
        statusBatteryIcon.update(batteryLevelPct, batteryIsCharging)
    }

    private fun registerSystemStatusMonitors() {
        val batterySticky = try {
            registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        } catch (_: Exception) {
            null
        }
        updateBatteryFromIntent(batterySticky)

        val filter = IntentFilter().apply {
            addAction(Intent.ACTION_BATTERY_CHANGED)
            addAction(Intent.ACTION_TIME_TICK)
            addAction(Intent.ACTION_TIME_CHANGED)
            addAction(Intent.ACTION_TIMEZONE_CHANGED)
        }
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                registerReceiver(systemStatusReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
            } else {
                @Suppress("DEPRECATION")
                registerReceiver(systemStatusReceiver, filter)
            }
            statusReceiverRegistered = true
        } catch (_: Exception) {
            statusReceiverRegistered = false
        }

        try {
            val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
            connectivityManagerRef = cm
            if (cm != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                val cb = object : ConnectivityManager.NetworkCallback() {
                    override fun onAvailable(network: Network) {
                        mainHandler.post { refreshSystemStatusBar() }
                    }

                    override fun onLost(network: Network) {
                        mainHandler.post { refreshSystemStatusBar() }
                    }

                    override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) {
                        mainHandler.post { refreshSystemStatusBar() }
                    }
                }
                cm.registerDefaultNetworkCallback(cb)
                networkCallbackRef = cb
                networkCallbackRegistered = true
            }
        } catch (_: Exception) {
            networkCallbackRegistered = false
        }
        refreshSystemStatusBar()
    }

    private fun unregisterSystemStatusMonitors() {
        if (statusReceiverRegistered) {
            try {
                unregisterReceiver(systemStatusReceiver)
            } catch (_: Exception) {
                // ignore
            }
            statusReceiverRegistered = false
        }
        if (networkCallbackRegistered) {
            try {
                val cb = networkCallbackRef
                if (cb != null) connectivityManagerRef?.unregisterNetworkCallback(cb)
            } catch (_: Exception) {
                // ignore
            }
            networkCallbackRef = null
            networkCallbackRegistered = false
        }
    }

    private fun installCutoutInsetsListener() {
        ViewCompat.setOnApplyWindowInsetsListener(rootLayout) { _, insets ->
            val cutout = insets.getInsets(WindowInsetsCompat.Type.displayCutout())
            val sysBars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            cutoutLeftPx = cutout.left
            cutoutRightPx = cutout.right
            cutoutTopPx = cutout.top
            cutoutBottomPx = cutout.bottom
            statusBarTopPx = sysBars.top
            navBarBottomPx = sysBars.bottom
            applySafeInsetsToControls()
            insets
        }
        ViewCompat.requestApplyInsets(rootLayout)
    }

    private fun applySafeInsetsToControls() {
        if (!::topHeaderContainer.isInitialized || !::topBar.isInitialized || !::bottomBar.isInitialized || !::lockBtn.isInitialized) return
        if (isFullscreen) {
            val safeLeft = max(cutoutLeftPx + dp(12), dp(22))
            val safeRight = max(cutoutRightPx + dp(12), dp(22))
            val safeTop = max(cutoutTopPx + dp(4), dp(8))
            val safeBottom = max(max(cutoutBottomPx, navBarBottomPx / 2), dp(12))

            topHeaderContainer.setPadding(safeLeft, safeTop, safeRight, dp(14))
            topBar.setPadding(0, dp(4), 0, 0)
            bottomBar.setPadding(safeLeft, dp(16), safeRight, safeBottom)
            if (::castRemoteOverlay.isInitialized) {
                castRemoteOverlay.setPadding(safeLeft, safeTop, safeRight, safeBottom)
            }
            (lockBtn.layoutParams as? FrameLayout.LayoutParams)?.let { lp ->
                lp.marginStart = safeLeft
                lockBtn.layoutParams = lp
            }
        } else {
            val topH = max(statusBarTopPx, cutoutTopPx).coerceAtLeast(getStatusBarHeightPx())
            (statusBarSpacer.layoutParams as? LinearLayout.LayoutParams)?.let { lp ->
                if (lp.height != topH) {
                    lp.height = topH
                    statusBarSpacer.layoutParams = lp
                }
            }
            topHeaderContainer.setPadding(dp(10), dp(8), dp(10), dp(12))
            topBar.setPadding(0, 0, 0, 0)
            bottomBar.setPadding(dp(10), dp(12), dp(10), dp(6))
            if (::castRemoteOverlay.isInitialized) {
                castRemoteOverlay.setPadding(dp(12), dp(8), dp(12), dp(8))
            }
        }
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
                topMargin = dp(28)
                marginStart = dp(24)
                marginEnd = dp(24)
            }
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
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

        buildCastRemoteOverlay()
        videoStageContainer.addView(castRemoteOverlay)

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

        // Top Header Container（顶部黑透渐变：横屏最上方展示 B 站同款居中时间 + 右侧网络/电量栏，下方紧接腾讯风标题与按钮栏）
        topHeaderContainer = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = GradientDrawable(
                GradientDrawable.Orientation.TOP_BOTTOM,
                intArrayOf(Color.argb(215, 0, 0, 0), Color.TRANSPARENT)
            )
            setPadding(dp(10), dp(8), dp(10), dp(12))
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.TOP
            )
        }

        // B 站同款横屏系统状态栏（仅横屏全屏呼出控制层时显示，竖屏隐藏避免与系统状态栏重复）
        statusHeaderBar = FrameLayout(this).apply {
            visibility = View.GONE
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(22)
            )
        }
        statusClockText = TextView(this).apply {
            text = clockFormat.format(Date())
            setTextColor(Color.argb(240, 255, 255, 255))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            typeface = Typeface.DEFAULT_BOLD
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.CENTER
            )
        }
        statusHeaderBar.addView(statusClockText)

        val statusRightGroup = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.END or Gravity.CENTER_VERTICAL
            )
        }
        statusNetBadge = TextView(this).apply {
            text = "Wi-Fi"
            setTextColor(Color.argb(235, 255, 255, 255))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 9.5f)
            background = GradientDrawable().apply {
                setColor(Color.argb(72, 0, 0, 0))
                cornerRadius = dp(9).toFloat()
                setStroke(dp(1), Color.argb(115, 255, 255, 255))
            }
            setPadding(dp(6), dp(1), dp(6), dp(1))
        }
        statusBatteryText = TextView(this).apply {
            text = "${batteryLevelPct}%"
            setTextColor(Color.argb(235, 255, 255, 255))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f)
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { marginStart = dp(8) }
        }
        statusBatteryIcon = BatteryIconView(this).apply {
            layoutParams = LinearLayout.LayoutParams(dp(22), dp(12)).apply {
                marginStart = dp(4)
            }
        }
        statusRightGroup.addView(statusNetBadge)
        statusRightGroup.addView(statusBatteryText)
        statusRightGroup.addView(statusBatteryIcon)
        statusHeaderBar.addView(statusRightGroup)
        topHeaderContainer.addView(statusHeaderBar)

        // Top Bar（腾讯视频风：< 返回矢量图标 + 标题 + 线路胶囊，右侧仅投屏与去广告开关）
        topBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
        }

        val backBtn = PlayerGlyphView(this, PlayerGlyphType.BACK).apply {
            contentDescription = "返回"
            layoutParams = LinearLayout.LayoutParams(dp(34), dp(34)).apply { marginEnd = dp(4) }
            setOnClickListener { handleBackAction() }
        }
        topBar.addView(backBtn)

        val titleCol = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                marginStart = dp(2)
                marginEnd = dp(8)
            }
        }
        titleText = TextView(this).apply {
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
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

        castBtn = PlayerGlyphView(this, PlayerGlyphType.TV_CAST).apply {
            contentDescription = "投屏"
            layoutParams = LinearLayout.LayoutParams(dp(34), dp(34)).apply { marginEnd = dp(6) }
            setOnClickListener { openCastDeviceSheet() }
        }
        topBar.addView(castBtn)

        adFilterBtn = makeVideoChip("去广告:开") {
            adFilterOn = !adFilterOn
            updateTopBadges()
            val keepSec = lastKnownPositionSec
            showHud(if (adFilterOn) "去广告：开" else "去广告：关")
            playEpisode(activeLineIdx, activeEpIdx, keepSec, notifyDanmaku = false)
        }.apply {
            (layoutParams as? LinearLayout.LayoutParams)?.marginEnd = 0
        }
        topBar.addView(adFilterBtn)
        topHeaderContainer.addView(topBar)
        controlsOverlay.addView(topHeaderContainer)

        // Left Lock Button (腾讯视频同款独立矢量挂锁图标，横屏仅靠左安全区显示，自动避开异形屏挖孔)
        lockBtn = PlayerGlyphView(this, PlayerGlyphType.UNLOCK).apply {
            contentDescription = "锁屏"
            background = pillBg(Color.argb(140, 18, 20, 24), 20, Color.argb(75, 255, 255, 255))
            layoutParams = FrameLayout.LayoutParams(
                dp(38),
                dp(38),
                Gravity.START or Gravity.CENTER_VERTICAL
            ).apply { marginStart = dp(22) }
            setOnClickListener {
                screenLocked = !screenLocked
                setGlyph(if (screenLocked) PlayerGlyphType.LOCK else PlayerGlyphType.UNLOCK)
                contentDescription = if (screenLocked) "解锁" else "锁屏"
                topHeaderContainer.visibility = if (screenLocked) View.GONE else View.VISIBLE
                bottomBar.visibility = if (screenLocked) View.GONE else View.VISIBLE
                if (!screenLocked && isFullscreen) {
                    refreshSystemStatusBar()
                }
                updateCenterPlayIndicator()
                showHud(if (screenLocked) "已锁屏" else "已解锁")
                scheduleAutoHide()
            }
        }
        controlsOverlay.addView(lockBtn)

        // Bottom Bar（对齐腾讯视频极简两行：第1行 播放+下一集+进度条+时间；第2行 左弹幕，右清晰度/倍速/选集或全屏）
        bottomBar = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = GradientDrawable(
                GradientDrawable.Orientation.BOTTOM_TOP,
                intArrayOf(Color.argb(225, 0, 0, 0), Color.TRANSPARENT)
            )
            setPadding(dp(10), dp(14), dp(10), dp(8))
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM
            )
        }

        // 第 1 行：播控与进度条行
        val progressRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        playPauseBtn = PlayPauseIconView(this, isCenterBadge = false).apply {
            layoutParams = LinearLayout.LayoutParams(dp(34), dp(32)).apply { marginEnd = dp(4) }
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
        nextEpBtn = PlayerGlyphView(this, PlayerGlyphType.NEXT).apply {
            contentDescription = "下一集"
            layoutParams = LinearLayout.LayoutParams(dp(34), dp(32)).apply { marginEnd = dp(4) }
            setOnClickListener {
                val curLine = lines.getOrNull(activeLineIdx)
                if (curLine != null && activeEpIdx + 1 < curLine.episodes.size) {
                    playEpisode(activeLineIdx, activeEpIdx + 1, 0.0, notifyDanmaku = true)
                } else {
                    showHud("已经是最后一集了")
                }
            }
        }
        seekBar = SeekBar(this).apply {
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                marginStart = dp(4)
                marginEnd = dp(6)
            }
            thumbTintList = android.content.res.ColorStateList.valueOf(Color.parseColor("#22c55e"))
            progressTintList = android.content.res.ColorStateList.valueOf(Color.parseColor("#16a34a"))
            setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
                override fun onProgressChanged(sb: SeekBar?, progress: Int, fromUser: Boolean) {
                    if (fromUser) {
                        val totalSec = ((exoPlayer?.duration ?: 0L).coerceAtLeast(0L)) / 1000L
                        timeCombinedText.text = "${formatTime(progress.toLong())} / ${formatTime(totalSec)}"
                    }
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
        timeCombinedText = TextView(this).apply {
            text = "00:00 / 00:00"
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f)
            typeface = Typeface.MONOSPACE
            maxLines = 1
        }
        progressRow.addView(playPauseBtn)
        progressRow.addView(nextEpBtn)
        progressRow.addView(seekBar)
        progressRow.addView(timeCombinedText)
        bottomBar.addView(progressRow)

        // 第 2 行：左弹幕设置，右高频功能（清晰度 · 倍速 · 选集 / 竖屏全屏）
        val actionBarContainer = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(4) }
        }

        danmakuToggleBtn = makeVideoChip("弹幕:开") { openDanmakuSheet() }
        val spacer = View(this).apply {
            layoutParams = LinearLayout.LayoutParams(0, 1, 1f)
        }
        qualityBtn = makeBottomTextAction("清晰度") { openQualitySheet() }
        speedBtn = makeBottomTextAction("倍速") { openSpeedSheet() }
        epDrawerBtn = makeBottomTextAction("选集") { openFullscreenEpisodeSheet() }
        fullscreenBtn = PlayerGlyphView(this, PlayerGlyphType.FULLSCREEN).apply {
            contentDescription = "全屏"
            layoutParams = LinearLayout.LayoutParams(dp(34), dp(30)).apply { marginStart = dp(4) }
            setOnClickListener { toggleFullscreen() }
        }

        actionBarContainer.addView(danmakuToggleBtn)
        actionBarContainer.addView(spacer)
        actionBarContainer.addView(qualityBtn)
        actionBarContainer.addView(speedBtn)
        actionBarContainer.addView(epDrawerBtn)
        actionBarContainer.addView(fullscreenBtn)
        bottomBar.addView(actionBarContainer)

        controlsOverlay.addView(bottomBar)
    }

    private fun makeBottomTextAction(label: String, onClick: () -> Unit): TextView {
        return TextView(this).apply {
            text = label
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
            typeface = Typeface.DEFAULT_BOLD
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            setPadding(dp(9), dp(5), dp(9), dp(5))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
            setOnClickListener { onClick() }
        }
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
        val offlineCacheBtn = TextView(this).apply {
            text = "缓存"
            setTextColor(colorBrand)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            typeface = Typeface.DEFAULT_BOLD
            setPadding(dp(12), dp(5), dp(12), dp(5))
            background = GradientDrawable().apply {
                cornerRadius = dp(14).toFloat()
                setColor(if (isDarkMode) Color.parseColor("#1A2E25") else Color.parseColor("#E8F5EE"))
                setStroke(dp(1), colorBrand)
            }
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { marginEnd = dp(8) }
            setOnClickListener { openOfflineCacheDialog() }
        }
        favToggleBtn = TextView(this).apply {
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            typeface = Typeface.DEFAULT_BOLD
            setPadding(dp(12), dp(5), dp(12), dp(5))
            setOnClickListener {
                isFavorited = !isFavorited
                updateFavButton()
                showBannerToast(if (isFavorited) "已加入追剧片单" else "已取消追剧")
            }
        }
        metaRow.addView(detailMetaView)
        metaRow.addView(offlineCacheBtn)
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
        buildBannerToastOverlay()
    }

    private fun buildBannerToastOverlay() {
        val toastCard = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            visibility = View.GONE
            elevation = dp(8).toFloat()
            setPadding(dp(14), dp(11), dp(14), dp(11))
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL
            ).apply {
                marginStart = dp(20)
                marginEnd = dp(20)
                bottomMargin = dp(24)
            }
        }
        val iconTv = TextView(this).apply {
            text = "✓"
            gravity = Gravity.CENTER
            textSize = 12f
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(Color.WHITE)
            layoutParams = LinearLayout.LayoutParams(dp(20), dp(20)).apply {
                marginEnd = dp(9)
            }
        }
        val msgTv = TextView(this).apply {
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            typeface = Typeface.create(Typeface.DEFAULT, Typeface.NORMAL)
            maxLines = 2
            ellipsize = TextUtils.TruncateAt.END
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }
        val actTv = TextView(this).apply {
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
            typeface = Typeface.DEFAULT_BOLD
            visibility = View.GONE
            setPadding(dp(10), dp(4), dp(6), dp(4))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { marginStart = dp(8) }
            setOnClickListener {
                mainHandler.removeCallbacks(hideBannerToastRunnable)
                toastCard.visibility = View.GONE
                bannerActionCallback?.invoke()
            }
        }
        toastCard.addView(iconTv)
        toastCard.addView(msgTv)
        toastCard.addView(actTv)
        rootLayout.addView(toastCard)

        bannerToastView = toastCard
        bannerIconView = iconTv
        bannerTextView = msgTv
        bannerActionView = actTv
    }

    private fun showBannerToast(
        message: String,
        isError: Boolean = false,
        actionText: String? = null,
        durationMs: Long = 3200L,
        onAction: (() -> Unit)? = null
    ) {
        mainHandler.post {
            val card = bannerToastView ?: return@post
            val iconTv = bannerIconView ?: return@post
            val msgTv = bannerTextView ?: return@post
            val actTv = bannerActionView ?: return@post

            val darkCard = isDarkMode || isFullscreen
            val cardBg = if (darkCard) Color.parseColor("#EE1E2328") else Color.parseColor("#FAFFFFFF")
            val strokeCol = if (darkCard) Color.parseColor("#3A4049") else Color.parseColor("#E2E8F0")
            val accentCol = if (isError) Color.parseColor("#F59E0B") else colorBrand

            card.background = GradientDrawable().apply {
                cornerRadius = dp(24).toFloat()
                setColor(cardBg)
                setStroke(dp(1), strokeCol)
            }
            iconTv.text = if (isError) "!" else "✓"
            iconTv.background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(accentCol)
            }
            msgTv.text = message
            msgTv.setTextColor(if (darkCard) Color.parseColor("#F3F4F6") else Color.parseColor("#18191C"))

            bannerActionCallback = onAction
            if (!actionText.isNullOrBlank() && onAction != null) {
                actTv.text = actionText
                actTv.setTextColor(colorBrand)
                actTv.background = GradientDrawable().apply {
                    cornerRadius = dp(14).toFloat()
                    setColor(if (darkCard) Color.parseColor("#1C3A2B") else Color.parseColor("#ECFDF5"))
                }
                actTv.setPadding(dp(10), dp(4), dp(10), dp(4))
                actTv.visibility = View.VISIBLE
            } else {
                actTv.visibility = View.GONE
            }

            val lp = card.layoutParams as? FrameLayout.LayoutParams
            if (lp != null) {
                lp.bottomMargin = max(navBarBottomPx, dp(16)) + dp(14)
                card.layoutParams = lp
            }

            mainHandler.removeCallbacks(hideBannerToastRunnable)
            card.animate().cancel()
            card.visibility = View.VISIBLE
            card.alpha = 0f
            card.translationY = dp(16).toFloat()
            card.animate()
                .alpha(1f)
                .translationY(0f)
                .setDuration(200)
                .start()
            mainHandler.postDelayed(hideBannerToastRunnable, durationMs)
        }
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
            statusHeaderBar.visibility = View.VISIBLE
            refreshSystemStatusBar()
            epDrawerBtn.visibility = View.VISIBLE
            nextEpBtn.visibility = View.VISIBLE
            fullscreenBtn.visibility = View.GONE
            applySystemBars(immersive = true)
        } else {
            screenLocked = false
            lockBtn.setGlyph(PlayerGlyphType.UNLOCK)
            lockBtn.contentDescription = "锁屏"
            lockBtn.visibility = View.GONE
            statusHeaderBar.visibility = View.GONE
            statusBarSpacer.visibility = View.VISIBLE
            detailSection.visibility = View.VISIBLE
            videoStageContainer.layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                computePortraitVideoHeight()
            )
            epDrawerBtn.visibility = View.GONE
            nextEpBtn.visibility = View.GONE
            fullscreenBtn.visibility = View.VISIBLE
            applySystemBars(immersive = false)
            mainHandler.postDelayed({ rebuildPortraitLinesAndEpisodes() }, 100)
        }
        applySafeInsetsToControls()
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
        ViewCompat.requestApplyInsets(rootLayout)
        applySafeInsetsToControls()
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
                val sourceId = lObj.optString("sourceId", "")
                val vodId = lObj.optString("vodId", "")
                val playFrom = lObj.optString("playFrom", "")
                val key = "$sourceId:$vodId:$playFrom"
                val rawMeasured = lObj.optDouble("measuredKbps", 0.0)
                val safeMeasured = if (rawMeasured.isFinite() && rawMeasured > 0.0) rawMeasured else 0.0
                val trackedMeasured = SharedNativeLineHealth.tracker.getMeasuredKbps(sourceId, eps.firstOrNull()?.url)
                val probedMeasured = probedKbpsByLineKey[key] ?: 0.0
                val finalMeasured = maxOf(safeMeasured, trackedMeasured, probedMeasured)
                val incomingHeight = lObj.optInt("detectedHeight", 0)
                val finalHeight = maxOf(incomingHeight, probedHeightByLineKey[key] ?: 0)
                parsed.add(
                    NativeLine(
                        sourceId = sourceId,
                        sourceName = cleanSourceName.ifBlank { "线路${i + 1}" },
                        vodId = vodId,
                        playFrom = playFrom,
                        qualityLabel = lObj.optString("qualityLabel", "高清"),
                        remarks = lObj.optString("remarks", ""),
                        latencyMs = lObj.optInt("latencyMs", 0),
                        kind = lObj.optString("kind", "maccms"),
                        needsSniff = lObj.optBoolean("needsSniff", false),
                        referer = lObj.optString("referer", ""),
                        episodes = eps,
                        measuredKbps = finalMeasured,
                        detectedHeight = finalHeight
                    )
                )
            }
        }
        return parsed
    }

    private fun loadPayloadAndStart(obj: JSONObject) {
        mediaKey = obj.optString("mediaKey", "")
        githubProxyPrefix = obj.optString("githubProxyPrefix", "").trim()
        mediaTitle = obj.optString("title", "CineBox")
        mediaPoster = obj.optString("poster", "")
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

        val skipObj = obj.optJSONObject("skipConfig")
        skipIntroSec = skipObj?.optInt("introSec", 0) ?: 0
        skipOutroSec = skipObj?.optInt("outroSec", 0) ?: 0

        danmakuView.isDanmakuEnabled = obj.optBoolean("danmakuEnabled", true)
        danmakuView.opacity = obj.optDouble("danmakuOpacity", 0.85).toFloat().coerceIn(0.10f, 1.0f)
        danmakuView.fontSizeSp = obj.optDouble("danmakuFontSize", 18.0).toFloat().coerceIn(12f, 28f)
        val areaPct = obj.optInt("danmakuAreaPercent", 75).coerceIn(25, 100)
        danmakuView.displayAreaRatio = areaPct / 100f
        danmakuView.lineHeightScale = obj.optDouble("danmakuLineHeight", 1.35).toFloat().coerceIn(1.1f, 2.0f)
        val rawSpeed = obj.optDouble("danmakuSpeed", 1.0).toFloat()
        danmakuView.speedFactor = if (rawSpeed > 3f) 1.0f else rawSpeed.coerceIn(0.6f, 1.6f)
        danmakuView.showTop = obj.optBoolean("danmakuShowTop", true)
        danmakuView.showBottom = obj.optBoolean("danmakuShowBottom", true)
        danmakuView.showScroll = obj.optBoolean("danmakuShowScroll", true)
        danmakuView.colorEnabled = obj.optBoolean("danmakuColorEnabled", true)
        danmakuView.offsetSec = obj.optDouble("danmakuOffsetSec", 0.0).toFloat()

        val dmArr = obj.optJSONArray("danmakuItems")
        if (dmArr != null && dmArr.length() > 0) {
            lastDanmakuItemsJson = dmArr.toString()
            danmakuView.setItemsFromJson(lastDanmakuItemsJson)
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
            stallDetector.reset()
            lastObservedThroughputSeq = LocalStreamProxyServer.getRuntimeStats().sampleSeq
            if (currentPlayableUrl.isNotBlank()) {
                lastNotifiedEpSignature = "${activeEpIdx}:${curEp?.name.orEmpty()}"
                startMediaUrl(currentPlayableUrl, currentReferer, pendingSeekSec)
                scheduleBackgroundLineProbes()
            } else {
                playEpisode(activeLineIdx, activeEpIdx, pendingSeekSec, notifyDanmaku = true)
            }
        } else if (isLoadingLines) {
            showLoading("加载线路中...")
        } else {
            showHud("暂无线路")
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
                showHud("暂无线路")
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

        // 3. 仅当用户未手动选线、尚未起播且当前线路缺目标集时升级，严禁播放中途静默切线
        if (done && !userManuallySwitchedLine && !hasRenderedCurrentSessionFrame && canAutoStartPlayback()) {
            val targetEp = desiredEpisodeName.ifBlank { currentEpName }
            val currentHasTarget = targetEp.isBlank() ||
                NativeEpisodeMatcher.matchEpisodeIndex(lines.getOrNull(activeLineIdx), targetEp, currentLen) >= 0
            if (!currentHasTarget) {
                val decision = NativeEpisodeMatcher.pickBestAutoSwitchTarget(
                    lines = lines,
                    currentLineKey = currentLineKey,
                    targetEpName = targetEp,
                    currentLineLength = currentLen,
                    failedIndices = failedLineIndices
                )
                if (decision != null) {
                    val keepSec = pendingResumeSecForMissingEp
                    pendingResumeSecForMissingEp = 0.0
                    playEpisode(decision.lineIndex, decision.episodeIndex, keepSec, notifyDanmaku = true)
                }
            }
        }

        if (done) {
            scheduleBackgroundLineProbes()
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

    private fun cleanLineNameAt(index: Int): String {
        val names = NativeLineDisplay.buildCleanNames(lines)
        return names.getOrNull(index) ?: lines.getOrNull(index)?.sourceName.orEmpty()
    }

    private fun notifyDanmakuSettingsChanged() {
        val areaPct = (danmakuView.displayAreaRatio * 100f).toInt().coerceIn(25, 100)
        val patch = JSObject().apply {
            put("danmakuEnabled", danmakuView.isDanmakuEnabled)
            put("danmakuOpacity", (danmakuView.opacity * 100).toInt() / 100.0)
            put("danmakuFontSize", danmakuView.fontSizeSp.toInt())
            put("danmakuAreaPercent", areaPct)
            put("danmakuMarginBottom", "${(100 - areaPct).coerceAtLeast(0)}%")
            put("danmakuLineHeight", (danmakuView.lineHeightScale * 100).toInt() / 100.0)
            put("danmakuSpeed", (danmakuView.speedFactor * 100).toInt() / 100.0)
            put("danmakuShowTop", danmakuView.showTop)
            put("danmakuShowBottom", danmakuView.showBottom)
            put("danmakuShowScroll", danmakuView.showScroll)
            put("danmakuColorEnabled", danmakuView.colorEnabled)
        }
        CinePlayerPlugin.emitDanmakuSettingsChanged(patch)
    }

    private fun rebuildPortraitLinesAndEpisodes() {
        val curLine = lines.getOrNull(activeLineIdx)
        val curEp = curLine?.episodes?.getOrNull(activeEpIdx)
        val curLen = curLine?.episodes?.size ?: 0
        val cleanNames = NativeLineDisplay.buildCleanNames(lines)

        linesHeaderLabel.text = "播放线路 (${lines.size})"
        linesStatusBadge.text = if (isLoadingLines) "后台持续补源中..." else ""

        // 1. 单行横向线路胶囊：严格展示 源名 · 集数 · 下载速度 · 延迟；含当前集靠前，缺当前集排末尾置灰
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
                val cleanName = cleanNames.getOrNull(item.originalIndex) ?: item.line.sourceName
                val kbps = maxOf(probedKbpsByLineKey[item.line.lineKey] ?: 0.0, item.line.measuredKbps)
                val label = NativeLineDisplay.formatLineRow(
                    cleanName = cleanName,
                    episodeCount = item.line.episodes.size,
                    measuredKbps = kbps,
                    latencyMs = item.line.latencyMs,
                    missingCurrentEp = !item.hasCurrentEpisode
                )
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

        // 2. 单行横向选集：常规短集号保持紧凑方格，长标题综艺自动切换为完整宽卡片（不截断）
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
            val isLongList = NativeLineDisplay.isLongEpisodeList(curLine.episodes)
            val rem = curLine.remarks.takeIf { it.isNotBlank() }?.let { " · $it" } ?: ""
            episodesHeaderLabel.text = "选集$rem"
            episodesAllBtn.text = "共 ${curLine.episodes.size} 集 · 全部 >"
            var activeEpView: View? = null
            curLine.episodes.forEachIndexed { idx, ep ->
                val isCur = idx == activeEpIdx
                val epLabel = NativeEpisodeMatcher.shortEpisodeLabel(ep.name, idx, allowFullText = isLongList)
                val box = TextView(this).apply {
                    text = epLabel
                    gravity = if (isLongList) Gravity.CENTER_VERTICAL or Gravity.START else Gravity.CENTER
                    maxLines = if (isLongList) 2 else 1
                    ellipsize = TextUtils.TruncateAt.END
                    minWidth = if (isLongList) dp(104) else dp(48)
                    if (isLongList) maxWidth = dp(188)
                    setTextSize(TypedValue.COMPLEX_UNIT_SP, if (isLongList) 12f else 13f)
                    typeface = if (isCur) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
                    setTextColor(if (isCur) colorBrandSoftText else colorText)
                    background = if (isCur) {
                        pillBg(colorBrandSoft, 10, colorBrand, strokeDp = 1)
                    } else {
                        pillBg(colorCard, 10, colorBorder)
                    }
                    setPadding(dp(11), dp(8), dp(11), dp(8))
                    layoutParams = LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.WRAP_CONTENT,
                        if (isLongList) dp(48) else dp(42)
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

        val targetClean = cleanLineNameAt(targetLineIdx)
        if (matchedEpIdx >= 0) {
            val keepSec = lastKnownPositionSec
            desiredEpisodeName = targetLine.episodes[matchedEpIdx].name
            pendingResumeSecForMissingEp = 0.0
            playEpisode(targetLineIdx, matchedEpIdx, keepSec, notifyDanmaku = false)
            showHud("已无缝切至 $targetClean")
        } else {
            val fallbackEpIdx = (targetLine.episodes.size - 1).coerceAtLeast(0)
            val fallbackEp = targetLine.episodes[fallbackEpIdx]
            desiredEpisodeName = fallbackEp.name
            pendingResumeSecForMissingEp = 0.0
            playEpisode(targetLineIdx, fallbackEpIdx, 0.0, notifyDanmaku = true)
            showBannerToast("「$targetClean」暂缺 ${curEp?.name ?: "当前集"}，已切至 ${fallbackEp.name}")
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
                30_000,
                120_000,
                1_500,
                6_000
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
                                showLoading("缓冲中...")
                                if (canAutoStartPlayback() && player.playWhenReady && !isCasting) {
                                    val trigger = stallDetector.onBufferingStart()
                                    if (trigger != null) {
                                        handleStallTriggered(trigger)
                                    }
                                }
                            }
                            Player.STATE_READY -> {
                                hasRenderedCurrentSessionFrame = true
                                hideLoading()
                                stallDetector.onPlaying()
                                hideSlowBufferBanner()
                                if (pendingSeekSec > 3.0) {
                                    player.seekTo((pendingSeekSec * 1000).toLong())
                                    danmakuView.seekTo(pendingSeekSec)
                                    pendingSeekSec = 0.0
                                    skipIntroApplied = true
                                } else if (!skipIntroApplied && skipIntroSec > 0 && player.duration > (skipIntroSec + 10) * 1000L) {
                                    player.seekTo(skipIntroSec * 1000L)
                                    danmakuView.seekTo(skipIntroSec.toDouble())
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
                            stallDetector.onPlaying()
                            hideSlowBufferBanner()
                            LocalStreamProxyServer.setPausedStealMode(false)
                        } else if (!player.playWhenReady) {
                            stallDetector.onPaused()
                            hideSlowBufferBanner()
                            // 仅前台手动暂停且未投屏时触发 Wi-Fi 暂停偷缓冲
                            LocalStreamProxyServer.setPausedStealMode(isInForeground && !isCasting)
                        }
                        updatePlayButton()
                    }

                    override fun onTracksChanged(tracks: Tracks) {
                        extractHlsQualities(tracks)
                    }

                    override fun onVideoSizeChanged(videoSize: VideoSize) {
                        val h = videoSize.height
                        if (h > 0) {
                            val curLine = lines.getOrNull(activeLineIdx)
                            if (curLine != null) {
                                probedHeightByLineKey[curLine.lineKey] = h
                                if (curLine.detectedHeight != h) {
                                    lines = lines.mapIndexed { i, ln ->
                                        if (i == activeLineIdx) ln.copy(detectedHeight = h) else ln
                                    }
                                }
                            }
                            qualityBtn.text = VideoResolutionParser.heightToLabel(h).ifEmpty { "高清" }
                        }
                    }

                    override fun onPlayerError(error: PlaybackException) {
                        hideLoading()
                        clearStallWatcher()
                        if (!canAutoStartPlayback()) return
                        failedLineIndices.add(activeLineIdx)
                        val curLine = lines.getOrNull(activeLineIdx)
                        SharedNativeLineHealth.tracker.markSlow(curLine?.sourceId, currentRawMediaUrl)
                        val curEpName = curLine?.episodes?.getOrNull(activeEpIdx)?.name
                        val fallback = SharedNativeLineHealth.tracker.pickBestFastCandidate(
                            lines = lines,
                            activeLineIdx = activeLineIdx,
                            currentEpName = curEpName,
                            currentLineLength = curLine?.episodes?.size ?: 0,
                            excludedIndices = failedLineIndices,
                            probedByLineKey = probedKbpsByLineKey
                        ) ?: NativeEpisodeMatcher.pickFallbackLineForError(
                            lines = lines,
                            currentLineIdx = activeLineIdx,
                            currentEpName = curEpName,
                            currentLineLength = curLine?.episodes?.size ?: 0,
                            failedIndices = failedLineIndices
                        )
                        val canSilentFallback = autoSwitchOnError && !userManuallySwitchedLine && !hasRenderedCurrentSessionFrame
                        if (fallback != null && canSilentFallback) {
                            playEpisode(fallback.lineIndex, fallback.episodeIndex, lastKnownPositionSec, notifyDanmaku = false)
                        } else if (fallback != null) {
                            slowBufferTargetLineIdx = fallback.lineIndex
                            slowBufferTargetEpIdx = fallback.episodeIndex
                            slowBufferBanner.text = "当前线路失败 · 点此切至 ${cleanLineNameAt(fallback.lineIndex)}"
                            slowBufferBanner.visibility = View.VISIBLE
                            showHud("当前线路异常，可点击提示切源")
                        } else {
                            showHud("播放失败（${error.errorCodeName}），请手动切源")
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
                        val label = VideoResolutionParser.heightToLabel(h).ifEmpty { "${h}P" }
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
            val curLine = lines.getOrNull(activeLineIdx)
            if (curLine != null) {
                probedHeightByLineKey[curLine.lineKey] = activeFmt.height
                if (curLine.detectedHeight != activeFmt.height) {
                    lines = lines.mapIndexed { i, ln ->
                        if (i == activeLineIdx) ln.copy(detectedHeight = activeFmt.height) else ln
                    }
                }
            }
            qualityBtn.text = VideoResolutionParser.heightToLabel(activeFmt.height).ifEmpty { "高清" }
        }
    }

    private fun playEpisode(lineIdx: Int, epIdx: Int, seekSec: Double, notifyDanmaku: Boolean) {
        val line = lines.getOrNull(lineIdx) ?: return
        val safeEpIdx = epIdx.coerceIn(0, max(0, line.episodes.size - 1))
        val ep = line.episodes.getOrNull(safeEpIdx) ?: return

        val prevEpName = lines.getOrNull(activeLineIdx)?.episodes?.getOrNull(activeEpIdx)?.name.orEmpty()
        val isEpisodeChanged = notifyDanmaku || (prevEpName.isNotEmpty() && prevEpName != ep.name)
        if (isEpisodeChanged) {
            stalledLineIndices.clear()
            failedLineIndices.clear()
        }

        clearStallWatcher()
        LocalStreamProxyServer.clearPrefetchCache()
        lastObservedThroughputSeq = LocalStreamProxyServer.getRuntimeStats().sampleSeq
        activeLineIdx = lineIdx
        activeEpIdx = safeEpIdx
        pendingSeekSec = seekSec
        skipIntroApplied = false
        skipOutroTriggered = false
        hlsTracks = emptyList()
        activeTrackHeight = -1
        updateTopBadges()
        rebuildPortraitLinesAndEpisodes()
        scheduleBackgroundLineProbes()

        val sig = "$safeEpIdx:${ep.name}"
        // 全局离线优先：若该集已完整缓存在本地，直接零流量秒播本地流与本地弹幕
        val offlineHit = if (mediaKey.isNotBlank()) {
            OfflineDownloadEngine.findCompletedVideoEpisode(mediaKey, safeEpIdx)
        } else null
        if (offlineHit != null) {
            if (!offlineHit.danmakuJson.isNullOrBlank()) {
                lastDanmakuItemsJson = offlineHit.danmakuJson
                danmakuView.setItemsFromJson(offlineHit.danmakuJson)
                updateDanmakuBadge()
            } else if (notifyDanmaku && sig != lastNotifiedEpSignature) {
                lastNotifiedEpSignature = sig
                danmakuView.setItemsFromJson("[]")
                updateDanmakuBadge()
            }
            currentRawMediaUrl = offlineHit.localPlayUrl
            startMediaUrl(offlineHit.localPlayUrl, "", seekSec)
            showBannerToast("已优先加载本地离线缓存")
            return
        }

        if (notifyDanmaku && sig != lastNotifiedEpSignature) {
            lastNotifiedEpSignature = sig
            danmakuView.setItemsFromJson("[]")
            updateDanmakuBadge()
            CinePlayerPlugin.emitEpisodeChanged(lineIdx, safeEpIdx, ep.name)
        }

        val ref = ep.referer.ifBlank { line.referer }
        if (ep.needsSniff || line.needsSniff) {
            showLoading("解析中...")
            AndroidStreamSniffer.sniff(this, ep.url, ref, 13000L) { streamUrl, finalRef, err ->
                if (isFinishing || isDestroyed) return@sniff
                if (!streamUrl.isNullOrBlank()) {
                    currentRawMediaUrl = streamUrl
                    startMediaUrl(wrapViaLocalProxy(streamUrl, finalRef), finalRef, seekSec)
                } else {
                    hideLoading()
                    if (!canAutoStartPlayback()) return@sniff
                    failedLineIndices.add(activeLineIdx)
                    val fallback = NativeEpisodeMatcher.pickFallbackLineForError(
                        lines = lines,
                        currentLineIdx = activeLineIdx,
                        currentEpName = ep.name,
                        currentLineLength = line.episodes.size,
                        failedIndices = failedLineIndices
                    )
                    val canSilentFallback = autoSwitchOnError && !userManuallySwitchedLine && !hasRenderedCurrentSessionFrame
                    if (fallback != null && canSilentFallback) {
                        playEpisode(fallback.lineIndex, fallback.episodeIndex, seekSec, notifyDanmaku = false)
                    } else if (fallback != null) {
                        slowBufferTargetLineIdx = fallback.lineIndex
                        slowBufferTargetEpIdx = fallback.episodeIndex
                        slowBufferBanner.text = "解析超时 · 点此切至 ${cleanLineNameAt(fallback.lineIndex)}"
                        slowBufferBanner.visibility = View.VISIBLE
                        showHud(err ?: "解析超时，请点击提示或手动切源")
                    } else {
                        showHud(err ?: "解析超时，请切换线路")
                    }
                }
            }
        } else {
            currentRawMediaUrl = ep.url
            startMediaUrl(wrapViaLocalProxy(ep.url, ref), ref, seekSec)
        }
    }

    private fun normalizeEpLabelNative(raw: String): String {
        return raw.trim().lowercase().replace(Regex("[\\s\\-_·•|丨/\\\\()（）【】\\[\\]「」『』《》:：,，.。!！?？~～]"), "")
    }

    private fun extractEpTokenNative(raw: String): Pair<String?, Int?> {
        val dateMatch = Regex("(20\\d{2})[-./年]?(\\d{2})[-./月]?(\\d{2})").find(raw)
        if (dateMatch != null) {
            return Pair("${dateMatch.groupValues[1]}${dateMatch.groupValues[2]}${dateMatch.groupValues[3]}", null)
        }
        val epMatch = Regex("(?:第\\s*0*(\\d{1,4})\\s*[集话期回季]?|(?:ep|e)\\s*0*(\\d{1,4})\\b|^\\s*0*(\\d{1,4})\\s*[集话期回]?$)", RegexOption.IGNORE_CASE).find(raw)
        if (epMatch != null) {
            val s = epMatch.groupValues[1].ifBlank { epMatch.groupValues[2].ifBlank { epMatch.groupValues[3] } }
            return Pair(null, s.toIntOrNull())
        }
        val cleaned = raw.replace(Regex("\\b(2160|1080|720|480|360)p?\\b", RegexOption.IGNORE_CASE), "")
        val numMatch = Regex("\\b0*(\\d{1,4})\\b").find(cleaned)
        return Pair(null, numMatch?.groupValues?.get(1)?.toIntOrNull())
    }

    private fun buildFallbackSourcesJson(
        targetEpName: String,
        targetEpIdx: Int,
        excludeSourceId: String
    ): JSONArray {
        val list = ArrayList<Pair<Int, JSONObject>>()
        val normTarget = normalizeEpLabelNative(targetEpName)
        val targetToken = extractEpTokenNative(targetEpName)
        val previewRe = Regex("(预告|先导|花絮|彩蛋|特辑|片花|MV|pv|trailer)", RegexOption.IGNORE_CASE)
        val targetIsPreview = previewRe.containsMatchIn(targetEpName)
        val seen = HashSet<String>()

        lines.forEachIndexed { lIdx, ln ->
            if (ln.episodes.isEmpty()) return@forEachIndexed
            if (ln.sourceId == excludeSourceId) return@forEachIndexed

            var matchedIdx = -1
            var matchQuality = "fallback"

            // Level 1: 标准化精确匹配
            if (normTarget.isNotBlank()) {
                val exact = ln.episodes.indexOfFirst { normalizeEpLabelNative(it.name) == normTarget }
                if (exact >= 0) {
                    matchedIdx = exact
                    matchQuality = "exact"
                }
            }
            // Level 2: 日期/集号匹配
            if (matchedIdx < 0 && (targetToken.first != null || targetToken.second != null)) {
                val byToken = ln.episodes.indexOfFirst { ep ->
                    if (previewRe.containsMatchIn(ep.name) != targetIsPreview) return@indexOfFirst false
                    val tok = extractEpTokenNative(ep.name)
                    if (targetToken.first != null) tok.first == targetToken.first
                    else tok.second != null && tok.second == targetToken.second
                }
                if (byToken >= 0) {
                    matchedIdx = byToken
                    matchQuality = "token"
                }
            }
            // Level 3: 单集电影或同下标跳过预告
            if (matchedIdx < 0) {
                if (ln.episodes.size == 1 && targetEpIdx == 0) {
                    matchedIdx = 0
                    matchQuality = "token"
                } else if (targetEpIdx in ln.episodes.indices) {
                    val direct = ln.episodes[targetEpIdx]
                    if (!targetIsPreview && previewRe.containsMatchIn(direct.name)) {
                        val nonPrev = ln.episodes.indices.filter { !previewRe.containsMatchIn(ln.episodes[it].name) }
                        if (targetEpIdx in nonPrev.indices) matchedIdx = nonPrev[targetEpIdx]
                    } else {
                        matchedIdx = targetEpIdx
                    }
                }
            }

            if (matchedIdx < 0) return@forEachIndexed
            val ep = ln.episodes[matchedIdx]
            if (ep.url.isBlank()) return@forEachIndexed
            val dedupe = "${ln.sourceId}::${ep.url}"
            if (!seen.add(dedupe)) return@forEachIndexed

            val isWeb = ln.kind == "web" || ln.needsSniff || ep.needsSniff
            val qRank = when (matchQuality) {
                "exact" -> 0
                "token" -> 1
                else -> 2
            }
            val sortKey = (if (isWeb) 10 else 0) + qRank
            val obj = JSONObject().apply {
                put("sourceId", ln.sourceId)
                put("sourceName", cleanLineNameAt(lIdx))
                put("sourceType", if (isWeb) "web" else "api")
                put("episodeIndex", matchedIdx)
                put("episodeName", ep.name.ifBlank { targetEpName })
                put("episodeUrl", ep.url)
                put("needsSniff", ep.needsSniff || ln.needsSniff)
                put("requiresProxy", false)
                put("referer", ep.referer.ifBlank { ln.referer })
                put("matchQuality", matchQuality)
            }
            list.add(Pair(sortKey, obj))
        }

        list.sortBy { it.first }
        val out = JSONArray()
        for (item in list.take(24)) {
            out.put(item.second)
        }
        return out
    }

    private fun showBrandedCellularDialog(
        count: Int,
        onOnce: () -> Unit,
        onAlways: () -> Unit
    ) {
        val dlg = Dialog(this)
        dlg.requestWindowFeature(Window.FEATURE_NO_TITLE)
        val useDark = isDarkMode || isFullscreen
        val cardBg = if (useDark) Color.parseColor("#1D2025") else Color.parseColor("#FFFFFF")
        val textMain = if (useDark) Color.parseColor("#F3F4F6") else Color.parseColor("#18191C")
        val textSub = if (useDark) Color.parseColor("#9CA3AF") else Color.parseColor("#6B7280")
        val subtleBg = if (useDark) Color.parseColor("#2A2E35") else Color.parseColor("#F3F4F6")

        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(20), dp(20), dp(18))
            background = GradientDrawable().apply {
                cornerRadius = dp(22).toFloat()
                setColor(cardBg)
                setStroke(dp(1), colorBorder)
            }
        }

        val headerRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val badge = TextView(this).apply {
            text = "!"
            gravity = Gravity.CENTER
            textSize = 15f
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(Color.parseColor("#F59E0B"))
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(if (useDark) Color.parseColor("#3B2B11") else Color.parseColor("#FEF3C7"))
            }
            layoutParams = LinearLayout.LayoutParams(dp(34), dp(34)).apply { marginEnd = dp(12) }
        }
        val titleTv = TextView(this).apply {
            text = "当前未连接 Wi-Fi"
            setTextColor(textMain)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
            typeface = Typeface.DEFAULT_BOLD
        }
        headerRow.addView(badge)
        headerRow.addView(titleTv)
        card.addView(headerRow)

        val msgTv = TextView(this).apply {
            text = "你正在使用移动网络，继续缓存 $count 集影视将消耗移动流量，是否继续下载？"
            setTextColor(textSub)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13.5f)
            setLineSpacing(dp(4).toFloat(), 1f)
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply {
                topMargin = dp(12)
                bottomMargin = dp(18)
            }
        }
        card.addView(msgTv)

        val primaryBtn = TextView(this).apply {
            text = "本次使用流量下载"
            gravity = Gravity.CENTER
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            typeface = Typeface.DEFAULT_BOLD
            setPadding(dp(16), dp(12), dp(16), dp(12))
            background = GradientDrawable().apply {
                cornerRadius = dp(14).toFloat()
                setColor(colorBrand)
            }
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
            setOnClickListener {
                dlg.dismiss()
                onOnce()
            }
        }
        card.addView(primaryBtn)

        val alwaysBtn = TextView(this).apply {
            text = "始终允许流量下载并继续"
            gravity = Gravity.CENTER
            setTextColor(colorBrand)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13.5f)
            typeface = Typeface.DEFAULT_BOLD
            setPadding(dp(16), dp(11), dp(16), dp(11))
            background = GradientDrawable().apply {
                cornerRadius = dp(14).toFloat()
                setColor(colorBrandSoft)
            }
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(8) }
            setOnClickListener {
                dlg.dismiss()
                onAlways()
            }
        }
        card.addView(alwaysBtn)

        val cancelBtn = TextView(this).apply {
            text = "取消"
            gravity = Gravity.CENTER
            setTextColor(textSub)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13.5f)
            setPadding(dp(16), dp(11), dp(16), dp(11))
            background = GradientDrawable().apply {
                cornerRadius = dp(14).toFloat()
                setColor(subtleBg)
            }
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(8) }
            setOnClickListener { dlg.dismiss() }
        }
        card.addView(cancelBtn)

        dlg.setContentView(card)
        dlg.window?.apply {
            setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
            val widthPx = (resources.displayMetrics.widthPixels * 0.86f).toInt().coerceAtMost(dp(380))
            setLayout(widthPx, ViewGroup.LayoutParams.WRAP_CONTENT)
            setGravity(Gravity.CENTER)
        }
        dlg.show()
    }

    private fun openOfflineCacheDialog() {
        if (lines.isEmpty()) {
            showBannerToast("线路尚未加载完成，请稍后再试", isError = true)
            return
        }
        // 默认优先选中直连采集源（若当前正在播直连源则沿用当前源，否则优先推荐最快直连采集源）
        var selectedLineIdx = activeLineIdx.coerceIn(0, lines.lastIndex)
        if (lines[selectedLineIdx].needsSniff || lines[selectedLineIdx].kind == "web") {
            val directIdx = lines.indexOfFirst { !it.needsSniff && it.kind != "web" && it.episodes.isNotEmpty() }
            if (directIdx >= 0) selectedLineIdx = directIdx
        }

        val epStatusMap = OfflineDownloadEngine.getVideoEpisodeStatuses(mediaKey)
        val selectedEpIndices = LinkedHashSet<Int>()
        val useDark = isDarkMode || isFullscreen
        val sheetBg = if (useDark) Color.parseColor("#181B20") else Color.parseColor("#FFFFFF")
        val chipBgIdle = if (useDark) Color.parseColor("#252930") else Color.parseColor("#F3F4F6")
        val textMain = if (useDark) Color.parseColor("#F3F4F6") else Color.parseColor("#18191C")
        val textSub = if (useDark) Color.parseColor("#9CA3AF") else Color.parseColor("#6B7280")
        val dividerCol = if (useDark) Color.parseColor("#2B3038") else Color.parseColor("#EDF0F3")

        val dialog = Dialog(this)
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE)

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = GradientDrawable().apply {
                setColor(sheetBg)
                cornerRadii = floatArrayOf(
                    dp(22).toFloat(), dp(22).toFloat(),
                    dp(22).toFloat(), dp(22).toFloat(),
                    0f, 0f, 0f, 0f
                )
            }
            setPadding(0, dp(10), 0, max(navBarBottomPx, dp(10)))
        }

        // 顶部拖拽小横条
        val dragHandle = View(this).apply {
            background = GradientDrawable().apply {
                cornerRadius = dp(3).toFloat()
                setColor(if (useDark) Color.parseColor("#3F4652") else Color.parseColor("#D1D5DB"))
            }
            layoutParams = LinearLayout.LayoutParams(dp(36), dp(4)).apply {
                gravity = Gravity.CENTER_HORIZONTAL
                bottomMargin = dp(10)
            }
        }
        root.addView(dragHandle)

        // 顶部标题栏
        val header = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(18), dp(2), dp(14), dp(10))
        }
        val titleCol = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }
        val titleTv = TextView(this).apply {
            text = "离线缓存 · $mediaTitle"
            setTextColor(textMain)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 15.5f)
            typeface = Typeface.DEFAULT_BOLD
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
        }
        val subTv = TextView(this).apply {
            text = "优先推荐直连线路，断网秒播且自动保存弹幕"
            setTextColor(textSub)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f)
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(2) }
        }
        titleCol.addView(titleTv)
        titleCol.addView(subTv)

        val closeBtn = TextView(this).apply {
            text = "✕"
            gravity = Gravity.CENTER
            setTextColor(textSub)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(chipBgIdle)
            }
            layoutParams = LinearLayout.LayoutParams(dp(30), dp(30)).apply { marginStart = dp(10) }
            setOnClickListener { dialog.dismiss() }
        }
        header.addView(titleCol)
        header.addView(closeBtn)
        root.addView(header)

        // 线路选择区
        val lineLabel = TextView(this).apply {
            text = "选择缓存线路（可左右滑动）"
            setTextColor(textSub)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f)
            setPadding(dp(18), dp(2), dp(18), dp(6))
        }
        root.addView(lineLabel)

        val lineChipsScroll = HorizontalScrollView(this).apply {
            isHorizontalScrollBarEnabled = false
            setPadding(dp(18), 0, dp(18), dp(10))
            clipToPadding = false
        }
        val lineChipsRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        lineChipsScroll.addView(lineChipsRow)
        root.addView(lineChipsScroll)

        // 分割线
        root.addView(View(this).apply {
            setBackgroundColor(dividerCol)
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1))
        })

        // 剧集列表滚动区（自适应高度）
        val epListContainer = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(18), dp(12), dp(18), dp(12))
        }
        val epScroll = ScrollView(this).apply {
            isVerticalScrollBarEnabled = true
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                0,
                1f
            )
        }
        epScroll.addView(epListContainer)
        root.addView(epScroll)

        // 底部吸底操作栏
        root.addView(View(this).apply {
            setBackgroundColor(dividerCol)
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1))
        })
        val actionBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(18), dp(12), dp(18), dp(6))
        }
        val selectAllBtn = TextView(this).apply {
            text = "全选未缓存"
            setTextColor(colorBrand)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            typeface = Typeface.DEFAULT_BOLD
            gravity = Gravity.CENTER
            setPadding(dp(14), dp(10), dp(14), dp(10))
            background = GradientDrawable().apply {
                cornerRadius = dp(14).toFloat()
                setColor(colorBrandSoft)
            }
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { marginEnd = dp(12) }
        }
        val startBtn = TextView(this).apply {
            text = "请选择要缓存的集数"
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13.5f)
            typeface = Typeface.DEFAULT_BOLD
            gravity = Gravity.CENTER
            setPadding(dp(18), dp(11), dp(18), dp(11))
            background = GradientDrawable().apply {
                cornerRadius = dp(14).toFloat()
                setColor(colorBrand)
            }
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }
        actionBar.addView(selectAllBtn)
        actionBar.addView(startBtn)
        root.addView(actionBar)

        val chipViews = HashMap<Int, Pair<TextView, () -> Unit>>()

        fun updateStartText() {
            val n = selectedEpIndices.size
            startBtn.text = if (n == 0) "请选择要缓存的集数" else "开始缓存 ($n 集)"
            startBtn.alpha = if (n == 0) 0.5f else 1f
        }

        fun pickSmartCols(eps: List<NativeEpisode>): Int {
            if (eps.isEmpty()) return 3
            val sample = eps.take(18)
            val maxLen = sample.maxOfOrNull { it.name.length } ?: 0
            val avgLen = sample.map { it.name.length }.average()
            return when {
                maxLen >= 8 || avgLen >= 5.8 -> 2
                avgLen <= 3.2 && maxLen <= 5 -> 4
                else -> 3
            }
        }

        fun rebuildEpisodeRows() {
            epListContainer.removeAllViews()
            chipViews.clear()
            selectedEpIndices.clear()
            val curLine = lines.getOrNull(selectedLineIdx) ?: return
            val eps = curLine.episodes
            val cols = pickSmartCols(eps)
            var row: LinearLayout? = null
            eps.forEachIndexed { idx, ep ->
                if (idx % cols == 0) {
                    row = LinearLayout(this).apply {
                        orientation = LinearLayout.HORIZONTAL
                        layoutParams = LinearLayout.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT,
                            ViewGroup.LayoutParams.WRAP_CONTENT
                        ).apply { bottomMargin = dp(8) }
                    }
                    epListContainer.addView(row)
                }
                val st = epStatusMap[idx]
                val isDone = st == "completed"
                val isBusy = st == "downloading" || st == "queued" || st == "resolving"
                val chip = TextView(this).apply {
                    text = when {
                        isDone -> "✓ ${ep.name}"
                        isBusy -> "↓ ${ep.name}"
                        else -> ep.name
                    }
                    maxLines = 1
                    ellipsize = TextUtils.TruncateAt.END
                    gravity = Gravity.CENTER
                    setTextSize(TypedValue.COMPLEX_UNIT_SP, if (cols == 2) 12.5f else 12f)
                    setPadding(dp(10), dp(11), dp(10), dp(11))
                    layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                        marginEnd = if (idx % cols < cols - 1) dp(8) else 0
                    }
                }
                val styleChip: () -> Unit = {
                    val chosen = selectedEpIndices.contains(idx)
                    chip.setTextColor(
                        when {
                            isDone -> colorBrand
                            isBusy -> Color.parseColor("#D97706")
                            chosen -> Color.WHITE
                            else -> textMain
                        }
                    )
                    chip.typeface = if (chosen || isDone) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
                    chip.background = GradientDrawable().apply {
                        cornerRadius = dp(12).toFloat()
                        setColor(
                            when {
                                chosen -> colorBrand
                                isDone -> colorBrandSoft
                                isBusy -> if (useDark) Color.parseColor("#352812") else Color.parseColor("#FEF3C7")
                                else -> chipBgIdle
                            }
                        )
                        if (chosen) {
                            setStroke(dp(1), colorBrand)
                        } else if (!isDone && !isBusy) {
                            setStroke(dp(1), dividerCol)
                        }
                    }
                }
                styleChip()
                chipViews[idx] = Pair(chip, styleChip)
                if (!isDone && !isBusy) {
                    chip.setOnClickListener {
                        if (selectedEpIndices.contains(idx)) selectedEpIndices.remove(idx)
                        else selectedEpIndices.add(idx)
                        styleChip()
                        updateStartText()
                    }
                }
                row?.addView(chip)
            }
            val rem = eps.size % cols
            if (rem != 0) {
                for (k in 0 until (cols - rem)) {
                    row?.addView(View(this).apply {
                        layoutParams = LinearLayout.LayoutParams(0, 1, 1f).apply {
                            marginEnd = if (k < cols - rem - 1) dp(8) else 0
                        }
                    })
                }
            }
            updateStartText()
        }

        fun rebuildLineChips() {
            lineChipsRow.removeAllViews()
            lines.forEachIndexed { lIdx, ln ->
                if (ln.episodes.isEmpty()) return@forEachIndexed
                val isWeb = ln.needsSniff || ln.kind == "web"
                val active = lIdx == selectedLineIdx

                val pill = LinearLayout(this).apply {
                    orientation = LinearLayout.HORIZONTAL
                    gravity = Gravity.CENTER_VERTICAL
                    setPadding(dp(12), dp(7), dp(10), dp(7))
                    background = GradientDrawable().apply {
                        cornerRadius = dp(16).toFloat()
                        setColor(if (active) colorBrand else chipBgIdle)
                        if (!active) setStroke(dp(1), dividerCol)
                    }
                    layoutParams = LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.WRAP_CONTENT,
                        ViewGroup.LayoutParams.WRAP_CONTENT
                    ).apply { marginEnd = dp(8) }
                    setOnClickListener {
                        selectedLineIdx = lIdx
                        rebuildLineChips()
                        rebuildEpisodeRows()
                    }
                }

                val nameTv = TextView(this).apply {
                    text = cleanLineNameAt(lIdx)
                    setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
                    typeface = if (active) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
                    setTextColor(if (active) Color.WHITE else textMain)
                }
                val badgeTv = TextView(this).apply {
                    text = if (isWeb) "嗅探" else "直连"
                    setTextSize(TypedValue.COMPLEX_UNIT_SP, 10f)
                    typeface = Typeface.DEFAULT_BOLD
                    setPadding(dp(5), dp(1), dp(5), dp(1))
                    setTextColor(
                        when {
                            active -> Color.WHITE
                            isWeb -> Color.parseColor("#D97706")
                            else -> colorBrand
                        }
                    )
                    background = GradientDrawable().apply {
                        cornerRadius = dp(8).toFloat()
                        setColor(
                            when {
                                active -> Color.argb(55, 255, 255, 255)
                                isWeb -> if (useDark) Color.parseColor("#352812") else Color.parseColor("#FEF3C7")
                                else -> colorBrandSoft
                            }
                        )
                    }
                    layoutParams = LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.WRAP_CONTENT,
                        ViewGroup.LayoutParams.WRAP_CONTENT
                    ).apply { marginStart = dp(5) }
                }
                pill.addView(nameTv)
                pill.addView(badgeTv)
                lineChipsRow.addView(pill)
            }
        }

        fun submitDownloads(allowCellularOnce: Boolean) {
            val curLine = lines.getOrNull(selectedLineIdx) ?: return
            val arr = JSONArray()
            val sorted = selectedEpIndices.sorted()
            for (epIdx in sorted) {
                val ep = curLine.episodes.getOrNull(epIdx) ?: continue
                val fallbacks = buildFallbackSourcesJson(ep.name, epIdx, curLine.sourceId)
                val obj = JSONObject().apply {
                    put("mediaKey", mediaKey.ifBlank { mediaTitle })
                    put("title", mediaTitle)
                    put("poster", mediaPoster)
                    put("sourceId", curLine.sourceId)
                    put("sourceName", cleanLineNameAt(selectedLineIdx))
                    put("sourceType", if (curLine.kind == "web" || curLine.needsSniff) "web" else "api")
                    put("episodeIndex", epIdx)
                    put("episodeName", ep.name)
                    put("episodeUrl", ep.url)
                    put("needsSniff", ep.needsSniff || curLine.needsSniff)
                    put("referer", ep.referer.ifBlank { curLine.referer })
                    put("adFilter", adFilterOn)
                    put("episodeNumber", epIdx + 1)
                    put("allowCellular", allowCellularOnce)
                    if (fallbacks.length() > 0) {
                        put("fallbackSources", fallbacks)
                    }
                }
                arr.put(obj)
            }
            if (arr.length() == 0) return
            OfflineDownloadEngine.enqueueVideos(arr)
            if (sorted.contains(activeEpIdx) && lastDanmakuItemsJson.length > 4) {
                val taskId = "video:${mediaKey.ifBlank { mediaTitle }}:$activeEpIdx"
                OfflineDownloadEngine.saveVideoDanmaku(taskId, lastDanmakuItemsJson)
            }
            dialog.dismiss()
            showBannerToast(
                message = "已加入 ${arr.length()} 集至离线缓存",
                actionText = "去查看 >",
                durationMs = 4200L
            ) {
                finishWithResult(openRoute = "/offline")
            }
        }

        selectAllBtn.setOnClickListener {
            val curLine = lines.getOrNull(selectedLineIdx) ?: return@setOnClickListener
            val available = ArrayList<Int>()
            curLine.episodes.forEachIndexed { idx, _ ->
                val st = epStatusMap[idx]
                if (st != "completed" && st != "downloading" && st != "queued" && st != "resolving") {
                    available.add(idx)
                }
            }
            if (available.isNotEmpty() && selectedEpIndices.size == available.size) {
                selectedEpIndices.clear()
            } else {
                selectedEpIndices.clear()
                selectedEpIndices.addAll(available)
            }
            for ((_, pair) in chipViews) {
                pair.second.invoke()
            }
            updateStartText()
        }

        startBtn.setOnClickListener {
            if (selectedEpIndices.isEmpty()) return@setOnClickListener
            val net = OfflineDownloadEngine.queryNetworkStatus()
            if (net.type == "none") {
                showBannerToast("当前无网络连接，无法开始缓存", isError = true)
                return@setOnClickListener
            }
            if (!net.isWifi && !OfflineDownloadEngine.isAllowCellularGlobal()) {
                showBrandedCellularDialog(
                    count = selectedEpIndices.size,
                    onOnce = { submitDownloads(true) },
                    onAlways = {
                        OfflineDownloadEngine.setAllowCellularGlobal(true)
                        submitDownloads(true)
                    }
                )
                return@setOnClickListener
            }
            submitDownloads(false)
        }

        rebuildLineChips()
        rebuildEpisodeRows()

        dialog.setContentView(root)
        dialog.window?.apply {
            setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
            val dm = resources.displayMetrics
            val sheetH = if (isFullscreen) {
                (dm.heightPixels * 0.86f).toInt()
            } else {
                (dm.heightPixels * 0.66f).toInt()
            }
            setLayout(ViewGroup.LayoutParams.MATCH_PARENT, sheetH)
            setGravity(Gravity.BOTTOM)
        }
        dialog.show()
    }

    private fun extractRawMediaUrl(url: String): String {
        if (url.isBlank()) return ""
        val lower = url.lowercase()
        if (lower.startsWith("http://127.0.0.1:") && lower.contains("/proxy/")) {
            val qIdx = url.indexOf('?')
            if (qIdx >= 0) {
                for (pair in url.substring(qIdx + 1).split("&")) {
                    val eq = pair.indexOf('=')
                    if (eq > 0 && pair.substring(0, eq) == "url") {
                        return try {
                            URLDecoder.decode(pair.substring(eq + 1), "UTF-8")
                        } catch (_: Exception) {
                            url
                        }
                    }
                }
            }
        }
        return url
    }

    private fun wrapViaLocalProxy(rawUrl: String, referer: String): String {
        val trimmed = rawUrl.trim()
        if (trimmed.startsWith("http://127.0.0.1:", ignoreCase = true)) return trimmed
        if (!trimmed.startsWith("http://", ignoreCase = true) && !trimmed.startsWith("https://", ignoreCase = true)) {
            return trimmed
        }
        LocalStreamProxyServer.configureDiskCache(cacheDir)
        val port = LocalStreamProxyServer.start()
        val encUrl = URLEncoder.encode(trimmed, "UTF-8")
        val refPart = if (referer.isNotBlank()) "&referer=${URLEncoder.encode(referer, "UTF-8")}" else ""
        val isHls = trimmed.contains(".m3u8", ignoreCase = true) || trimmed.contains("m3u8", ignoreCase = true)
        return if (isHls) {
            "http://127.0.0.1:$port/proxy/index.m3u8?url=$encUrl&adFilter=${if (adFilterOn) "1" else "0"}$refPart"
        } else {
            "http://127.0.0.1:$port/proxy/media?url=$encUrl$refPart"
        }
    }

    private fun startMediaUrl(url: String, referer: String, seekSec: Double) {
        currentPlayableUrl = url
        currentReferer = referer
        val extracted = extractRawMediaUrl(url)
        if (extracted.isNotBlank()) currentRawMediaUrl = extracted
        pendingSeekSec = seekSec

        // 若当前正处于电视投屏模式：本机保持静音暂停，直接将新集/新源无缝续推到同一台电视
        val cineTv = activeCineCastDevice
        if (cineTv != null) {
            hideLoading()
            pauseAndSilence()
            pushCurrentMediaToCineTv(cineTv, seekSec)
            return
        }
        val castDev = activeCastDevice
        if (castDev != null) {
            hideLoading()
            pauseAndSilence()
            pushCurrentMediaToTv(castDev, seekSec.toLong())
            return
        }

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
        probeGeneration.incrementAndGet()
        cleanupCastSession(sendStopToTv = true)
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
        val cleanName = cleanLineNameAt(activeLineIdx)
        titleText.text = if (curEp != null) "$mediaTitle · ${curEp.name}" else mediaTitle
        subtitleText.text = curLine?.let { "$cleanName · ${it.episodes.size}集" } ?: ""
        adFilterBtn.text = if (adFilterOn) "去广告:开" else "去广告:关"
        val curHeight = curLine?.let { maxOf(it.detectedHeight, probedHeightByLineKey[it.lineKey] ?: 0) } ?: 0
        qualityBtn.text = if (curLine != null) {
            VideoResolutionParser.resolveQualityText(curHeight, curLine.qualityLabel, curLine.remarks)
        } else {
            "清晰度"
        }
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
            !isCasting &&
            loadingView.visibility != View.VISIBLE &&
            !screenLocked &&
            !inPip
        centerPlayBtn.visibility = if (shouldShow) View.VISIBLE else View.GONE
    }

    private fun hideSlowBufferBanner() {
        slowBufferTargetLineIdx = -1
        slowBufferTargetEpIdx = -1
        if (::slowBufferBanner.isInitialized) {
            slowBufferBanner.visibility = View.GONE
        }
    }

    private fun clearStallWatcher() {
        stallDetector.reset()
        hideSlowBufferBanner()
    }

    private fun scheduleBackgroundLineProbes() {
        val curLine = lines.getOrNull(activeLineIdx) ?: return
        val curEp = curLine.episodes.getOrNull(activeEpIdx) ?: return
        val curLen = curLine.episodes.size
        val gen = probeGeneration.incrementAndGet()

        val candidates = mutableListOf<StreamProbeCandidateItem>()
        for (i in lines.indices) {
            if (candidates.size >= 12) break
            if (i == activeLineIdx || i in failedLineIndices) continue
            val line = lines[i]
            if (line.needsSniff) continue
            val hasSpeed = (probedKbpsByLineKey[line.lineKey] ?: 0.0) > 0.0
            val hasHeight = (probedHeightByLineKey[line.lineKey] ?: line.detectedHeight) > 0
            if (hasSpeed && hasHeight) continue
            val matchedEpIdx = NativeEpisodeMatcher.matchEpisodeIndex(line, curEp.name, curLen)
            if (matchedEpIdx < 0) continue
            val ep = line.episodes.getOrNull(matchedEpIdx) ?: continue
            if (ep.needsSniff || !ep.url.startsWith("http", ignoreCase = true)) continue
            candidates.add(
                StreamProbeCandidateItem(
                    lineKey = line.lineKey,
                    sourceId = line.sourceId,
                    url = ep.url,
                    referer = ep.referer.ifBlank { line.referer }
                )
            )
        }
        if (candidates.isEmpty()) return

        LocalStreamProxyServer.probeCandidatesAsync(
            candidates = candidates,
            timeoutMs = 3500L,
            isCancelled = { isFinishing || isDestroyed || probeGeneration.get() != gen }
        ) { item, outcome ->
            if (outcome.ok) {
                if (outcome.kbps > 0.0) {
                    probedKbpsByLineKey[item.lineKey] = outcome.kbps
                    SharedNativeLineHealth.tracker.recordSpeed(item.sourceId, outcome.kbps, item.url)
                }
                if (outcome.videoHeight > 0) {
                    probedHeightByLineKey[item.lineKey] = outcome.videoHeight
                }
                runOnUiThread {
                    if (isFinishing || isDestroyed || probeGeneration.get() != gen) return@runOnUiThread
                    lines = lines.map { ln ->
                        if (ln.lineKey == item.lineKey) {
                            ln.copy(
                                measuredKbps = if (outcome.kbps > 0.0) outcome.kbps else ln.measuredKbps,
                                detectedHeight = if (outcome.videoHeight > 0) outcome.videoHeight else ln.detectedHeight,
                                latencyMs = if (ln.latencyMs <= 0 && outcome.ttfbMs > 0) outcome.ttfbMs else ln.latencyMs
                            )
                        } else ln
                    }
                    if (detailSection.visibility == View.VISIBLE && sheetContainer.visibility != View.VISIBLE) {
                        rebuildPortraitLinesAndEpisodes()
                    }
                }
            }
        }
    }

    private fun evaluatePlaybackStallHealth(player: ExoPlayer) {
        var reason: StallTriggerReason? = null
        if (player.playbackState == Player.STATE_BUFFERING) {
            reason = stallDetector.evaluateSingleStall()
        }
        val stats = LocalStreamProxyServer.getRuntimeStats()
        if (stats.sampleSeq != lastObservedThroughputSeq && stats.recentKbps > 0.0) {
            lastObservedThroughputSeq = stats.sampleSeq
            val curLine = lines.getOrNull(activeLineIdx)
            if (curLine != null) {
                SharedNativeLineHealth.tracker.recordSpeed(curLine.sourceId, stats.recentKbps, currentRawMediaUrl)
            }
            if (reason == null) {
                val bufferedAheadSec = ((player.bufferedPosition - player.currentPosition).coerceAtLeast(0L)) / 1000.0
                reason = stallDetector.onThroughputSample(stats.recentKbps, bufferedAheadSec)
            }
        }
        if (reason != null) {
            handleStallTriggered(reason)
        }
    }

    private fun handleStallTriggered(reason: StallTriggerReason) {
        if (!canAutoStartPlayback() || isCasting) return
        val curLine = lines.getOrNull(activeLineIdx) ?: return
        val curEp = curLine.episodes.getOrNull(activeEpIdx) ?: return

        SharedNativeLineHealth.tracker.markSlow(curLine.sourceId, currentRawMediaUrl)
        stalledLineIndices.add(activeLineIdx)

        val strictExcluded = failedLineIndices + stalledLineIndices
        val candidate = SharedNativeLineHealth.tracker.pickBestFastCandidate(
            lines = lines,
            activeLineIdx = activeLineIdx,
            currentEpName = curEp.name,
            currentLineLength = curLine.episodes.size,
            excludedIndices = strictExcluded,
            probedByLineKey = probedKbpsByLineKey
        ) ?: SharedNativeLineHealth.tracker.pickBestFastCandidate(
            lines = lines,
            activeLineIdx = activeLineIdx,
            currentEpName = curEp.name,
            currentLineLength = curLine.episodes.size,
            excludedIndices = failedLineIndices + setOf(activeLineIdx),
            probedByLineKey = probedKbpsByLineKey
        ) ?: return

        val targetLine = candidate.line
        val kbps = maxOf(
            probedKbpsByLineKey[targetLine.lineKey] ?: 0.0,
            targetLine.measuredKbps,
            SharedNativeLineHealth.tracker.getMeasuredKbps(targetLine.sourceId, targetLine.episodes.getOrNull(candidate.episodeIndex)?.url)
        )
        val speedLabel = formatSpeedLabel(kbps)
        val speedHint = when {
            speedLabel.isNotEmpty() -> " · $speedLabel"
            targetLine.latencyMs in 1..8999 -> " · ${targetLine.latencyMs}ms"
            else -> ""
        }
        val reasonLabel = when (reason) {
            StallTriggerReason.SAWTOOTH -> "反复卡顿"
            StallTriggerReason.LONG_STALL -> "持续缓冲"
            StallTriggerReason.LOW_SPEED -> "带宽过低"
        }

        val targetClean = cleanLineNameAt(candidate.lineIndex)
        // 统一弹出顶部可点击建议条，严禁播放中途未经同意静默切线
        slowBufferTargetLineIdx = candidate.lineIndex
        slowBufferTargetEpIdx = candidate.episodeIndex
        slowBufferBanner.text = "当前源${reasonLabel} · 切至 $targetClean$speedHint"
        slowBufferBanner.visibility = View.VISIBLE
    }

    private fun acceptSlowBufferSwitch() {
        val tLine = slowBufferTargetLineIdx
        val tEp = slowBufferTargetEpIdx
        hideSlowBufferBanner()
        if (tLine < 0 || tEp < 0) return
        if (lines.getOrNull(tLine) == null) return
        userManuallySwitchedLine = true
        playEpisode(tLine, tEp, lastKnownPositionSec, notifyDanmaku = false)
    }

    private fun setControlsVisible(show: Boolean) {
        controlsVisible = show
        controlsOverlay.visibility = if (show) View.VISIBLE else View.GONE
        if (show) {
            topHeaderContainer.visibility = if (screenLocked) View.GONE else View.VISIBLE
            bottomBar.visibility = if (screenLocked) View.GONE else View.VISIBLE
            if (isFullscreen && !screenLocked) {
                refreshSystemStatusBar()
            }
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
            val extraRight = max(cutoutRightPx, 0)
            sheetContainer.background = GradientDrawable().apply { setColor(sheetBg) }
            sheetContainer.setPadding(0, max(cutoutTopPx, dp(4)), extraRight, max(cutoutBottomPx, 0))
            sheetContainer.layoutParams = FrameLayout.LayoutParams(
                dp(320) + extraRight,
                ViewGroup.LayoutParams.MATCH_PARENT,
                Gravity.END
            )
        } else {
            val maxH = (resources.displayMetrics.heightPixels * 0.62f).toInt()
            sheetContainer.background = topRoundedBg(sheetBg, 18)
            sheetContainer.setPadding(0, 0, 0, navBarBottomPx)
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
        dlnaDiscovery?.stopScan()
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
        openSheet("全部线路 (${lines.size})") { box, dark ->
            val curLine = lines.getOrNull(activeLineIdx)
            val curEp = curLine?.episodes?.getOrNull(activeEpIdx)
            val ordered = NativeEpisodeMatcher.orderLinesForDisplay(lines, curEp?.name, curLine?.episodes?.size ?: 0)
            val cleanNames = NativeLineDisplay.buildCleanNames(lines)
            ordered.forEach { item ->
                val isCur = item.originalIndex == activeLineIdx
                val cleanName = cleanNames.getOrNull(item.originalIndex) ?: item.line.sourceName
                val kbps = maxOf(probedKbpsByLineKey[item.line.lineKey] ?: 0.0, item.line.measuredKbps)
                val label = NativeLineDisplay.formatLineRow(
                    cleanName = cleanName,
                    episodeCount = item.line.episodes.size,
                    measuredKbps = kbps,
                    latencyMs = item.line.latencyMs,
                    missingCurrentEp = !item.hasCurrentEpisode
                )
                box.addView(
                    makeSheetRow(label, isCur, dark, dimmed = !item.hasCurrentEpisode) {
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
        if (total <= 0) return
        val pageSize = 30
        val totalGroups = ((total - 1) / pageSize) + 1
        val selectedGroup = if (initialGroupIdx in 0 until totalGroups) {
            initialGroupIdx
        } else {
            val displayIdx = if (episodesDescending) (total - 1 - activeEpIdx).coerceIn(0, total - 1) else activeEpIdx
            (displayIdx / pageSize).coerceIn(0, totalGroups - 1)
        }

        openSheet("全部选集 · 共 $total 集（${cleanLineNameAt(activeLineIdx)}）") { box, dark ->
            buildUniformEpisodeGrid(
                box = box,
                dark = dark,
                curLine = curLine,
                selectedGroup = selectedGroup,
                onRefresh = { nextGroup -> openPaginatedEpisodesSheet(nextGroup) }
            )
        }
    }

    /**
     * 严格 4 列等宽等高紧凑选集网格（横屏右侧抽屉与竖屏底部选集抽屉统一复用）：
     * - 顶部附「共 N 集」与「正序 / 倒序」一键切换；
     * - 超过 30 集自动生成 1-30 / 31-60 分组页签；
     * - 固定每行 4 列 + 固定高度 dp(44) + 不足 4 列的最后一行强制补透明占位格，确保每个按钮尺寸 100% 一致。
     */
    private fun buildUniformEpisodeGrid(
        box: LinearLayout,
        dark: Boolean,
        curLine: NativeLine,
        selectedGroup: Int,
        onRefresh: (Int) -> Unit
    ) {
        val total = curLine.episodes.size
        if (total <= 0) return
        val pageSize = 30
        val totalGroups = ((total - 1) / pageSize) + 1
        val safeGroup = selectedGroup.coerceIn(0, totalGroups - 1)

        // 顶部状态行：左侧共 N 集，右侧正序/倒序一键切换
        val metaBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { bottomMargin = dp(10) }
        }
        val countTv = TextView(this).apply {
            text = "当前线路：${cleanLineNameAt(activeLineIdx)} · 共 $total 集"
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f)
            setTextColor(if (dark) Color.argb(185, 220, 226, 224) else colorMuted)
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                marginEnd = dp(8)
            }
        }
        val orderBtn = TextView(this).apply {
            text = if (episodesDescending) "倒序" else "正序"
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f)
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(if (dark) Color.WHITE else colorText)
            background = pillBg(
                if (dark) Color.argb(46, 255, 255, 255) else colorCard,
                12,
                if (dark) Color.argb(65, 255, 255, 255) else colorBorder
            )
            setPadding(dp(10), dp(4), dp(10), dp(4))
            setOnClickListener {
                episodesDescending = !episodesDescending
                onRefresh(0)
            }
        }
        metaBar.addView(countTv)
        metaBar.addView(orderBtn)
        box.addView(metaBar)

        val orderedIndices = if (episodesDescending) {
            (total - 1 downTo 0).toList()
        } else {
            (0 until total).toList()
        }

        // 超过 30 集自动分组页签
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
                val startPos = g * pageSize
                val endPos = min(total, (g + 1) * pageSize) - 1
                val startLabel = orderedIndices[startPos] + 1
                val endLabel = orderedIndices[endPos] + 1
                val activeGrp = g == safeGroup
                val chip = TextView(this).apply {
                    text = "$startLabel-$endLabel"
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
                    setOnClickListener { onRefresh(g) }
                }
                grpRow.addView(chip)
            }
            grpScroll.addView(grpRow)
            box.addView(grpScroll)
        }

        val startIdx = safeGroup * pageSize
        val endIdx = min(total, startIdx + pageSize)
        val isLongList = NativeLineDisplay.isLongEpisodeList(curLine.episodes)
        val cols = if (isLongList) 2 else 4
        val cellHeight = if (isLongList) dp(52) else dp(44)
        var row: LinearLayout? = null
        val pageCount = endIdx - startIdx

        for (offset in 0 until pageCount) {
            val realIdx = orderedIndices[startIdx + offset]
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
                text = NativeEpisodeMatcher.shortEpisodeLabel(ep.name, realIdx, allowFullText = isLongList)
                gravity = if (isLongList) Gravity.CENTER_VERTICAL or Gravity.START else Gravity.CENTER
                maxLines = if (isLongList) 2 else 1
                ellipsize = TextUtils.TruncateAt.END
                setTextSize(TypedValue.COMPLEX_UNIT_SP, if (isLongList) 12f else 12.5f)
                typeface = if (isCur) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
                setTextColor(
                    if (isCur) Color.WHITE
                    else if (dark) Color.argb(235, 235, 240, 238)
                    else colorText
                )
                background = pillBg(
                    if (isCur) colorBrand else if (dark) Color.argb(42, 255, 255, 255) else colorCard,
                    10,
                    if (!isCur && !dark) colorBorder else 0
                )
                setPadding(if (isLongList) dp(10) else dp(4), dp(4), if (isLongList) dp(10) else dp(4), dp(4))
                layoutParams = LinearLayout.LayoutParams(0, cellHeight, 1f).apply {
                    marginEnd = if (offset % cols < cols - 1) dp(7) else 0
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

        // 不足 4 列的最后一行强制补齐透明占位格，确保所有选集按钮尺寸 100% 一致
        val rem = pageCount % cols
        if (rem != 0 && row != null) {
            for (k in rem until cols) {
                row.addView(View(this).apply {
                    layoutParams = LinearLayout.LayoutParams(0, cellHeight, 1f).apply {
                        marginEnd = if (k < cols - 1) dp(7) else 0
                    }
                })
            }
        }
    }

    /**
     * 横屏右侧抽屉：顶部双 Tab 分离（「选集」默认选中 | 「全部线路」），点选集第一眼直达等宽 4 列分集方格。
     */
    private fun openFullscreenEpisodeSheet(initialTab: Int = 0, selectedGroup: Int = -1) {
        val curLine = lines.getOrNull(activeLineIdx)
        val epTotal = curLine?.episodes?.size ?: 0
        val sheetHeaderTitle = if (initialTab == 0) "选集" else "全部线路"

        openSheet(sheetHeaderTitle) { box, dark ->
            // 顶部等宽分段双 Tab 切换条
            val segBar = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                background = pillBg(if (dark) Color.argb(36, 255, 255, 255) else colorCard, 12)
                setPadding(dp(3), dp(3), dp(3), dp(3))
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                ).apply { bottomMargin = dp(12) }
            }

            fun makeSegTab(label: String, active: Boolean, onClick: () -> Unit): TextView {
                return TextView(this).apply {
                    text = label
                    gravity = Gravity.CENTER
                    maxLines = 1
                    setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
                    typeface = if (active) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
                    setTextColor(
                        if (active) Color.WHITE
                        else if (dark) Color.argb(200, 220, 226, 224)
                        else colorMuted
                    )
                    background = if (active) pillBg(colorBrand, 10) else null
                    setPadding(dp(8), dp(8), dp(8), dp(8))
                    layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
                    setOnClickListener { onClick() }
                }
            }

            segBar.addView(makeSegTab("选集 ($epTotal)", initialTab == 0) {
                if (initialTab != 0) openFullscreenEpisodeSheet(0, -1)
            })
            segBar.addView(makeSegTab("全部线路 (${lines.size})", initialTab == 1) {
                if (initialTab != 1) openFullscreenEpisodeSheet(1, -1)
            })
            box.addView(segBar)

            if (initialTab == 0) {
                if (curLine == null || curLine.episodes.isEmpty()) {
                    box.addView(makeSheetSection("当前线路暂无分集数据", dark))
                } else {
                    val pageSize = 30
                    val totalGroups = ((curLine.episodes.size - 1) / pageSize) + 1
                    val grp = if (selectedGroup in 0 until totalGroups) {
                        selectedGroup
                    } else {
                        val displayIdx = if (episodesDescending) {
                            (curLine.episodes.size - 1 - activeEpIdx).coerceIn(0, curLine.episodes.size - 1)
                        } else {
                            activeEpIdx
                        }
                        (displayIdx / pageSize).coerceIn(0, totalGroups - 1)
                    }
                    buildUniformEpisodeGrid(
                        box = box,
                        dark = dark,
                        curLine = curLine,
                        selectedGroup = grp,
                        onRefresh = { nextGrp -> openFullscreenEpisodeSheet(0, nextGrp) }
                    )
                }
            } else {
                val curEp = curLine?.episodes?.getOrNull(activeEpIdx)
                val ordered = NativeEpisodeMatcher.orderLinesForDisplay(
                    lines,
                    curEp?.name,
                    curLine?.episodes?.size ?: 0
                )
                val cleanNames = NativeLineDisplay.buildCleanNames(lines)
                ordered.forEach { item ->
                    val isCur = item.originalIndex == activeLineIdx
                    val cleanName = cleanNames.getOrNull(item.originalIndex) ?: item.line.sourceName
                    val kbps = maxOf(probedKbpsByLineKey[item.line.lineKey] ?: 0.0, item.line.measuredKbps)
                    val desc = NativeLineDisplay.formatLineRow(
                        cleanName = cleanName,
                        episodeCount = item.line.episodes.size,
                        measuredKbps = kbps,
                        latencyMs = item.line.latencyMs,
                        missingCurrentEp = !item.hasCurrentEpisode
                    )
                    box.addView(makeSheetRow(desc, isCur, dark, dimmed = !item.hasCurrentEpisode) {
                        closeSheet()
                        switchLineManually(item.originalIndex)
                    })
                }
            }
        }
    }

    // ========== 原生 DLNA / UPnP 电视投屏（设备发现 + 局域网代理/直连双模 + 原地遥控面板） ==========
    private fun buildCastRemoteOverlay() {
        castRemoteOverlay = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setBackgroundColor(Color.argb(242, 14, 17, 22))
            visibility = View.GONE
            isClickable = true
            isFocusable = true
            setPadding(dp(12), dp(8), dp(12), dp(8))
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        }

        // 顶部栏：< 返回 + 已投屏设备状态 + 模式胶囊
        val topRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
        }
        val backGlyph = PlayerGlyphView(this, PlayerGlyphType.BACK).apply {
            contentDescription = "返回"
            layoutParams = LinearLayout.LayoutParams(dp(32), dp(32)).apply { marginEnd = dp(4) }
            setOnClickListener { handleBackAction() }
        }
        castRemoteDeviceText = TextView(this).apply {
            text = "正在投屏"
            setTextColor(Color.parseColor("#4ADE80"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
            typeface = Typeface.DEFAULT_BOLD
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                marginEnd = dp(6)
            }
        }
        castRemoteModeBadge = TextView(this).apply {
            text = "代理"
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 10.5f)
            typeface = Typeface.DEFAULT_BOLD
            background = pillBg(Color.argb(90, 22, 163, 74), 12, Color.argb(140, 74, 222, 128))
            setPadding(dp(8), dp(3), dp(8), dp(3))
            setOnClickListener { toggleCastProxyMode() }
        }
        topRow.addView(backGlyph)
        topRow.addView(castRemoteDeviceText)
        topRow.addView(castRemoteModeBadge)
        castRemoteOverlay.addView(topRow)

        // 中部片名与投屏播放状态
        val centerBox = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                0,
                1f
            )
        }
        castRemoteTitleText = TextView(this).apply {
            text = ""
            gravity = Gravity.CENTER
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            typeface = Typeface.DEFAULT_BOLD
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
        }
        castRemoteStateText = TextView(this).apply {
            text = "连接中..."
            gravity = Gravity.CENTER
            setTextColor(Color.argb(200, 210, 218, 215))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f)
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(4) }
        }
        centerBox.addView(castRemoteTitleText)
        centerBox.addView(castRemoteStateText)
        castRemoteOverlay.addView(centerBox)

        // 进度条行
        val seekRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { bottomMargin = dp(8) }
        }
        castRemoteSeekBar = SeekBar(this).apply {
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                marginEnd = dp(8)
            }
            thumbTintList = android.content.res.ColorStateList.valueOf(Color.parseColor("#22c55e"))
            progressTintList = android.content.res.ColorStateList.valueOf(Color.parseColor("#16a34a"))
            setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
                override fun onProgressChanged(sb: SeekBar?, progress: Int, fromUser: Boolean) {
                    if (fromUser) {
                        castRemoteTimeText.text = "${formatTime(progress.toLong())} / ${formatTime(castDurationSec)}"
                    }
                }
                override fun onStartTrackingTouch(sb: SeekBar?) {
                    castSeekingByBar = true
                }
                override fun onStopTrackingTouch(sb: SeekBar?) {
                    castSeekingByBar = false
                    val sec = sb?.progress?.toLong() ?: 0L
                    castPositionSec = sec
                    lastKnownPositionSec = sec.toDouble()
                    val cineTv = activeCineCastDevice
                    if (cineTv != null) {
                        castExecutor.execute {
                            CineCastClient.sendControl(cineTv, "seek", positionSec = sec.toDouble())
                        }
                        return
                    }
                    val dev = activeCastDevice ?: return
                    castExecutor.execute {
                        DlnaController.seek(dev, sec)
                    }
                }
            })
        }
        castRemoteTimeText = TextView(this).apply {
            text = "00:00 / 00:00"
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 10.5f)
            typeface = Typeface.MONOSPACE
            maxLines = 1
        }
        seekRow.addView(castRemoteSeekBar)
        seekRow.addView(castRemoteTimeText)
        castRemoteOverlay.addView(seekRow)

        // 底部遥控操作按钮（移除音量键，5 枚核心按钮单行居中零溢出）
        val btnRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
        }

        fun makeCastChip(label: String, bgColor: Int, strokeColor: Int = 0, onClick: () -> Unit): TextView {
            return TextView(this).apply {
                text = label
                setTextColor(Color.WHITE)
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f)
                typeface = Typeface.DEFAULT_BOLD
                maxLines = 1
                background = pillBg(bgColor, 14, strokeColor)
                setPadding(dp(9), dp(5), dp(9), dp(5))
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                ).apply { marginEnd = dp(6) }
                setOnClickListener { onClick() }
            }
        }

        castRemotePlayPauseBtn = makeCastChip("暂停", colorBrand) { toggleCastPlayPause() }
        castRemoteSpeedBtn = makeCastChip("1.0x", Color.argb(55, 255, 255, 255), Color.argb(65, 255, 255, 255)) {
            cycleCastTvSpeed()
        }.apply { visibility = View.GONE }
        castRemoteDanmakuBtn = makeCastChip("弹幕:开", Color.argb(70, 22, 163, 74), Color.argb(120, 74, 222, 128)) {
            toggleCastTvDanmaku()
        }.apply { visibility = View.GONE }
        val switchDevBtn = makeCastChip("换设备", Color.argb(55, 255, 255, 255), Color.argb(65, 255, 255, 255)) {
            openCastDeviceSheet()
        }
        val exitCastBtn = makeCastChip(
            "退出投屏",
            Color.argb(110, 190, 24, 52),
            Color.argb(145, 251, 113, 133)
        ) {
            stopCasting(resumeLocal = true)
        }.apply {
            (layoutParams as? LinearLayout.LayoutParams)?.marginEnd = 0
        }

        listOf(
            castRemotePlayPauseBtn,
            castRemoteSpeedBtn,
            castRemoteDanmakuBtn,
            switchDevBtn,
            exitCastBtn
        ).forEach { btnRow.addView(it) }
        castRemoteOverlay.addView(btnRow)
    }

    private fun openCastDeviceSheet() {
        cancelCineCastScan?.invoke()
        dlnaDiscovery?.stopScan()

        val discoveredTv = mutableListOf<CineCastDevice>()
        val discoveredDlna = mutableListOf<DlnaDevice>()
        val lanIp = LocalStreamProxyServer.getLanIpAddress()

        openSheet("投屏到电视") { box, dark ->
            // ===== 区块 1：CineBox TV =====
            val tvHeaderRow = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                ).apply { bottomMargin = dp(6) }
            }
            val tvHeaderTitle = TextView(this).apply {
                text = "CineBox TV"
                setTextColor(colorBrand)
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
                typeface = Typeface.DEFAULT_BOLD
                maxLines = 1
                ellipsize = TextUtils.TruncateAt.END
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                    marginEnd = dp(8)
                }
            }
            val manualIpBtn = TextView(this).apply {
                text = "手动输入 IP"
                setTextColor(Color.WHITE)
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f)
                typeface = Typeface.DEFAULT_BOLD
                background = pillBg(colorBrand, 10)
                setPadding(dp(9), dp(4), dp(9), dp(4))
                setOnClickListener { promptManualCineTvIp() }
            }
            tvHeaderRow.addView(tvHeaderTitle)
            tvHeaderRow.addView(manualIpBtn)
            box.addView(tvHeaderRow)

            val tvListHolder = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                ).apply { bottomMargin = dp(12) }
            }
            box.addView(tvListHolder)

            fun renderCineTvList(finished: Boolean) {
                tvListHolder.removeAllViews()
                if (discoveredTv.isEmpty()) {
                    val emptyTv = TextView(this).apply {
                        text = if (finished) "未发现设备，可手动输入 IP" else "正在扫描..."
                        setTextColor(if (dark) Color.argb(170, 210, 224, 218) else colorMuted)
                        setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f)
                        background = pillBg(
                            if (dark) Color.argb(28, 34, 197, 94) else colorBrandSoft,
                            10,
                            if (dark) Color.argb(55, 34, 197, 94) else colorBorder
                        )
                        setPadding(dp(10), dp(9), dp(10), dp(9))
                    }
                    tvListHolder.addView(emptyTv)
                    return
                }
                for (tv in discoveredTv) {
                    val isCurrent = activeCineCastDevice?.id == tv.id
                    val badge = buildString {
                        append(tv.hostIp)
                        if (tv.version.isNotBlank()) append(" · v").append(tv.version)
                        if (isCurrent) append(" · 已连接")
                    }
                    tvListHolder.addView(makeSheetRow("${tv.name}（$badge）", isCurrent, dark) {
                        closeSheet()
                        startCastingToCineTv(tv)
                    })
                }
            }

            activeCineCastDevice?.let { cur -> discoveredTv.add(cur) }
            renderCineTvList(finished = false)

            cancelCineCastScan = CineCastClient.discover(
                context = this,
                timeoutMs = 1800L,
                onFound = { tv ->
                    if (sheetContainer.visibility != View.VISIBLE) return@discover
                    val isLoopback = tv.hostIp == "127.0.0.1"
                    val sameNameLan = discoveredTv.any { it.name == tv.name && it.hostIp != "127.0.0.1" }
                    if (isLoopback && sameNameLan) return@discover
                    if (!isLoopback) {
                        discoveredTv.removeAll { it.name == tv.name && it.hostIp == "127.0.0.1" }
                    }
                    if (discoveredTv.none { it.id == tv.id }) {
                        discoveredTv.add(tv)
                        renderCineTvList(finished = false)
                    }
                },
                onFinished = { _ ->
                    if (sheetContainer.visibility != View.VISIBLE) return@discover
                    renderCineTvList(finished = true)
                }
            )

            // ===== 区块 2：传统 DLNA =====
            box.addView(makeSheetSection("传统 DLNA", dark))

            // 代理 vs 直连双模切换卡片（精简无冗余说明）
            val modeCard = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                background = pillBg(
                    if (dark) Color.argb(38, 255, 255, 255) else colorCard,
                    12,
                    if (dark) Color.argb(55, 255, 255, 255) else colorBorder
                )
                setPadding(dp(12), dp(9), dp(12), dp(9))
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                ).apply { bottomMargin = dp(10) }
            }
            val modeTitle = TextView(this).apply {
                text = if (castUseProxy) "代理投屏" else "直连投屏"
                setTextColor(if (dark) Color.WHITE else colorText)
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
                typeface = Typeface.DEFAULT_BOLD
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                    marginEnd = dp(8)
                }
            }

            val modeToggleBtn = TextView(this).apply {
                text = if (castUseProxy) "切直连" else "切代理"
                setTextColor(Color.WHITE)
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f)
                typeface = Typeface.DEFAULT_BOLD
                background = pillBg(colorBrand, 12)
                setPadding(dp(10), dp(5), dp(10), dp(5))
                setOnClickListener {
                    toggleCastProxyMode()
                    openCastDeviceSheet()
                }
            }
            modeCard.addView(modeTitle)
            modeCard.addView(modeToggleBtn)
            box.addView(modeCard)

            // 状态栏与刷新扫描按钮
            val scanRow = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                ).apply { bottomMargin = dp(8) }
            }
            val statusLabel = TextView(this).apply {
                text = if (lanIp != null) "正在扫描（$lanIp）..." else "未连接 Wi-Fi"
                setTextColor(if (dark) Color.argb(190, 220, 228, 225) else colorMuted)
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f)
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                    marginEnd = dp(8)
                }
            }
            val refreshBtn = TextView(this).apply {
                text = "重新扫描"
                setTextColor(colorBrand)
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
                typeface = Typeface.DEFAULT_BOLD
                setPadding(dp(6), dp(4), dp(6), dp(4))
                setOnClickListener { openCastDeviceSheet() }
            }
            scanRow.addView(statusLabel)
            scanRow.addView(refreshBtn)
            box.addView(scanRow)

            val listHolder = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                )
            }
            box.addView(listHolder)

            fun renderDevices(finished: Boolean) {
                listHolder.removeAllViews()
                if (discoveredDlna.isEmpty()) {
                    return
                }
                for (dev in discoveredDlna) {
                    val isCurrent = activeCastDevice?.udn == dev.udn
                    val sub = buildString {
                        if (dev.manufacturer.isNotBlank()) append(dev.manufacturer).append(" · ")
                        append(dev.hostIp)
                        if (isCurrent) append(" · 已连接")
                    }
                    listHolder.addView(makeSheetRow("${dev.friendlyName}（$sub）", isCurrent, dark) {
                        closeSheet()
                        startCastingToDevice(dev)
                    })
                }
            }

            activeCastDevice?.let { cur -> discoveredDlna.add(cur) }
            renderDevices(finished = false)

            val disc = dlnaDiscovery ?: DlnaDiscovery(this).also { dlnaDiscovery = it }
            disc.startScan(
                timeoutMs = 3800L,
                onDeviceFound = { dev ->
                    if (sheetContainer.visibility != View.VISIBLE) return@startScan
                    if (discoveredDlna.none { it.udn == dev.udn }) {
                        discoveredDlna.add(dev)
                        statusLabel.text = "已发现 ${discoveredDlna.size} 台设备"
                        renderDevices(finished = false)
                    }
                },
                onFinished = { _ ->
                    if (sheetContainer.visibility != View.VISIBLE) return@startScan
                    statusLabel.text = if (discoveredDlna.isEmpty()) {
                        "未发现 DLNA 设备"
                    } else {
                        "共 ${discoveredDlna.size} 台设备"
                    }
                    renderDevices(finished = true)
                }
            )
        }
    }

    private fun promptManualCineTvIp() {
        val lastSaved = CineCastPrefs.getSavedHosts(this).firstOrNull().orEmpty()
        val input = EditText(this).apply {
            hint = "如 192.168.1.105 或 192.168.1.105:19898"
            setText(lastSaved)
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            setSingleLine(true)
            setPadding(dp(16), dp(12), dp(16), dp(12))
        }
        AlertDialog.Builder(this)
            .setTitle("连接 CineBox TV")
            .setMessage("输入电视端显示的 IP 地址（默认端口 19898）")
            .setView(input)
            .setPositiveButton("连接") { _, _ ->
                val raw = input.text?.toString()?.trim().orEmpty()
                if (raw.isEmpty()) {
                    showHud("请输入有效的 IP 地址")
                    return@setPositiveButton
                }
                showHud("连接中...")
                castExecutor.execute {
                    val dev = CineCastClient.probeHost(raw)
                    mainHandler.post {
                        if (isFinishing || isDestroyed) return@post
                        if (dev != null) {
                            CineCastPrefs.saveHost(this, "${dev.hostIp}:${dev.httpPort}")
                            closeSheet()
                            startCastingToCineTv(dev)
                        } else {
                            showHud("连接失败，请检查 IP 与网络")
                        }
                    }
                }
            }
            .setNegativeButton("取消", null)
            .show()
    }

    private fun startCastingToCineTv(device: CineCastDevice) {
        if (activeCastDevice != null) {
            cleanupCastSession(sendStopToTv = true)
        }
        activeCineCastDevice = device
        CineCastPrefs.saveHost(this, "${device.hostIp}:${device.httpPort}")
        castTvSpeed = currentSpeed
        castTvDanmakuEnabled = danmakuView.isDanmakuEnabled
        castLastHandledPhoneNextIdx = -1

        val startSec = lastKnownPositionSec.coerceAtLeast(0.0)
        pauseAndSilence()
        setControlsVisible(false)
        updateCastRemoteUi(statusHint = "连接中...")
        castRemoteOverlay.visibility = View.VISIBLE
        castBtn.background = pillBg(Color.argb(120, 22, 163, 74), 10)
        pushCurrentMediaToCineTv(device, startSec)
    }

    private fun pushCurrentMediaToCineTv(device: CineCastDevice, seekSec: Double) {
        val rawUrl = currentRawMediaUrl.ifBlank { extractRawMediaUrl(currentPlayableUrl) }
        if (rawUrl.isBlank()) {
            showHud("当前视频流尚未就绪，请稍后再试投屏")
            return
        }
        val curLine = lines.getOrNull(activeLineIdx)
        val curEp = curLine?.episodes?.getOrNull(activeEpIdx)
        val epName = curEp?.name ?: "第${activeEpIdx + 1}集"

        val episodesJson = JSONArray()
        if (curLine != null && curLine.episodes.isNotEmpty()) {
            curLine.episodes.forEachIndexed { idx, ep ->
                episodesJson.put(JSONObject().apply {
                    put("name", ep.name)
                    put("url", if (idx == activeEpIdx) rawUrl else ep.url)
                    put("needsSniff", if (idx == activeEpIdx) false else (ep.needsSniff || curLine.needsSniff))
                })
            }
        } else {
            episodesJson.put(JSONObject().apply {
                put("name", epName)
                put("url", rawUrl)
                put("needsSniff", false)
            })
        }

        val cleanNames = NativeLineDisplay.buildCleanNames(lines)
        val backupLinesJson = JSONArray()
        val sortedBackupCandidates = lines.mapIndexedNotNull { idx, ln ->
            if (idx == activeLineIdx || ln.needsSniff || ln.episodes.isEmpty()) return@mapIndexedNotNull null
            val directEps = ln.episodes.filter { !it.needsSniff && it.url.startsWith("http", ignoreCase = true) }
            if (directEps.isEmpty()) return@mapIndexedNotNull null
            Triple(idx, ln, SharedNativeLineHealth.tracker.scoreLine(ln))
        }.sortedByDescending { it.third }.take(8)

        for ((idx, ln, _) in sortedBackupCandidates) {
            val cleanName = cleanNames.getOrNull(idx) ?: ln.sourceName
            val kbps = maxOf(probedKbpsByLineKey[ln.lineKey] ?: 0.0, ln.measuredKbps)
            val epsArr = JSONArray()
            ln.episodes.forEach { ep ->
                if (!ep.needsSniff && ep.url.startsWith("http", ignoreCase = true)) {
                    epsArr.put(JSONObject().apply {
                        put("name", ep.name)
                        put("url", ep.url)
                        put("needsSniff", false)
                    })
                }
            }
            if (epsArr.length() == 0) continue
            backupLinesJson.put(JSONObject().apply {
                put("lineKey", ln.lineKey)
                put("sourceId", ln.sourceId)
                put("sourceName", cleanName)
                put("qualityLabel", ln.qualityLabel.ifBlank { "高清" })
                put("latencyMs", ln.latencyMs)
                put("measuredKbps", kbps)
                put("referer", ln.referer)
                put("userAgent", "")
                put("cookie", "")
                put("episodes", epsArr)
            })
        }

        val activeCleanName = cleanNames.getOrNull(activeLineIdx) ?: (curLine?.sourceName ?: "直连线路")
        updateCastRemoteUi(statusHint = "正在向「${device.name}」发送直连任务与弹幕...")

        castExecutor.execute {
            val fallbackProxy = if (currentReferer.isNotBlank()) {
                LocalStreamProxyServer.buildLanProxyUrl(rawUrl, adFilterOn, currentReferer).orEmpty()
            } else {
                ""
            }

            val payload = JSONObject().apply {
                put("title", mediaTitle)
                put("mediaKey", mediaKey)
                put("sourceId", curLine?.sourceId.orEmpty())
                put("sourceName", activeCleanName)
                put("episodeIndex", activeEpIdx)
                put("episodeName", epName)
                put("url", rawUrl)
                put("referer", currentReferer)
                put("userAgent", "")
                put("cookie", "")
                put("fallbackProxyUrl", fallbackProxy)
                put("adFilter", adFilterOn)
                put("positionSec", seekSec)
                put("speed", castTvSpeed.toDouble())
                put("skipIntroSec", skipIntroSec)
                put("skipOutroSec", skipOutroSec)
                put("autoNextEpisode", autoNextEpisode)
                put("danmakuEnabled", castTvDanmakuEnabled)
                put("danmakuOpacity", danmakuView.opacity.toDouble())
                put("danmakuFontSize", danmakuView.fontSizeSp.toDouble())
                put("danmakuAreaPercent", (danmakuView.displayAreaRatio * 100f).toInt().coerceIn(25, 100))
                put("danmakuLineHeight", danmakuView.lineHeightScale.toDouble())
                put("danmakuSpeed", danmakuView.speedFactor.toDouble())
                put("danmakuShowScroll", danmakuView.showScroll)
                put("danmakuShowTop", danmakuView.showTop)
                put("danmakuShowBottom", danmakuView.showBottom)
                put("danmakuColorEnabled", danmakuView.colorEnabled)
                put("danmakuItemsJson", lastDanmakuItemsJson)
                put("githubProxyPrefix", githubProxyPrefix)
                put("episodes", episodesJson)
                put("backupLines", backupLinesJson)
            }

            val (ok, msg) = CineCastClient.castToTv(device, payload)
            mainHandler.post {
                if (isFinishing || isDestroyed || activeCineCastDevice?.id != device.id) return@post
                if (ok) {
                    castIsPlaying = true
                    castPositionSec = seekSec.toLong()
                    updateCastRemoteUi(statusHint = "播放中")
                    mainHandler.removeCallbacks(castStatusPoller)
                    mainHandler.postDelayed(castStatusPoller, 1200L)
                } else {
                    castIsPlaying = false
                    updateCastRemoteUi(statusHint = "连接失败：$msg")
                    showHud("投屏失败：$msg")
                }
            }
        }
    }

    private fun forwardLiveDanmakuToCineTvIfActive(itemsJson: String) {
        val cineTv = activeCineCastDevice ?: return
        if (itemsJson.length <= 4) return
        castExecutor.execute {
            CineCastClient.pushDanmaku(cineTv, itemsJson)
        }
    }

    private fun cycleCastTvSpeed() {
        val cineTv = activeCineCastDevice ?: return
        val speeds = listOf(0.75f, 1.0f, 1.25f, 1.5f, 2.0f)
        val curIdx = speeds.indexOfFirst { abs(it - castTvSpeed) < 0.05f }
        val nextSpeed = speeds[(curIdx + 1) % speeds.size]
        castTvSpeed = nextSpeed
        castRemoteSpeedBtn.text = "${nextSpeed}x"
        castExecutor.execute {
            CineCastClient.sendControl(cineTv, "speed", speed = nextSpeed)
        }
    }

    private fun toggleCastTvDanmaku() {
        val cineTv = activeCineCastDevice ?: return
        val next = !castTvDanmakuEnabled
        castTvDanmakuEnabled = next
        updateCastRemoteUi()
        castExecutor.execute {
            CineCastClient.sendControl(cineTv, "danmaku", enabled = next)
        }
    }

    private fun startCastingToDevice(device: DlnaDevice) {
        if (activeCineCastDevice != null) {
            cleanupCastSession(sendStopToTv = false)
        }
        activeCastDevice = device
        val startSec = lastKnownPositionSec.toLong().coerceAtLeast(0L)
        pauseAndSilence()
        setControlsVisible(false)
        updateCastRemoteUi(statusHint = "连接中...")
        castRemoteOverlay.visibility = View.VISIBLE
        castBtn.background = pillBg(Color.argb(120, 22, 163, 74), 10)
        CastKeepAliveService.onStopRequestedFromNotification = {
            mainHandler.post { stopCasting(resumeLocal = false) }
        }
        pushCurrentMediaToTv(device, startSec)
    }

    private fun pushCurrentMediaToTv(device: DlnaDevice, seekSec: Long) {
        val rawUrl = currentRawMediaUrl.ifBlank { extractRawMediaUrl(currentPlayableUrl) }
        if (rawUrl.isBlank()) {
            showHud("视频流尚未就绪")
            return
        }
        val curLine = lines.getOrNull(activeLineIdx)
        val curEp = curLine?.episodes?.getOrNull(activeEpIdx)
        val castTitle = if (curEp != null) "$mediaTitle ${curEp.name}" else mediaTitle
        val isHls = rawUrl.contains(".m3u8", ignoreCase = true) || rawUrl.contains("m3u8", ignoreCase = true)

        updateCastRemoteUi(statusHint = "连接中...")

        castExecutor.execute {
            val targetUrl = if (castUseProxy) {
                LocalStreamProxyServer.buildLanProxyUrl(rawUrl, adFilterOn, currentReferer) ?: rawUrl
            } else {
                LocalStreamProxyServer.stopLanServer()
                rawUrl
            }

            if (castUseProxy && (targetUrl.contains("/dlna/") || targetUrl.contains("/proxy/"))) {
                CastKeepAliveService.start(this, device.friendlyName, castTitle)
            } else {
                CastKeepAliveService.stop(this)
            }

            val (ok, msg) = DlnaController.castMedia(
                device = device,
                mediaUrl = targetUrl,
                title = castTitle,
                isHls = isHls,
                seekSec = seekSec
            )

            mainHandler.post {
                if (isFinishing || isDestroyed || activeCastDevice?.udn != device.udn) return@post
                if (ok) {
                    castIsPlaying = true
                    castPositionSec = seekSec
                    updateCastRemoteUi(statusHint = "播放中")
                    mainHandler.removeCallbacks(castStatusPoller)
                    mainHandler.postDelayed(castStatusPoller, 1500L)
                } else {
                    castIsPlaying = false
                    updateCastRemoteUi(statusHint = "推送失败：$msg")
                    showHud("投屏失败：$msg")
                }
            }
        }
    }

    private fun toggleCastProxyMode() {
        if (activeCineCastDevice != null) {
            return
        }
        castUseProxy = !castUseProxy
        val dev = activeCastDevice
        if (dev != null) {
            showHud(if (castUseProxy) "代理投屏" else "直连投屏")
            pushCurrentMediaToTv(dev, castPositionSec)
        } else {
            showHud(if (castUseProxy) "代理投屏" else "直连投屏")
        }
    }

    private fun toggleCastPlayPause() {
        val cineTv = activeCineCastDevice
        if (cineTv != null) {
            val wantPlay = !castIsPlaying
            castExecutor.execute {
                val ok = CineCastClient.sendControl(cineTv, if (wantPlay) "play" else "pause")
                mainHandler.post {
                    if (ok && activeCineCastDevice?.id == cineTv.id) {
                        castIsPlaying = wantPlay
                        updateCastRemoteUi(statusHint = if (wantPlay) "播放中" else "已暂停")
                    }
                }
            }
            return
        }
        val dev = activeCastDevice ?: return
        val wantPlay = !castIsPlaying
        castExecutor.execute {
            val ok = if (wantPlay) DlnaController.play(dev) else DlnaController.pause(dev)
            mainHandler.post {
                if (ok && activeCastDevice?.udn == dev.udn) {
                    castIsPlaying = wantPlay
                    updateCastRemoteUi(statusHint = if (wantPlay) "播放中" else "已暂停")
                }
            }
        }
    }

    private fun pollCastStatusFromTv() {
        if (!isInForeground || isFinishing || isDestroyed) return
        val cineTv = activeCineCastDevice
        if (cineTv != null) {
            castExecutor.execute {
                val status = CineCastClient.queryStatus(cineTv)
                mainHandler.post {
                    if (activeCineCastDevice?.id != cineTv.id || isFinishing || isDestroyed) return@post
                    if (status != null) {
                        if (status.durationSec > 0) {
                            castDurationSec = status.durationSec.toLong()
                            lastKnownDurationSec = status.durationSec
                        }
                        if (!castSeekingByBar && status.positionSec >= 0) {
                            castPositionSec = status.positionSec.toLong()
                            if (status.positionSec > 0) {
                                lastKnownPositionSec = status.positionSec
                            }
                        }
                        castIsPlaying = status.state.equals("PLAYING", ignoreCase = true) ||
                            status.state.equals("BUFFERING", ignoreCase = true)
                        castTvSpeed = status.speed
                        castTvDanmakuEnabled = status.danmakuEnabled

                        val curLine = lines.getOrNull(activeLineIdx)
                        if (curLine != null && status.episodeIndex in curLine.episodes.indices && status.episodeIndex != activeEpIdx && !status.needsPhoneNextEpisode) {
                            activeEpIdx = status.episodeIndex
                            rebuildPortraitLinesAndEpisodes()
                            updateTopBadges()
                        }

                        if (status.needsPhoneNextEpisode &&
                            curLine != null &&
                            status.requestedNextEpisodeIndex in curLine.episodes.indices &&
                            status.requestedNextEpisodeIndex != castLastHandledPhoneNextIdx
                        ) {
                            castLastHandledPhoneNextIdx = status.requestedNextEpisodeIndex
                            playEpisode(activeLineIdx, status.requestedNextEpisodeIndex, 0.0, notifyDanmaku = true)
                        }

                        val speedStr = formatSpeedLabel(status.measuredKbps)
                        val hint = buildString {
                            append(
                                when (status.state.uppercase()) {
                                    "PLAYING" -> "播放中"
                                    "PAUSED" -> "已暂停"
                                    "BUFFERING" -> "缓冲中..."
                                    "ENDED" -> "已播完"
                                    else -> "已连接"
                                }
                            )
                            if (status.sourceName.isNotBlank()) append(" · ").append(status.sourceName)
                            if (speedStr.isNotEmpty()) append(" · ").append(speedStr)
                        }
                        updateCastRemoteUi(statusHint = hint)
                    }
                    mainHandler.removeCallbacks(castStatusPoller)
                    mainHandler.postDelayed(castStatusPoller, 1500L)
                }
            }
            return
        }

        val dev = activeCastDevice ?: return
        castExecutor.execute {
            val status = DlnaController.queryPlaybackStatus(dev)
            mainHandler.post {
                if (activeCastDevice?.udn != dev.udn || isFinishing || isDestroyed) return@post
                if (status != null) {
                    if (status.durationSec > 0) {
                        castDurationSec = status.durationSec
                        lastKnownDurationSec = status.durationSec.toDouble()
                    }
                    if (!castSeekingByBar && status.positionSec >= 0) {
                        castPositionSec = status.positionSec
                        if (status.positionSec > 0) {
                            lastKnownPositionSec = status.positionSec.toDouble()
                        }
                    }
                    castIsPlaying = status.transportState.equals("PLAYING", ignoreCase = true) ||
                        status.transportState.equals("TRANSITIONING", ignoreCase = true)
                    val hint = when (status.transportState.uppercase()) {
                        "PLAYING" -> "播放中"
                        "PAUSED_PLAYBACK" -> "已暂停"
                        "TRANSITIONING" -> "缓冲中..."
                        "STOPPED" -> "已停止"
                        else -> "已连接"
                    }
                    updateCastRemoteUi(statusHint = hint)
                }
                mainHandler.removeCallbacks(castStatusPoller)
                mainHandler.postDelayed(castStatusPoller, 1500L)
            }
        }
    }

    private fun updateCastRemoteUi(statusHint: String? = null) {
        val cineTv = activeCineCastDevice
        val dlnaDev = activeCastDevice
        if (cineTv == null && dlnaDev == null) return
        val curLine = lines.getOrNull(activeLineIdx)
        val curEp = curLine?.episodes?.getOrNull(activeEpIdx)

        if (cineTv != null) {
            castRemoteDeviceText.text = "已投屏 · ${cineTv.name}"
            castRemoteModeBadge.text = "直连"
            castRemoteSpeedBtn.visibility = View.VISIBLE
            castRemoteSpeedBtn.text = "${castTvSpeed}x"
            castRemoteDanmakuBtn.visibility = View.VISIBLE
            castRemoteDanmakuBtn.text = if (castTvDanmakuEnabled) "弹幕:开" else "弹幕:关"
        } else if (dlnaDev != null) {
            castRemoteDeviceText.text = "已投屏 · ${dlnaDev.friendlyName}"
            castRemoteModeBadge.text = if (castUseProxy) "代理" else "直连"
            castRemoteSpeedBtn.visibility = View.GONE
            castRemoteDanmakuBtn.visibility = View.GONE
        }

        castRemoteTitleText.text = if (curEp != null) "$mediaTitle · ${curEp.name}" else mediaTitle
        if (statusHint != null) castRemoteStateText.text = statusHint
        castRemotePlayPauseBtn.text = if (castIsPlaying) "暂停" else "播放"
        if (!castSeekingByBar) {
            if (castDurationSec > 0) {
                castRemoteSeekBar.max = castDurationSec.toInt().coerceAtLeast(1)
                castRemoteSeekBar.progress = castPositionSec.toInt().coerceIn(0, castRemoteSeekBar.max)
            }
            castRemoteTimeText.text = "${formatTime(castPositionSec)} / ${formatTime(castDurationSec)}"
        }
    }

    private fun stopCasting(resumeLocal: Boolean) {
        val resumeSec = castPositionSec.toDouble().coerceAtLeast(lastKnownPositionSec)
        cleanupCastSession(sendStopToTv = true)
        if (::castRemoteOverlay.isInitialized) {
            castRemoteOverlay.visibility = View.GONE
        }
        if (::castBtn.isInitialized) {
            castBtn.background = null
        }
        if (resumeLocal && !isFinishing && !isDestroyed) {
            showHud("已退出投屏")
            val url = currentPlayableUrl
            if (url.isNotBlank()) {
                startMediaUrl(url, currentReferer, resumeSec)
            }
            setControlsVisible(true)
        }
    }

    private fun cleanupCastSession(sendStopToTv: Boolean) {
        mainHandler.removeCallbacks(castStatusPoller)
        cancelCineCastScan?.invoke()
        cancelCineCastScan = null
        dlnaDiscovery?.stopScan()
        val cineTv = activeCineCastDevice
        val dlnaDev = activeCastDevice
        activeCineCastDevice = null
        activeCastDevice = null
        castIsPlaying = false
        CastKeepAliveService.onStopRequestedFromNotification = null
        CastKeepAliveService.stop(this)
        LocalStreamProxyServer.stopLanServer()
        if (sendStopToTv && cineTv != null) {
            castExecutor.execute {
                try {
                    CineCastClient.sendControl(cineTv, "stop")
                } catch (_: Throwable) {}
            }
        }
        if (sendStopToTv && dlnaDev != null) {
            castExecutor.execute {
                try {
                    DlnaController.stop(dlnaDev)
                } catch (_: Throwable) {
                    // ignore
                }
            }
        }
    }

    private fun openQualitySheet() {
        openSheet("清晰度") { box, dark ->
            if (hlsTracks.size > 1) {
                box.addView(makeSheetSection("画质轨道", dark))
                box.addView(makeSheetRow("自动", activeTrackHeight == -1, dark) {
                    activeTrackHeight = -1
                    trackSelector.parameters = trackSelector.buildUponParameters()
                        .clearOverridesOfType(C.TRACK_TYPE_VIDEO)
                        .build()
                    closeSheet()
                    showHud("自动清晰度")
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
                        showHud(opt.label)
                    })
                }
            }

            // 清晰度菜单严格过滤：仅展示包含当前集数的线路；格式严格为：源 · 清晰度 · 下载速度 · 延迟
            val curLine = lines.getOrNull(activeLineIdx)
            val curEp = curLine?.episodes?.getOrNull(activeEpIdx)
            val curLen = curLine?.episodes?.size ?: 0
            val cleanNames = NativeLineDisplay.buildCleanNames(lines)
            val compatible = lines.mapIndexedNotNull { idx, line ->
                val matched = if (idx == activeLineIdx) activeEpIdx
                else NativeEpisodeMatcher.matchEpisodeIndex(line, curEp?.name, curLen)
                if (matched >= 0) Triple(idx, line, matched) else null
            }

            if (hlsTracks.size > 1) {
                box.addView(makeSheetSection("线路（${compatible.size}）", dark))
            }
            compatible.forEach { (idx, line, matchedEpIdx) ->
                val cleanName = cleanNames.getOrNull(idx) ?: line.sourceName
                val kbps = maxOf(probedKbpsByLineKey[line.lineKey] ?: 0.0, line.measuredKbps)
                val height = maxOf(probedHeightByLineKey[line.lineKey] ?: 0, line.detectedHeight)
                val rowText = NativeLineDisplay.formatQualityRow(
                    cleanName = cleanName,
                    detectedHeight = height,
                    qualityLabel = line.qualityLabel,
                    remarks = line.remarks,
                    measuredKbps = kbps,
                    latencyMs = line.latencyMs
                )
                box.addView(
                    makeSheetRow(
                        rowText,
                        idx == activeLineIdx,
                        dark
                    ) {
                        closeSheet()
                        if (idx != activeLineIdx) {
                            userManuallySwitchedLine = true
                            playEpisode(idx, matchedEpIdx, lastKnownPositionSec, notifyDanmaku = false)
                            showHud("已切至 $cleanName")
                        }
                    }
                )
            }
        }
    }

    private fun openSpeedSheet() {
        val speeds = listOf(0.5f, 0.75f, 1.0f, 1.25f, 1.5f, 2.0f, 3.0f)
        openSheet("倍速") { box, dark ->
            for (sp in speeds) {
                val label = if (sp == 1.0f) "1.0x" else "${sp}x"
                box.addView(makeSheetRow(label, abs(currentSpeed - sp) < 0.01f, dark) {
                    currentSpeed = sp
                    exoPlayer?.playbackParameters = PlaybackParameters(sp)
                    danmakuView.playbackSpeed = sp
                    speedBtn.text = if (sp == 1.0f) "倍速" else "${sp}x"
                    closeSheet()
                    showHud("${sp}x")
                })
            }
        }
    }

    private fun openDanmakuSheet() {
        openSheet("弹幕设置") { box, dark ->
            val cardBgColor = if (dark) Color.argb(36, 255, 255, 255) else colorCard
            val cardStroke = if (dark) Color.argb(28, 255, 255, 255) else colorBorder
            val primaryTextColor = if (dark) Color.WHITE else colorText
            val subTextColor = if (dark) Color.argb(185, 218, 224, 222) else colorMuted

            // 1. 弹幕总开关
            box.addView(makeSheetRow(
                if (danmakuView.isDanmakuEnabled) "弹幕：开（${danmakuView.getTotalCount()} 条）"
                else "弹幕：关",
                danmakuView.isDanmakuEnabled,
                dark
            ) {
                danmakuView.isDanmakuEnabled = !danmakuView.isDanmakuEnabled
                updateDanmakuBadge()
                notifyDanmakuSettingsChanged()
                openDanmakuSheet()
            })

            // 2. B 站风格圆角滑块卡片（显示区域 / 不透明度 / 字体大小 / 行高间距 / 弹幕速度）
            val slidersCard = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                background = pillBg(cardBgColor, 14, cardStroke)
                setPadding(dp(12), dp(8), dp(12), dp(2))
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                ).apply { bottomMargin = dp(8) }
            }

            fun addSliderItem(
                title: String,
                maxProgress: Int,
                initialProgress: Int,
                formatVal: (Int) -> String,
                onChanged: (Int) -> Unit
            ) {
                val itemBox = LinearLayout(this).apply {
                    orientation = LinearLayout.VERTICAL
                    layoutParams = LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.WRAP_CONTENT
                    ).apply { bottomMargin = dp(4) }
                }
                val header = LinearLayout(this).apply {
                    orientation = LinearLayout.HORIZONTAL
                    gravity = Gravity.CENTER_VERTICAL
                }
                val labelTv = TextView(this).apply {
                    text = title
                    setTextColor(primaryTextColor)
                    setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
                    layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
                }
                val valTv = TextView(this).apply {
                    text = formatVal(initialProgress)
                    setTextColor(colorBrand)
                    setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
                    typeface = Typeface.DEFAULT_BOLD
                }
                header.addView(labelTv)
                header.addView(valTv)
                itemBox.addView(header)

                val sb = SeekBar(this).apply {
                    max = maxProgress
                    progress = initialProgress.coerceIn(0, maxProgress)
                    progressTintList = ColorStateList.valueOf(colorBrand)
                    thumbTintList = ColorStateList.valueOf(Color.WHITE)
                    progressBackgroundTintList = ColorStateList.valueOf(
                        if (dark) Color.argb(65, 255, 255, 255) else Color.argb(55, 100, 116, 139)
                    )
                    layoutParams = LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.WRAP_CONTENT
                    ).apply { topMargin = dp(2) }
                    setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
                        override fun onProgressChanged(seekBar: SeekBar?, p: Int, fromUser: Boolean) {
                            if (!fromUser) return
                            valTv.text = formatVal(p)
                            onChanged(p)
                        }
                        override fun onStartTrackingTouch(seekBar: SeekBar?) {}
                        override fun onStopTrackingTouch(seekBar: SeekBar?) {
                            notifyDanmakuSettingsChanged()
                        }
                    })
                }
                itemBox.addView(sb)
                slidersCard.addView(itemBox)
            }

            // 显示区域：4 档（25% / 50% / 75% / 100%）
            val areaSteps = listOf(25, 50, 75, 100)
            val initAreaIdx = areaSteps.indices.minByOrNull { abs(areaSteps[it] - (danmakuView.displayAreaRatio * 100f).toInt()) } ?: 2
            addSliderItem(
                title = "显示区域",
                maxProgress = areaSteps.size - 1,
                initialProgress = initAreaIdx,
                formatVal = { idx -> "${areaSteps[idx.coerceIn(0, areaSteps.lastIndex)]}%" },
                onChanged = { idx ->
                    val pct = areaSteps[idx.coerceIn(0, areaSteps.lastIndex)]
                    danmakuView.displayAreaRatio = pct / 100f
                }
            )

            // 不透明度：10% ~ 100%（步进 5%，共 18 步）
            val initOpStep = (((danmakuView.opacity * 100f).toInt() - 10) / 5).coerceIn(0, 18)
            addSliderItem(
                title = "不透明度",
                maxProgress = 18,
                initialProgress = initOpStep,
                formatVal = { p -> "${10 + p * 5}%" },
                onChanged = { p ->
                    danmakuView.opacity = (10 + p * 5) / 100f
                }
            )

            // 字体大小：12sp ~ 28sp（共 16 步）
            val initFontStep = (danmakuView.fontSizeSp.toInt() - 12).coerceIn(0, 16)
            addSliderItem(
                title = "字体大小",
                maxProgress = 16,
                initialProgress = initFontStep,
                formatVal = { p -> "${12 + p}sp" },
                onChanged = { p ->
                    danmakuView.fontSizeSp = (12 + p).toFloat()
                }
            )

            // 行高间距：1.1x ~ 2.0x（步进 0.1，共 9 步）
            val initLhStep = (((danmakuView.lineHeightScale - 1.1f) * 10f).toInt()).coerceIn(0, 9)
            addSliderItem(
                title = "行高间距",
                maxProgress = 9,
                initialProgress = initLhStep,
                formatVal = { p -> String.format(Locale.US, "%.1fx", 1.1f + p * 0.1f) },
                onChanged = { p ->
                    danmakuView.lineHeightScale = 1.1f + p * 0.1f
                }
            )

            // 弹幕速度：0.6x ~ 1.6x（步进 0.1，共 10 步）
            val initSpdStep = (((danmakuView.speedFactor - 0.6f) * 10f).toInt()).coerceIn(0, 10)
            addSliderItem(
                title = "弹幕速度",
                maxProgress = 10,
                initialProgress = initSpdStep,
                formatVal = { p -> String.format(Locale.US, "%.1fx", 0.6f + p * 0.1f) },
                onChanged = { p ->
                    danmakuView.speedFactor = 0.6f + p * 0.1f
                }
            )

            box.addView(slidersCard)

            // 3. 按弹幕类型显示/屏蔽（参考 B 站圆角卡片快捷开关）
            box.addView(makeSheetSection("按弹幕类型显示（点按切换屏蔽）", dark))
            val typeRow = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                ).apply { bottomMargin = dp(10) }
            }
            fun addTypeToggle(label: String, enabled: Boolean, isLast: Boolean, onToggle: () -> Unit) {
                val btn = TextView(this).apply {
                    text = if (enabled) "$label\n显示" else "$label\n已屏蔽"
                    gravity = Gravity.CENTER
                    setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f)
                    typeface = if (enabled) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
                    setTextColor(
                        if (enabled) (if (dark) Color.parseColor("#4ADE80") else colorBrandSoftText)
                        else subTextColor
                    )
                    background = if (enabled) {
                        pillBg(if (dark) Color.argb(60, 22, 163, 74) else colorBrandSoft, 12, colorBrand)
                    } else {
                        pillBg(cardBgColor, 12, cardStroke)
                    }
                    setPadding(dp(4), dp(6), dp(4), dp(6))
                    layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                        if (!isLast) marginEnd = dp(6)
                    }
                    setOnClickListener {
                        onToggle()
                        notifyDanmakuSettingsChanged()
                        openDanmakuSheet()
                    }
                }
                typeRow.addView(btn)
            }
            addTypeToggle("滚动", danmakuView.showScroll, false) { danmakuView.showScroll = !danmakuView.showScroll }
            addTypeToggle("顶部", danmakuView.showTop, false) { danmakuView.showTop = !danmakuView.showTop }
            addTypeToggle("底部", danmakuView.showBottom, false) { danmakuView.showBottom = !danmakuView.showBottom }
            addTypeToggle("彩色", danmakuView.colorEnabled, true) { danmakuView.colorEnabled = !danmakuView.colorEnabled }
            box.addView(typeRow)

            // 4. 弹幕时间轴微调
            box.addView(makeSheetSection("时间轴微调（当前 ${String.format(Locale.US, "%.1f", danmakuView.offsetSec)}s）", dark))
            val offsetRow = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
                    .apply { bottomMargin = dp(10) }
            }
            listOf("-5s" to -5f, "-1s" to -1f, "归零" to 0f, "+1s" to 1f, "+5s" to 5f).forEach { (lbl, delta) ->
                offsetRow.addView(makeVideoChip(lbl) {
                    if (delta == 0f) danmakuView.resetOffset() else danmakuView.adjustOffset(delta)
                    showHud("弹幕偏移：${String.format(Locale.US, "%.1f", danmakuView.offsetSec)}s")
                    openDanmakuSheet()
                })
            }
            box.addView(offsetRow)

            // 5. 跳过片头片尾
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

    private fun finishWithResult(openRoute: String? = null) {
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
            put("danmakuOpacity", (danmakuView.opacity * 100).toInt() / 100.0)
            put("danmakuFontSize", danmakuView.fontSizeSp.toInt())
            put("danmakuAreaPercent", (danmakuView.displayAreaRatio * 100f).toInt().coerceIn(25, 100))
            put("danmakuLineHeight", (danmakuView.lineHeightScale * 100).toInt() / 100.0)
            put("danmakuSpeed", (danmakuView.speedFactor * 100).toInt() / 100.0)
            put("danmakuShowTop", danmakuView.showTop)
            put("danmakuShowBottom", danmakuView.showBottom)
            put("danmakuShowScroll", danmakuView.showScroll)
            put("danmakuColorEnabled", danmakuView.colorEnabled)
            put("isFavorited", isFavorited)
            if (!openRoute.isNullOrBlank()) {
                put("openRoute", openRoute)
            }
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
        if (isCasting) {
            wasPausedByBackground = false
            pauseAndSilence()
            mainHandler.removeCallbacks(castStatusPoller)
            mainHandler.post(castStatusPoller)
            return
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
        LocalStreamProxyServer.setPausedStealMode(false)
        mainHandler.removeCallbacks(castStatusPoller)
        if (isCasting) {
            // 投屏期间本机 ExoPlayer 已静音暂停；CineBox TV 零中转模式下手机息屏后电视继续独立播放
            pauseAndSilence()
            return
        }
        wasPausedByBackground = true
        pauseAndSilence()
    }

    override fun onStop() {
        super.onStop()
        isInForeground = false
        LocalStreamProxyServer.setPausedStealMode(false)
        mainHandler.removeCallbacks(castStatusPoller)
        if (isCasting) {
            pauseAndSilence()
            return
        }
        wasPausedByBackground = true
        // 无论普通切后台还是关闭小窗，非投屏态 onStop 一律无条件强制停播静音
        pauseAndSilence()
        val inPip = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && isInPictureInPictureMode
        if (enteredPipByUser && !inPip && !isChangingConfigurations) {
            enteredPipByUser = false
            forceStopAndFinish()
        }
    }

    override fun onDestroy() {
        isInForeground = false
        probeGeneration.incrementAndGet()
        unregisterSystemStatusMonitors()
        // 若为 CineBox TV 极速直连模式，退出播放页不发 stop，让电视继续独立播完；传统 DLNA 代理模式则发 stop 释放代理
        cleanupCastSession(sendStopToTv = activeCastDevice != null)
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

/**
 * 顶部状态栏纯矢量电池图标（外框 + 正极凸点 + 动态电量比例填充 + 充电闪电标识）
 */
private class BatteryIconView(context: Context) : View(context) {
    private var levelPct = 100
    private var isCharging = false

    private val strokePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        color = Color.argb(230, 255, 255, 255)
    }
    private val fillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.FILL
        color = Color.WHITE
    }
    private val boltPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.FILL
        color = Color.WHITE
    }
    private val bodyRect = RectF()
    private val innerRect = RectF()
    private val tipRect = RectF()
    private val boltPath = Path()

    fun update(level: Int, charging: Boolean) {
        val nextLevel = level.coerceIn(0, 100)
        if (levelPct == nextLevel && isCharging == charging) return
        levelPct = nextLevel
        isCharging = charging
        invalidate()
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val w = width.toFloat()
        val h = height.toFloat()
        if (w <= 0f || h <= 0f) return

        val strokeW = (h * 0.11f).coerceAtLeast(1.8f)
        strokePaint.strokeWidth = strokeW

        val tipW = (w * 0.10f).coerceAtLeast(2.2f)
        val tipGap = (w * 0.04f).coerceAtLeast(1.2f)
        val bodyRight = w - tipW - tipGap
        val halfS = strokeW / 2f
        val corner = h * 0.22f

        bodyRect.set(halfS, halfS, bodyRight - halfS, h - halfS)
        canvas.drawRoundRect(bodyRect, corner, corner, strokePaint)

        // 右侧正极小凸点
        val tipTop = h * 0.30f
        val tipBottom = h * 0.70f
        tipRect.set(bodyRight + tipGap * 0.4f, tipTop, w, tipBottom)
        fillPaint.color = Color.argb(230, 255, 255, 255)
        canvas.drawRoundRect(tipRect, tipW / 2f, tipW / 2f, fillPaint)

        // 内部按电量比例填充
        val pad = strokeW * 1.45f
        val maxFillW = (bodyRight - pad * 2f).coerceAtLeast(0f)
        val fillW = maxFillW * (levelPct / 100f)
        if (fillW > 0.5f) {
            fillPaint.color = when {
                isCharging -> Color.parseColor("#4ADE80")
                levelPct <= 20 -> Color.parseColor("#EF4444")
                else -> Color.WHITE
            }
            innerRect.set(pad, pad, pad + fillW, h - pad)
            canvas.drawRoundRect(innerRect, corner * 0.45f, corner * 0.45f, fillPaint)
        }

        // 充电闪电图标
        if (isCharging) {
            val cx = bodyRight * 0.5f
            val cy = h * 0.5f
            val bw = bodyRight * 0.20f
            val bh = h * 0.34f
            boltPath.reset()
            boltPath.moveTo(cx + bw * 0.18f, cy - bh)
            boltPath.lineTo(cx - bw * 0.52f, cy + bh * 0.08f)
            boltPath.lineTo(cx - bw * 0.02f, cy + bh * 0.08f)
            boltPath.lineTo(cx - bw * 0.22f, cy + bh)
            boltPath.lineTo(cx + bw * 0.52f, cy - bh * 0.08f)
            boltPath.lineTo(cx + bw * 0.02f, cy - bh * 0.08f)
            boltPath.close()
            boltPaint.color = Color.argb(245, 20, 24, 22)
            canvas.drawPath(boltPath, boltPaint)
        }
    }
}
