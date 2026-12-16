'use strict';

/**
 * OpenCode Desktop auto-patcher.
 * Backs up the official app.asar, extracts it, injects the media server + preload theme loader, repacks
 * preserving native unpack rules, validates the archive and atomically replaces app.asar.
 */

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const engine = require('./theme_engine.js');

const MAIN_MARKER = '/* OPENCODE_THEME_INJECTOR */';
const PRELOAD_START = '/* OPENCODE_THEME_PRELOAD_START */';
const PRELOAD_END = '/* OPENCODE_THEME_PRELOAD_END */';
const UNPACK_DIRS = ['node_modules/@lydell', 'node_modules/@yuuang', 'node_modules/ffi-rs'];

function getCandidateResourcesDirs() {
  if (process.env.OPENCODE_THEME_RESOURCES) return [process.env.OPENCODE_THEME_RESOURCES];
  const home = os.homedir();
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    return [
      path.join(local, 'Programs', 'ai.opencode.desktop', 'resources'),
      path.join(local, 'Programs', 'opencode', 'resources'),
      path.join(local, 'Programs', 'OpenCode', 'resources'),
    ];
  }
  if (process.platform === 'darwin') {
    return [
      '/Applications/OpenCode.app/Contents/Resources',
      path.join(home, 'Applications', 'OpenCode.app', 'Contents', 'Resources'),
    ];
  }
  return [
    '/opt/OpenCode/resources',
    '/opt/opencode/resources',
    '/usr/lib/opencode/resources',
    '/usr/share/opencode/resources',
    path.join(home, '.local/share/opencode-desktop/resources'),
  ];
}

function resolveAppPaths() {
  const candidates = getCandidateResourcesDirs();
  let resourcesDir = null;
  for (const dir of candidates) {
    if (dir && fs.existsSync(path.join(dir, 'app.asar'))) {
      resourcesDir = dir;
      break;
    }
  }
  if (!resourcesDir) {
    const err = new Error(
      `找不到 OpenCode Desktop 的 app.asar。已尝试:\n  ${candidates.join('\n  ')}\n可用环境变量 OPENCODE_THEME_RESOURCES 指定 resources 目录。`
    );
    err.code = 'OPENCODE_NOT_FOUND';
    throw err;
  }
  const appRoot = path.resolve(resourcesDir, '..');
  let exePath = process.env.OPENCODE_THEME_EXE || null;
  if (!exePath) {
    if (process.platform === 'win32') exePath = path.join(appRoot, 'OpenCode.exe');
    else if (process.platform === 'darwin') exePath = path.join(appRoot, 'MacOS', 'OpenCode');
    else exePath = path.join(appRoot, 'opencode-desktop');
  }
  return {
    resourcesDir,
    appRoot,
    exePath,
    asarPath: path.join(resourcesDir, 'app.asar'),
    unpackedDir: path.join(resourcesDir, 'app.asar.unpacked'),
    backupPath: path.join(resourcesDir, 'app.asar.orig.bak'),
  };
}

/* ------------------------------------------------------------------ */
/* Lightweight ASAR header reader                                      */
/* ------------------------------------------------------------------ */

function readAsarHeader(asarPath) {
  const fd = fs.openSync(asarPath, 'r');
  try {
    const sizeBuf = Buffer.alloc(16);
    fs.readSync(fd, sizeBuf, 0, 16, 0);
    const headerSize = sizeBuf.readUInt32LE(4);
    const jsonSize = sizeBuf.readUInt32LE(12);
    if (!headerSize || !jsonSize || jsonSize > 128 * 1024 * 1024) throw new Error('无效的 asar 头部');
    const jsonBuf = Buffer.alloc(jsonSize);
    fs.readSync(fd, jsonBuf, 0, jsonSize, 16);
    const header = JSON.parse(jsonBuf.toString('utf8'));
    return { header, dataOffset: 8 + headerSize, size: fs.fstatSync(fd).size };
  } finally {
    fs.closeSync(fd);
  }
}

function findAsarNode(header, relPath) {
  const parts = String(relPath).replace(/\\/g, '/').split('/').filter(Boolean);
  let node = header;
  for (const part of parts) {
    if (!node || !node.files || !node.files[part]) return null;
    node = node.files[part];
  }
  return node;
}

