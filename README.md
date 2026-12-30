<div align="center">

<img src="resources/icon.png" alt="CineBox Logo" width="112" />

# CineBox

**CineBox · v2.0.0 (Windows + Android + Android TV)**

<br>

<div>
  <img src="https://img.shields.io/badge/Electron-35-47848F?style=flat-square&logo=electron&logoColor=white" alt="Electron" />
  <img src="https://img.shields.io/badge/Android-Capacitor%207%20%2B%20Media3-3DDC84?style=flat-square&logo=android&logoColor=white" alt="Android" />
  <img src="https://img.shields.io/badge/Android%20TV-Pure%20Native%20Media3-22C55E?style=flat-square&logo=android&logoColor=white" alt="Android TV" />
  <img src="https://img.shields.io/badge/Comic-12%20Pure%20Sources-10B981?style=flat-square" alt="Comic Module" />
  <img src="https://img.shields.io/badge/UI-Vue%203%20%2B%20TypeScript-42B883?style=flat-square&logo=vue.js&logoColor=white" alt="UI" />
  <img src="https://img.shields.io/badge/Sync-WebDAV-16A34A?style=flat-square" alt="WebDAV Sync" />
</div>
<br />
<div>
  <a href="https://github.com/q43353646/CineBox/releases/latest">
    <img src="https://img.shields.io/github/v/release/q43353646/CineBox?style=flat-square&label=Release" alt="Release" />
  </a>
  <a href="https://github.com/q43353646/CineBox/releases">
    <img src="https://img.shields.io/github/downloads/q43353646/CineBox/total?style=flat-square&label=Downloads" alt="Downloads" />
  </a>
  <a href="https://github.com/q43353646/CineBox/stargazers">
    <img src="https://img.shields.io/github/stars/q43353646/CineBox?style=social" alt="Stars" />
  </a>
</div>

<br>

莫兰迪森林绿双主题美学 · 集**全网双轨聚合影视、跨平台纯净漫画（国漫/日漫/韩漫）、多通道弹幕、本地单源加速去广告、原生大屏电视投屏（CineBox TV / DLNA）、WebDAV 多端云同步与三端自动更新**于一体的 Windows / Android / Android TV 跨平台本地影音与阅读工作台

### [前往 Releases 下载最新 Windows 安装版 / 便携版 / Android 手机与 TV APK](https://github.com/q43353646/CineBox/releases/latest)

