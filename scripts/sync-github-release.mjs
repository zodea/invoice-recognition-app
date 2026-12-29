// 将 ../安装包 中当前版本的桌面安装包同步创建或更新至 GitHub Releases（目标分支：stable），
// 并自动触发/同步云端 macOS DMG 构建，确保每次版本更新同时发布并归档 Windows 与 macOS 双版本。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const config = JSON.parse(fs.readFileSync(path.join(root, 'src-tauri/tauri.conf.json'), 'utf8'));
const version = config.version;
const tag = `v${version}`;
const installerDir = path.resolve(root, '../安装包');
const currentPrefixes = [`${config.productName}_${version}_`, `songhuodan-ocr-app_${version}_`];
const noWaitMac = process.argv.includes('--no-wait-macos');

if (!fs.existsSync(installerDir)) {
  throw new Error(`未找到安装包目录：${installerDir}，请先执行 pnpm tauri:build`);
}

const isCurrentAsset = name =>
  currentPrefixes.some(p => name.startsWith(p)) &&
  (name.endsWith('-setup.exe') || name.endsWith('.msi') || name.endsWith('.dmg') || name.endsWith('.pkg'));

const assets = fs.readdirSync(installerDir)
  .filter(isCurrentAsset)
  .map(name => path.join(installerDir, name));

if (!assets.length) {
  throw new Error(`未找到当前版本 (${version}) 安装包，请先执行 pnpm tauri:build`);
}

for (const asset of assets) {
  const sizeMb = fs.statSync(asset).size / (1024 * 1024);
  console.log(`本地待同步安装包: ${path.basename(asset)} (${sizeMb.toFixed(2)} MB)`);
  if (sizeMb >= 30) {
    throw new Error(`安装包体积 (${sizeMb.toFixed(2)} MB) 超过 30 MB 限制：${asset}`);
  }
}

const ghCandidates = [
  'gh',
  'C:\\Program Files\\GitHub CLI\\gh.exe',
  'C:\\Program Files (x86)\\GitHub CLI\\gh.exe',
];
const ghBin = ghCandidates.find(bin => {
  if (bin.includes('\\')) return fs.existsSync(bin);
  const check = spawnSync(bin, ['--version'], { stdio: 'ignore', windowsHide: true });
  return !check.error && check.status === 0;
});
if (!ghBin) {
  throw new Error('未检测到 GitHub CLI (gh)，请先安装并执行 gh auth login');
}

function readArg(flag) {
  const index = process.argv.indexOf(flag);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : '';
}

const title = readArg('--title') || `${tag} — ${config.productName} (Windows & macOS)`;
const notesFile = readArg('--notes-file');
const notes = readArg('--notes');

function runCmd(bin, args, { allowFailure = false, capture = false } = {}) {
  const res = spawnSync(bin, args, {
    cwd: root,
    encoding: 'utf8',
    stdio: capture || allowFailure ? 'pipe' : 'inherit',
    windowsHide: true,
  });
  if (!allowFailure && (res.error || res.status !== 0)) {
    throw new Error(res.error?.message || res.stderr || `${bin} 命令执行失败（退出码 ${res.status}）`);
  }
  return res;
}

const runGh = (args, opts) => runCmd(ghBin, args, opts);

// 将非 ASCII 中文文件名的 Windows 安装包映射为规范 ASCII 发布名，防止 GitHub Release 剥离中文前缀变成 _0.5.1_x64-setup.exe
const stageUploadDir = path.join(root, '.tmp', 'release-upload');
fs.rmSync(stageUploadDir, { recursive: true, force: true });
fs.mkdirSync(stageUploadDir, { recursive: true });
const uploadAssets = assets.map(asset => {
  const base = path.basename(asset);
  if (/[^\x20-\x7E]/.test(base) && base.endsWith('-setup.exe')) {
    const asciiName = `songhuodan-ocr-app_${version}_windows_x64-setup.exe`;
    const staged = path.join(stageUploadDir, asciiName);
    fs.copyFileSync(asset, staged);
    return staged;
  }
  return asset;
});

// 1. 创建或更新 GitHub Release 并上传本地已构建的安装包（如 Windows *-setup.exe）
const exists = runGh(['release', 'view', tag], { allowFailure: true }).status === 0;
if (exists) {
  runGh(['release', 'upload', tag, ...uploadAssets, '--clobber']);
  const editArgs = ['release', 'edit', tag, '--title', title];
  if (notesFile) editArgs.push('--notes-file', path.resolve(notesFile));
  else if (notes) editArgs.push('--notes', notes);
  runGh(editArgs);
  console.log(`已同步更新 GitHub Release ${tag}`);
} else {
  const createArgs = ['release', 'create', tag, ...uploadAssets, '--target', 'stable', '--title', title];
  if (notesFile) createArgs.push('--notes-file', path.resolve(notesFile));
  else if (notes) createArgs.push('--notes', notes);
  else createArgs.push('--generate-notes');
  runGh(createArgs);
  console.log(`已创建并发布 GitHub Release ${tag}`);
}
fs.rmSync(stageUploadDir, { recursive: true, force: true });

