import { execSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(__dirname, '..')
const androidDir = path.join(root, 'android')
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const version = pkg.version || '2.0.0'

function findJavaHome() {
  const isJdk21 = (p) => /(?:^|[\\/])(?:jdk|temurin|zulu|corretto|openjdk)[-_.]?21\b/i.test(p)
  if (
    process.env.JAVA_HOME &&
    isJdk21(process.env.JAVA_HOME) &&
    fs.existsSync(path.join(process.env.JAVA_HOME, 'bin', 'java.exe'))
  ) {
    return process.env.JAVA_HOME
  }
  const candidates = []
  if (process.env.JAVA_HOME && fs.existsSync(path.join(process.env.JAVA_HOME, 'bin', 'java.exe'))) {
    candidates.push(process.env.JAVA_HOME)
  }
  const userHome = process.env.USERPROFILE || process.env.HOME || ''
  for (const base of [
    path.join(userHome, '.jdks'),
    'C:\\Program Files\\Eclipse Adoptium',
    'C:\\Program Files\\Java',
    'C:\\Program Files\\Android\\Android Studio\\jbr'
  ]) {
    if (fs.existsSync(base)) {
      if (fs.existsSync(path.join(base, 'bin', 'java.exe'))) {
        candidates.push(base)
      } else {
        for (const entry of fs.readdirSync(base)) {
          const full = path.join(base, entry)
          if (fs.existsSync(path.join(full, 'bin', 'java.exe'))) candidates.push(full)
        }
      }
    }
  }
  const jdk21 = candidates.find((p) => isJdk21(p))
  return jdk21 || candidates[0] || ''
}

function findAndroidSdk() {
  if (process.env.ANDROID_HOME && fs.existsSync(process.env.ANDROID_HOME)) return process.env.ANDROID_HOME
  if (process.env.ANDROID_SDK_ROOT && fs.existsSync(process.env.ANDROID_SDK_ROOT)) return process.env.ANDROID_SDK_ROOT
  const localAppData = process.env.LOCALAPPDATA || ''
  const def = path.join(localAppData, 'Android', 'Sdk')
  return fs.existsSync(def) ? def : ''
}

const javaHome = findJavaHome()
const androidSdk = findAndroidSdk()
const env = { ...process.env }
if (javaHome) {
  env.JAVA_HOME = javaHome
  env.PATH = `${path.join(javaHome, 'bin')}${path.delimiter}${env.PATH || ''}`
  console.log(`[build-android] JAVA_HOME=${javaHome}`)
}
if (androidSdk) {
  env.ANDROID_HOME = androidSdk
  env.ANDROID_SDK_ROOT = androidSdk
  const localProps = path.join(androidDir, 'local.properties')
  const escaped = androidSdk.replace(/\\/g, '\\\\').replace(/:/g, '\\:')
  fs.writeFileSync(localProps, `sdk.dir=${escaped}\n`, 'utf8')
  console.log(`[build-android] ANDROID_HOME=${androidSdk}`)
}

// 1. Build mobile web assets & sync Capacitor
execSync('npm run build:mobile:web', { cwd: root, stdio: 'inherit', env })
execSync('npx cap sync android', { cwd: root, stdio: 'inherit', env })
execSync('node scripts/sync-android-icons.mjs', { cwd: root, stdio: 'inherit', env })

// 2. Gradle :app:assembleRelease
const gradlew = process.platform === 'win32' ? 'gradlew.bat' : './gradlew'
execSync(`${gradlew} :app:assembleRelease`, { cwd: androidDir, stdio: 'inherit', env })

// 3. Copy signed APK to dist/CineBox-Android-<version>.apk
const apkDir = path.join(androidDir, 'app', 'build', 'outputs', 'apk', 'release')
const signedApk = path.join(apkDir, 'app-release.apk')
const unsignedApk = path.join(apkDir, 'app-release-unsigned.apk')
const sourceApk = fs.existsSync(signedApk) ? signedApk : unsignedApk
if (!fs.existsSync(sourceApk)) {
  throw new Error(`APK not found in ${apkDir}`)
}

const distDir = path.join(root, 'dist')
fs.mkdirSync(distDir, { recursive: true })
const outApk = path.join(distDir, `CineBox-Android-${version}.apk`)
fs.copyFileSync(sourceApk, outApk)
const sizeMb = (fs.statSync(outApk).size / 1024 / 1024).toFixed(2)
console.log(`[build-android] Success: ${outApk} (${sizeMb} MB)`)