项目仓库：[https://github.com/q43353646/CineBox](https://github.com/q43353646/CineBox)

> **开源免费声明**：本工具完全开源免费，不以任何形式收取费用。如您通过付费渠道获取，请立即申请退款并谨防受骗。

</div>

---

**CineBox** 是一款覆盖 **Windows 桌面端（Electron 35 + Vue 3 + TypeScript + ArtPlayer）**、**Android 移动端（Capacitor 7 + Kotlin 原生插件 + Media3 ExoPlayer）** 与 **Android TV 电视接收端（纯原生 Kotlin + Media3 ExoPlayer，零 WebView）** 的跨平台「影视 + 漫画」双栖聚合客户端。

- **影视端**：采用 **标准采集源（MacCMS）+ 在线影视/番剧网页规则（CSS / XPath / REST API）** 双轨并发架构，内置本地流代理（DoH 多边缘竞速、206 分块并发、HLS 去广告切片剥离与自洁磁盘环形缓存）、多通道弹幕聚合、严格手动锁线与双模大屏投屏。
- **漫画端**：Windows 与 Android 全量原生集成，内置 **12 个纯净精选漫画源（零 18+）**，支持全源流式聚合发现、跨源聚合搜索与一键换源、4 级极速高并发预加载管道及**精确到页码**的续看记忆。
- **多端协同**：支持 WebDAV 双向云同步与三端独立对接 GitHub Releases 自动更新。

---

## 应用界面展示 Screenshots

### PC 端（Windows）

<div align="center">
  <img src="assets/video_preview.png" width="860" alt="CineBox PC 端深色影视首页，支持多维筛选、继续观看与海报墙" />
  <br />
  <sub>PC 端影视首页：扁平化左侧导航、多维筛选、继续观看条与高密度海报墙</sub>
  <br /><br />
  <img src="assets/pc_video.png" width="860" alt="CineBox PC 端弹幕播放、去广告、实测延迟选源与分集面板" />
  <br />
  <sub>PC 端播放器：实时多通道弹幕、去广告开关、多源实测延迟换线与分集面板</sub>
  <br /><br />
  <img src="assets/comics_preview.png" width="860" alt="CineBox PC 端漫画聚合发现页，支持多源聚合筛选与继续阅读" />
  <br />
  <sub>PC 端漫画聚合页：推荐 / 国漫 / 日漫 / 韩漫全源流式聚合、继续阅读与多源标签</sub>
</div>

### 移动端（Android）

<div align="center">
  <img src="assets/app_preview.png" width="300" alt="CineBox 移动端浅色影视首页，支持真 1:1 滑动切频道与四栏底栏" />
  &nbsp;&nbsp;&nbsp;&nbsp;
  <img src="assets/app_comics.png" width="300" alt="CineBox 移动端漫画聚合首页，支持多源聚合筛选与进度续看" />
  <br />
  <sub>移动端首页：影视 / 漫画双频道独立聚合，支持 1:1 跟手横滑切换分类与扁平四栏导航</sub>
  <br /><br />
  <img src="assets/app_video.png" width="760" alt="CineBox 移动端横屏全屏弹幕播放页，支持 TV 投屏、去广告与锁屏" />
  <br />
  <sub>移动端全屏播放器：60fps 原生弹幕、TV 投屏、去广告开关、清晰度 / 倍速与防误触锁屏</sub>
</div>

---

## v2.0.0 更新亮点 What's New

### 1. 全新跨平台纯净漫画模块（Windows + Android）
- **12 个精选纯净图源（零 18+）**：默认启用 8 个国内直连主力源，另提供 4 个需代理海外扩展源按需开启，全面覆盖国漫、日漫、韩漫；支持单源自定义防失联域名与交互式过盾；图源管理升级为直观的可视化开关列表。
- **全源流式聚合发现与跨源换源**：漫画首页不再局限于单源浏览，直接流式聚合所有已启用图源并按作品归并标注多源数量；支持 `推荐 / 国漫 / 日漫 / 韩漫` 频道切换、题材/状态/排序筛选、全源聚合搜索及详情页一键换源。
- **4 级极速预加载引擎**：双端本地代理新增 `/proxy/comic-prefetch`（8–10 路并发拉图）+ L1 40MB 内存 / L2 300MB 磁盘双层 LRU 缓存 + 6 秒慢节点单图自愈重试 + 详情页静默预热首话 + 阅读过 60% 自动预读下一话，大幅消除翻页白屏等待。
- **精准页级续看记忆**：不仅记录上次阅读章节，更精确保存至**具体页码**（如第 120 / 257 页）；滑动翻页节流记录，退出阅读页或切后台同步落盘，下次进入直接定位上次阅读位置。

### 2. 双端导航架构与 B 站风个人空间重构
- **扁平化极简导航**：移动端底栏精简为 `影视 / 漫画 / 搜索 / 我的` 四栏，PC 端左侧边栏收敛为 `影视 / 漫画 / 搜索 / 播放 / 我的`；聚合搜索页支持 `影视搜索 / 漫画搜索` 一键切换，并统计显示完整启用的总源数（影视采集源 + 网页规则合计、漫画图源数）。
- **双端独立定制「我的」个人空间**：
  - **PC 端**：告别照搬移动端布局，全新设计桌面宽屏个人空间，含顶部概览卡片、快捷入口与 **四大独立网格分栏**（`影视历史 | 漫画历史 | 影视片单 | 漫画书架`），影视与漫画记录完全分栏不混杂。
  - **移动端**：参考主流影音客户端重塑「我的」页面，清爽卡片分区展示影视片单、漫画书架、独立观看与阅读历史以及同步设置入口；同步修复云盘配置入口跳转偏差。
- **统一资源中心二级归口**：将影视片源与漫画图源整合收归至「设置 -> 资源管理」二级菜单（PC 端支持清晰分类直达），页面层级更干净。

### 3. 移动端手势交互、严格手动锁线与净屏精修
- **真 1:1 跟手横滑切换分类**：移动端影视首页（电视剧/电影/追番/综艺/源站）与漫画首页（推荐/国漫/日漫/韩漫）升级为真 1:1 手势 `ViewPager` 水平滑动切换，带跟手位移与丝滑回弹过渡动画。
- **影视双端严格手动锁线**：用户手动点击切换线路后立即锁定选择，未经同意绝不在后台自动切走；仅在遇到持续卡顿时给出温和的可选切换提示。
- **净屏与细节打磨**：彻底移除视频播放器进度条下方冗余热力图及底部留白；重塑漫画详情页海报头图与主操作按钮布局，消除阅读器顶部与底部重复换源入口；优化移动端漫画首页筛选区与继续阅读区排布。

---

## 历史版本记录

<details>
<summary><b>展开查看 v1.4.0 更新记录（CineBox TV 原生电视端、三端单源加速内核与全端交互精修）</b></summary>

### 1. 全新 CineBox TV 原生电视接收端 + 传统 DLNA 投屏重构
- **独立纯原生电视 APK（`CineBox-TV-1.4.0.apk`）**：零 WebView 轻量体积（约 7 MB），内置 Media3 ExoPlayer 与 60fps 大屏弹幕，支持手机局域网自动发现（UDP 19896）与手动 IP 直连（HTTP 19898）。电视端自主拉流播放并独立连播下一集，手机息屏或退出不影响观看；自带开机待命、遥控器全功能菜单、低内存盒子防护与独立应用内更新。
- **传统 DLNA 投屏修复**：采用短路径伪静态代理（`/dlna/<token>/...`）、首段同步预热与 `PLAYING` 态续播定位，显著缩短起播等待并提升老旧电视/盒子兼容性。
- **移动端精简遥控面板**：移除投屏遥控栏多余音量按钮，保留核心 5 键（播放/暂停、倍速、弹幕、换设备、退出投屏）单行居中布局。

### 2. 三端纯客户端单源加速内核（Windows + Android + TV）
- **异步零阻塞 DoH 多边缘 IP 竞速**：首包零阻塞直发，后台并发查询阿里/腾讯 DoH 与系统 DNS 并对公网 IPv4 边缘节点做 TCP 竞速缓存 10 分钟，自动跳过私网/回环与代理 Fake-IP 段，失败节点自动剔除。
- **Strict-206 Range 分块并发**：MP4 与 `>= 2 MB` 大分片在严格验证 `206 Partial Content` 后启用多连接并发拉取，遇限速或 `200/429/503` 自动降级单连接并共享单域名并发上限。
- **前台暂停偷缓冲与自洁磁盘环形缓存**：支持本地磁盘环形缓冲（PC 180 MB / 手机 80 MB / TV 低内存 40 MB、标准 80 MB），冷启动清理残留、切集换源或退出即刻回收；暂停时低并发多攒前向缓冲，移动蜂窝网与切后台自动禁停。

### 3. 全端交互精修与极简界面
- **PC 端体验修复**：右侧选集改为默认直达「选集 | 线路」双标签；修复影片详情与播放页反复返回死循环；弹幕热力图改为仅随底部进度控制栏显隐并消除画面底部多余留白。
- **后台持久搜片**：搜索未完成时提前点进影片后后台继续检索，返回搜索页自动恢复完整最新结果与进度。
- **移动端弹幕设置与信息净化**：视频内弹幕设置支持调节显示区域、行高、字体大小、不透明度与速度；统一净化片源名称并解析真实分辨率（`720P / 1080P / 4K`）；综艺等长标题剧集自动切换双列完整显示；全端清理多余提示文案与后台自动弹窗。

</details>

<details>
<summary><b>展开查看 v1.3.3 更新记录（双端全链路防卡顿引擎重构与本地流代理内核升级）</b></summary>

### 1. 双端全链路防卡顿引擎重构（Windows + Android，专治「5 秒一卡顿」）
- **流畅度优先排序 + 30 分钟慢源惩罚记忆**：重构双端选源打分体系，取消网页源过度固定偏置，改为以实测吞吐与低延迟为主、清晰度仅作同速微调；凡发生反复卡顿或低速淘汰的采集源与视频 CDN 域名自动记入 30 分钟降权惩罚表，切集或换剧自动绕开。
- **零等待起播 + 后台真实视频流测速探针**：默认零等待起播，开播后后台以 2 路低并发（256KB Range / 3.5s 超时）探测同集直连备源的真实 CDN 下载速率（`KB/s` / `MB/s`），并在选源与清晰度菜单直观展示实测速度。
- **锯齿卡顿滑窗检测与分级自动切源**：新增 30 秒滑窗锯齿卡顿检测（>= 2 次短缓冲）、单次连续缓冲 >= 6 秒、连续低速（< 180 KB/s 且前向缓冲 < 5s）三重触发，并配 25 秒防乒乓冷却：
  - **默认自动选源态**：触发后无缝自动切往最快同集备源（继承播放秒数、绝不降级错集）。
  - **用户手动选源态**：尊重用户选择不强切，顶部弹出可点击切源建议条并标注备源实测速率。

### 2. 本地流代理与播放器缓冲内核升级（零代理纯直连加速）
- **Cache-MISS 流式直通 + 预取翻倍**：双端本地 `127.0.0.1` 代理未命中缓存时改为边收边吐零首包阻塞直通并同步回填缓存；HLS 并发预取扩容至 **后 6 片 / 4 路并发**（PC `120MB` / Android `48MB` LRU）；Android 本地代理支持 **HTTP/1.1 Keep-Alive** 连接复用。
- **IPv4 优先 DNS 与 MP4 分片预读**：双端网络层启用 IPv4 优先解析（绕开国内双栈 IPv6 黑洞等待，纯 IPv6 自动兜底）；MP4 直链统一接入 `/proxy/media` 享 1MB Range 块预取缓存与实时吞吐采样。
- **抗抖动缓冲调优**：Android ExoPlayer 重缓冲起播水位提升至 `6s`（`minBufferMs = 30s` / `maxBufferMs = 120s`），桌面端 `hls.js` 缓冲扩容至 `120s ~ 240s` 并优化分片重试间隔，根治半片起播导致的周期性二次停顿。

</details>

<details>
<summary><b>展开查看 v1.3.2 更新记录（Android 原生 DLNA 电视投屏、移动端全面视觉重构、网页规则对齐与封面修复）</b></summary>

### 1. Android 原生 DLNA / UPnP 电视投屏（零第三方 SDK）
- **双通道局域网自动发现**：纯 Kotlin 实现 Wi-Fi 网卡显式组播 `M-SEARCH` 与被动 `NOTIFY ssdp:alive` 双通道扫描，自动发现同局域网智能电视、盒子、投影仪与 Macast 等 DLNA 接收端。
- **局域网代理加速 + 电视直连双模**：默认通过手机局域网按需代理向电视中转视频流（通吃防盗链高清源、保留 HLS 去广告与并发切片预取，并配轻量前台保活通知防息屏断流），支持在投屏抽屉内一键切为「电视直连模式」。
- **原地电视遥控面板**：播放器右上角新增纯矢量 `TV` 投屏入口；投屏后本机自动静音暂停并原地切换为遥控面板（实时进度拖动、播放/暂停、电视音量调节、换设备、退出投屏带回进度续播），竖屏下半区选集与换源直接向同一台电视无缝续推。

### 2. 移动端全面视觉与操控重构
- **腾讯视频风横屏播放器 + B 站同款顶部状态栏**：移除异常的画中画按钮与 `-15s / +15s`，全面适配 `DisplayCutout` 异形屏/挖孔左右安全区；横屏呼出控制层时在顶部新增居中系统时间 + 右上网络类型胶囊与矢量电量图标（竖屏不与系统栏重复）；底栏升级为两行极简操控，左侧独立矢量挂锁图标。
- **移动端网页规则全链路对齐桌面端**：补齐手机端聚合搜索双轨流式检索（MacCMS + 全量已启用网页/番剧规则）、分类型测活、升级自动合并新规则与 Kazumi JSON 导入，并加固原生隐藏 WebView 网页流采样兼容性。
- **横竖屏选集双 Tab 与 4 列等宽方格**：横屏点「选集」默认直达 `选集 | 全部线路` 双 Tab 的选集页，无需翻越线路；横竖屏全部选集统一采用 4 列严格等宽等高方格（不足 4 列末尾自动补位不拉宽），支持 30 集分组与正序/倒序一键切换。
- **爱奇艺风首页与搜索/片单精简**：首页移除不可输入的伪搜索框并在右上角补齐深浅色按钮（各页面主题按钮均保留），筛选区改为单行横滑、海报网格改为一排 3 列标准 `2:3` 竖卡；搜索页取消热门搜索并重构为 2:3 不裁切紧凑横卡（仅保留最多集数与总线路数，整卡直进）；片单页顶部改为单行不换行分段栏，精简历史卡片。

### 3. 双端历史与收藏封面重启裂图根治
- 写入观看历史、追剧收藏与 WebDAV 同步时自动剥离 `127.0.0.1:<随机端口>/proxy/image` 临时前缀，读取时按当前活跃本地代理端口动态重绑（并自动兼容修复既有旧记录），彻底消除退出重进 App 后封面加载失败问题。

</details>

<details>
<summary><b>展开查看 v1.3.1 更新记录（纯直连 HLS 并发预取加速、暂停大三角、更新日志排版与退出阻塞修复）</b></summary>

### 1. 纯直连高画质 HLS 抗卡顿加速（Windows + Android，零代理路径）
- **本地并发切片预取 + 内存 LRU 缓存**：双端 `127.0.0.1` 本地流代理升级为智能 3 路并发预取（播放第 `N` 片时自动并发预拉后续 4 片）、在途请求合流去重与 LRU 内存缓存（PC 80MB / Android 32MB），配合 Keep-Alive 长连接与弱网静默重试，遇 `HTTP 429 / 503` 自动降级单路退避（冷却 2 分钟）。
- **大缓冲调优与不强切低延迟建议**：持续缓冲超 10 秒时顶部提示一键无缝切换低延迟同集源，绝不强切手动选定的高清线路。

### 2. 播放器暂停标记与移动端图标统一
- 双端暂停时在画面正中显示半透明圆底白色播放三角，点击续播；移动端底部「播放 / 暂停」按钮升级为纯矢量图标。

### 3. 更新体验与日志显示修复
- 内置零依赖安全 Markdown / HTML 更新日志渲染，消除乱码；根治 Windows 更新/覆盖安装时因本地流代理与托盘残留导致的「CineBox 无法关闭」提示。

</details>

<details>
<summary><b>展开查看 v1.3.0 更新记录（Android 移动端、WebDAV 同步与智能集数匹配）</b></summary>

### 1. 全新 Android 移动端 APK（手机与平板全面适配）
- **腾讯视频风「竖屏一体化详情 + 原生播放器」**：
  - 点击影片直接进入原生竖屏播放页，后台流式并发加载片源、豆瓣简介/短评吐槽与 5 平台弹幕，无需等待全量测完即可秒开起播。
  - 首屏上半区固定 16:9 **Media3 ExoPlayer** 自动起播 + **60fps 原生 Canvas 弹幕层** + 右下角固定全屏按钮；下半区为紧凑 `详情 / 吐槽` 双标签页，首屏直接展示剧名 + `简介 >` 抽屉、评分元数据 + 追剧开关、单行横向 `源名 · XX集` 线路条 + `全部线路 >` 抽屉、单行横向选集方格 + `共 XX 集 · 全部 >`（每 30 集分组分页抽屉）。
  - **横竖屏无缝切换与后台生命周期加固**：全屏保留全手势操控、长按 2.0x 临时加速、锁屏防误触与画中画 PiP；退回后台或关闭小窗彻底暂停并释放音频焦点，根治后台幽灵音频。
- **移动端专属交互重构（手机 & 平板统一移动壳）**：顶部状态栏安全区适配、底部 4-Tab 导航、卡片化片源管理与分组二级设置页；内置 `127.0.0.1` 流代理去广告、离屏嗅探、5 大视频站直连弹幕与固定签名应用内一键覆盖更新。

### 2. WebDAV 多设备云同步（Windows + Android 双端互通）
- 连接标准 WebDAV 网盘（坚果云、Alist、Nextcloud、群晖 NAS 等），双向合并观看历史进度、追剧收藏、弹幕屏蔽词、采集源与网页规则。

### 3. 智能集数语义匹配与播放器深度优化（双端一致）
- 新增跨端集数语义匹配引擎，自动优选与报错容灾仅在包含当前集的线路中切换，绝不降级错集；清晰度菜单自动过滤缺当前集的线路；移除清晰度/倍速悬浮黑框遮挡；线路栏标注 `XX集` 并将缺当前集的源置灰沉底。

</details>

<details>
<summary><b>展开查看 v1.2.1 更新记录</b></summary>

- **双轨并发流式聚合搜索与相关性过滤**：搜索页同时并发检索标准采集站与全部已启用网页/番剧规则，流式实时渲染并严格过滤脏数据。
- **持久化历史搜索**：自动去重保留最近 15 条记录，支持一键回搜、单条删除、清空及无痕模式控制。
- **全格式网页/番剧规则引擎**：支持 CSS、XPath 与 REST JSON API 三类规则格式，支持本地 JSON 文件导入与「网址探测添加」。
- **15 平台多通道聚合弹幕**：PC 端内置多通道弹幕聚合引擎，支持 6 大主流平台默认开启 + 9 个扩展源 + 自定义弹幕源、热力图与时间轴偏移微调。
- **启动提速与预置同步**：路由懒加载拆分首屏体积，新增 `npm run sync:defaults` 一键将本机测通绿灯规则写回预置文件。

</details>

---

## 核心特性 Features

| 特性模块 | 说明 |
| :--- | :--- |
| **影视 + 漫画双栖聚合** | Windows 与 Android 一体化支持全网影视追番与 12 个纯净漫画源（国漫 / 日漫 / 韩漫，零 18+），搜索、书架/片单、历史独立分区互不干扰。 |
| **4 级极速漫画预加载** | 本地高并发预取代理 + L1 内存 / L2 300MB 磁盘双层 LRU 缓存 + 6 秒慢节点自愈重试 + 详情预热与跨话预读，并精确记忆上次阅读页码。 |
| **双端 B 站风个人空间** | PC 端宽屏四分栏（`影视历史 / 漫画历史 / 影视片单 / 漫画书架`）与移动端卡片式个人空间独立设计，数据一览无余。 |
| **三端分发与自动更新** | GitHub Releases 同时提供 **Windows 安装版（应用内静默更新）**、**Windows 单文件便携版**、**Android 移动端 APK** 与 **Android TV 接收端 APK**，三端严格隔离资产、自动检测更新互不串装。 |
| **WebDAV 多端云同步** | Windows 与 Android 通过标准 WebDAV 双向同步观看历史、追剧收藏、弹幕屏蔽词及源规则，多设备无缝接续。 |
| **双轨后台持久搜片与精准锁线** | 并发检索标准采集 API 与在线网页/番剧规则，实时统计总源数；智能集数匹配与真实分辨率解析，支持用户手动锁线绝不擅自切源。 |
| **多通道弹幕聚合** | Windows 端支持 15 平台全通道弹幕聚合，Android 端支持 5 大国内视频站直连弹幕及播放内区域/行高/字号/透明度细调，TV 端支持 60fps 大屏弹幕。 |
| **单源加速与双模电视投屏** | 三端内置本地流代理（DoH 多边缘竞速、206 分块并发、自洁磁盘环形缓存、HLS 去广告）；支持 **CineBox TV 专属直连投屏** 与 **传统 DLNA 投屏**；PC 端支持一键拉起 PotPlayer / MPV / VLC。 |
| **真 1:1 滑屏与双主题隐私保护** | 移动端支持 1:1 跟手左右滑动切频道；莫兰迪森林绿浅色与暗夜护眼深色一键切换；内置纯净过滤与无痕模式。 |

---

## 快速开始 Installation

### 方式一：从 GitHub Releases 下载（推荐普通用户，免配环境）

前往 **[GitHub Releases 最新版本](https://github.com/q43353646/CineBox/releases/latest)**，按设备选择下载：

| 平台与版本 | 文件名示例 | 特点与自动更新支持 |
| :--- | :--- | :--- |
| **Windows 安装版（推荐）** | `CineBox-Setup-2.0.0.exe` | 支持自定义安装路径与桌面快捷方式；影视 + 漫画双栖完整版，**完整支持应用内自动检测、进度下载与一键重启安装更新**（依赖同 Release 中的 `latest.yml` 与 `.blockmap`）。 |
| **Windows 便携版** | `CineBox-Portable-2.0.0.exe` | 单文件免安装，适合随身携带；检测到新版本时弹窗展示更新日志并引导前往 Releases 手动下载替换。 |
| **Android 移动端 APK** | `CineBox-Android-2.0.0.apk` | 支持 Android 6.0+ 手机与平板；含影视 + 纯净漫画双模块、原生 ExoPlayer、60fps 弹幕、CineBox TV / DLNA 双模投屏、WebDAV 同步，**支持应用内自动更新（仅匹配手机端包）**。 |
| **Android TV 电视接收端 APK** | `CineBox-TV-2.0.0.apk` | 专供智能电视与机顶盒安装，纯原生轻量化、支持手机局域网直连投屏、60fps 大屏弹幕、遥控器选集换源与低内存防护，**支持应用内独立更新（仅匹配 TV 包）**。 |

### 方式二：源码开发与本地打包（开发者）

<details>
<summary><b>展开查看环境要求、开发调试与三端打包命令</b></summary>

<br>

- **环境要求**：
  - Windows 桌面端：Node.js 20+、npm 10+。
  - Android 移动端与 TV 端：额外需要 JDK 21（Temurin 推荐）与 Android SDK（Platform 35/36）。
- **安装依赖与开发校验**：
  ```powershell
  npm install
  npm run dev        # 启动 Electron + Vite 热重载开发窗口
  npm run typecheck  # TypeScript 类型检查
  npm test           # 运行 Vitest 单元测试（含漫画引擎、集数匹配与 WebDAV 同步单测）
  ```
- **将本机测通的绿灯规则同步为默认预置（可选）**：
  ```powershell
  npm run sync:defaults
  ```
- **打包 Windows 安装版与便携版**：
  ```powershell
  npm run build:win
  ```
  产物输出在 `dist/`：`CineBox-Setup-<版本>.exe`、`CineBox-Setup-<版本>.exe.blockmap`、`latest.yml`、`CineBox-Portable-<版本>.exe`。
- **打包 Android 手机端与 TV 端正式签名 APK**：
  ```powershell
  npm run build:android
  npm run build:tv
  ```
  产物分别输出为 `dist/CineBox-Android-<版本>.apk` 与 `dist/CineBox-TV-<版本>.apk`。固定签名密钥位于本地 `android/keystore/cinebox-release.jks` 与 `android/keystore.properties`（已加入 `.gitignore`，切勿提交公开仓库，请做好本地备份以保证后续版本可覆盖安装）。
- **说明**：公开源码仓库默认忽略本地第三方弹幕引擎目录（`vendor/danmu-engine/`），如需 Windows 端完整内置 15 平台弹幕引擎请在本地放置后再执行 `npm run build:win`。

</details>

---

## 使用指南 Usage

1. **双栖聚合搜索与精准源数统计**  
   在「搜索」页顶部一键切换 `影视搜索` 与 `漫画搜索`，实时流式聚合所有已启用源并展示完整启用源数（影视采集源 + 网页规则合计、漫画图源数）；最近搜索记录支持一键回搜与无痕管理。
2. **纯净漫画浏览、极速翻页与精确续看**  
   - 在「漫画」页通过 `推荐 / 国漫 / 日漫 / 韩漫`（移动端支持左右跟手滑屏）直接浏览多源聚合内容，或按题材、连载状态、热度筛选。
   - 进入详情页可加入书架、一键跨源换源；阅读时后台 4 级预加载自动预拉后续页面与下一章节，退出时自动精确保存至当前页码，下次无缝接续。
3. **影视观影、手动锁线与多通道弹幕**  
   - **Windows 端**：右侧面板直达 `选集 / 线路 / 弹幕控制`，手动选定线路后严格锁定绝不擅自切源；支持一键调用外部播放器。
   - **Android 端**：首页左右滑动快速切频道；点击影片直入竖屏一体化详情播放页，右下角一键切换横屏全屏弹幕影院或投屏至 CineBox TV / DLNA 设备。
4. **个人空间与资源管理**  
   - 在「我的」页面分栏查看独立的 `影视历史`、`漫画历史`、`影视片单` 与 `漫画书架`。
   - 前往「设置 -> 资源管理」统一管理影视采集源、网页规则与 12 个漫画图源开关（支持一键测活、自定义防失联域名与交互式过盾）。
5. **WebDAV 跨设备同步与自动更新**  
   在「设置 -> 同步设置」配置 WebDAV 账号实现多端同步；在「设置 -> 关于与更新」检测更新或填写 **GitHub 加速镜像前缀** 提升国内更新下载速度。

---

## GitHub Releases 发布与三端自动更新说明

CineBox 的 **Windows 安装版**（`electron-updater`）、**Android 移动端 APK** 与 **Android TV APK** 均直接读取 GitHub Releases 最新正式版本（`https://github.com/q43353646/CineBox/releases/latest`），其中移动端严格匹配 `CineBox-Android-*.apk`、电视端严格匹配 `CineBox-TV-*.apk`，互不误装。

每次发版时，将以下 **6 个本地构建产物**从 `dist/` 原名上传至同一个 Release（**不要改文件名，不要勾选 Pre-release，必须勾选 Set as the latest release**）：

| 文件名 | 用途 | 是否必传 |
| :--- | :--- | :--- |
| `latest.yml` | Windows 安装版检测新版本与校验文件哈希的核心清单 | 必传（PC 自动更新必需） |
| `CineBox-Setup-2.0.0.exe` | Windows NSIS 安装包（支持应用内静默更新） | 必传 |
| `CineBox-Setup-2.0.0.exe.blockmap` | Windows 安装版差分增量更新索引 | 必传 |
| `CineBox-Portable-2.0.0.exe` | Windows 单文件免安装便携版 | 推荐上传 |
| `CineBox-Android-2.0.0.apk` | Android 手机/平板端正式签名 APK | 必传（移动端自动更新必需） |
| `CineBox-TV-2.0.0.apk` | Android TV 电视接收端正式签名 APK | 必传（TV 端自动更新必需） |

---

## 数据存储布局 Data Layout

- **Windows 端**：独立保存在 `%APPDATA%\CineBox\cinebox-data\`（包含影视采集源 `sources.json`、网页规则 `web-rules.json`、观影历史 `history.json`、追剧片单 `favorites.json`、搜索历史 `search-history.json`、漫画图源与书架/阅读进度文件及 `settings.json`、`local-danmaku.json`、`local-reviews.json` 等），升级重装不丢数据；漫画磁盘缓存自动受限于 300MB LRU 上限。
- **Android 端**：保存在应用私有存储中；使用同一把 Release 签名证书打包的后续版本可直接覆盖安装并完整保留全部本地记录，也可开启 WebDAV 与电脑双向同步。

---

## 常见问题 FAQ

<details>
<summary><b>1. 漫画为什么部分图源默认关闭？如果某个图源域名失效怎么办？</b></summary>

内置 12 个纯净图源已自动区分「8 个国内直连主力源（默认开启）」与「4 个需代理扩展源（默认关闭）」，避免无代理环境下拉慢聚合速度。如某个直连源官方更换域名，可前往 **设置 -> 资源管理 -> 漫画图源** 点击对应图源的「改域名」填入最新域名，遇到站点人机校验可点击「过盾」完成验证。

</details>

<details>
<summary><b>2. Android 手机端与 TV 端 APK 如何实现自动更新？会串装吗？</b></summary>

不需要额外清单文件，也不会串装。两端均直接读取 GitHub Releases Latest API：手机端只匹配含 `CineBox-Android` 的 `.apk`（严格排除 `-TV`），TV 端只匹配含 `CineBox-TV` 的 `.apk`；支持配置的 GitHub 加速前缀，下载完成后拉起系统安装器一键覆盖升级且完整保留本地数据。

</details>

<details>
<summary><b>3. Windows 安装版（Setup）和便携版（Portable）自动更新有什么区别？</b></summary>

- **安装版（`CineBox-Setup-x.y.z.exe`）**：检测到新版本后，可直接在应用内点击下载、查看进度条并一键重启静默替换安装。
- **便携版（`CineBox-Portable-x.y.z.exe`）**：同样会自动检测新版本并弹窗展示更新说明，点击后会打开 Releases 最新页面供手动下载替换。

</details>

<details>
<summary><b>4. 为什么自动检测更新提示超时或下载很慢？</b></summary>

受国内访问 GitHub 网络波动影响，可在 **设置 -> 关于与更新 -> GitHub 加速镜像前缀** 中填写可用镜像前缀，保存后重新检查更新即可提速（Windows 与 Android 均生效）。

</details>

<details>
<summary><b>5. 为什么部分海外影视站点测活不可用？</b></summary>

国内直连站点与国内弹幕通道默认永不走代理；仅标记为「需代理站点」的海外源会走代理。如需使用，请在「设置 -> 资源管理 -> 影视片源」开启「显示并加载需代理站点」并确保本机代理可用。

</details>

---

## 声明 Announcement

- **开源免费声明**：本工具完全开源免费，源代码托管于 [GitHub](https://github.com/q43353646/CineBox)，切勿轻信任何付费倒卖渠道。
- **合规与免责声明**：CineBox 仅作为本地影音播放器、漫画阅读器与规则解析工具使用，**不存储、不托管、不上传任何影视视频、漫画图片或弹幕内容**。所有内容均由用户本地配置的公开接口或规则实时获取，请遵守当地法律法规，仅限个人学习与技术交流使用。
