package com.q43353646.cinebox.tv

import android.content.Context
import android.content.Intent
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.StateListDrawable
import android.media.AudioManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.TypedValue
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import androidx.annotation.OptIn
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.PlayerView
import java.util.Locale
import java.util.concurrent.Executors
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * CineBox TV 全屏大屏播放器：
 * - Media3 ExoPlayer（30s/120s 抗卡顿大缓冲 + 硬解失败自动软解降级）
 * - 本地 TvStreamProxyServer 零手机中转直连（自动适配低内存盒子磁盘环缓存）
 * - 锯齿/长卡顿/低速自主换源 + 403 自动降级备用线/手机兜底代理
 * - 60fps 大屏弹幕（手机首集推送 + 离线连播自动 5 平台抓取）
 * - 全功能 D-Pad 遥控器交互（确定暂停 / 左右快进退 / 上下菜单选集换源倍速比例弹幕 / 双击返回退出）
 */
@OptIn(UnstableApi::class)
class TvPlayerActivity : AppCompatActivity(), TvPlayerListener {

    private val mainHandler = Handler(Looper.getMainLooper())
    private val bgPool = Executors.newCachedThreadPool()

    private var player: ExoPlayer? = null
    private lateinit var playerView: PlayerView
    private lateinit var danmakuView: TvDanmakuView
    private lateinit var bufferingBox: LinearLayout
    private lateinit var bufferingLabel: TextView
    private lateinit var centerPauseBadge: View
    private lateinit var toastBanner: TextView

    // 底部信息 OSD
    private lateinit var osdBar: LinearLayout
    private lateinit var osdTitleView: TextView
    private lateinit var osdMetaView: TextView
    private lateinit var osdTimeView: TextView
    private lateinit var osdProgressBar: ProgressBar

    // 遥控器交互菜单抽屉
    private lateinit var menuOverlay: LinearLayout
    private lateinit var menuTabBar: LinearLayout
    private lateinit var menuItemsContainer: LinearLayout
    private var menuVisible = false
    private var activeMenuTab = 0 // 0=选集, 1=线路, 2=倍速, 3=画面比例, 4=弹幕

    private var currentPayload: TvCastPayload? = null
    private var currentEpisodes: List<TvEpisodeItem> = emptyList()
    private var currentBackupLines: List<TvBackupLine> = emptyList()
    private var activeEpisodeIndex = 0
    private var activeSourceId = ""
    private var activeSourceName = ""
    private var activeReferer = ""
    private var activeUserAgent = ""
    private var activeCookie = ""
    private var activeRawUrl = ""
    private var usingProxyFallback = false
    private var currentAspectMode = "fit" // fit | fill
    private var currentSpeed = 1.0f
    private var pendingSeekSec = 0.0
    private var hasAppliedSkipIntro = false
    private var hasTriggeredOutroNext = false
    private var needsPhoneNextEpisode = false
    private var requestedNextEpIdx = -1
    private var phoneNextFallbackRunnable: Runnable? = null

    private val stallDetector = TvStallDetector()
    private val lineHealth = TvLineHealthTracker()
    private val triedLineKeys = mutableSetOf<String>()
    private var lastSampleSeq = 0L
    private var lastBackPressAt = 0L

    private val hideOsdRunnable = Runnable {
        if (!menuVisible && player?.isPlaying == true) {
            osdBar.visibility = View.GONE
        }
    }

    private val hideToastRunnable = Runnable {
        toastBanner.visibility = View.GONE
    }

    private val tickRunnable = object : Runnable {
        override fun run() {
            onPeriodicTick()
            mainHandler.postDelayed(this, 500L)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        applyImmersiveFullscreen()
        TvStreamProxyServer.ensureStarted(this)
        setContentView(buildPlayerLayout())
        initExoPlayer()
        TvStateBus.activePlayerListener = this

        val initial = TvStateBus.latestPayload
        if (initial != null) {
            applyCastPayload(initial)
        } else {
            showToast("等待手机端投屏...")
        }
        mainHandler.postDelayed(tickRunnable, 500L)
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) applyImmersiveFullscreen()
    }

    private fun applyImmersiveFullscreen() {
        WindowCompat.setDecorFitsSystemWindows(window, false)
        val controller = WindowInsetsControllerCompat(window, window.decorView)
        controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        controller.hide(WindowInsetsCompat.Type.systemBars())
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        TvStateBus.latestPayload?.let { applyCastPayload(it) }
    }

    override fun onStop() {
        super.onStop()
        TvStreamProxyServer.setPausedStealMode(false)
    }

    override fun onDestroy() {
        mainHandler.removeCallbacksAndMessages(null)
        if (TvStateBus.activePlayerListener === this) {
            TvStateBus.activePlayerListener = null
        }
        releasePlayer()
        TvStreamProxyServer.clearSessionCaches()
        TvStateBus.updateStatus(TvStatusSnapshot(state = "IDLE"))
        super.onDestroy()
    }

    override fun onCastReceived(payload: TvCastPayload) {
        mainHandler.post { applyCastPayload(payload) }
    }

