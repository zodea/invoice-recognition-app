import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const nextVersion = (process.argv[2] || '').trim().replace(/^v/, '')

if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(nextVersion)) {
  console.error('用法: pnpm version:sync <x.y.z>')
  process.exit(1)
}

// 1. package.json
const pkgPath = path.join(root, 'package.json')
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
pkg.version = nextVersion
fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8')

// 2. src-tauri/tauri.conf.json
const tauriConfPath = path.join(root, 'src-tauri', 'tauri.conf.json')
const tauriConf = JSON.parse(fs.readFileSync(tauriConfPath, 'utf8'))
tauriConf.version = nextVersion
fs.writeFileSync(tauriConfPath, JSON.stringify(tauriConf, null, 2) + '\n', 'utf8')

// 3. src-tauri/Cargo.toml
const cargoPath = path.join(root, 'src-tauri', 'Cargo.toml')
const cargoRaw = fs.readFileSync(cargoPath, 'utf8')
const cargoUpdated = cargoRaw.replace(
  /^(\[package\][\s\S]*?\nversion\s*=\s*")([^"]+)(")/m,
  `$1${nextVersion}$3`
)
fs.writeFileSync(cargoPath, cargoUpdated, 'utf8')

console.log(`已同步更新 package.json、tauri.conf.json、Cargo.toml 版本号为 ${nextVersion}`)
