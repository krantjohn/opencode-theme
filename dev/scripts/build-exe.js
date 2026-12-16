'use strict';

/**
 * Builds OpenCodeThemeStudio.exe (single-file native Windows launcher with embedded WebView2 shell).
 * Uses the .NET Framework 4.x csc.exe bundled with Windows, so no .NET SDK is required.
 * The Microsoft.Web.WebView2 SDK is downloaded from NuGet once and cached in studio/.cache.
 */

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const WEBVIEW2_VERSION = '1.0.4370.26';
const CACHE_DIR = path.join(ROOT, 'studio', '.cache', 'webview2', WEBVIEW2_VERSION);
const OUT = path.resolve(process.argv[2] || path.join(ROOT, 'OpenCodeThemeStudio.exe'));
const SOURCE = path.join(ROOT, 'studio', 'src', 'Program.cs');
const ICON = path.join(ROOT, 'assets', 'icon.ico');

function findCsc() {
  const candidates = [
    path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
    path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
  ];
  for (const c of candidates) if (fs.existsSync(c)) return c;
  throw new Error('未找到 .NET Framework csc.exe（需要 Windows 自带的 .NET Framework 4.x）');
}

function ensureWebView2() {
  const coreDll = path.join(CACHE_DIR, 'lib', 'net462', 'Microsoft.Web.WebView2.Core.dll');
  const winFormsDll = path.join(CACHE_DIR, 'lib', 'net462', 'Microsoft.Web.WebView2.WinForms.dll');
  const loaderDll = path.join(CACHE_DIR, 'runtimes', 'win-x64', 'native', 'WebView2Loader.dll');
  if (fs.existsSync(coreDll) && fs.existsSync(winFormsDll) && fs.existsSync(loaderDll)) {
    return { coreDll, winFormsDll, loaderDll };
  }
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const zip = path.join(CACHE_DIR, 'webview2.zip');
  if (!fs.existsSync(zip)) {
    const url = `https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/${WEBVIEW2_VERSION}/microsoft.web.webview2.${WEBVIEW2_VERSION}.nupkg`;
    console.log(`[build-exe] 下载 WebView2 SDK ${WEBVIEW2_VERSION} ...`);
    const r = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-Command', `$ProgressPreference='SilentlyContinue'; Invoke-WebRequest -Uri '${url}' -OutFile '${zip.replace(/'/g, "''")}' -UseBasicParsing`],
      { stdio: 'inherit' }
    );
    if (r.status !== 0 || !fs.existsSync(zip)) throw new Error('下载 WebView2 SDK 失败，请检查网络');
  }
  const extractDir = path.join(CACHE_DIR, '_extract');
  fs.rmSync(extractDir, { recursive: true, force: true });
  fs.mkdirSync(extractDir, { recursive: true });
  // tar.exe (bsdtar) ships with Windows 10 1803+ and extracts .nupkg zip files reliably;
  // fall back to .NET ZipFile when tar is unavailable.
  let extract = spawnSync('tar.exe', ['-xf', zip, '-C', extractDir], { stdio: 'inherit' });
  if (extract.status !== 0) {
    extract = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-Command', `Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory('${zip.replace(/'/g, "''")}', '${extractDir.replace(/'/g, "''")}')`],
      { stdio: 'inherit' }
    );
  }
  if (extract.status !== 0) throw new Error('解压 WebView2 SDK 失败');
  // Move extracted tree up into CACHE_DIR (keep zip for future rebuilds).
  for (const entry of fs.readdirSync(extractDir)) {
    const from = path.join(extractDir, entry);
    const to = path.join(CACHE_DIR, entry);
    fs.rmSync(to, { recursive: true, force: true });
    fs.renameSync(from, to);
  }
  fs.rmSync(extractDir, { recursive: true, force: true });
  if (!fs.existsSync(coreDll) || !fs.existsSync(winFormsDll) || !fs.existsSync(loaderDll)) {
    throw new Error('WebView2 SDK 解压后缺少所需 DLL');
  }
  return { coreDll, winFormsDll, loaderDll };
}

function main() {
  if (process.platform !== 'win32') throw new Error('build-exe 仅支持 Windows');
  const csc = findCsc();
  if (!fs.existsSync(ICON)) throw new Error(`缺少图标文件: ${ICON}`);
  const { coreDll, winFormsDll, loaderDll } = ensureWebView2();
  const frameworkDir = path.dirname(csc);
  const ref = (name) => {
    const full = path.join(frameworkDir, name);
    if (!fs.existsSync(full)) throw new Error(`缺少 .NET Framework 引用程序集: ${full}`);
    return `/r:${full}`;
  };
  const args = [
    '/nologo',
    '/target:winexe',
    '/platform:x64',
    '/optimize+',
    `/out:${OUT}`,
    `/win32icon:${ICON}`,
    ref('System.dll'),
    ref('System.Core.dll'),
    ref('System.Drawing.dll'),
    ref('System.Windows.Forms.dll'),
    ref('System.Net.Http.dll'),
    `/r:${coreDll}`,
    `/r:${winFormsDll}`,
    `/resource:${coreDll},WebView2Core.dll`,
    `/resource:${winFormsDll},WebView2WinForms.dll`,
    `/resource:${loaderDll},WebView2Loader.dll`,
    SOURCE,
  ];
  console.log('[build-exe] 编译', path.relative(ROOT, SOURCE), '->', OUT);
  const r = spawnSync(csc, args, { stdio: 'inherit', cwd: ROOT });
  if (r.status !== 0) throw new Error(`csc 编译失败（exit ${r.status}）`);
  const size = fs.statSync(OUT).size;
  console.log(`[build-exe] 完成: ${OUT} (${(size / 1024).toFixed(0)} KB)`);
}

try {
  main();
} catch (err) {
  console.error('[build-exe] 错误:', err && err.message ? err.message : err);
  process.exitCode = 1;
}
