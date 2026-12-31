import crypto from 'crypto'
import fs from 'fs'
import http from 'http'
import https from 'https'
import path from 'path'
import axios from 'axios'
import type {
  ComicImagePage,
  NetworkStatusInfo,
  OfflineChangeDirResult,
  OfflineComicDownloadRequest,
  OfflineComicManifest,
  OfflineDownloadTask,
  OfflinePauseReason,
  OfflineStateSnapshot,
  OfflineStorageStats,
  OfflineSwitchVideoSourceRequest,
  OfflineVideoDownloadRequest
} from '../../shared/types'
import {
  buildComicOfflineTaskId,
  buildOfflineM3u8Manifest,
  buildVideoOfflineTaskId
} from '../../shared/offlineHls'
import { resolveIsolatedCacheRootDir } from '../../shared/offlineSourceMatch'
import { stripLocalImageProxyUrl } from '../../shared/posterUrl'
import type { DanmakuManager } from '../danmaku/manager'
import type { StreamSniffer } from './streamSniffer'
import type { ComicHostBridge } from './comicHostBridge'

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

const MAX_CONCURRENT_TASKS = 2
const TASK_ITEM_CONCURRENCY = 6
export const LOW_DISK_THRESHOLD_BYTES = 500 * 1024 * 1024 // 500 MB 安全红线

const dlHttpAgent = new http.Agent({ keepAlive: true, maxSockets: 36, maxFreeSockets: 12 })
const dlHttpsAgent = new https.Agent({
  rejectUnauthorized: false,
  keepAlive: true,
  maxSockets: 36,
  maxFreeSockets: 12
})

interface PersistedOfflineRecord {
  task: OfflineDownloadTask
  comicPages?: ComicImagePage[]
  requiresProxy?: boolean
  manualProxyUrl?: string
}

export class OfflineDownloadManager {
  private rootDir: string
  private indexPath: string
  private records = new Map<string, PersistedOfflineRecord>()
  private activeControllers = new Map<string, AbortController>()
  private pausedByReason = new Map<string, OfflinePauseReason>()
  private emitTimer: ReturnType<typeof setTimeout> | null = null
  private disposed = false
  private migrating = false

  constructor(
    baseUserDataDir: string,
    private readonly deps: {
      streamSniffer: StreamSniffer
      danmakuManager: DanmakuManager
      comicBridge: ComicHostBridge
      onStateChange: (snapshot: OfflineStateSnapshot) => void
      onRootDirChanged?: (newRootDir: string) => void
      customRootDir?: string
    }
  ) {
    const fallbackRoot = path.join(baseUserDataDir, 'cinebox-offline')
    const preferred = deps.customRootDir ? path.resolve(deps.customRootDir) : ''
    let resolvedRoot = fallbackRoot
    if (preferred) {
      try {
        fs.mkdirSync(preferred, { recursive: true })
        resolvedRoot = preferred
      } catch {
        resolvedRoot = fallbackRoot
      }
    }
    this.rootDir = resolvedRoot
    this.indexPath = path.join(this.rootDir, 'index.json')
    fs.mkdirSync(this.rootDir, { recursive: true })
    this.loadIndex()
  }

  getOfflineRootDir(): string {
    return this.rootDir
  }

  getNetworkStatus(): NetworkStatusInfo {
    // Windows 桌面端默认视为不计流量 Wi-Fi/有线宽带
    return { type: 'wifi', isWifi: true, isMetered: false }
  }

  getSnapshot(): OfflineStateSnapshot {
    const tasks = Array.from(this.records.values())
      .map((r) => ({ ...r.task }))
      .sort((a, b) => b.createdAt - a.createdAt)
    return {
      tasks,
      stats: this.computeStorageStats(),
      network: this.getNetworkStatus()
    }
  }

  private hashDirName(id: string): string {
    return crypto.createHash('sha1').update(id).digest('hex').slice(0, 16)
  }

  private getTaskDir(task: OfflineDownloadTask): string {
    const bucket = task.kind === 'video' ? 'video' : 'comic'
    return path.join(this.rootDir, bucket, this.hashDirName(task.id))
  }

  private getTaskRelPrefix(task: OfflineDownloadTask): string {
    const bucket = task.kind === 'video' ? 'video' : 'comic'
    return `${bucket}/${this.hashDirName(task.id)}`
  }

  private getFreeDiskBytes(): number {
    try {
      const st = fs.statfsSync(this.rootDir)
      return Number(st.bavail) * Number(st.bsize)
    } catch {
      return Number.MAX_SAFE_INTEGER
    }
  }

  private isLowDiskSpace(): boolean {
    return this.getFreeDiskBytes() < LOW_DISK_THRESHOLD_BYTES
  }

  private computeStorageStats(): OfflineStorageStats {
    let videoUsedBytes = 0
    let comicUsedBytes = 0
    for (const r of this.records.values()) {
      const sz = Math.max(0, r.task.downloadedBytes || 0)
      if (r.task.kind === 'video') videoUsedBytes += sz
      else comicUsedBytes += sz
    }
    return {
      totalUsedBytes: videoUsedBytes + comicUsedBytes,
      videoUsedBytes,
      comicUsedBytes,
      freeDiskBytes: this.getFreeDiskBytes(),
      lowDiskThresholdBytes: LOW_DISK_THRESHOLD_BYTES,
      offlineRootDir: this.rootDir
    }
  }

  private loadIndex(): void {
    try {
      if (!fs.existsSync(this.indexPath)) return
      const raw = JSON.parse(fs.readFileSync(this.indexPath, 'utf8')) as PersistedOfflineRecord[]
      if (!Array.isArray(raw)) return
      for (const rec of raw) {
        if (!rec?.task?.id) continue
        // 冷启动时将遗留进行中/排队中任务恢复为暂停态，支持用户随时一键断点续传
        if (
          rec.task.status === 'downloading' ||
          rec.task.status === 'resolving' ||
          rec.task.status === 'queued'
        ) {
          rec.task.status = 'paused'
          rec.task.speedBytesPerSec = 0
          rec.task.pausedReason = rec.task.pausedReason || 'user'
        }
        // 已完成但磁盘主文件被外部删除的条目自动清理
        if (rec.task.status === 'completed' && rec.task.localRelPath) {
          const abs = path.join(this.rootDir, rec.task.localRelPath)
          if (!fs.existsSync(abs)) continue
        }
        this.records.set(rec.task.id, rec)
      }
    } catch {
      // ignore corrupted index
    }
  }

