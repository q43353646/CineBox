import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFileSync } from 'child_process'
import axios from 'axios'

// 解决 Windows 非管理员权限下 electron-builder 解压 winCodeSign 内 macOS .dylib 符号链接失败的问题
async function main() {
  if (process.platform !== 'win32') return

  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
  const cacheRoot = path.join(localAppData, 'electron-builder', 'Cache', 'winCodeSign')
  const targetDir = path.join(cacheRoot, 'winCodeSign-2.6.0')
  const rceditPath = path.join(targetDir, 'rcedit-x64.exe')

  if (fs.existsSync(rceditPath)) {
    console.log('winCodeSign-2.6.0 cache is ready.')
    return
  }

  fs.mkdirSync(cacheRoot, { recursive: true })
  const archivePath = path.join(cacheRoot, 'winCodeSign-2.6.0.7z')
  const mirrorBase =
    process.env.ELECTRON_BUILDER_BINARIES_MIRROR ||
    'https://npmmirror.com/mirrors/electron-builder-binaries/'
  const url = `${mirrorBase.replace(/\/+$/, '')}/winCodeSign-2.6.0/winCodeSign-2.6.0.7z`

  if (!fs.existsSync(archivePath)) {
    console.log('Downloading winCodeSign-2.6.0.7z from mirror...')
    const res = await axios.get(url, { responseType: 'arraybuffer', timeout: 60000 })
    fs.writeFileSync(archivePath, Buffer.from(res.data))
  }

  const sevenZip = path.resolve(process.cwd(), 'node_modules/7zip-bin/win/x64/7za.exe')
  fs.mkdirSync(targetDir, { recursive: true })
  // 仅排除 macOS 专属目录，规避非管理员环境无法创建 .dylib symlink 的问题
  execFileSync(sevenZip, ['x', '-y', '-bd', '-xr!darwin', archivePath, `-o${targetDir}`], {
    stdio: 'inherit'
  })
  console.log('Prepared winCodeSign-2.6.0 cleanly without macOS symlinks.')
}

main().catch((err) => {
  console.error('Failed to prepare winCodeSign:', err.message)
  process.exit(1)
})
