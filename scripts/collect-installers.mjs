// pnpm tauri:build 成功后自动归档桌面安装包（支持 Windows .exe/.msi 与 macOS .dmg）。
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const config = JSON.parse(fs.readFileSync(path.join(root, 'src-tauri/tauri.conf.json'), 'utf8'));
const output = path.resolve(root, '../安装包');
const history = path.join(output, '历史版本');
const appPrefixes = [`${config.productName}_`, 'songhuodan-ocr-app_'];
const currentPrefixes = [`${config.productName}_${config.version}_`, `songhuodan-ocr-app_${config.version}_`];

const isInstaller = name =>
  appPrefixes.some(p => name.startsWith(p)) &&
  (name.endsWith('-setup.exe') || name.endsWith('.msi') || name.endsWith('.dmg') || name.endsWith('.pkg'));
const isCurrentVersion = name => currentPrefixes.some(p => name.startsWith(p));
const installerPlatform = name => (name.endsWith('.dmg') || name.endsWith('.pkg') ? 'macos' : 'windows');
const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function assertRegular(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`不是普通安装包文件：${file}`);
}
function ensureDirectory(directory) {
  if (fs.existsSync(directory) && (!fs.lstatSync(directory).isDirectory() || fs.lstatSync(directory).isSymbolicLink())) {
    throw new Error(`安装包目录不可用：${directory}`);
  }
  fs.mkdirSync(directory, { recursive: true });
}
function moveVerified(source, destination) {
  assertRegular(source);
  const before = hash(source);
  fs.copyFileSync(source, destination, fs.constants.COPYFILE_EXCL);
  if (hash(destination) !== before) throw new Error(`文件校验失败，源文件已保留：${source}`);
  fs.unlinkSync(source);
}
function archive(file) {
  ensureDirectory(history);
  const ext = path.extname(file);
  const name = path.basename(file, ext);
  let target = path.join(history, path.basename(file));
  for (let i = 1; fs.existsSync(target); i++) target = path.join(history, `${name}_副本${i}${ext}`);
  moveVerified(file, target);
}

let sources = process.argv.slice(2).map(file => path.resolve(file));
if (!sources.length) {
  const result = spawnSync(
    'cargo',
    ['metadata', '--no-deps', '--format-version', '1', '--manifest-path', path.join(root, 'src-tauri/Cargo.toml')],
    { cwd: root, encoding: 'utf8', windowsHide: true }
  );
  if (result.error || result.status !== 0) {
    throw new Error(result.error?.message || result.stderr || '无法读取 Cargo 输出目录');
  }
  const target = JSON.parse(result.stdout).target_directory;
  const bundleRoots = [
    path.join(target, 'release/bundle'),
    path.join(target, 'aarch64-apple-darwin/release/bundle'),
    path.join(target, 'x86_64-apple-darwin/release/bundle'),
    path.join(target, 'x86_64-pc-windows-msvc/release/bundle'),
  ];
  for (const bundleRoot of bundleRoots) {
    for (const format of ['nsis', 'msi', 'dmg']) {
      const directory = path.join(bundleRoot, format);
      if (fs.existsSync(directory)) {
        sources.push(
          ...fs.readdirSync(directory)
            .filter(name => isCurrentVersion(name) && isInstaller(name))
            .map(name => path.join(directory, name))
        );
      }
    }
  }
}

for (const file of sources) {
  const base = path.basename(file);
  if (!isInstaller(base) || !isCurrentVersion(base)) throw new Error(`不是当前版本的项目安装包：${file}`);
  assertRegular(file);
}

if (!sources.length) {
  console.log('未发现当前版本的桌面安装包；调试或仅编译模式无需归档。');
} else {
  ensureDirectory(output);
  const incomingPlatforms = new Set(sources.map(s => installerPlatform(path.basename(s))));
  for (const name of fs.readdirSync(output)) {
    if (isInstaller(name) && !isCurrentVersion(name) && incomingPlatforms.has(installerPlatform(name))) {
      archive(path.join(output, name));
    }
  }
  for (const source of sources) {
    const destination = path.join(output, path.basename(source));
    if (source === destination) continue;
    if (fs.existsSync(destination)) archive(destination);
    moveVerified(source, destination);
    const sizeMb = (fs.statSync(destination).size / (1024 * 1024)).toFixed(2);
    console.log(`安装包已统一保存：${destination} (${sizeMb} MB)`);
  }
}