function readAsarFile(asarPath, relPath) {
  const { header, dataOffset } = readAsarHeader(asarPath);
  const node = findAsarNode(header, relPath);
  if (!node || node.files || node.link !== undefined) return null;
  if (node.unpacked) {
    const unpacked = path.join(path.dirname(asarPath), 'app.asar.unpacked', ...String(relPath).split('/'));
    return fs.existsSync(unpacked) ? fs.readFileSync(unpacked) : null;
  }
  const size = Number(node.size) || 0;
  const offset = dataOffset + Number(node.offset || 0);
  const fd = fs.openSync(asarPath, 'r');
  try {
    const buf = Buffer.alloc(size);
    if (size > 0) fs.readSync(fd, buf, 0, size, offset);
    return buf;
  } finally {
    fs.closeSync(fd);
  }
}

function countAsarEntries(header) {
  let files = 0;
  let dirs = 0;
  let unpacked = 0;
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (node.files) {
      dirs += 1;
      for (const key of Object.keys(node.files)) walk(node.files[key]);
    } else {
      files += 1;
      if (node.unpacked) unpacked += 1;
    }
  };
  walk(header);
  return { files, dirs, unpacked };
}

function isAsarPatched(asarPath) {
  if (!asarPath || !fs.existsSync(asarPath)) return false;
  try {
    const main = readAsarFile(asarPath, 'out/main/index.js');
    if (!main) return false;
    const head = main.subarray(0, 4096).toString('utf8');
    return head.includes(MAIN_MARKER);
  } catch {
    return false;
  }
}

function getAsarAppInfo(asarPath) {
  try {
    const pkg = JSON.parse(readAsarFile(asarPath, 'package.json').toString('utf8'));
    return { name: pkg.name || null, version: pkg.version || null };
  } catch {
    return { name: null, version: null };
  }
}

/* ------------------------------------------------------------------ */
/* Patch builders                                                      */
/* ------------------------------------------------------------------ */

function buildMainBootstrap() {
  return (
    MAIN_MARKER +
    'import{createRequire as __octCR}from"node:module";import{fileURLToPath as __octFU}from"node:url";import __octPath from"node:path";' +
    'try{const __octReq=__octCR(import.meta.url);' +
    'try{const __octEl=__octReq("electron");if(__octEl&&__octEl.app&&__octEl.app.commandLine){for(const __octFlag of["enable-gpu-rasterization","ignore-gpu-blocklist","enable-zero-copy","enable-accelerated-video-decode"])__octEl.app.commandLine.appendSwitch(__octFlag);}}catch(__octGpuErr){}' +
    'const __octMod=__octReq(__octPath.join(__octPath.dirname(__octFU(import.meta.url)),"media_server.cjs"));' +
    'if(__octMod&&typeof __octMod.startInProcess==="function")__octMod.startInProcess();}' +
    'catch(__octErr){console.error("[opencode-theme] injector bootstrap failed:",__octErr);}\n'
  );
}

function patchMainSource(source) {
  let src = String(source || '');
  if (src.startsWith(MAIN_MARKER)) {
    const nl = src.indexOf('\n');
    src = nl === -1 ? '' : src.slice(nl + 1);
  }
  const idx = src.indexOf(MAIN_MARKER);
  if (idx !== -1) {
    const nl = src.indexOf('\n', idx);
    src = src.slice(0, idx) + (nl === -1 ? '' : src.slice(nl + 1));
  }
  return buildMainBootstrap() + src;
}

function stripInjectedPreload(source) {
  let src = String(source || '');
  const start = src.indexOf(PRELOAD_START);
  if (start === -1) return src;
  const end = src.indexOf(PRELOAD_END, start);
  const tail = end === -1 ? '' : src.slice(end + PRELOAD_END.length);
  return src.slice(0, start).replace(/\s+$/, '') + '\n' + tail.replace(/^\s+/, '');
}

function patchPreloadSource(source, injectSource) {
  const clean = stripInjectedPreload(source).replace(/\s+$/, '');
  return `${clean}\n${String(injectSource || '').trim()}\n`;
}

function loadInjectSource() {
  const file = path.join(__dirname, 'preload_inject.js');
  return fs.readFileSync(file, 'utf8');
}

function loadMediaServerSource() {
  const file = path.join(__dirname, 'media_server.js');
  return fs.readFileSync(file, 'utf8');
}

function loadVendorFile(name) {
  const file = path.join(__dirname, 'vendor', name);
  return fs.readFileSync(file, 'utf8');
}

function getPatchStatePath() {
  return path.join(engine.getConfigDir(), 'patch_state.json');
}

function readPatchState() {
  try {
    return JSON.parse(fs.readFileSync(getPatchStatePath(), 'utf8'));
  } catch {
    return null;
  }
}

