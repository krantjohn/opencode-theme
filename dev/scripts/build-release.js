'use strict';

/**
 * Builds a zero-dependency Windows release:
 *   dist/OpenCodeThemeStudio/            ready-to-run folder (bundled node.exe + production node_modules)
 *   dist/OpenCodeThemeStudio-win-x64.zip shareable archive
 * Requires a Windows machine with Node.js >= 22.12 for building only; end users need nothing installed.
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const DIST = path.join(ROOT, 'dist');
const OUT_DIR = path.join(DIST, 'OpenCodeThemeStudio');
const ZIP = path.join(DIST, 'OpenCodeThemeStudio-win-x64.zip');
const EXE = path.join(ROOT, 'OpenCodeThemeStudio.exe');
const CACHE_DIR = path.join(ROOT, 'studio', '.cache');

function run(cmd, args, opts) {
  const r = spawnSync(cmd, args, Object.assign({ stdio: 'inherit', cwd: ROOT }, opts || {}));
  if (r.status !== 0) throw new Error(`${cmd} 失败 (exit ${r.status})`);
}

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const s = path.join(from, entry.name);
    const d = path.join(to, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else if (entry.isFile()) fs.copyFileSync(s, d);
  }
}

function dirSize(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) total += dirSize(p);
    else if (entry.isFile()) total += fs.statSync(p).size;
  }
  return total;
}

function productionModules() {
  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
  const names = [];
  for (const [key, meta] of Object.entries(lock.packages || {})) {
    if (!key.startsWith('node_modules/')) continue;
    if (meta && meta.dev) continue;
    names.push(key.slice('node_modules/'.length));
  }
  return names;
}

async function ensureNodeLicense() {
  const version = process.versions.node;
  const cache = path.join(CACHE_DIR, `node-LICENSE-v${version}.txt`);
  if (fs.existsSync(cache) && fs.statSync(cache).size > 500) return cache;
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const url = `https://raw.githubusercontent.com/nodejs/node/v${version}/LICENSE`;
  console.log(`[build-release] 下载 Node.js LICENSE (${version}) ...`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`下载 Node.js LICENSE 失败: HTTP ${res.status}`);
  fs.writeFileSync(cache, await res.text(), 'utf8');
  return cache;
}

async function main() {
  if (process.platform !== 'win32') throw new Error('build-release 仅支持在 Windows 上构建');
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 12)) throw new Error('构建需要 Node.js >= 22.12');

  console.log('[build-release] 1/4 构建 OpenCodeThemeStudio.exe ...');
  run(process.execPath, [path.join(ROOT, 'dev', 'scripts', 'build-exe.js')]);

  console.log('[build-release] 2/4 组装发行目录 ...');
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });

  fs.copyFileSync(EXE, path.join(OUT_DIR, 'OpenCodeThemeStudio.exe'));
  copyDir(path.join(ROOT, 'core'), path.join(OUT_DIR, 'core'));
  fs.mkdirSync(path.join(OUT_DIR, 'studio', 'public'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'studio', 'server.js'), path.join(OUT_DIR, 'studio', 'server.js'));
  copyDir(path.join(ROOT, 'studio', 'public'), path.join(OUT_DIR, 'studio', 'public'));
  copyDir(path.join(ROOT, 'wallpapers'), path.join(OUT_DIR, 'wallpapers'));
  for (const file of ['package.json', 'package-lock.json', 'LICENSE', 'README.md']) {
    fs.copyFileSync(path.join(ROOT, file), path.join(OUT_DIR, file));
  }
  const usage = path.join(ROOT, 'docs', '使用说明.txt');
  if (fs.existsSync(usage)) fs.copyFileSync(usage, path.join(OUT_DIR, '使用说明.txt'));

  // Bundled Node.js runtime.
  fs.mkdirSync(path.join(OUT_DIR, 'node'), { recursive: true });
  fs.copyFileSync(process.execPath, path.join(OUT_DIR, 'node', 'node.exe'));
  const nodeLicense = await ensureNodeLicense();
  fs.copyFileSync(nodeLicense, path.join(OUT_DIR, 'node', 'LICENSE.txt'));

  // Production dependencies (needed for @electron/asar injection / restore on a fresh PC).
  const modules = productionModules();
  for (const name of modules) {
    const from = path.join(ROOT, 'node_modules', ...name.split('/'));
    const to = path.join(OUT_DIR, 'node_modules', ...name.split('/'));
    if (!fs.existsSync(from)) throw new Error(`缺少生产依赖，请先执行 npm install: ${name}`);
    copyDir(from, to);
  }
  console.log(`[build-release]   内置依赖: ${modules.length} 个; 内置 Node.js ${process.versions.node}`);

  console.log('[build-release] 3/4 生成 ZIP ...');
  fs.rmSync(ZIP, { force: true });
  const ps = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      `$ProgressPreference='SilentlyContinue'; Compress-Archive -Path '${OUT_DIR.replace(/'/g, "''")}' -DestinationPath '${ZIP.replace(/'/g, "''")}' -CompressionLevel Optimal -Force`,
    ],
    { stdio: 'inherit', cwd: ROOT }
  );
  if (ps.status !== 0 || !fs.existsSync(ZIP)) throw new Error('生成 ZIP 失败');

  console.log('[build-release] 4/4 完成');
  console.log(`  目录: ${OUT_DIR} (${(dirSize(OUT_DIR) / 1024 / 1024).toFixed(1)} MB)`);
  console.log(`  压缩包: ${ZIP} (${(fs.statSync(ZIP).size / 1024 / 1024).toFixed(1)} MB)`);
}

main().catch((err) => {
  console.error('[build-release] 错误:', err && err.message ? err.message : err);
  process.exitCode = 1;
});
