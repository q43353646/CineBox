<div align="center">

<img src="resources/icon.png" alt="CineBox Logo" width="112" />

# CineBox

**CineBox Desktop · v1.2.1**

<br>

<div>
  <img src="https://img.shields.io/badge/Electron-35-47848F?style=flat-square&logo=electron&logoColor=white" alt="Electron" />
  <img src="https://img.shields.io/badge/Platform-Windows%2010%2F11-0078D4?style=flat-square" alt="Platform" />
  <img src="https://img.shields.io/badge/UI-Vue%203%20%2B%20TypeScript-42B883?style=flat-square" alt="UI" />
  <img src="https://img.shields.io/badge/Player-ArtPlayer%20%2B%20HLS.js-16A34A?style=flat-square" alt="Player" />
  <img src="https://img.shields.io/badge/OpenSource-Free-10B981?style=flat-square" alt="OpenSource" />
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

莫兰迪森林绿双主题美学 · 集**全网双轨聚合搜片、15 平台多通道弹幕、智能流代理去广告与客户端内自动更新**于一体的 Windows 本地桌面影音工作台

### [前往 Releases 下载最新 Windows 安装版 / 便携版](https://github.com/q43353646/CineBox/releases/latest)

项目仓库：[https://github.com/q43353646/CineBox](https://github.com/q43353646/CineBox)

> **开源免费声明**：本工具完全开源免费，不以任何形式收取费用。如您通过付费渠道获取，请立即申请退款并谨防受骗。

</div>

---
<div align="center">
  <img src="assets/preview.png" width="900" alt="CineBox 主界面预览" />
  <img src="assets/video.png" width="900" alt="CineBox 播放界面预览" />
  <img src="assets/setting.png" width="900" alt="CineBox 设置页面预览" />
</div>

---

**CineBox Desktop** 是一款基于 Electron + Vue 3 + TypeScript + ArtPlayer 构建的 Windows 桌面影视聚合与弹幕客户端。采用 **标准采集源（MacCMS）+ 在线影视/番剧网页规则（CSS / XPath / REST API）** 双轨并发架构，内置本地 m3u8 代理与广告切片剥离、15 平台并发弹幕聚合、精准相关性过滤与历史搜索，并原生对接 **GitHub Releases 自动检测更新**。

---

## v1.2.1 重磅更新 What's New

- **双轨并发流式聚合搜索与相关性过滤**：搜索页现已同时并发检索**标准采集站**与**所有已启用的网页/番剧规则**，结果流式实时渲染不阻塞首屏；新增严格标题相关性过滤，彻底剔除搜番剧时混入的无关赛事/脏数据；网页独占番剧可直接卡片展示并进入详情页选集播放。
- **搜索页持久化「历史搜索」**：在热门搜索旁新增「历史搜索」标签栏，自动去重保留最近 15 条记录，支持一键回搜、悬浮 `×` 单条删除与一键清空，并遵循「无痕模式」设置。
- **全格式网页/番剧规则引擎升级**：原生支持 **CSS 选择器、XPath HTML 解析与 REST JSON API** 三种规则模式，支持一键选择本地规则 JSON 文件导入与「网址探测添加」自动建规；国内直连优先，仅在被阻断且检测到本机代理时自动回退。
- **15 平台多通道聚合弹幕**：内置进程内多通道弹幕聚合引擎，默认开启国内 6 大主流平台（B站、腾讯视频、爱奇艺、优酷、芒果TV、人人视频），并可在设置中按需展开另外 9 个扩展源及自定义弹幕接口，支持热力图、时间轴偏移微调（-60s ~ +60s）与本地 XML 导入。
- **启动提速与图标/安装包修复**：路由懒加载拆分首屏体积（`2,245 KB → 372 KB`）、主窗口瞬时响应；重生成标准 Windows 多帧 `icon.ico`（16~128px 32 位 BMP DIB + 256px PNG），修复 `CineBox.exe` 图标显示及 NSIS 安装程序启动问题。
- **预置源一键同步工具**：新增 `npm run sync:defaults` 本地脚本，可将本机测通的绿灯启用规则自动清洗并合并入 `resources/default-web-rules.json`，打包分享或点击「恢复预置」均默认自带。

---

## 核心特性 Features

| 特性模块 | 说明 |
| :--- | :--- |
| **双版本分发与自动更新** | GitHub Releases 同时提供 **NSIS 安装版（支持应用内一键下载与静默安装更新）** 与 **单文件便携版（免安装，有新版本时弹窗引导直达下载）**。 |
| **双轨流式聚合搜片** | 并发检索标准采集 API 与已启用的在线网页/番剧规则，自动按片名合并多条线路并按画质/集数/延迟综合评分排序，严格过滤无关脏数据。 |
| **全格式规则与自动探测** | 兼容 CSS、XPath 与 REST API 三类规则格式，支持本地 JSON 一键导入、「网址探测添加」自动生成规则、分组批量测活与「恢复预置」。 |
| **15 平台多通道弹幕** | 默认直连聚合 6 大国内平台弹幕 + 9 个可扩展平台 + 自定义弹幕源，支持流式追加、高能进度条热力图、屏蔽词、简繁转换与本地 XML 弹幕导入。 |
| **智能流代理与去广告** | 内置本地 HTTP 流代理，自动处理跨域、防盗链与宽松 TLS，自动识别并剥离插播广告切片；播放异常自动切线并继承当前秒数，支持调用外部 PotPlayer / MPV / VLC。 |
| **沉浸式影片档案页** | 顶部高斯模糊海报 Hero + 5 星评分分布 + 追剧收藏，提供 `概览 / 选集与线路 / 吐槽 / 演职员 / 关联 / 制作信息` 六大板块，支持记录本地短评。 |
| **精细播放与快捷键** | 控制栏常驻独立清晰度与倍速（`0.5x ~ 3.0x` 跨集记忆）按钮；支持点按 `← / →` 快退/快进、长按 `→` 临时 `2.0x` 加速、`Space` 暂停、`↑ / ↓` 音量、`F` 全屏。 |
| **清新双主题与隐私保护** | 莫兰迪森林绿浅色主题与暗夜护眼深色模式一键切换，播放画布恒定纯黑沉浸；内置纯净过滤与无痕模式（开启后不记录观看与搜索历史）。 |

---

## 快速开始 Installation

### 方式一：从 GitHub Releases 下载（推荐普通用户，免配环境）

前往 **[GitHub Releases 最新版本](https://github.com/q43353646/CineBox/releases/latest)**，根据使用习惯二选一：

| 版本 | 文件名示例 | 特点与自动更新支持 |
| :--- | :--- | :--- |
| **Windows 安装版（推荐）** | `CineBox-Setup-1.2.1.exe` | 支持自定义安装路径与创建桌面快捷方式；**完整支持应用内自动检测、进度条下载与一键重启安装更新**（依赖同 Release 中的 `latest.yml` 与 `.blockmap`）。 |
| **Windows 便携版** | `CineBox-Portable-1.2.1.exe` | 单文件免安装，适合 U 盘随身携带或临时体验；检测到新版本时弹窗展示更新日志并引导前往 Releases 页手动下载替换。 |

### 方式二：源码开发与本地打包（开发者）

<details>
<summary><b>展开查看本地环境要求、开发调试与 Windows 打包命令</b></summary>

<br>

- **环境要求**：Node.js 20+、npm 10+（Windows 10/11 推荐 PowerShell 终端）。
- **安装依赖与开发运行**：
  ```powershell
  npm install
  npm run dev        # 启动 Electron + Vite 热重载开发窗口
  npm run typecheck  # TypeScript 类型检查
  npm test           # 运行 Vitest 单元测试
  ```
- **将本机测通的绿灯规则同步为默认预置（可选）**：
  ```powershell
  npm run sync:defaults
  ```
  > 会自动读取本机 `%APPDATA%\CineBox\cinebox-data\web-rules.json` 中已启用且测活为绿灯的规则，合并写入 `resources/default-web-rules.json`。
- **重新生成标准 Windows 图标（仅替换 `resources/icon.png` 后需要）**：
  ```powershell
  npm run icon
  ```
- **打包 Windows 安装版与便携版**：
  ```powershell
  npm run build:win
  ```
  打包产物输出在 `dist/` 目录，包括 `CineBox-Setup-<版本>.exe`、`CineBox-Setup-<版本>.exe.blockmap`、`latest.yml` 与 `CineBox-Portable-<版本>.exe`。
- **说明**：公开源码仓库默认忽略本地第三方弹幕引擎目录（`vendor/danmu-engine/`），如需完整内置 15 平台弹幕引擎请在本地放置对应引擎目录后再打包。

</details>

---

## 使用指南 Usage

1. **全网搜片与历史搜索**  
   在顶部搜索栏或左侧「搜索」页输入剧名、电影名或番剧名，点击 **全网搜片**。程序将并发检索采集站与已启用网页/番剧源，命中结果实时流式呈现并自动按片名聚合线路；最近 15 次搜索会自动保留在「历史搜索」栏，可一键回搜、单条删除或清空。

2. **片源管理、测活与导入规则**  
   进入左侧「片源」页可切换 **标准采集源** 与 **在线影视网页规则**：
   - 点击 **测活本组** 批量检测各站点延迟与可用性；
   - 点击 **+ 网址探测添加** 粘贴站点首页链接自动探测生成规则；
   - 点击 **导入规则** 粘贴 JSON 或直接选择本地规则 JSON 文件导入（自动兼容 CSS / XPath / API 格式）；
   - 点击 **恢复预置** 一键还原内置默认源。

3. **观看、切线与 15 平台弹幕**  
   点击影片卡片可先查看评分、简介与短评，也可点击 **直接播** 秒开播放。播放页右侧支持随时切换清晰度与备用线路（自动继承当前进度）；在弹幕面板可按平台勾选弹幕源、手动重搜、粘贴官方视频页链接抓弹幕、导入本地 XML 或调整时间偏移。

4. **检查更新与网络加速**  
   进入「设置 → 关于与更新」可手动点击 **检查更新** 或开关「启动时静默检查更新」。若国内访问 GitHub Releases 较慢，可在同一页面填写 **GitHub 加速镜像前缀**，自动更新下载将自动走加速通道。

---

## GitHub 仓库与 Releases 自动更新指南

CineBox 内置基于 `electron-updater` 的自动更新模块（指向 `q43353646/CineBox`），按以下规范推送源码与发布 Release 即可确保所有客户端自动检测更新正常生效。

### 1. 首次推送源码到 GitHub 公开仓库

> **注意**：自动更新无需 Token 即可读取 Release 信息，仓库必须设为 **Public（公开）**。

```powershell
# 在项目根目录 E:\桌面\TOOL\cinebox 执行
git init
git add .
git commit -m "feat: CineBox v1.2.1"
git branch -M main
git remote add origin https://github.com/q43353646/CineBox.git
git push -u origin main
```

### 2. 打包并发布 GitHub Release（保证自动更新可用）

1. **确认版本号**：核对 `package.json` 中的 `"version"`（例如 `"1.2.1"`，后续发新版时改为 `"1.2.2"`）。
2. **同步默认预置源并打包**：
   ```powershell
   npm run sync:defaults
   npm run build:win
   ```
3. **打 Tag 并推送**（Tag 必须为 `v<版本号>`，与 `package.json` 严格一致）：
   ```powershell
   git tag v1.2.1
   git push origin v1.2.1
   ```
4. **在 GitHub 网页创建 Release 并上传以下文件（从 `dist/` 直接拖入，切勿修改文件名）**：
   - ✅ **`latest.yml`**（**必需**：客户端自动更新靠它校验最新版本号、文件名与 SHA512 哈希）
   - ✅ **`CineBox-Setup-1.2.1.exe`**（**必需**：NSIS 安装包，安装版应用内一键下载更新的目标文件）
   - ✅ **`CineBox-Setup-1.2.1.exe.blockmap`**（**必需**：差分更新索引文件，大幅减少增量更新下载流量）
   - ⭕ **`CineBox-Portable-1.2.1.exe`**（**可选**：免安装单文件便携版，方便分享给不愿安装的用户）
5. 发布时勾选 **Set as the latest release**（不要勾选 Pre-release，因客户端默认 `allowPrerelease = false`）。

---

## 数据目录与本地文件布局 Data Layout

所有用户配置、片源规则、观看历史、收藏与搜索历史均独立保存在 Windows 用户数据目录，升级或重装程序不会丢失数据：

```text
%APPDATA%\CineBox\cinebox-data\
├── sources.json          # 标准采集源列表与测活状态
├── web-rules.json        # 在线影视/番剧网页规则与测活状态
├── history.json          # 观看历史与断点进度
├── search-history.json   # 搜索历史记录（最多 15 条，受无痕模式控制）
├── favorites.json        # 追剧收藏片单
├── skip-configs.json     # 单剧跳过片头/片尾秒数配置
├── settings.json         # 主题、代理、弹幕源、播放与更新偏好
├── local-danmaku.json    # 本地自定义发送的弹幕
└── local-reviews.json    # 影片本地短评记录
```

---

## 常见问题 FAQ

<details>
<summary><b>1. 安装版（Setup）和便携版（Portable）自动更新有什么区别？</b></summary>

- **安装版（`CineBox-Setup-x.y.z.exe`）**：检测到新版本后，可直接在应用内点击下载、查看实时进度条并一键重启完成静默替换安装。
- **便携版（`CineBox-Portable-x.y.z.exe`）**：同样会自动检测新版本并弹窗展示更新说明，点击后会打开 GitHub Releases 最新页面供手动下载新版单文件替换。

</details>

<details>
<summary><b>2. 为什么自动检测更新提示网络超时或下载很慢？</b></summary>

受国内网络直连 GitHub 波动影响，可在 **设置 → 关于与更新 → GitHub 加速镜像前缀** 中填写可用的加速前缀，保存后再次点击「检查更新」即可提速。

</details>

<details>
<summary><b>3. 为什么部分海外影视站点测活不可用？</b></summary>

国内直连站点与 6 大国内弹幕源默认永远不走代理；仅标记为「需代理站点」的海外源会走代理。如需使用海外源，请在「片源」页勾选「显示并加载需代理站点」并确保本机代理已开启。

</details>

<details>
<summary><b>4. 如何把新测通的片源分享给朋友一起用？</b></summary>

在「片源」页点击 **导出** 即可复制规则 JSON 发给朋友（朋友点「导入规则」粘贴即可）；如果你自己重新打包分发，在打包前执行一次 `npm run sync:defaults`，本机所有绿灯可用源就会自动写进默认预置里。

</details>

---

## 声明 Announcement

- **开源免费声明**：本工具完全开源免费，源代码托管于 [GitHub](https://github.com/q43353646/CineBox)，切勿轻信任何付费倒卖渠道。
- **合规与免责声明**：CineBox 仅作为本地桌面播放器与规则解析工具使用，**不存储、不托管、不上传任何影视视频资源或弹幕内容**。所有视频流与弹幕均由用户本地配置的公开接口或规则实时获取，请遵守当地法律法规，仅限个人学习与技术交流使用。
