package com.q43353646.cinebox.tv

import android.app.ActivityManager
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.StateListDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import java.util.concurrent.Executors

/**
 * CineBox TV 莫兰迪森绿极简大屏待命页：
 * - 完整遥控器 D-Pad 导航（翠绿高对比焦点框 + 缩放动效）+ 触屏兼容
 * - 展示局域网 IP:19898、运行状态、自适应内存档位、后台唤醒权限状态
 * - 底部提供：开机自动待命开关 / 检查更新（定向匹配 TV APK）/ 后台唤醒权限引导 / 继续播放
 */
class TvMainActivity : AppCompatActivity(), TvStatusObserver {

    private val bgPool = Executors.newSingleThreadExecutor()
    private val mainHandler = Handler(Looper.getMainLooper())

    private lateinit var ipAddressView: TextView
    private lateinit var deviceNameView: TextView
    private lateinit var liveStatusView: TextView
    private lateinit var memoryBadgeView: TextView
    private lateinit var overlayHintView: TextView
    private lateinit var autoStartBtn: TextView
    private lateinit var updateBtn: TextView
    private lateinit var overlayBtn: TextView
    private lateinit var resumeBtn: TextView

    private var isCheckingUpdate = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        applyImmersiveFullscreen()
        TvReceiverService.start(this)
        setContentView(buildRootLayout())
        TvStateBus.addStatusObserver(this)
        refreshDynamicInfo()
    }

    private fun applyImmersiveFullscreen() {
        WindowCompat.setDecorFitsSystemWindows(window, false)
        val controller = WindowInsetsControllerCompat(window, window.decorView)
        controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        controller.hide(WindowInsetsCompat.Type.systemBars())
    }

    override fun onResume() {
        super.onResume()
        TvReceiverService.start(this)
        refreshDynamicInfo()
    }

    override fun onDestroy() {
        TvStateBus.removeStatusObserver(this)
        super.onDestroy()
    }

    override fun onStatusChanged(snapshot: TvStatusSnapshot) {
        mainHandler.post { renderStatus(snapshot) }
    }

    private fun dp(v: Int): Int =
        TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), resources.displayMetrics).toInt()

    private fun buildRootLayout(): View {
        val scroll = ScrollView(this).apply {
            isFillViewport = true
            setBackgroundColor(Color.parseColor("#0D1613"))
        }

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(24), dp(14), dp(24), dp(14))
            background = GradientDrawable(
                GradientDrawable.Orientation.TL_BR,
                intArrayOf(Color.parseColor("#0B1411"), Color.parseColor("#11221B"), Color.parseColor("#0C1713"))
            )
        }
        scroll.addView(root)

        // 1. 顶部品牌栏
        val topBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val logo = ImageView(this).apply {
            setImageResource(R.drawable.ic_tv_logo)
            scaleType = ImageView.ScaleType.FIT_CENTER
            layoutParams = LinearLayout.LayoutParams(dp(34), dp(34)).apply { marginEnd = dp(10) }
        }
        val titleCol = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        }
        val brandTitle = TextView(this).apply {
            text = "CineBox TV"
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 20f)
            typeface = Typeface.DEFAULT_BOLD
        }
        val brandSub = TextView(this).apply {
            text = "v${BuildConfig.VERSION_NAME}"
            setTextColor(Color.parseColor("#98B4A7"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f)
        }
        titleCol.addView(brandTitle)
        titleCol.addView(brandSub)

        memoryBadgeView = TextView(this).apply {
            setTextColor(Color.parseColor("#D8F5E5"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f)
            setPadding(dp(11), dp(5), dp(11), dp(5))
            background = roundedRect("#1A352A", "#2F664E", 1, 16)
        }
        topBar.addView(logo)
        topBar.addView(titleCol)
        topBar.addView(memoryBadgeView)
        root.addView(topBar)

        // 2. 中央双栏主内容区
        val centerRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                0,
                1f
            ).apply {
                topMargin = dp(12)
                bottomMargin = dp(12)
            }
        }

        // 左卡：本机局域网地址 + 实时接收状态
        val leftCard = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(18), dp(14), dp(18), dp(14))
            background = roundedRect("#13221C", "#244739", 1, 14)
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.MATCH_PARENT, 1.12f).apply {
                marginEnd = dp(12)
            }
        }
        val leftLabel = TextView(this).apply {
            text = "连接地址"
            setTextColor(Color.parseColor("#7BC9A4"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            typeface = Typeface.DEFAULT_BOLD
        }
        ipAddressView = TextView(this).apply {
            text = "获取中..."
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 25f)
            typeface = Typeface.create(Typeface.MONOSPACE, Typeface.BOLD)
            setPadding(0, dp(8), 0, dp(4))
        }
        deviceNameView = TextView(this).apply {
            text = TvPrefs.getDeviceName(this@TvMainActivity)
            setTextColor(Color.parseColor("#B4C8BE"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
        }
        liveStatusView = TextView(this).apply {
            text = "等待连接"
            setTextColor(Color.parseColor("#D9EEE3"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            setPadding(dp(11), dp(7), dp(11), dp(7))
            background = roundedRect("#1B3128", "#2B5644", 1, 10)
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(10) }
        }
        leftCard.addView(leftLabel)
        leftCard.addView(ipAddressView)
        leftCard.addView(deviceNameView)
        leftCard.addView(liveStatusView)

        // 右卡：使用指引 + 权限提示
        val rightCard = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(16), dp(12), dp(16), dp(12))
            background = roundedRect("#13221C", "#244739", 1, 14)
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.MATCH_PARENT, 1f)
        }
        val guideTitle = TextView(this).apply {
            text = "连接方式"
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14.5f)
            typeface = Typeface.DEFAULT_BOLD
            setPadding(0, 0, 0, dp(6))
        }
        rightCard.addView(guideTitle)

        val steps = listOf(
            "1. 与手机连接同一 Wi-Fi",
            "2. 手机端点击投屏选择本设备",
            "3. 无法发现时可手动输入左侧 IP"
        )
        for (s in steps) {
            val tv = TextView(this).apply {
                text = s
                setTextColor(Color.parseColor("#BFD2C8"))
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f)
                setPadding(0, 0, 0, dp(4))
            }
            rightCard.addView(tv)
        }

        overlayHintView = TextView(this).apply {
            setTextColor(Color.parseColor("#FFD28A"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 10.5f)
            setPadding(dp(9), dp(5), dp(9), dp(5))
            background = roundedRect("#332714", "#6B4E1E", 1, 8)
            visibility = View.GONE
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(4) }
        }
        rightCard.addView(overlayHintView)

        centerRow.addView(leftCard)
        centerRow.addView(rightCard)
        root.addView(centerRow)

        // 3. 底部遥控器焦点功能按钮栏
        val actionBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }

        autoStartBtn = createFocusableButton("开机待命：开") {
            val next = !TvPrefs.isAutoStartEnabled(this)
            TvPrefs.setAutoStartEnabled(this, next)
            refreshAutoStartLabel()
            Toast.makeText(
                this,
                if (next) "开机待命：开" else "开机待命：关",
                Toast.LENGTH_SHORT
            ).show()
        }

        updateBtn = createFocusableButton("检查更新") {
            runUpdateCheck()
        }

        overlayBtn = createFocusableButton("后台唤醒权限") {
            openOverlayPermissionSettings()
        }

        resumeBtn = createFocusableButton("继续播放") {
            startActivity(Intent(this, TvPlayerActivity::class.java))
        }.apply {
            visibility = View.GONE
        }

        actionBar.addView(autoStartBtn, buttonParams())
        actionBar.addView(updateBtn, buttonParams())
        actionBar.addView(overlayBtn, buttonParams())
        actionBar.addView(resumeBtn, buttonParams())
        root.addView(actionBar)

        // 初始焦点落在「检查更新」或「开机待命」，方便遥控器直接操作
        autoStartBtn.requestFocus()
        return scroll
    }

    private fun buttonParams(): LinearLayout.LayoutParams {
        return LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.WRAP_CONTENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        ).apply { marginEnd = dp(14) }
    }

    private fun createFocusableButton(label: String, onClick: () -> Unit): TextView {
        val focusedBg = roundedRect("#22684A", "#52E0A2", 2, 12)
        val normalBg = roundedRect("#1A2D25", "#2D4F40", 1, 12)
        val selector = StateListDrawable().apply {
            addState(intArrayOf(android.R.attr.state_focused), focusedBg)
            addState(intArrayOf(android.R.attr.state_pressed), focusedBg)
            addState(intArrayOf(), normalBg)
        }
        return TextView(this).apply {
            text = label
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
            typeface = Typeface.DEFAULT_BOLD
            setPadding(dp(15), dp(9), dp(15), dp(9))
            background = selector
            isFocusable = true
            isFocusableInTouchMode = false
            isClickable = true
            setOnFocusChangeListener { v, hasFocus ->
                val scale = if (hasFocus) 1.04f else 1.0f
                v.animate().scaleX(scale).scaleY(scale).setDuration(110).start()
            }
            setOnClickListener { onClick() }
        }
    }

    private fun roundedRect(fillHex: String, strokeHex: String, strokeDp: Int, radiusDp: Int): GradientDrawable {
        return GradientDrawable().apply {
            setColor(Color.parseColor(fillHex))
            setStroke(dp(strokeDp), Color.parseColor(strokeHex))
            cornerRadius = dp(radiusDp).toFloat()
        }
    }

    private fun refreshDynamicInfo() {
        val ip = TvStateBus.getPrimaryLanIp()
        ipAddressView.text = "$ip:${TvProtocol.HTTP_CONTROL_PORT}"
        deviceNameView.text = TvPrefs.getDeviceName(this)

        val am = getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
        val memClass = am?.memoryClass ?: 256
        val profile = resolveTvMemoryProfile(memClass)
        memoryBadgeView.text = if (profile.lowRamMode) "低内存模式" else "高速模式"

        refreshAutoStartLabel()
        refreshOverlayHint()
        renderStatus(TvStateBus.status)
    }

    private fun refreshAutoStartLabel() {
        val enabled = TvPrefs.isAutoStartEnabled(this)
        autoStartBtn.text = if (enabled) "开机待命：开" else "开机待命：关"
    }

    private fun refreshOverlayHint() {
        val needsOverlay = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && !Settings.canDrawOverlays(this)
        if (needsOverlay) {
            overlayHintView.visibility = View.VISIBLE
            overlayHintView.text = "未开悬浮窗权限，后台投屏将弹通知唤醒"
            overlayBtn.visibility = View.VISIBLE
        } else {
            overlayHintView.visibility = View.GONE
            overlayBtn.visibility = View.GONE
        }
    }

    private fun renderStatus(snap: TvStatusSnapshot) {
        val hasActive = snap.state != "IDLE" && snap.title.isNotBlank()
        resumeBtn.visibility = if (hasActive || TvStateBus.latestPayload != null) View.VISIBLE else View.GONE
        liveStatusView.text = if (hasActive) {
            val speedStr = TvProtocolUtils.formatSpeedLabel(snap.measuredKbps)
            val suffix = if (speedStr.isNotEmpty()) " · $speedStr" else ""
            "播放中 · ${snap.title} ${snap.episodeName}$suffix"
        } else {
            "等待连接"
        }
    }

    private fun openOverlayPermissionSettings() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            try {
                val intent = Intent(
                    Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                    Uri.parse("package:$packageName")
                )
                startActivity(intent)
            } catch (_: Exception) {
                Toast.makeText(this, "请在电视系统设置 -> 应用权限中开启「显示在其他应用上层」", Toast.LENGTH_LONG).show()
            }
        }
    }

    private fun runUpdateCheck() {
        if (isCheckingUpdate) return
        isCheckingUpdate = true
        updateBtn.text = "检查中..."
        bgPool.execute {
            val res = TvUpdater.checkLatest(this)
            mainHandler.post {
                isCheckingUpdate = false
                updateBtn.text = "检查更新"
                if (res.error.isNotEmpty()) {
                    Toast.makeText(this, "检查失败：${res.error}", Toast.LENGTH_LONG).show()
                    return@post
                }
                if (!res.hasUpdate || res.asset == null) {
                    Toast.makeText(this, "已是最新版本", Toast.LENGTH_SHORT).show()
                    return@post
                }
                showUpdateDialog(res)
            }
        }
    }

    private fun showUpdateDialog(res: TvUpdateCheckResult) {
        val asset = res.asset ?: return
        val cleanNotes = res.releaseNotes
            .replace(Regex("""[#*`>-]+"""), "")
            .trim()
            .take(500)
            .ifEmpty { "发现新版本 CineBox TV v${res.latestVersion}，是否立即下载安装？" }

        AlertDialog.Builder(this)
            .setTitle("发现新版本 v${res.latestVersion}")
            .setMessage("安装包：${asset.name}\n\n$cleanNotes")
            .setPositiveButton("立即更新") { _, _ ->
                startDownloadUpdate(asset)
            }
            .setNegativeButton("暂不更新", null)
            .show()
    }

    private fun startDownloadUpdate(asset: TvReleaseAsset) {
        isCheckingUpdate = true
        updateBtn.text = "下载中 0%"
        bgPool.execute {
            val result = TvUpdater.downloadAndInstall(this, asset) { pct ->
                mainHandler.post {
                    updateBtn.text = "下载中 $pct%"
                }
            }
            mainHandler.post {
                isCheckingUpdate = false
                updateBtn.text = "检查更新"
                if (result.isFailure) {
                    Toast.makeText(
                        this,
                        "下载失败：${result.exceptionOrNull()?.message ?: "网络异常"}",
                        Toast.LENGTH_LONG
                    ).show()
                }
            }
        }
    }
}
