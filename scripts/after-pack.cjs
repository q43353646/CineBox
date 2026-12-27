const fs = require('fs')
const path = require('path')

const SKIP_NM_TOP = new Set([
  '@esbuild',
  'esbuild',
  'redis',
  '@redis',
  'chokidar',
  'readdirp',
  'cluster-key-slot'
])

const SKIP_DIRS = new Set(['tests', 'test', 'docs', 'doc', 'examples', 'example', '.bin'])

function shouldSkipFile(name) {
  const lower = name.toLowerCase()
  return (
    lower.endsWith('.map') ||
    lower.endsWith('.exe') ||
    lower.endsWith('.d.ts') ||
    lower.endsWith('.d.mts') ||
    lower.endsWith('.d.cts') ||
    lower.endsWith('.ts') ||
    lower.endsWith('.md') ||
    lower.endsWith('.txt') ||
    lower.startsWith('readme') ||
    lower.startsWith('license') ||
    lower.startsWith('changelog')
  )
}

function copyDirSync(src, dest, isNodeModulesTop = false) {
  fs.mkdirSync(dest, { recursive: true })
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (isNodeModulesTop && SKIP_NM_TOP.has(entry.name)) continue
    if (entry.isDirectory() && SKIP_DIRS.has(entry.name.toLowerCase())) continue
    if (entry.isFile() && shouldSkipFile(entry.name)) continue
    const s = path.join(src, entry.name)
    const d = path.join(dest, entry.name)
    if (entry.isDirectory()) {
      copyDirSync(s, d, false)
    } else if (entry.isFile()) {
      fs.copyFileSync(s, d)
    }
  }
}

exports.default = async function afterPack(context) {
  const projectDir = context.packager.projectDir
  const srcRoot = path.join(projectDir, 'vendor', 'danmu-engine')
  const destRoot = path.join(context.appOutDir, 'resources', 'danmu-engine')
  if (!fs.existsSync(path.join(srcRoot, 'danmu_api', 'sources', 'registry.js'))) {
    return
  }
  fs.rmSync(destRoot, { recursive: true, force: true })
  fs.mkdirSync(destRoot, { recursive: true })
  copyDirSync(path.join(srcRoot, 'danmu_api'), path.join(destRoot, 'danmu_api'), false)
  if (fs.existsSync(path.join(srcRoot, 'node_modules'))) {
    copyDirSync(path.join(srcRoot, 'node_modules'), path.join(destRoot, 'node_modules'), true)
  }
  if (fs.existsSync(path.join(srcRoot, 'package.json'))) {
    fs.copyFileSync(path.join(srcRoot, 'package.json'), path.join(destRoot, 'package.json'))
  }
  console.log('[afterPack] Copied pruned embedded danmu-engine to', destRoot)
}
