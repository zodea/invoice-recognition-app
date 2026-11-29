// 将 ../安装包 中当前版本的桌面安装包同步创建或更新至 GitHub Releases（目标分支：stable）。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const config = JSON.parse(fs.readFileSync(path.join(root, 'src-tauri/tauri.conf.json'), 'utf8'));
const version = config.version;
const tag = `v${version}`;
const installerDir = path.resolve(root, '../安装包');
const prefix = `${config.productName}_${version}_`;

if (!fs.existsSync(installerDir)) {
  throw new Error(`未找到安装包目录：${installerDir}，请先执行 pnpm tauri:build`);
}
const assets = fs.readdirSync(installerDir)
  .filter(name => name.startsWith(prefix) && (name.endsWith('-setup.exe') || name.endsWith('.msi')))
  .map(name => path.join(installerDir, name));

if (!assets.length) {
  throw new Error(`未找到当前版本 (${version}) 安装包，请先执行 pnpm tauri:build`);
}

const ghCandidates = [
  'gh',
  'C:\\Program Files\\GitHub CLI\\gh.exe',
  'C:\\Program Files (x86)\\GitHub CLI\\gh.exe',
];
const ghBin = ghCandidates.find((bin) => {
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

const title = readArg('--title') || `${tag} — ${config.productName}`;
const notesFile = readArg('--notes-file');
const notes = readArg('--notes');

function runGh(args, allowFailure = false) {
  const res = spawnSync(ghBin, args, { cwd: root, encoding: 'utf8', stdio: allowFailure ? 'pipe' : 'inherit', windowsHide: true });
  if (!allowFailure && (res.error || res.status !== 0)) {
    throw new Error(res.error?.message || `gh 命令执行失败（退出码 ${res.status}）`);
  }
  return res;
}

const exists = runGh(['release', 'view', tag], true).status === 0;
if (exists) {
  runGh(['release', 'upload', tag, ...assets, '--clobber']);
  const editArgs = ['release', 'edit', tag, '--title', title];
  if (notesFile) editArgs.push('--notes-file', path.resolve(notesFile));
  else if (notes) editArgs.push('--notes', notes);
  runGh(editArgs);
  console.log(`已同步更新 GitHub Release ${tag}`);
} else {
  const createArgs = ['release', 'create', tag, ...assets, '--target', 'stable', '--title', title];
  if (notesFile) createArgs.push('--notes-file', path.resolve(notesFile));
  else if (notes) createArgs.push('--notes', notes);
  else createArgs.push('--generate-notes');
  runGh(createArgs);
  console.log(`已创建并发布 GitHub Release ${tag}`);
}