function writePatchState(state) {
  fs.mkdirSync(engine.getConfigDir(), { recursive: true });
  fs.writeFileSync(getPatchStatePath(), JSON.stringify(state, null, 2));
}

/* ------------------------------------------------------------------ */
/* ASAR extract / pack / validate                                      */
/* ------------------------------------------------------------------ */

async function getAsarLib() {
  try {
    return await import('@electron/asar');
  } catch (err) {
    throw new Error(`无法加载 @electron/asar，请先在项目目录执行 npm install（${err.message}）`);
  }
}

function rmrf(dir) {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 120 });
}

function copyFileStreaming(src, dst) {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  const tmp = `${dst}.${process.pid}.tmp`;
  fs.copyFileSync(src, tmp);
  try {
    fs.renameSync(tmp, dst);
  } catch {
    fs.copyFileSync(tmp, dst);
    fs.rmSync(tmp, { force: true });
  }
}

function syncUnpackedDir(srcDir, dstDir) {
  if (!fs.existsSync(srcDir)) return 0;
  let copied = 0;
  const walk = (from, to) => {
    fs.mkdirSync(to, { recursive: true });
    for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
      const s = path.join(from, entry.name);
      const d = path.join(to, entry.name);
      if (entry.isDirectory()) walk(s, d);
      else if (entry.isFile()) {
        const ss = fs.statSync(s);
        let need = true;
        try {
          const ds = fs.statSync(d);
          need = ds.size !== ss.size;
        } catch {
          need = true;
        }
        if (need) {
          fs.copyFileSync(s, d);
          copied += 1;
        }
      }
    }
  };
  walk(srcDir, dstDir);
  return copied;
}

function validatePatchedAsar(patchedPath, originalCount, originalSize, originalUnpacked = 0) {
  const problems = [];
  let headerInfo;
  try {
    headerInfo = readAsarHeader(patchedPath);
  } catch (err) {
    throw new Error(`注入后的 app.asar 无法解析: ${err.message}`);
  }
  const counts = countAsarEntries(headerInfo.header);
  const main = readAsarFile(patchedPath, 'out/main/index.js');
  const preload = readAsarFile(patchedPath, 'out/preload/index.cjs');
  const media = readAsarFile(patchedPath, 'out/main/media_server.cjs');
  const sceneHtml = readAsarFile(patchedPath, 'out/main/oct_scene.html');
  const webwall = readAsarFile(patchedPath, 'out/main/oct_webwallgl.js');
  const pkg = readAsarFile(patchedPath, 'package.json');
  if (!main || !main.subarray(0, 4096).toString('utf8').includes(MAIN_MARKER)) problems.push('main bootstrap 未写入');
  if (!preload || !preload.toString('utf8').includes(PRELOAD_START)) problems.push('preload 注入块未写入');
  if (!media || !media.toString('utf8').includes('startInProcess')) problems.push('media_server.cjs 未写入');
  if (!sceneHtml || !sceneHtml.toString('utf8').includes('WebWallGL')) problems.push('scene runtime 未写入');
  if (!webwall || webwall.length < 100000) problems.push('webwallgl 运行库未写入');
  if (!pkg) problems.push('package.json 缺失');
  if (originalUnpacked > 0 && counts.unpacked < originalUnpacked) problems.push(`unpacked 文件标记丢失（原生模块可能无法加载）: ${counts.unpacked} < ${originalUnpacked}`);
  if (originalCount && counts.files < originalCount) problems.push(`文件数量异常减少: ${counts.files} < ${originalCount}`);
  const size = fs.statSync(patchedPath).size;
  if (size < 4096) problems.push(`打包结果过小: ${size} bytes`);
  if (originalSize > 1024 * 1024 && size < originalSize * 0.5) problems.push(`打包结果相对原版异常偏小: ${size} < ${originalSize}`);
  if (problems.length) throw new Error(`注入结果校验失败: ${problems.join('; ')}`);
  return { counts, size };
}

async function extractSource(asarPath, destDir) {
  const asar = await getAsarLib();
  rmrf(destDir);
  fs.mkdirSync(destDir, { recursive: true });
  await asar.extractAll(asarPath, destDir);
}

async function packApp(appDir, outAsar) {
  const asar = await getAsarLib();
  const outDir = path.dirname(outAsar);
  rmrf(outDir);
  fs.mkdirSync(outDir, { recursive: true });
  // @electron/asar v4's `unpackDir` is broken on Windows; `unpack` (minimatch against the absolute filename) works.
  const unpack = '**/node_modules/{@lydell,@yuuang,ffi-rs}/**';
  await asar.createPackageWithOptions(appDir, outAsar, { unpack });
}