  private persistIndex(): void {
    try {
      fs.mkdirSync(this.rootDir, { recursive: true })
      const tmp = `${this.indexPath}.tmp`
      const list = Array.from(this.records.values())
      fs.writeFileSync(tmp, JSON.stringify(list, null, 2), 'utf8')
      fs.renameSync(tmp, this.indexPath)
    } catch {
      // ignore
    }
  }

  private scheduleEmit(immediate = false): void {
    if (this.disposed) return
    if (immediate) {
      if (this.emitTimer) {
        clearTimeout(this.emitTimer)
        this.emitTimer = null
      }
      this.deps.onStateChange(this.getSnapshot())
      return
    }
    if (this.emitTimer) return
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null
      if (!this.disposed) {
        this.deps.onStateChange(this.getSnapshot())
      }
    }, 280)
  }

  enqueueVideoDownloads(requests: OfflineVideoDownloadRequest[]): OfflineStateSnapshot {
    const lowDisk = this.isLowDiskSpace()
    const now = Date.now()
    for (let i = 0; i < requests.length; i++) {
      const req = requests[i]
      if (!req?.mediaKey || !req.episodeUrl) continue
      const id = buildVideoOfflineTaskId(req.mediaKey, req.episodeIndex)
      const existing = this.records.get(id)
      if (existing && existing.task.status === 'completed') continue
      if (
        existing &&
        (existing.task.status === 'downloading' ||
          existing.task.status === 'resolving' ||
          existing.task.status === 'queued')
      ) {
        continue
      }

      const task: OfflineDownloadTask = {
        id,
        kind: 'video',
        groupKey: req.mediaKey,
        title: req.title,
        subTitle: req.episodeName || `第 ${req.episodeIndex + 1} 集`,
        cover: stripLocalImageProxyUrl(req.poster || ''),
        sourceId: req.sourceId,
        sourceName: req.sourceName,
        sourceType: req.sourceType,
        status: lowDisk ? 'paused' : 'queued',
        progress: existing?.task.progress || 0,
        doneItems: existing?.task.doneItems || 0,
        totalItems: existing?.task.totalItems || 0,
        downloadedBytes: existing?.task.downloadedBytes || 0,
        speedBytesPerSec: 0,
        error: lowDisk ? '设备可用空间不足 500 MB，请清理后重试' : undefined,
        pausedReason: lowDisk ? 'low-disk' : undefined,
        createdAt: existing?.task.createdAt || now + i,
        updatedAt: now,
        meta: {
          mediaKey: req.mediaKey,
          episodeIndex: req.episodeIndex,
          episodeName: req.episodeName,
          episodeUrl: req.episodeUrl,
          needsSniff: Boolean(req.needsSniff),
          requiresProxy: Boolean(req.requiresProxy),
          referer: req.referer || '',
          adFilter: req.adFilter !== false,
          episodeNumber: req.episodeNumber,
          fallbackSources: Array.isArray(req.fallbackSources) ? req.fallbackSources.slice(0, 24) : undefined
        }
      }
      this.records.set(id, { task })
    }
    this.persistIndex()
    this.pumpQueue()
    this.scheduleEmit(true)
    return this.getSnapshot()
  }

  enqueueComicDownloads(requests: OfflineComicDownloadRequest[]): OfflineStateSnapshot {
    const lowDisk = this.isLowDiskSpace()
    const now = Date.now()
    for (let i = 0; i < requests.length; i++) {
      const req = requests[i]
      if (!req?.sourceId || !req.comicId || !req.chapterId) continue
      const id = buildComicOfflineTaskId(req.sourceId, req.comicId, req.chapterId)
      const existing = this.records.get(id)
      if (existing && existing.task.status === 'completed') continue
      if (
        existing &&
        (existing.task.status === 'downloading' ||
          existing.task.status === 'resolving' ||
          existing.task.status === 'queued')
      ) {
        continue
      }

      const task: OfflineDownloadTask = {
        id,
        kind: 'comic',
        groupKey: req.comicKey || `${req.sourceId}:${req.comicId}`,
        title: req.title,
        subTitle: req.chapterTitle || `第 ${req.chapterIndex + 1} 话`,
        cover: stripLocalImageProxyUrl(req.cover || ''),
        coverReferer: req.coverReferer,
        sourceId: req.sourceId,
        sourceName: req.sourceName,
        status: lowDisk ? 'paused' : 'queued',
        progress: existing?.task.progress || 0,
        doneItems: existing?.task.doneItems || 0,
        totalItems: req.pages?.length || existing?.task.totalItems || 0,
        downloadedBytes: existing?.task.downloadedBytes || 0,
        speedBytesPerSec: 0,
        error: lowDisk ? '设备可用空间不足 500 MB，请清理后重试' : undefined,
        pausedReason: lowDisk ? 'low-disk' : undefined,
        createdAt: existing?.task.createdAt || now + i,
        updatedAt: now,
        meta: {
          comicKey: req.comicKey,
          comicId: req.comicId,
          chapterId: req.chapterId,
          chapterTitle: req.chapterTitle,
          chapterIndex: req.chapterIndex,
          totalChapters: req.totalChapters,
          extra: req.extra,
          pageCount: req.pages?.length || 0
        }
      }
      this.records.set(id, {
        task,
        comicPages: req.pages || [],
        requiresProxy: req.requiresProxy,
        manualProxyUrl: req.manualProxyUrl
      })
    }
    this.persistIndex()
    this.pumpQueue()
    this.scheduleEmit(true)
    return this.getSnapshot()
  }

  pauseTask(taskId: string, reason: OfflinePauseReason = 'user'): OfflineStateSnapshot {
    const rec = this.records.get(taskId)
    if (!rec) return this.getSnapshot()
    if (rec.task.status === 'completed') return this.getSnapshot()
    this.pausedByReason.set(taskId, reason)
    const ctrl = this.activeControllers.get(taskId)
    if (ctrl) {
      ctrl.abort()
      this.activeControllers.delete(taskId)
    }
    rec.task.status = 'paused'
    rec.task.pausedReason = reason
    rec.task.speedBytesPerSec = 0
    rec.task.updatedAt = Date.now()
    if (reason === 'low-disk') {
      rec.task.error = '设备剩余空间不足 500 MB，已自动暂停'
    }
    this.persistIndex()
    this.pumpQueue()
    this.scheduleEmit(true)
    return this.getSnapshot()
  }

  pauseAll(reason: OfflinePauseReason = 'user'): OfflineStateSnapshot {
    for (const rec of this.records.values()) {
      if (
        rec.task.status === 'queued' ||
        rec.task.status === 'resolving' ||
        rec.task.status === 'downloading'
      ) {
        this.pausedByReason.set(rec.task.id, reason)
        const ctrl = this.activeControllers.get(rec.task.id)
        if (ctrl) {
          ctrl.abort()
          this.activeControllers.delete(rec.task.id)
        }
        rec.task.status = 'paused'
        rec.task.pausedReason = reason
        rec.task.speedBytesPerSec = 0
        rec.task.updatedAt = Date.now()
      }
    }
    this.persistIndex()
    this.scheduleEmit(true)
    return this.getSnapshot()
  }

  resumeTask(taskId: string): OfflineStateSnapshot {
    const rec = this.records.get(taskId)
    if (!rec || rec.task.status === 'completed') return this.getSnapshot()
    if (this.isLowDiskSpace()) {
      rec.task.status = 'paused'
      rec.task.pausedReason = 'low-disk'
      rec.task.error = '设备剩余空间不足 500 MB，请先清理空间'
      this.persistIndex()
      this.scheduleEmit(true)
      return this.getSnapshot()
    }
    this.pausedByReason.delete(taskId)
    rec.task.status = 'queued'
    rec.task.pausedReason = undefined
    rec.task.error = undefined
    rec.task.updatedAt = Date.now()
    this.persistIndex()
    this.pumpQueue()
    this.scheduleEmit(true)
    return this.getSnapshot()
  }

  resumeAll(): OfflineStateSnapshot {
    if (this.isLowDiskSpace()) return this.getSnapshot()
    for (const rec of this.records.values()) {
      if (rec.task.status === 'paused' || rec.task.status === 'error') {
        this.pausedByReason.delete(rec.task.id)
        rec.task.status = 'queued'
        rec.task.pausedReason = undefined
        rec.task.error = undefined
        rec.task.updatedAt = Date.now()
      }
    }
    this.persistIndex()
    this.pumpQueue()
    this.scheduleEmit(true)
    return this.getSnapshot()
  }

  removeTask(taskId: string): OfflineStateSnapshot {
    const rec = this.records.get(taskId)
    if (!rec) return this.getSnapshot()
    const ctrl = this.activeControllers.get(taskId)
    if (ctrl) {
      ctrl.abort()
      this.activeControllers.delete(taskId)
    }
    this.pausedByReason.delete(taskId)
    this.records.delete(taskId)
    const dir = this.getTaskDir(rec.task)
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // ignore
    }
    this.persistIndex()
    this.pumpQueue()
    this.scheduleEmit(true)
    return this.getSnapshot()
  }

  removeGroup(kind: 'video' | 'comic', groupKey: string): OfflineStateSnapshot {
    const toRemove = Array.from(this.records.values())
      .filter((r) => r.task.kind === kind && r.task.groupKey === groupKey)
      .map((r) => r.task.id)
    for (const id of toRemove) {
      this.removeTask(id)
    }
    return this.getSnapshot()
  }

  clearAll(kind?: 'video' | 'comic'): OfflineStateSnapshot {
    const ids = Array.from(this.records.values())
      .filter((r) => !kind || r.task.kind === kind)
      .map((r) => r.task.id)
    for (const id of ids) {
      this.removeTask(id)
    }
    return this.getSnapshot()
  }

  /**
   * 原地切换视频任务的下载源（保留原 taskId 与索引键，清除旧残片并立即重新入队下载）
   * 支持单集或同剧多集一键批量换源
   */
  switchVideoSources(requests: OfflineSwitchVideoSourceRequest[]): OfflineStateSnapshot {
    if (!Array.isArray(requests) || requests.length === 0) return this.getSnapshot()
    const lowDisk = this.isLowDiskSpace()
    const now = Date.now()

    for (const req of requests) {
      if (!req?.taskId || !req.episodeUrl) continue
      const rec = this.records.get(req.taskId)
      if (!rec || rec.task.kind !== 'video') continue
      if (rec.task.status === 'completed') continue

      const ctrl = this.activeControllers.get(req.taskId)
      if (ctrl) {
        ctrl.abort()
        this.activeControllers.delete(req.taskId)
      }
      this.pausedByReason.delete(req.taskId)

      // 清理旧源可能遗留的坏残片/旧清单，确保新源从干净状态开始
      const oldDir = this.getTaskDir(rec.task)
      try {
        fs.rmSync(oldDir, { recursive: true, force: true })
      } catch {
        // ignore
      }

      const task = rec.task
      task.sourceId = req.sourceId
      task.sourceName = req.sourceName
      task.sourceType = req.sourceType
      if (req.episodeName) {
        task.subTitle = req.episodeName
      }
      task.status = lowDisk ? 'paused' : 'queued'
      task.progress = 0
      task.doneItems = 0
      task.totalItems = 0
      task.downloadedBytes = 0
      task.speedBytesPerSec = 0
      task.error = lowDisk ? '设备可用空间不足 500 MB，请清理后重试' : undefined
      task.pausedReason = lowDisk ? 'low-disk' : undefined
      task.localRelPath = undefined
      task.danmakuRelPath = undefined
      task.coverRelPath = undefined
      task.isHls = undefined
      task.updatedAt = now
      task.meta = {
        ...task.meta,
        episodeName: req.episodeName || task.meta.episodeName,
        episodeUrl: req.episodeUrl,
        needsSniff: Boolean(req.needsSniff),
        requiresProxy: Boolean(req.requiresProxy),
        referer: req.referer || ''
      }
    }

    this.persistIndex()
    this.pumpQueue()
    this.scheduleEmit(true)
    return this.getSnapshot()
  }

  private computeWhitelistDiskBytes(dir: string): number {
    let total = 0
    const walk = (target: string): void => {
      try {
        if (!fs.existsSync(target)) return
        const st = fs.lstatSync(target)
        if (st.isSymbolicLink()) return
        if (st.isFile()) {
          total += st.size
          return
        }
        if (st.isDirectory()) {
          for (const entry of fs.readdirSync(target)) {
            walk(path.join(target, entry))
          }
        }
      } catch {
        // ignore unreadable entries
      }
    }
    for (const item of ['index.json', 'video', 'comic']) {
      walk(path.join(dir, item))
    }
    return total
  }

  private isSameDrive(dirA: string, dirB: string): boolean {
    const a = path.parse(path.resolve(dirA)).root.toLowerCase()
    const b = path.parse(path.resolve(dirB)).root.toLowerCase()
    return Boolean(a && b && a === b)
  }

  private formatBytesSimple(bytes: number): string {
    if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`
    if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`
    if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`
    return `${bytes} B`
  }

  /**
   * 切换 PC 端离线缓存目录：
   * 1) 自动定位专属隔离目录 CineBoxCache（防污染与防误删用户个人文件）
   * 2) 校验嵌套路径冲突、可写性与目标盘剩余空间
   * 3) 暂停活跃下载等待文件句柄释放 -> 仅迁移白名单(index.json / video / comic)
   * 4) 目标目录若已有旧 index.json 自动合并去重 -> 通知代理与配置持久化 -> 自动恢复队列
   */
  async changeRootDir(rawSelectedDir: string): Promise<OfflineChangeDirResult> {
    if (this.migrating) {
      return { ok: false, error: '正在迁移缓存目录，请稍候完成后再试' }
    }
    const isolated = resolveIsolatedCacheRootDir(rawSelectedDir, (dir) =>
      fs.existsSync(path.join(dir, 'index.json'))
    )
    if (!isolated) {
      return { ok: false, error: '无效的目标目录路径' }
    }

    const currentRoot = path.resolve(this.rootDir)
    const targetRoot = path.resolve(isolated)

    if (targetRoot.toLowerCase() === currentRoot.toLowerCase()) {
      return {
        ok: true,
        newRootDir: currentRoot,
        migratedCount: 0,
        mergedCount: 0,
        snapshot: this.getSnapshot()
      }
    }

    const curWithSep = currentRoot.endsWith(path.sep) ? currentRoot : `${currentRoot}${path.sep}`
    const tgtWithSep = targetRoot.endsWith(path.sep) ? targetRoot : `${targetRoot}${path.sep}`
    if (
      targetRoot.toLowerCase().startsWith(curWithSep.toLowerCase()) ||
      currentRoot.toLowerCase().startsWith(tgtWithSep.toLowerCase())
    ) {
      return { ok: false, error: '目标目录不能与当前缓存目录互相嵌套，请另选文件夹' }
    }

    // 校验目标目录可创建、可写
    try {
      fs.mkdirSync(targetRoot, { recursive: true })
      const probeFile = path.join(targetRoot, `.cinebox_probe_${Date.now()}`)
      fs.writeFileSync(probeFile, 'ok', 'utf8')
      fs.rmSync(probeFile, { force: true })
    } catch (err) {
      return {
        ok: false,
        error: `目标目录无写入权限：${(err as Error).message || '请换一个目录'}`
      }
    }

    // 校验目标磁盘剩余空间（跨盘迁移必须至少容下旧缓存 + 500 MB 预留）
    const requiredBytes = this.computeWhitelistDiskBytes(currentRoot)
    if (!this.isSameDrive(currentRoot, targetRoot) && requiredBytes > 0) {
      try {
        const st = fs.statfsSync(targetRoot)
        const freeTarget = Number(st.bavail) * Number(st.bsize)
        const needTotal = requiredBytes + LOW_DISK_THRESHOLD_BYTES
        if (freeTarget < needTotal) {
          return {
            ok: false,
            error: `目标磁盘空间不足：迁移需约 ${this.formatBytesSimple(requiredBytes)}（另需 500 MB 预留），目标盘当前仅剩 ${this.formatBytesSimple(freeTarget)}`
          }
        }
      } catch {
        // statfs 不可用时继续尝试
      }
    }

    this.migrating = true
    const activeIdsToResume: string[] = []
    let cleanupHadLockedFiles = false
    let migratedCount = 0
    let mergedCount = 0

    try {
      // 1) 记录当前活跃任务并暂停，等待活跃句柄退出
      for (const rec of this.records.values()) {
        if (
          rec.task.status === 'queued' ||
          rec.task.status === 'resolving' ||
          rec.task.status === 'downloading'
        ) {
          activeIdsToResume.push(rec.task.id)
          const ctrl = this.activeControllers.get(rec.task.id)
          if (ctrl) {
            ctrl.abort()
            this.activeControllers.delete(rec.task.id)
          }
          rec.task.status = 'paused'
          rec.task.speedBytesPerSec = 0
          rec.task.pausedReason = 'user'
        }
      }
      this.persistIndex()

      // 等待异步下载协程退出并释放文件句柄
      for (let i = 0; i < 12; i++) {
        if (this.activeControllers.size === 0) break
        await new Promise((resolve) => setTimeout(resolve, 100))
      }

      // 2) 读取目标目录是否已有历史 index.json（支持认回旧盘缓存，不覆盖丢失）
      const targetIndexPath = path.join(targetRoot, 'index.json')
      const existingTargetRecords: PersistedOfflineRecord[] = []
      if (fs.existsSync(targetIndexPath)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(targetIndexPath, 'utf8')) as PersistedOfflineRecord[]
          if (Array.isArray(parsed)) {
            for (const rec of parsed) {
              if (rec?.task?.id) existingTargetRecords.push(rec)
            }
          }
        } catch {
          // ignore broken target index
        }
      }

      // 3) 仅搬运白名单子目录 video / comic 下的任务目录
      for (const bucket of ['video', 'comic']) {
        const srcBucket = path.join(currentRoot, bucket)
        if (!fs.existsSync(srcBucket)) continue
        const dstBucket = path.join(targetRoot, bucket)
        fs.mkdirSync(dstBucket, { recursive: true })
        const entries = fs.readdirSync(srcBucket)
        for (const entry of entries) {
          const srcItem = path.join(srcBucket, entry)
          const dstItem = path.join(dstBucket, entry)
          let moved = false
          if (!fs.existsSync(dstItem)) {
            try {
              fs.renameSync(srcItem, dstItem)
              moved = true
            } catch {
              // 跨盘 EXDEV 或占用，降级为递归复制
            }
          }
          if (!moved) {
            fs.cpSync(srcItem, dstItem, { recursive: true, force: true })
            try {
              fs.rmSync(srcItem, { recursive: true, force: true })
            } catch {
              cleanupHadLockedFiles = true
            }
          }
          migratedCount++
        }
        try {
          if (fs.readdirSync(srcBucket).length === 0) {
            fs.rmdirSync(srcBucket)
          }
        } catch {
          // ignore
        }
      }

      // 4) 合并目标目录中已存在但当前内存中没有的历史有效缓存
      for (const oldRec of existingTargetRecords) {
        if (this.records.has(oldRec.task.id)) continue
        if (oldRec.task.status === 'completed' && oldRec.task.localRelPath) {
          if (!fs.existsSync(path.join(targetRoot, oldRec.task.localRelPath))) continue
        }
        if (
          oldRec.task.status === 'downloading' ||
          oldRec.task.status === 'resolving' ||
          oldRec.task.status === 'queued'
        ) {
          oldRec.task.status = 'paused'
          oldRec.task.speedBytesPerSec = 0
          oldRec.task.pausedReason = 'user'
        }
        this.records.set(oldRec.task.id, oldRec)
        mergedCount++
      }

      // 5) 切换根目录指针并落盘新 index.json
      const oldIndexPath = this.indexPath
      this.rootDir = targetRoot
      this.indexPath = targetIndexPath
      this.persistIndex()

      // 仅清理旧目录的 index.json（及已空壳的旧专属目录），绝不触碰非白名单文件
      try {
        if (fs.existsSync(oldIndexPath)) fs.rmSync(oldIndexPath, { force: true })
        const oldLeaf = path.basename(currentRoot).toLowerCase()
        if (
          (oldLeaf === 'cinebox-offline' || oldLeaf === 'cineboxcache') &&
          fs.existsSync(currentRoot) &&
          fs.readdirSync(currentRoot).length === 0
        ) {
          fs.rmdirSync(currentRoot)
        }
      } catch {
        cleanupHadLockedFiles = true
      }

      this.deps.onRootDirChanged?.(targetRoot)

      // 6) 自动恢复迁移前正在下载/排队的任务
      for (const id of activeIdsToResume) {
        const rec = this.records.get(id)
        if (rec && rec.task.status === 'paused') {
          rec.task.status = 'queued'
          rec.task.pausedReason = undefined
          rec.task.updatedAt = Date.now()
        }
      }
      this.persistIndex()
      this.migrating = false
      this.pumpQueue()
      this.scheduleEmit(true)

      return {
        ok: true,
        newRootDir: targetRoot,
        migratedCount,
        mergedCount,
        warning: cleanupHadLockedFiles
          ? '已切换至新目录并完成拷贝，旧目录中有文件正被播放占用未删除，关闭播放后可手动清理'
          : undefined,
        snapshot: this.getSnapshot()
      }
    } catch (err) {
      this.migrating = false
      return {
        ok: false,
        error: `迁移缓存目录失败：${(err as Error).message || '未知错误'}`
      }
    }
  }

  dispose(): void {
    this.disposed = true
    if (this.emitTimer) {
      clearTimeout(this.emitTimer)
      this.emitTimer = null
    }
    for (const ctrl of this.activeControllers.values()) {
      ctrl.abort()
    }
    this.activeControllers.clear()
  }

  private pumpQueue(): void {
    if (this.disposed || this.migrating) return
    while (this.activeControllers.size < MAX_CONCURRENT_TASKS) {
      const next = Array.from(this.records.values())
        .filter((r) => r.task.status === 'queued' && !this.activeControllers.has(r.task.id))
        .sort((a, b) => a.task.createdAt - b.task.createdAt)[0]
      if (!next) break
      if (this.isLowDiskSpace()) {
        this.pauseAll('low-disk')
        break
      }
      next.task.status =
        next.task.kind === 'video' && next.task.meta.needsSniff ? 'resolving' : 'downloading'
      next.task.updatedAt = Date.now()
      const ctrl = new AbortController()
      this.activeControllers.set(next.task.id, ctrl)
      void this.runTask(next, ctrl)
    }
  }

  private async runTask(rec: PersistedOfflineRecord, ctrl: AbortController): Promise<void> {
    const task = rec.task
    try {
      if (task.kind === 'video') {
        await this.executeVideoTask(rec, ctrl.signal)
      } else {
        await this.executeComicTask(rec, ctrl.signal)
      }
      if (ctrl.signal.aborted) return
      task.status = 'completed'
      task.progress = 100
      task.speedBytesPerSec = 0
      task.error = undefined
      task.pausedReason = undefined
      task.completedAt = Date.now()
      task.updatedAt = Date.now()
      this.persistIndex()
    } catch (err) {
      if (ctrl.signal.aborted || this.pausedByReason.has(task.id)) {
        const reason = this.pausedByReason.get(task.id) || 'user'
        task.status = 'paused'
        task.pausedReason = reason
        task.speedBytesPerSec = 0
        task.updatedAt = Date.now()
      } else {
        task.status = 'error'
        task.speedBytesPerSec = 0
        task.error = (err as Error)?.message || '下载失败'
        task.updatedAt = Date.now()
      }
      this.persistIndex()
    } finally {
      this.activeControllers.delete(task.id)
      this.scheduleEmit(true)
      this.pumpQueue()
    }
  }

  private async downloadCoverToDir(
    coverUrl: string,
    referer: string | undefined,
    taskDir: string,
    relPrefix: string,
    signal: AbortSignal
  ): Promise<string | undefined> {
    if (!coverUrl || !/^https?:\/\//i.test(coverUrl)) return undefined
    const outPath = path.join(taskDir, 'cover.jpg')
    if (fs.existsSync(outPath) && fs.statSync(outPath).size > 0) {
      return `${relPrefix}/cover.jpg`
    }
    try {
      const hdrs: Record<string, string> = { 'User-Agent': DEFAULT_UA }
      if (referer && referer !== 'none') hdrs['Referer'] = referer
      else if (coverUrl.includes('douban')) hdrs['Referer'] = 'https://movie.douban.com/'
      const resp = await axios.get<ArrayBuffer>(coverUrl, {
        headers: hdrs,
        httpAgent: dlHttpAgent,
        httpsAgent: dlHttpsAgent,
        proxy: false,
        responseType: 'arraybuffer',
        timeout: 8000,
        signal
      })
      const buf = Buffer.from(resp.data || [])
      if (buf.length > 0) {
        fs.writeFileSync(outPath, buf)
        return `${relPrefix}/cover.jpg`
      }
    } catch {
      // ignore cover failure
    }
    return undefined
  }

  private async fetchBufferWithRetry(
    url: string,
    headers: Record<string, string>,
    signal: AbortSignal,
    proxyAgent?: http.Agent
  ): Promise<{ data: Buffer; contentType: string }> {
    let lastErr: unknown = null
    for (let attempt = 0; attempt < 3; attempt++) {
      if (signal.aborted) throw new Error('Aborted')
      try {
        const hdrs = attempt === 2 ? { 'User-Agent': headers['User-Agent'] || DEFAULT_UA } : headers
        const resp = await axios.get<ArrayBuffer>(url, {
          headers: hdrs,
          httpAgent: proxyAgent || dlHttpAgent,
          httpsAgent: proxyAgent || dlHttpsAgent,
          proxy: false,
          responseType: 'arraybuffer',
          timeout: 18000,
          maxRedirects: 5,
          signal,
          validateStatus: (s) => s >= 200 && s < 400
        })
        const data = Buffer.from(resp.data || [])
        if (data.length === 0) throw new Error('Empty body')
        return { data, contentType: String(resp.headers['content-type'] || '') }
      } catch (err) {
        lastErr = err
        if (signal.aborted) throw err
        await new Promise((r) => setTimeout(r, 300 * (attempt + 1)))
      }
    }
    throw lastErr || new Error('Fetch failed')
  }

  private async executeVideoTask(rec: PersistedOfflineRecord, signal: AbortSignal): Promise<void> {
    const task = rec.task
    const taskDir = this.getTaskDir(task)
    const relPrefix = this.getTaskRelPrefix(task)
    fs.mkdirSync(taskDir, { recursive: true })

    let streamUrl = task.meta.episodeUrl || ''
    let referer = task.meta.referer || ''

    // 网页规则源：轮到该集开始下载时才即时单集嗅探，防止 Token 过期或并发多窗口 OOM
    if (task.meta.needsSniff || !/\.(m3u8|mp4|mkv|flv|webm)(\?|$)/i.test(streamUrl)) {
      const needSniff =
        Boolean(task.meta.needsSniff) ||
        (!streamUrl.includes('.m3u8') && !streamUrl.includes('.mp4') && !streamUrl.includes('m3u8'))
      if (needSniff) {
        task.status = 'resolving'
        task.updatedAt = Date.now()
        this.scheduleEmit(true)
        const sniffed = await this.deps.streamSniffer.sniff(streamUrl, referer || undefined, 15000)
        if (signal.aborted) return
        if (!sniffed?.streamUrl) {
          throw new Error('网页源嗅探超时，请直接在缓存页点击「换源重下」切换直连线路')
        }
        streamUrl = sniffed.streamUrl
        if (!referer && sniffed.referer) referer = sniffed.referer
      }
    }

    task.status = 'downloading'
    task.updatedAt = Date.now()
    this.scheduleEmit(true)

    // 顺手保存封面与本集弹幕（失败不阻塞正片下载）
    const coverPromise = this.downloadCoverToDir(task.cover, undefined, taskDir, relPrefix, signal)
    const danmakuPromise = (async (): Promise<string | undefined> => {
      try {
        const epNum = task.meta.episodeNumber || (task.meta.episodeIndex ?? 0) + 1
        const res = await this.deps.danmakuManager.fetchAuto(task.title, epNum, task.subTitle)
        if (res.items && res.items.length > 0) {
          const dmPath = path.join(taskDir, 'danmaku.json')
          fs.writeFileSync(dmPath, JSON.stringify(res.items), 'utf8')
          return `${relPrefix}/danmaku.json`
        }
      } catch {
        // ignore danmaku failure
      }
      return undefined
    })()

    const reqHeaders: Record<string, string> = { 'User-Agent': DEFAULT_UA }
    if (referer) reqHeaders['Referer'] = referer

    const isLikelyHls =
      streamUrl.toLowerCase().includes('.m3u8') || streamUrl.toLowerCase().includes('m3u8')

    if (isLikelyHls) {
      await this.downloadHlsVideo(task, taskDir, relPrefix, streamUrl, reqHeaders, signal)
    } else {
      // 探测一下看是否是无扩展名的 m3u8
      let isActualM3u8 = false
      try {
        const headResp = await axios.head(streamUrl, {
          headers: reqHeaders,
          httpAgent: dlHttpAgent,
          httpsAgent: dlHttpsAgent,
          proxy: false,
          timeout: 8000,
          signal
        })
        const ct = String(headResp.headers['content-type'] || '').toLowerCase()
        if (ct.includes('mpegurl') || ct.includes('m3u8')) {
          isActualM3u8 = true
        }
      } catch {
        // ignore
      }
      if (isActualM3u8) {
        await this.downloadHlsVideo(task, taskDir, relPrefix, streamUrl, reqHeaders, signal)
      } else {
        await this.downloadDirectVideo(task, taskDir, relPrefix, streamUrl, reqHeaders, signal)
      }
    }

    const [coverRel, danmakuRel] = await Promise.all([coverPromise, danmakuPromise])
    if (coverRel) task.coverRelPath = coverRel
    if (danmakuRel) task.danmakuRelPath = danmakuRel
  }

  private async downloadHlsVideo(
    task: OfflineDownloadTask,
    taskDir: string,
    relPrefix: string,
    m3u8Url: string,
    reqHeaders: Record<string, string>,
    signal: AbortSignal
  ): Promise<void> {
    let activeUrl = m3u8Url
    let manifest = buildOfflineM3u8Manifest('', activeUrl, task.meta.adFilter !== false)

    for (let depth = 0; depth < 3; depth++) {
      const { data } = await this.fetchBufferWithRetry(activeUrl, reqHeaders, signal)
      const text = data.toString('utf8')
      if (!text.includes('#EXTM3U')) {
        throw new Error('上游返回的不是有效 HLS 播放列表')
      }
      manifest = buildOfflineM3u8Manifest(text, activeUrl, task.meta.adFilter !== false)
      if (!manifest.isMaster) break
      if (!manifest.bestVariantUrl) {
        throw new Error('无法解析 HLS 多码率子播放列表')
      }
      activeUrl = manifest.bestVariantUrl
    }

    if (manifest.segments.length === 0) {
      throw new Error('该剧集未解析到可下载的视频分片')
    }

    // 先下 AES-128 解密密钥和初始化 MAP 分片
    for (const keyAsset of [...manifest.keys, ...manifest.maps]) {
      if (signal.aborted) return
      const targetPath = path.join(taskDir, keyAsset.fileName)
      if (!fs.existsSync(targetPath) || fs.statSync(targetPath).size === 0) {
        const { data } = await this.fetchBufferWithRetry(keyAsset.url, reqHeaders, signal)
        fs.writeFileSync(targetPath, data)
      }
    }

    // 统计已存在的断点分片
    const total = manifest.segments.length
    let doneCount = 0
    let totalBytes = 0
    const pending: typeof manifest.segments = []
    for (const seg of manifest.segments) {
      const fp = path.join(taskDir, seg.fileName)
      if (fs.existsSync(fp)) {
        const sz = fs.statSync(fp).size
        if (sz > 0) {
          doneCount++
          totalBytes += sz
          continue
        }
      }
      pending.push(seg)
    }

    task.totalItems = total
    task.doneItems = doneCount
    task.downloadedBytes = totalBytes
    task.progress = Math.min(99, Math.round((doneCount / total) * 100))
    task.isHls = true
    this.scheduleEmit()

    let cursor = 0
    let windowBytes = 0
    let windowStart = Date.now()
    let diskCheckTick = 0

    const worker = async () => {
      while (cursor < pending.length) {
        if (signal.aborted) return
        if (++diskCheckTick % 6 === 0 && this.isLowDiskSpace()) {
          this.pauseTask(task.id, 'low-disk')
          return
        }
        const seg = pending[cursor++]
        const { data } = await this.fetchBufferWithRetry(seg.url, reqHeaders, signal)
        if (signal.aborted) return
        const fp = path.join(taskDir, seg.fileName)
        fs.writeFileSync(fp, data)
        doneCount++
        totalBytes += data.length
        windowBytes += data.length
        const now = Date.now()
        const elapsed = now - windowStart
        if (elapsed >= 800) {
          task.speedBytesPerSec = Math.round((windowBytes * 1000) / elapsed)
          windowBytes = 0
          windowStart = now
        }
        task.doneItems = doneCount
        task.downloadedBytes = totalBytes
        task.progress = Math.min(99, Math.round((doneCount / total) * 100))
        task.updatedAt = now
        this.scheduleEmit()
      }
    }

    const workers = Array.from({ length: Math.min(TASK_ITEM_CONCURRENCY, Math.max(1, pending.length)) }, () =>
      worker()
    )
    await Promise.all(workers)
    if (signal.aborted) return

    fs.writeFileSync(path.join(taskDir, 'index.m3u8'), manifest.localM3u8, 'utf8')
    task.localRelPath = `${relPrefix}/index.m3u8`
    task.isHls = true
  }

  private async downloadDirectVideo(
    task: OfflineDownloadTask,
    taskDir: string,
    relPrefix: string,
    videoUrl: string,
    reqHeaders: Record<string, string>,
    signal: AbortSignal
  ): Promise<void> {
    const outPath = path.join(taskDir, 'media.mp4')
    const existingBytes = fs.existsSync(outPath) ? fs.statSync(outPath).size : 0
    const headers: Record<string, string> = { ...reqHeaders }
    if (existingBytes > 0) {
      headers['Range'] = `bytes=${existingBytes}-`
    }

    const resp = await axios.get<NodeJS.ReadableStream>(videoUrl, {
      headers,
      httpAgent: dlHttpAgent,
      httpsAgent: dlHttpsAgent,
      proxy: false,
      responseType: 'stream',
      timeout: 25000,
      maxRedirects: 5,
      signal,
      validateStatus: (s) => s === 200 || s === 206
    })

    const isResume = resp.status === 206 && existingBytes > 0
    const contentLen = Number(resp.headers['content-length'] || 0)
    const totalSize = isResume ? existingBytes + contentLen : contentLen
    let downloaded = isResume ? existingBytes : 0

    task.totalItems = totalSize > 0 ? totalSize : 100
    task.doneItems = downloaded
    task.downloadedBytes = downloaded
    task.isHls = false
    this.scheduleEmit()

    const ws = fs.createWriteStream(outPath, { flags: isResume ? 'a' : 'w' })
    let windowBytes = 0
    let windowStart = Date.now()
    let lastDiskCheck = Date.now()

    await new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        ws.destroy()
        reject(new Error('Aborted'))
      }
      signal.addEventListener('abort', onAbort, { once: true })

      resp.data.on('data', (chunk: Buffer) => {
        downloaded += chunk.length
        windowBytes += chunk.length
        const now = Date.now()
        if (now - lastDiskCheck > 3000) {
          lastDiskCheck = now
          if (this.isLowDiskSpace()) {
            this.pauseTask(task.id, 'low-disk')
            return
          }
        }
        const elapsed = now - windowStart
        if (elapsed >= 800) {
          task.speedBytesPerSec = Math.round((windowBytes * 1000) / elapsed)
          windowBytes = 0
          windowStart = now
        }
        task.downloadedBytes = downloaded
        task.doneItems = downloaded
        if (totalSize > 0) {
          task.progress = Math.min(99, Math.round((downloaded / totalSize) * 100))
        }
        task.updatedAt = now
        this.scheduleEmit()
      })
      resp.data.pipe(ws)
      ws.on('finish', () => {
        signal.removeEventListener('abort', onAbort)
        resolve()
      })
      ws.on('error', (e) => {
        signal.removeEventListener('abort', onAbort)
        reject(e)
      })
      resp.data.on('error', (e: Error) => {
        signal.removeEventListener('abort', onAbort)
        ws.destroy()
        reject(e)
      })
    })

    if (signal.aborted) return
    task.localRelPath = `${relPrefix}/media.mp4`
    task.isHls = false
  }

  private guessImageExt(contentType: string, url: string): string {
    const ct = contentType.toLowerCase()
    if (ct.includes('webp')) return 'webp'
    if (ct.includes('png')) return 'png'
    if (ct.includes('gif')) return 'gif'
    if (ct.includes('avif')) return 'avif'
    const m = url.match(/\.(webp|png|jpe?g|gif|avif)(?:$|\?)/i)
    if (m) return m[1].toLowerCase().replace('jpeg', 'jpg')
    return 'jpg'
  }

  private async executeComicTask(rec: PersistedOfflineRecord, signal: AbortSignal): Promise<void> {
    const task = rec.task
    const pages = rec.comicPages || []
    if (pages.length === 0) {
      throw new Error('章节图片列表为空，无法缓存')
    }
    const taskDir = this.getTaskDir(task)
    const relPrefix = this.getTaskRelPrefix(task)
    fs.mkdirSync(taskDir, { recursive: true })

    task.status = 'downloading'
    task.totalItems = pages.length
    task.updatedAt = Date.now()
    this.scheduleEmit(true)

    let proxyAgent: http.Agent | undefined
    if (rec.requiresProxy) {
      const proxyUrl =
        rec.manualProxyUrl || (await this.deps.comicBridge.resolveProxyUrlForComic(true))
      if (proxyUrl) {
        const { HttpsProxyAgent } = await import('https-proxy-agent')
        proxyAgent = new HttpsProxyAgent(proxyUrl, { rejectUnauthorized: false })
      }
    }

    const coverPromise = this.downloadCoverToDir(
      task.cover,
      task.coverReferer,
      taskDir,
      relPrefix,
      signal
    )

    const manifestPages: OfflineComicManifest['pages'] = new Array(pages.length)
    let doneCount = 0
    let totalBytes = 0
    let cursor = 0
    let windowBytes = 0
    let windowStart = Date.now()

    const worker = async () => {
      while (cursor < pages.length) {
        if (signal.aborted) return
        const idx = cursor++
        if (idx % 6 === 0 && this.isLowDiskSpace()) {
          this.pauseTask(task.id, 'low-disk')
          return
        }
        const page = pages[idx]
        const prefix = `p_${String(idx).padStart(4, '0')}`
        // 断点续传：如磁盘已有同序号图片直接复用
        const existingName = fs
          .readdirSync(taskDir)
          .find((n) => n.startsWith(`${prefix}.`) && fs.statSync(path.join(taskDir, n)).size > 0)
        if (existingName) {
          const sz = fs.statSync(path.join(taskDir, existingName)).size
          manifestPages[idx] = {
            fileName: existingName,
            originalUrl: page.url,
            modifyImageScript: page.modifyImageScript
          }
          doneCount++
          totalBytes += sz
          task.doneItems = doneCount
          task.downloadedBytes = totalBytes
          task.progress = Math.min(99, Math.round((doneCount / pages.length) * 100))
          this.scheduleEmit()
          continue
        }

        const hdrs: Record<string, string> = {
          'User-Agent':
            page.headers?.['User-Agent'] ||
            page.headers?.['user-agent'] ||
            this.deps.comicBridge.cookieJar.getUserAgent() ||
            DEFAULT_UA,
          Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8'
        }
        const ref = page.headers?.['Referer'] || page.headers?.['referer'] || task.coverReferer
        if (ref && ref !== 'none') hdrs['Referer'] = ref
        const origin = page.headers?.['Origin'] || page.headers?.['origin']
        if (origin) hdrs['Origin'] = origin
        const ck = this.deps.comicBridge.cookieJar.getCookieHeaderForUrl(page.url)
        if (ck) hdrs['Cookie'] = ck

        const { data, contentType } = await this.fetchBufferWithRetry(
          page.url,
          hdrs,
          signal,
          proxyAgent
        )
        if (signal.aborted) return
        const ext = this.guessImageExt(contentType, page.url)
        const fileName = `${prefix}.${ext}`
        fs.writeFileSync(path.join(taskDir, fileName), data)
        manifestPages[idx] = {
          fileName,
          originalUrl: page.url,
          modifyImageScript: page.modifyImageScript
        }

        doneCount++
        totalBytes += data.length
        windowBytes += data.length
        const now = Date.now()
        const elapsed = now - windowStart
        if (elapsed >= 800) {
          task.speedBytesPerSec = Math.round((windowBytes * 1000) / elapsed)
          windowBytes = 0
          windowStart = now
        }
        task.doneItems = doneCount
        task.downloadedBytes = totalBytes
        task.progress = Math.min(99, Math.round((doneCount / pages.length) * 100))
        task.updatedAt = now
        this.scheduleEmit()
      }
    }

    const workers = Array.from({ length: Math.min(TASK_ITEM_CONCURRENCY, pages.length) }, () => worker())
    await Promise.all(workers)
    if (signal.aborted) return

    const manifest: OfflineComicManifest = {
      comicKey: task.groupKey,
      sourceId: task.sourceId,
      sourceName: task.sourceName,
      comicId: task.meta.comicId || '',
      title: task.title,
      chapterId: task.meta.chapterId || '',
      chapterTitle: task.subTitle,
      chapterIndex: task.meta.chapterIndex ?? 0,
      pages: manifestPages
    }
    fs.writeFileSync(path.join(taskDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8')
    task.localRelPath = `${relPrefix}/manifest.json`
    const coverRel = await coverPromise
    if (coverRel) task.coverRelPath = coverRel
  }
}
