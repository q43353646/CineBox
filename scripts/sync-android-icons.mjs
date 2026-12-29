import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(__dirname, '..')
const srcIcon = path.join(root, 'resources', 'icon.png')
const resDir = path.join(root, 'android', 'app', 'src', 'main', 'res')

if (!fs.existsSync(srcIcon) || !fs.existsSync(resDir)) {
  console.log('[sync-android-icons] Skipped (missing icon.png or android res dir)')
  process.exit(0)
}

const mipmaps = ['mipmap-mdpi', 'mipmap-hdpi', 'mipmap-xhdpi', 'mipmap-xxhdpi', 'mipmap-xxxhdpi']
let count = 0
for (const dir of mipmaps) {
  const targetDir = path.join(resDir, dir)
  if (!fs.existsSync(targetDir)) continue
  for (const name of ['ic_launcher.png', 'ic_launcher_round.png', 'ic_launcher_foreground.png']) {
    const dest = path.join(targetDir, name)
    if (fs.existsSync(dest)) {
      fs.copyFileSync(srcIcon, dest)
      count++
    }
  }
}

// 同时把自适应图标背景改回 CineBox 浅白绿底，与 icon.png 融为一体
const icBgXml = path.join(resDir, 'values', 'ic_launcher_background.xml')
if (fs.existsSync(icBgXml)) {
  fs.writeFileSync(
    icBgXml,
    '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#FFFFFF</color>\n</resources>\n',
    'utf8'
  )
}

console.log(`[sync-android-icons] Synced custom resources/icon.png to ${count} Android mipmap entries.`)

// 同步 CineBox TV 纯原生模块图标与 Logo
const tvResDir = path.join(root, 'android', 'tv', 'src', 'main', 'res')
if (fs.existsSync(tvResDir)) {
  let tvCount = 0
  for (const dir of mipmaps) {
    const targetDir = path.join(tvResDir, dir)
    fs.mkdirSync(targetDir, { recursive: true })
    for (const name of ['ic_launcher.png', 'ic_launcher_round.png']) {
      fs.copyFileSync(srcIcon, path.join(targetDir, name))
      tvCount++
    }
  }
  const drawableDir = path.join(tvResDir, 'drawable')
  fs.mkdirSync(drawableDir, { recursive: true })
  fs.copyFileSync(srcIcon, path.join(drawableDir, 'ic_tv_logo.png'))
  tvCount++
  console.log(`[sync-android-icons] Synced custom resources/icon.png to ${tvCount} Android TV entries.`)
}