    override fun onControlReceived(cmd: TvControlCommand) {
        mainHandler.post { handleControlCommand(cmd) }
    }

    override fun onDanmakuPushed(danmakuJson: String) {
        mainHandler.post {
            danmakuView.setItemsFromJson(danmakuJson)
            publishStatus()
        }
    }

    private fun dp(v: Int): Int =
        TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), resources.displayMetrics).toInt()

    private fun buildPlayerLayout(): View {
        val root = FrameLayout(this).apply {
            setBackgroundColor(Color.BLACK)
        }

        playerView = PlayerView(this).apply {
            useController = false
            resizeMode = AspectRatioFrameLayout.RESIZE_MODE_FIT
            setShutterBackgroundColor(Color.BLACK)
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
            setOnClickListener {
                if (menuVisible) hideMenu() else showOsdTemporarily()
            }
        }
        root.addView(playerView)

        danmakuView = TvDanmakuView(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
            currentPositionProvider = {
                val ms = player?.currentPosition ?: 0L
                ms / 1000.0
            }
        }
        root.addView(danmakuView)

        // 中央暂停大图标
        centerPauseBadge = buildCenterPauseIcon().apply {
            visibility = View.GONE
            setOnClickListener { togglePlayPause() }
        }
        root.addView(
            centerPauseBadge,
            FrameLayout.LayoutParams(dp(84), dp(84), Gravity.CENTER)
        )

        // 中央缓冲提示胶囊
        bufferingBox = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(20), dp(12), dp(20), dp(12))
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#CC111E18"))
                setStroke(dp(1), Color.parseColor("#34B37A"))
                cornerRadius = dp(24).toFloat()
            }
            visibility = View.GONE
        }
        val spinner = ProgressBar(this).apply {
            isIndeterminate = true
            layoutParams = LinearLayout.LayoutParams(dp(24), dp(24)).apply { marginEnd = dp(12) }
        }
        bufferingLabel = TextView(this).apply {
            text = "缓冲中..."
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
        }
        bufferingBox.addView(spinner)
        bufferingBox.addView(bufferingLabel)
        root.addView(
            bufferingBox,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT,
                FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.CENTER
            )
        )

        // 顶部提示条
        toastBanner = TextView(this).apply {
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14.5f)
            typeface = Typeface.DEFAULT_BOLD
            setPadding(dp(18), dp(10), dp(18), dp(10))
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#D9142B22"))
                setStroke(dp(1), Color.parseColor("#47C78E"))
                cornerRadius = dp(20).toFloat()
            }
            visibility = View.GONE
        }
        root.addView(
            toastBanner,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT,
                FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.TOP or Gravity.CENTER_HORIZONTAL
            ).apply { topMargin = dp(26) }
        )

        // 底部极简 OSD 进度与状态栏
        osdBar = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(32), dp(18), dp(32), dp(22))
            background = GradientDrawable(
                GradientDrawable.Orientation.TOP_BOTTOM,
                intArrayOf(Color.TRANSPARENT, Color.parseColor("#DD08100D"))
            )
            visibility = View.GONE
        }
        val osdHeaderRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        osdTitleView = TextView(this).apply {
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 20f)
            typeface = Typeface.DEFAULT_BOLD
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        }
        osdTimeView = TextView(this).apply {
            setTextColor(Color.parseColor("#D4E7DD"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
            typeface = Typeface.MONOSPACE
        }
        osdHeaderRow.addView(osdTitleView)
        osdHeaderRow.addView(osdTimeView)

        osdMetaView = TextView(this).apply {
            setTextColor(Color.parseColor("#8CC9AA"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            setPadding(0, dp(4), 0, dp(10))
        }
        osdProgressBar = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 1000
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(6))
        }
        val osdHint = TextView(this).apply {
            text = "确定 暂停 · 左右 快进退 · 上下 菜单 · 返回 退出"
            setTextColor(Color.parseColor("#92ADA0"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            setPadding(0, dp(8), 0, 0)
        }
        osdBar.addView(osdHeaderRow)
        osdBar.addView(osdMetaView)
        osdBar.addView(osdProgressBar)
        osdBar.addView(osdHint)
        root.addView(
            osdBar,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM
            )
        )

        // 遥控器交互底部菜单
        menuOverlay = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(32), dp(18), dp(32), dp(24))
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#EB0F1C17"))
                setStroke(dp(1), Color.parseColor("#2A5945"))
                cornerRadii = floatArrayOf(dp(20).toFloat(), dp(20).toFloat(), dp(20).toFloat(), dp(20).toFloat(), 0f, 0f, 0f, 0f)
            }
            visibility = View.GONE
        }
        menuTabBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, 0, 0, dp(14))
        }
        val itemsScroll = HorizontalScrollView(this).apply {
            isHorizontalScrollBarEnabled = false
        }
        menuItemsContainer = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        itemsScroll.addView(menuItemsContainer)
        menuOverlay.addView(menuTabBar)
        menuOverlay.addView(itemsScroll)
        root.addView(
            menuOverlay,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM
            )
        )

        return root
    }

    private fun buildCenterPauseIcon(): View {
        return object : View(this) {
            private val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = Color.parseColor("#AA0D1613")
                style = Paint.Style.FILL
            }
            private val ringPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = Color.parseColor("#52E0A2")
                style = Paint.Style.STROKE
                strokeWidth = dp(2).toFloat()
            }
            private val triPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = Color.WHITE
                style = Paint.Style.FILL
            }

            override fun onDraw(canvas: Canvas) {
                super.onDraw(canvas)
                val cx = width / 2f
                val cy = height / 2f
                val r = width / 2f - dp(3)
                canvas.drawCircle(cx, cy, r, bgPaint)
                canvas.drawCircle(cx, cy, r, ringPaint)
                val triSize = r * 0.48f
                val path = Path().apply {
                    moveTo(cx - triSize * 0.55f, cy - triSize * 0.85f)
                    lineTo(cx + triSize * 1.05f, cy)
                    lineTo(cx - triSize * 0.55f, cy + triSize * 0.85f)
                    close()
                }
                canvas.drawPath(path, triPaint)
            }
        }
    }

    private fun initExoPlayer() {
        val loadControl = DefaultLoadControl.Builder()
            .setBufferDurationsMs(
                30_000, // minBufferMs
                120_000, // maxBufferMs
                1_500, // bufferForPlaybackMs
                6_000 // bufferForPlaybackAfterRebufferMs
            )
            .setPrioritizeTimeOverSizeThresholds(true)
            .build()

        val renderersFactory = DefaultRenderersFactory(this)
            .setEnableDecoderFallback(true)

        val dataSourceFactory = OkHttpDataSource.Factory(TvOkHttp.mediaClient)
            .setUserAgent(TvOkHttp.DEFAULT_UA)

        val exo = ExoPlayer.Builder(this, renderersFactory)
            .setLoadControl(loadControl)
            .setMediaSourceFactory(DefaultMediaSourceFactory(dataSourceFactory))
            .build()

        exo.addListener(object : Player.Listener {
            override fun onPlaybackStateChanged(playbackState: Int) {
                when (playbackState) {
                    Player.STATE_BUFFERING -> {
                        bufferingBox.visibility = View.VISIBLE
                        danmakuView.isPlaying = false
                        val reason = stallDetector.onBufferingStart()
                        if (reason != null) {
                            handleAutoSwitchOnStall(reason)
                        }
                    }
                    Player.STATE_READY -> {
                        bufferingBox.visibility = View.GONE
                        val playing = exo.isPlaying
                        danmakuView.isPlaying = playing
                        centerPauseBadge.visibility = if (playing) View.GONE else View.VISIBLE
                        if (playing) stallDetector.onPlaying()
                        if (pendingSeekSec > 1.0) {
                            val targetMs = (pendingSeekSec * 1000.0).toLong()
                            pendingSeekSec = 0.0
                            exo.seekTo(targetMs)
                            danmakuView.seekTo(targetMs / 1000.0)
                        }
                        tryApplySkipIntro()
                    }
                    Player.STATE_ENDED -> {
                        bufferingBox.visibility = View.GONE
                        danmakuView.isPlaying = false
                        handleEpisodeEnded()
                    }
                    else -> Unit
                }
                publishStatus()
            }

            override fun onIsPlayingChanged(isPlaying: Boolean) {
                danmakuView.isPlaying = isPlaying
                centerPauseBadge.visibility = if (!isPlaying && exo.playbackState == Player.STATE_READY) View.VISIBLE else View.GONE
                if (isPlaying) {
                    stallDetector.onPlaying()
                    TvStreamProxyServer.setPausedStealMode(false)
                } else {
                    stallDetector.onPaused()
                    TvStreamProxyServer.setPausedStealMode(!isFinishing && !isDestroyed && !exo.playWhenReady)
                }
                publishStatus()
            }

            override fun onPlayerError(error: PlaybackException) {
                bufferingBox.visibility = View.GONE
                danmakuView.isPlaying = false
                handlePlaybackFailure(error.errorCodeName)
            }
        })

        player = exo
        playerView.player = exo
    }

    private fun releasePlayer() {
        try {
            player?.stop()
            player?.release()
        } catch (_: Exception) {}
        player = null
    }

    private fun applyCastPayload(payload: TvCastPayload) {
        cancelPhoneNextFallback()
        currentPayload = payload
        currentEpisodes = if (payload.episodes.isNotEmpty()) {
            payload.episodes
        } else {
            listOf(TvEpisodeItem(payload.episodeName, payload.url, false))
        }
        currentBackupLines = payload.backupLines
        activeEpisodeIndex = payload.episodeIndex.coerceIn(0, max(0, currentEpisodes.lastIndex))
        activeSourceId = payload.sourceId
        activeSourceName = payload.sourceName
        activeReferer = payload.referer
        activeUserAgent = payload.userAgent
        activeCookie = payload.cookie
        usingProxyFallback = false
        needsPhoneNextEpisode = false
        requestedNextEpIdx = -1
        triedLineKeys.clear()
        currentSpeed = payload.speed.coerceIn(0.5f, 3.0f)

        danmakuView.applyConfig(payload)
        danmakuView.playbackSpeed = currentSpeed
        if (payload.danmakuItemsJson.length > 4) {
            danmakuView.setItemsFromJson(payload.danmakuItemsJson)
        } else {
            danmakuView.setItemsFromJson("[]")
            fetchDanmakuAsync(payload.title, activeEpisodeIndex, payload.episodeName)
        }

        startStreamUrl(
            rawUrl = payload.url,
            startPosSec = payload.positionSec,
            adFilter = payload.adFilter,
            useRawDirectly = false
        )
        showOsdTemporarily()
    }

    private fun startStreamUrl(
        rawUrl: String,
        startPosSec: Double,
        adFilter: Boolean,
        useRawDirectly: Boolean
    ) {
        val exo = player ?: return
        activeRawUrl = rawUrl
        pendingSeekSec = startPosSec.coerceAtLeast(0.0)
        hasAppliedSkipIntro = startPosSec > 5.0
        hasTriggeredOutroNext = false
        stallDetector.reset()
        TvStreamProxyServer.clearSessionCaches()
        lastSampleSeq = TvStreamProxyServer.getRuntimeStreamStats().sampleSeq

        val finalUrl = if (useRawDirectly) {
            rawUrl
        } else {
            TvStreamProxyServer.buildPlayUrl(
                rawUrl = rawUrl,
                referer = activeReferer,
                userAgent = activeUserAgent,
                cookie = activeCookie,
                adFilter = adFilter
            )
        }

        val isHls = rawUrl.contains(".m3u8", ignoreCase = true) ||
            rawUrl.contains("m3u8", ignoreCase = true) ||
            finalUrl.contains(".m3u8", ignoreCase = true)
        val mediaItemBuilder = MediaItem.Builder().setUri(finalUrl)
        if (isHls) {
            mediaItemBuilder.setMimeType(MimeTypes.APPLICATION_M3U8)
        }

        bufferingBox.visibility = View.VISIBLE
        bufferingLabel.text = "缓冲中..."
        exo.playbackParameters = PlaybackParameters(currentSpeed)
        exo.setMediaItem(mediaItemBuilder.build())
        exo.prepare()
        exo.playWhenReady = true
        publishStatus()
    }

    private fun handlePlaybackFailure(reason: String) {
        val payload = currentPayload ?: return
        val curPos = (player?.currentPosition ?: 0L) / 1000.0
        lineHealth.markSlow(activeSourceId, activeRawUrl)

        // 1. 优先尝试从手机下发的直连备用线里无缝同集换源
        val curEpName = currentEpisodes.getOrNull(activeEpisodeIndex)?.name ?: payload.episodeName
        val candidate = lineHealth.pickBestBackupLine(
            lines = currentBackupLines,
            currentSourceId = activeSourceId,
            targetEpName = curEpName,
            targetEpIndex = activeEpisodeIndex,
            triedKeys = triedLineKeys
        )
        if (candidate != null) {
            val (line, epIdx) = candidate
            switchToBackupLine(line, epIdx, curPos, "")
            return
        }

        // 2. 若直连均失败（例如源站 403/IP 锁）且存在手机短路径兜底代理 URL，自动降级播放
        if (!usingProxyFallback && payload.fallbackProxyUrl.isNotBlank()) {
            usingProxyFallback = true
            startStreamUrl(
                rawUrl = payload.fallbackProxyUrl,
                startPosSec = curPos,
                adFilter = false,
                useRawDirectly = true
            )
            return
        }

        showToast("播放失败（$reason），按上下键切源")
        publishStatus()
    }

    private fun handleAutoSwitchOnStall(reason: TvStallReason) {
        val payload = currentPayload ?: return
        if (currentBackupLines.isEmpty()) return
        val curPos = (player?.currentPosition ?: 0L) / 1000.0
        val curEpName = currentEpisodes.getOrNull(activeEpisodeIndex)?.name ?: payload.episodeName
        lineHealth.markSlow(activeSourceId, activeRawUrl)

        val candidate = lineHealth.pickBestBackupLine(
            lines = currentBackupLines,
            currentSourceId = activeSourceId,
            targetEpName = curEpName,
            targetEpIndex = activeEpisodeIndex,
            triedKeys = triedLineKeys
        ) ?: return

        val (line, epIdx) = candidate
        switchToBackupLine(line, epIdx, curPos, "")
    }

    private fun switchToBackupLine(line: TvBackupLine, epIdx: Int, resumeSec: Double, notice: String) {
        val ep = line.episodes.getOrNull(epIdx) ?: return
        triedLineKeys.add(line.lineKey.ifEmpty { line.sourceId })
        currentEpisodes = line.episodes
        activeEpisodeIndex = epIdx
        activeSourceId = line.sourceId
        activeSourceName = line.sourceName
        activeReferer = line.referer
        activeUserAgent = line.userAgent
        activeCookie = line.cookie
        usingProxyFallback = false
        if (notice.isNotBlank()) showToast(notice)
        startStreamUrl(
            rawUrl = ep.url,
            startPosSec = resumeSec,
            adFilter = currentPayload?.adFilter ?: true,
            useRawDirectly = false
        )
    }

    private fun switchToEpisode(index: Int) {
        val payload = currentPayload ?: return
        val ep = currentEpisodes.getOrNull(index) ?: return
        cancelPhoneNextFallback()
        activeEpisodeIndex = index
        usingProxyFallback = false
        needsPhoneNextEpisode = false
        requestedNextEpIdx = -1

        if (ep.needsSniff) {
            // 网页嗅探源：先向在线手机发出续播请求，若 4 秒手机无响应（已息屏/退出）自动切直连备选线
            needsPhoneNextEpisode = true
            requestedNextEpIdx = index
            publishStatus()
            val fallback = Runnable {
                if (needsPhoneNextEpisode && requestedNextEpIdx == index) {
                    val backup = lineHealth.pickBestBackupLine(
                        lines = currentBackupLines,
                        currentSourceId = "",
                        targetEpName = ep.name,
                        targetEpIndex = index,
                        triedKeys = emptySet()
                    )
                    if (backup != null) {
                        needsPhoneNextEpisode = false
                        requestedNextEpIdx = -1
                        switchToBackupLine(backup.first, backup.second, 0.0, "")
                        fetchDanmakuAsync(payload.title, backup.second, ep.name)
                    } else {
                        showToast("下一集需手机端在线")
                    }
                }
            }
            phoneNextFallbackRunnable = fallback
            mainHandler.postDelayed(fallback, 4_000L)
            return
        }

        danmakuView.setItemsFromJson("[]")
        fetchDanmakuAsync(payload.title, index, ep.name)
        startStreamUrl(
            rawUrl = ep.url,
            startPosSec = 0.0,
            adFilter = payload.adFilter,
            useRawDirectly = false
        )
    }

    private fun cancelPhoneNextFallback() {
        phoneNextFallbackRunnable?.let { mainHandler.removeCallbacks(it) }
        phoneNextFallbackRunnable = null
    }

    private fun fetchDanmakuAsync(title: String, epIndex: Int, epName: String) {
        val epNum = TvProtocolUtils.extractEpisodeNumber(epName, epIndex + 1)
        val expectedEp = epIndex
        bgPool.execute {
            val json = TvDanmakuFetcher.fetchDanmakuJson(title, epNum)
            if (json.length > 4) {
                mainHandler.post {
                    if (activeEpisodeIndex == expectedEp) {
                        danmakuView.setItemsFromJson(json)
                        publishStatus()
                    }
                }
            }
        }
    }

    private fun handleEpisodeEnded() {
        val payload = currentPayload ?: return
        if (!payload.autoNextEpisode) return
        val nextIdx = activeEpisodeIndex + 1
        if (nextIdx < currentEpisodes.size) {
            switchToEpisode(nextIdx)
        } else {
            showToast("已是最后一集")
        }
    }

    private fun tryApplySkipIntro() {
        val payload = currentPayload ?: return
        val exo = player ?: return
        if (hasAppliedSkipIntro || payload.skipIntroSec <= 0) return
        val curSec = exo.currentPosition / 1000.0
        val durSec = exo.duration.takeIf { it > 0 }?.div(1000.0) ?: 0.0
        if (curSec < payload.skipIntroSec - 1 && (durSec <= 0.0 || durSec > payload.skipIntroSec + 30)) {
            hasAppliedSkipIntro = true
            exo.seekTo(payload.skipIntroSec * 1000L)
            danmakuView.seekTo(payload.skipIntroSec.toDouble())
        }
    }

    private fun onPeriodicTick() {
        val exo = player ?: return
        val posSec = exo.currentPosition / 1000.0
        val durSec = exo.duration.takeIf { it > 0 }?.div(1000.0) ?: 0.0
        val bufferedAheadSec = max(0.0, (exo.bufferedPosition - exo.currentPosition) / 1000.0)

        // 1. 检测卡顿与吞吐量
        if (exo.playbackState == Player.STATE_BUFFERING) {
            val stats = TvStreamProxyServer.getRuntimeStreamStats()
            val speedText = TvProtocolUtils.formatSpeedLabel(stats.recentKbps)
            bufferingLabel.text = if (speedText.isNotEmpty()) "缓冲中 · $speedText" else "缓冲中..."
            val longStall = stallDetector.evaluateSingleStall()
            if (longStall != null) {
                handleAutoSwitchOnStall(longStall)
            }
        }
        val stats = TvStreamProxyServer.getRuntimeStreamStats()
        if (stats.sampleSeq > lastSampleSeq && stats.recentKbps > 0.0) {
            lastSampleSeq = stats.sampleSeq
            val lowSpeed = stallDetector.onThroughputSample(stats.recentKbps, bufferedAheadSec)
            if (lowSpeed != null) {
                handleAutoSwitchOnStall(lowSpeed)
            }
        }

        // 2. 跳过片尾自动切下一集
        val payload = currentPayload
        if (payload != null && payload.autoNextEpisode && payload.skipOutroSec > 0 && !hasTriggeredOutroNext) {
            if (durSec > payload.skipOutroSec + 30 && posSec >= durSec - payload.skipOutroSec && activeEpisodeIndex + 1 < currentEpisodes.size) {
                hasTriggeredOutroNext = true
                switchToEpisode(activeEpisodeIndex + 1)
            }
        }

        // 3. 刷新底部 OSD
        if (osdBar.visibility == View.VISIBLE) {
            updateOsdContent(posSec, durSec, stats.recentKbps)
        }

        publishStatus()
    }

    private fun formatSpeedText(sp: Float): String {
        val rounded = (sp * 100f).roundToInt() / 100f
        return if (rounded == rounded.toInt().toFloat()) {
            "${rounded.toInt()}.0x"
        } else {
            val s = rounded.toString().trimEnd('0').trimEnd('.')
            "${s}x"
        }
    }

    private fun updateOsdContent(posSec: Double, durSec: Double, kbps: Double) {
        val payload = currentPayload ?: return
        val epName = currentEpisodes.getOrNull(activeEpisodeIndex)?.name ?: payload.episodeName
        osdTitleView.text = "${payload.title} · $epName"
        val speedStr = TvProtocolUtils.formatSpeedLabel(kbps)
        val dmStr = if (danmakuView.isDanmakuEnabled) "弹幕开(${danmakuView.getTotalCount()})" else "弹幕关"
        val modeTag = if (usingProxyFallback) "代理" else "直连"
        osdMetaView.text = buildString {
            append(activeSourceName).append(" · ").append(modeTag)
            if (speedStr.isNotEmpty()) append(" · ").append(speedStr)
            append(" · ").append(formatSpeedText(currentSpeed))
            append(" · ").append(dmStr)
        }
        osdTimeView.text = "${TvProtocolUtils.formatDuration(posSec)} / ${TvProtocolUtils.formatDuration(durSec)}"
        osdProgressBar.progress = if (durSec > 0.0) ((posSec / durSec) * 1000.0).roundToInt().coerceIn(0, 1000) else 0
    }

    private fun publishStatus() {
        val exo = player
        val payload = currentPayload
        val state = when {
            exo == null || payload == null -> "IDLE"
            exo.playbackState == Player.STATE_BUFFERING -> "BUFFERING"
            exo.playbackState == Player.STATE_ENDED -> "ENDED"
            exo.isPlaying -> "PLAYING"
            else -> "PAUSED"
        }
        val epName = currentEpisodes.getOrNull(activeEpisodeIndex)?.name ?: payload?.episodeName.orEmpty()
        val posSec = (exo?.currentPosition ?: 0L) / 1000.0
        val durSec = exo?.duration?.takeIf { it > 0 }?.div(1000.0) ?: 0.0
        val stats = TvStreamProxyServer.getRuntimeStreamStats()
        val am = getSystemService(Context.AUDIO_SERVICE) as? AudioManager
        val volPct = try {
            if (am != null) {
                val maxV = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC).coerceAtLeast(1)
                ((am.getStreamVolume(AudioManager.STREAM_MUSIC) * 100f) / maxV).roundToInt().coerceIn(0, 100)
            } else 50
        } catch (_: Exception) {
            50
        }

        TvStateBus.updateStatus(
            TvStatusSnapshot(
                state = state,
                title = payload?.title.orEmpty(),
                mediaKey = payload?.mediaKey.orEmpty(),
                sourceName = activeSourceName,
                episodeIndex = activeEpisodeIndex,
                episodeName = epName,
                positionSec = posSec,
                durationSec = durSec,
                speed = currentSpeed,
                volume = volPct,
                danmakuEnabled = danmakuView.isDanmakuEnabled,
                danmakuCount = danmakuView.getTotalCount(),
                measuredKbps = stats.recentKbps,
                usingProxyFallback = usingProxyFallback,
                needsPhoneNextEpisode = needsPhoneNextEpisode,
                requestedNextEpisodeIndex = requestedNextEpIdx
            )
        )
    }

    private fun handleControlCommand(cmd: TvControlCommand) {
        val exo = player ?: return
        when (cmd.action) {
            "play" -> {
                exo.playWhenReady = true
                showOsdTemporarily()
            }
            "pause" -> {
                exo.playWhenReady = false
                showOsdTemporarily()
            }
            "toggle" -> togglePlayPause()
            "seek" -> {
                val targetMs = (cmd.positionSec.coerceAtLeast(0.0) * 1000.0).toLong()
                exo.seekTo(targetMs)
                danmakuView.seekTo(cmd.positionSec.coerceAtLeast(0.0))
                showOsdTemporarily()
            }
            "seek_delta" -> seekBySeconds(cmd.delta.takeIf { it != 0 } ?: 15)
            "speed" -> applySpeed(cmd.speed)
            "danmaku" -> {
                danmakuView.isDanmakuEnabled = cmd.enabled
                showToast(if (cmd.enabled) "弹幕已开启" else "弹幕已关闭")
                publishStatus()
            }
            "aspect" -> applyAspectMode(cmd.aspectMode)
            "switch_episode" -> {
                if (cmd.index in currentEpisodes.indices) {
                    switchToEpisode(cmd.index)
                }
            }
            "switch_line" -> {
                val line = currentBackupLines.getOrNull(cmd.index)
                if (line != null) {
                    val curEpName = currentEpisodes.getOrNull(activeEpisodeIndex)?.name
                    val matched = TvProtocolUtils.matchEpisodeIndex(line.episodes, curEpName, activeEpisodeIndex)
                    if (matched >= 0) {
                        val curPos = exo.currentPosition / 1000.0
                        switchToBackupLine(line, matched, curPos, "已切至「${line.sourceName}」")
                    }
                }
            }
            "stop" -> {
                finish()
            }
        }
    }

    private fun togglePlayPause() {
        val exo = player ?: return
        val next = !exo.isPlaying
        exo.playWhenReady = next
        centerPauseBadge.visibility = if (next) View.GONE else View.VISIBLE
        showOsdTemporarily()
    }

    private fun seekBySeconds(deltaSec: Int) {
        val exo = player ?: return
        val durMs = exo.duration.takeIf { it > 0 } ?: Long.MAX_VALUE
        val targetMs = (exo.currentPosition + deltaSec * 1000L).coerceIn(0L, durMs)
        exo.seekTo(targetMs)
        danmakuView.seekTo(targetMs / 1000.0)
        showToast(if (deltaSec > 0) "快进 ${deltaSec} 秒" else "快退 ${abs(deltaSec)} 秒")
        showOsdTemporarily()
    }

    private fun applySpeed(speed: Float) {
        currentSpeed = speed.coerceIn(0.5f, 3.0f)
        player?.playbackParameters = PlaybackParameters(currentSpeed)
        danmakuView.playbackSpeed = currentSpeed
        showToast(formatSpeedText(currentSpeed))
        publishStatus()
    }

    private fun applyAspectMode(mode: String) {
        currentAspectMode = if (mode == "fill") "fill" else "fit"
        playerView.resizeMode = if (currentAspectMode == "fill") {
            AspectRatioFrameLayout.RESIZE_MODE_ZOOM
        } else {
            AspectRatioFrameLayout.RESIZE_MODE_FIT
        }
        showToast(if (currentAspectMode == "fill") "铺满全屏" else "原始适应")
    }

    private fun showOsdTemporarily() {
        val exo = player
        val posSec = (exo?.currentPosition ?: 0L) / 1000.0
        val durSec = exo?.duration?.takeIf { it > 0 }?.div(1000.0) ?: 0.0
        updateOsdContent(posSec, durSec, TvStreamProxyServer.getRuntimeStreamStats().recentKbps)
        osdBar.visibility = View.VISIBLE
        mainHandler.removeCallbacks(hideOsdRunnable)
        mainHandler.postDelayed(hideOsdRunnable, 4500L)
    }

    private fun showToast(msg: String) {
        toastBanner.text = msg
        toastBanner.visibility = View.VISIBLE
        mainHandler.removeCallbacks(hideToastRunnable)
        mainHandler.postDelayed(hideToastRunnable, 3200L)
    }

    private fun openMenu(tab: Int = activeMenuTab) {
        activeMenuTab = tab
        menuVisible = true
        osdBar.visibility = View.GONE
        menuOverlay.visibility = View.VISIBLE
        renderMenuTabs()
        renderMenuItems()
    }

    private fun hideMenu() {
        menuVisible = false
        menuOverlay.visibility = View.GONE
    }

    private fun renderMenuTabs() {
        menuTabBar.removeAllViews()
        val tabs = listOf("选集", "换源", "倍速", "画面比例", "弹幕")
        tabs.forEachIndexed { idx, label ->
            val selected = idx == activeMenuTab
            val chip = createMenuChip(label, selected) {
                activeMenuTab = idx
                renderMenuTabs()
                renderMenuItems()
            }
            menuTabBar.addView(chip, LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply { marginEnd = dp(10) })
        }
    }

    private fun renderMenuItems() {
        menuItemsContainer.removeAllViews()
        var focusTarget: View? = null
        when (activeMenuTab) {
            0 -> { // 选集
                currentEpisodes.forEachIndexed { idx, ep ->
                    val selected = idx == activeEpisodeIndex
                    val chip = createMenuChip(ep.name, selected) {
                        hideMenu()
                        switchToEpisode(idx)
                    }
                    menuItemsContainer.addView(chip, itemMarginParams())
                    if (selected) focusTarget = chip
                }
            }
            1 -> { // 线路
                val curEpName = currentEpisodes.getOrNull(activeEpisodeIndex)?.name
                val curChip = createMenuChip("当前：$activeSourceName", true) { hideMenu() }
                menuItemsContainer.addView(curChip, itemMarginParams())
                focusTarget = curChip

                currentBackupLines.forEach { line ->
                    val matched = TvProtocolUtils.matchEpisodeIndex(line.episodes, curEpName, activeEpisodeIndex)
                    if (matched >= 0) {
                        val speedLabel = TvProtocolUtils.formatSpeedLabel(line.measuredKbps)
                        val title = buildString {
                            append(line.sourceName)
                            if (line.qualityLabel.isNotBlank()) append(" · ").append(line.qualityLabel)
                            if (speedLabel.isNotEmpty()) append(" · ").append(speedLabel)
                        }
                        val chip = createMenuChip(title, false) {
                            hideMenu()
                            val curPos = (player?.currentPosition ?: 0L) / 1000.0
                            switchToBackupLine(line, matched, curPos, "已切至 ${line.sourceName}")
                        }
                        menuItemsContainer.addView(chip, itemMarginParams())
                    }
                }
            }
            2 -> { // 倍速
                val speeds = listOf(0.75f, 1.0f, 1.25f, 1.5f, 2.0f)
                speeds.forEach { sp ->
                    val selected = abs(sp - currentSpeed) < 0.05f
                    val chip = createMenuChip("${sp}x", selected) {
                        applySpeed(sp)
                        hideMenu()
                    }
                    menuItemsContainer.addView(chip, itemMarginParams())
                    if (selected) focusTarget = chip
                }
            }
            3 -> { // 画面比例
                val modes = listOf("fit" to "原始适应", "fill" to "铺满全屏")
                modes.forEach { (mode, label) ->
                    val selected = mode == currentAspectMode
                    val chip = createMenuChip(label, selected) {
                        applyAspectMode(mode)
                        hideMenu()
                    }
                    menuItemsContainer.addView(chip, itemMarginParams())
                    if (selected) focusTarget = chip
                }
            }
            4 -> { // 弹幕开关
                val options = listOf(true to "开启弹幕（${danmakuView.getTotalCount()} 条）", false to "关闭弹幕")
                options.forEach { (enabled, label) ->
                    val selected = danmakuView.isDanmakuEnabled == enabled
                    val chip = createMenuChip(label, selected) {
                        danmakuView.isDanmakuEnabled = enabled
                        showToast(if (enabled) "弹幕已开启" else "弹幕已关闭")
                        publishStatus()
                        hideMenu()
                    }
                    menuItemsContainer.addView(chip, itemMarginParams())
                    if (selected) focusTarget = chip
                }
            }
        }
        (focusTarget ?: menuItemsContainer.getChildAt(0))?.requestFocus()
    }

    private fun itemMarginParams(): LinearLayout.LayoutParams {
        return LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.WRAP_CONTENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        ).apply { marginEnd = dp(10) }
    }

    private fun createMenuChip(label: String, selected: Boolean, onClick: () -> Unit): TextView {
        val focusedBg = GradientDrawable().apply {
            setColor(Color.parseColor("#247A56"))
            setStroke(dp(2), Color.parseColor("#6CF2B8"))
            cornerRadius = dp(10).toFloat()
        }
        val normalBg = GradientDrawable().apply {
            setColor(Color.parseColor(if (selected) "#1C4936" else "#1A2B24"))
            setStroke(dp(1), Color.parseColor(if (selected) "#41B983" else "#2F4E40"))
            cornerRadius = dp(10).toFloat()
        }
        val selector = StateListDrawable().apply {
            addState(intArrayOf(android.R.attr.state_focused), focusedBg)
            addState(intArrayOf(android.R.attr.state_pressed), focusedBg)
            addState(intArrayOf(), normalBg)
        }
        return TextView(this).apply {
            text = label
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            typeface = if (selected) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
            setPadding(dp(16), dp(10), dp(16), dp(10))
            background = selector
            isFocusable = true
            isClickable = true
            setOnClickListener { onClick() }
        }
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent?): Boolean {
        if (menuVisible) {
            if (keyCode == KeyEvent.KEYCODE_BACK || keyCode == KeyEvent.KEYCODE_MENU) {
                hideMenu()
                return true
            }
            return super.onKeyDown(keyCode, event)
        }

        return when (keyCode) {
            KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE -> {
                togglePlayPause()
                true
            }
            KeyEvent.KEYCODE_MEDIA_PLAY -> {
                player?.playWhenReady = true
                showOsdTemporarily()
                true
            }
            KeyEvent.KEYCODE_MEDIA_PAUSE -> {
                player?.playWhenReady = false
                showOsdTemporarily()
                true
            }
            KeyEvent.KEYCODE_DPAD_LEFT, KeyEvent.KEYCODE_MEDIA_REWIND -> {
                seekBySeconds(-15)
                true
            }
            KeyEvent.KEYCODE_DPAD_RIGHT, KeyEvent.KEYCODE_MEDIA_FAST_FORWARD -> {
                seekBySeconds(15)
                true
            }
            KeyEvent.KEYCODE_DPAD_UP, KeyEvent.KEYCODE_DPAD_DOWN, KeyEvent.KEYCODE_MENU -> {
                openMenu(0)
                true
            }
            KeyEvent.KEYCODE_BACK -> {
                val now = System.currentTimeMillis()
                if (now - lastBackPressAt <= 2000L) {
                    finish()
                } else {
                    lastBackPressAt = now
                    showToast("再按一次返回退出")
                }
                true
            }
            else -> super.onKeyDown(keyCode, event)
        }
    }
}