/* ------------------------------------------------------------------ */
/* Public operations                                                   */
/* ------------------------------------------------------------------ */

function getPatchStatus() {
  let paths = null;
  let resolveError = null;
  try {
    paths = resolveAppPaths();
  } catch (err) {
    resolveError = err.message;
  }
  const status = {
    found: Boolean(paths),
    error: resolveError,
    configDir: engine.getConfigDir(),
    platform: process.platform,
    resourcesDir: paths ? paths.resourcesDir : null,
    asarPath: paths ? paths.asarPath : null,
    backupPath: paths ? paths.backupPath : null,
    exePath: paths ? paths.exePath : null,
    asarExists: false,
    asarSize: 0,
    appVersion: null,
    appName: null,
    installed: false,
    backupExists: false,
    backupSize: 0,
    backupPatched: false,
    patchState: readPatchState(),
  };
  if (!paths) return status;
  status.asarExists = fs.existsSync(paths.asarPath);
  if (status.asarExists) {
    status.asarSize = fs.statSync(paths.asarPath).size;
    status.installed = isAsarPatched(paths.asarPath);
    const info = getAsarAppInfo(paths.asarPath);
    status.appVersion = info.version;
    status.appName = info.name;
  }
  status.backupExists = fs.existsSync(paths.backupPath);
  if (status.backupExists) {
    status.backupSize = fs.statSync(paths.backupPath).size;
    status.backupPatched = isAsarPatched(paths.backupPath);
  }
  return status;
}