// 2. 确保远端 tag 指向当前 HEAD 并触发云端双端（macOS DMG）同步构建
runCmd('git', ['fetch', 'origin', '--tags'], { allowFailure: true });
const headSha = runCmd('git', ['rev-parse', 'HEAD'], { capture: true }).stdout.trim();
const remoteTagRes = runCmd('git', ['ls-remote', '--tags', 'origin', `refs/tags/${tag}`], { allowFailure: true, capture: true });
const remoteTagSha = (remoteTagRes.stdout || '').split(/\s+/)[0] || '';
if (remoteTagSha !== headSha) {
  runCmd('git', ['tag', '-f', tag, headSha]);
  runCmd('git', ['push', 'origin', `refs/tags/${tag}`, '--force']);
  console.log(`已同步推送标签 ${tag} -> ${headSha.slice(0, 7)} 以触发云端 macOS 同步构建`);
}

if (noWaitMac) {
  console.log('已跳过等待云端 macOS 构建（--no-wait-macos），GitHub Actions 将自动上传 DMG 至同一 Release。');
  process.exit(0);
}

// 3. 检查 Release 是否已包含当前版本的 macOS 全套安装包；若正在云端构建则等待并回拉至 ../安装包/
function hasRemoteMacAssets(expectedTagSha) {
  if (remoteTagSha !== expectedTagSha) return false;
  const view = runGh(['release', 'view', tag, '--json', 'assets'], { allowFailure: true, capture: true });
  if (view.status !== 0) return false;
  const parsed = JSON.parse(view.stdout || '{}');
  const names = (parsed.assets || []).map(a => (typeof a.name === 'string' ? a.name : ''));
  return (
    names.some(n => n.endsWith('_macos_aarch64.dmg')) &&
    names.some(n => n.endsWith('_macos_aarch64.pkg')) &&
    names.some(n => n.endsWith('_macos_x64.dmg')) &&
    names.some(n => n.endsWith('_macos_x64.pkg'))
  );
}

if (!hasRemoteMacAssets(headSha)) {
  console.log(`正在定位 ${tag} 的云端 macOS 打包任务 (release-desktop.yml)...`);
  let runId = '';
  for (let attempt = 0; attempt < 10 && !runId; attempt++) {
    spawnSync(process.execPath, ['-e', 'setTimeout(()=>{}, 3000)']);
    const listRes = runGh(
      ['run', 'list', '--workflow', 'release-desktop.yml', '--limit', '5', '--json', 'databaseId,headBranch,status,conclusion'],
      { allowFailure: true, capture: true }
    );
    if (listRes.status === 0) {
      const runs = JSON.parse(listRes.stdout || '[]');
      const matched = runs.find(r => r.headBranch === tag);
      if (matched) runId = String(matched.databaseId);
    }
  }
  if (runId) {
    console.log(`等待云端双平台同步构建完成 (Run ID: ${runId})...`);
    runGh(['run', 'watch', runId, '--exit-status']);
  } else {
    console.warn('暂未检测到云端 workflow run，请确认 .github/workflows/release-desktop.yml 已推送至远端。');
  }
}

const releaseView = runGh(['release', 'view', tag, '--json', 'assets'], { allowFailure: true, capture: true });
if (releaseView.status === 0 && (JSON.parse(releaseView.stdout || '{}').assets || []).some(a => String(a.name).endsWith('.dmg'))) {
  const tmpDir = path.join(root, '.tmp', 'release-download');
  fs.rmSync(tmpDir, { recursive: true, force: true });
  fs.mkdirSync(tmpDir, { recursive: true });
  runGh(['release', 'download', tag, '--pattern', '*.dmg', '--pattern', '*.pkg', '--dir', tmpDir, '--clobber']);
  const macInstallers = fs.readdirSync(tmpDir).filter(n => n.endsWith('.dmg') || n.endsWith('.pkg')).map(n => path.join(tmpDir, n));
  if (macInstallers.length) {
    runCmd(process.execPath, [path.join(root, 'scripts/collect-installers.mjs'), ...macInstallers]);
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
  console.log(`双平台发布完成：GitHub Release ${tag} 与本地 ../安装包/ 均已同步最新 Windows + macOS 安装包。`);
}