async function patchApp(options = {}) {
  engine.ensureConfigDir();
  const paths = resolveAppPaths();
  if (!fs.existsSync(paths.asarPath)) throw new Error(`app.asar 不存在: ${paths.asarPath}`);
  if (options.allowRunning === false) {
    // caller (patch_core) handles process checks; default permits direct API use
  }

  const currentPatched = isAsarPatched(paths.asarPath);
  let backupCreated = false;
  let backupRefreshed = false;
  let updateDetected = false;

  if (!fs.existsSync(paths.backupPath)) {
    if (currentPatched) {
      throw new Error(
        `当前 app.asar 已包含注入，但找不到原版备份 ${paths.backupPath}，无法安全地重新打包或还原。请重新安装官方 OpenCode Desktop 后再试。`
      );
    }
    copyFileStreaming(paths.asarPath, paths.backupPath);
    backupCreated = true;
  } else if (!currentPatched) {
    const cur = fs.statSync(paths.asarPath);
    const bak = fs.statSync(paths.backupPath);
    // Current archive is unpatched, so it is safe to treat it as the authoritative official version.
    if (cur.size !== bak.size || cur.mtimeMs !== bak.mtimeMs) {
      copyFileStreaming(paths.asarPath, paths.backupPath);
      backupRefreshed = true;
      updateDetected = Boolean(readPatchState());
    }
  }

  if (isAsarPatched(paths.backupPath)) {
    throw new Error(
      `备份文件 ${paths.backupPath} 本身已被注入，无法作为原版使用。请重新安装官方 OpenCode Desktop 后再运行安装。`
    );
  }

  const buildDir = engine.getBuildDir();
  const appDir = path.join(buildDir, 'app');
  const patchedDir = path.join(buildDir, 'patched');
  const patchedAsar = path.join(patchedDir, 'app.asar');
  fs.mkdirSync(buildDir, { recursive: true });

  const originalHeader = readAsarHeader(paths.backupPath);
  const originalCounts = countAsarEntries(originalHeader.header);
  const originalCount = originalCounts.files;

  // @electron/asar extracts unpacked files from `<archive>.unpacked`; the backup lives next to
  // `app.asar.unpacked`, so stage a copy under the build dir with the matching sibling directory.
  const stageDir = path.join(buildDir, 'source');
  rmrf(stageDir);
  fs.mkdirSync(stageDir, { recursive: true });
  const stageAsar = path.join(stageDir, 'app.asar');
  fs.copyFileSync(paths.backupPath, stageAsar);
  if (fs.existsSync(paths.unpackedDir)) {
    syncUnpackedDir(paths.unpackedDir, `${stageAsar}.unpacked`);
  }

  await extractSource(stageAsar, appDir);

  // Patch out/main/index.js
  const mainPath = path.join(appDir, 'out', 'main', 'index.js');
  if (!fs.existsSync(mainPath)) throw new Error('解包后的目录缺少 out/main/index.js，可能不是受支持的 OpenCode Desktop 版本');
  const mainSrc = fs.readFileSync(mainPath, 'utf8');
  fs.writeFileSync(mainPath, patchMainSource(mainSrc));

  // Add out/main/media_server.cjs and the scene runtime (served by the media server).
  fs.writeFileSync(path.join(appDir, 'out', 'main', 'media_server.cjs'), loadMediaServerSource());
  fs.writeFileSync(path.join(appDir, 'out', 'main', 'oct_scene.html'), loadVendorFile('scene.html'));
  fs.writeFileSync(path.join(appDir, 'out', 'main', 'oct_webwallgl.js'), loadVendorFile('webwallgl.global.min.js'));

  // Patch out/preload/index.cjs
  const preloadPath = path.join(appDir, 'out', 'preload', 'index.cjs');
  if (!fs.existsSync(preloadPath)) throw new Error('解包后的目录缺少 out/preload/index.cjs');
  const preloadSrc = fs.readFileSync(preloadPath, 'utf8');
  fs.writeFileSync(preloadPath, patchPreloadSource(preloadSrc, loadInjectSource()));

  await packApp(appDir, patchedAsar);
  const originalSize = fs.statSync(paths.backupPath).size;
  const validation = validatePatchedAsar(patchedAsar, originalCount, originalSize, originalCounts.unpacked);

  // Replace app.asar. Backup is guaranteed to exist at this point.
  copyFileStreaming(patchedAsar, paths.asarPath);
  let unpackedSynced = 0;
  const patchedUnpacked = `${patchedAsar}.unpacked`;
  if (fs.existsSync(patchedUnpacked)) {
    unpackedSynced = syncUnpackedDir(patchedUnpacked, paths.unpackedDir);
  }
  rmrf(stageDir);
  rmrf(appDir);

  // Verify the installed archive.
  if (!isAsarPatched(paths.asarPath)) throw new Error('替换后校验失败: app.asar 未检测到注入标记');

  const info = getAsarAppInfo(paths.asarPath);
  const state = {
    patchedAt: new Date().toISOString(),
    injectorVersion: engine.VERSION,
    appName: info.name,
    appVersion: info.version,
    resourcesDir: paths.resourcesDir,
    asarSize: fs.statSync(paths.asarPath).size,
    backupSize: fs.statSync(paths.backupPath).size,
    unpackedFiles: validation.counts.unpacked,
    files: validation.counts.files,
    backupCreated,
    backupRefreshed,
    updateDetected,
  };
  writePatchState(state);
  rmrf(patchedDir);

  return {
    ok: true,
    action: 'patched',
    resourcesDir: paths.resourcesDir,
    asarPath: paths.asarPath,
    backupPath: paths.backupPath,
    backupCreated,
    backupRefreshed,
    updateDetected,
    appVersion: info.version,
    injectorVersion: engine.VERSION,
    files: validation.counts.files,
    unpackedFiles: validation.counts.unpacked,
    unpackedSynced,
    asarSize: state.asarSize,
    mediaServerPort: engine.PORTS.media,
    configDir: engine.getConfigDir(),
  };
}

async function restoreOriginal() {
  const paths = resolveAppPaths();
  if (!fs.existsSync(paths.backupPath)) {
    throw new Error(`找不到原版备份: ${paths.backupPath}。无法恢复（可能从未安装过注入）。`);
  }
  if (isAsarPatched(paths.backupPath)) throw new Error('原版备份文件异常（已被注入），已中止恢复。');
  copyFileStreaming(paths.backupPath, paths.asarPath);
  try {
    fs.rmSync(getPatchStatePath(), { force: true });
  } catch {
    /* ignore */
  }
  const info = getAsarAppInfo(paths.asarPath);
  return {
    ok: true,
    action: 'restored',
    resourcesDir: paths.resourcesDir,
    asarPath: paths.asarPath,
    restoredFrom: paths.backupPath,
    appVersion: info.version,
    installed: isAsarPatched(paths.asarPath),
  };
}

module.exports = {
  MAIN_MARKER,
  PRELOAD_START,
  PRELOAD_END,
  UNPACK_DIRS,
  getCandidateResourcesDirs,
  resolveAppPaths,
  readAsarHeader,
  findAsarNode,
  readAsarFile,
  countAsarEntries,
  isAsarPatched,
  getAsarAppInfo,
  buildMainBootstrap,
  patchMainSource,
  stripInjectedPreload,
  patchPreloadSource,
  loadVendorFile,
  getPatchStatePath,
  readPatchState,
  validatePatchedAsar,
  getPatchStatus,
  patchApp,
  restoreOriginal,
};
