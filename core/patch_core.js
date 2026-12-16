'use strict';

/**
 * Patch orchestration with OpenCode Desktop process guards.
 * Never kills a running OpenCode unless the caller explicitly passes restart/forceKill.
 */

const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { execFileSync, spawn } = require('node:child_process');
const engine = require('./theme_engine.js');
const autoPatcher = require('./auto_patcher.js');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isAppRunning() {
  try {
    if (process.platform === 'win32') {
      const out = execFileSync('tasklist', ['/FI', 'IMAGENAME eq OpenCode.exe', '/NH', '/FO', 'CSV'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 5000,
      });
      return /"opencode\.exe"/i.test(out);
    }
    const out = execFileSync('pgrep', ['-f', 'OpenCode'], { encoding: 'utf8', timeout: 5000 });
    return out.trim().length > 0;
  } catch {
    return false;
  }
}

function killApp() {
  try {
    if (process.platform === 'win32') {
      execFileSync('taskkill', ['/IM', 'OpenCode.exe', '/T', '/F'], { windowsHide: true, timeout: 10000, stdio: 'ignore' });
    } else {
      execFileSync('pkill', ['-f', 'OpenCode'], { timeout: 10000, stdio: 'ignore' });
    }
  } catch {
    /* already gone */
  }
}

async function waitForExit(timeoutMs = 5000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (!isAppRunning()) return true;
    await sleep(250);
  }
  return !isAppRunning();
}

function startApp() {
  const paths = autoPatcher.resolveAppPaths();
  if (!paths.exePath || !fs.existsSync(paths.exePath)) {
    throw new Error(`找不到 OpenCode 可执行文件: ${paths.exePath || '(未知)'}`);
  }
  const child = spawn(paths.exePath, [], { detached: true, stdio: 'ignore', windowsHide: false });
  child.unref();
  return paths.exePath;
}

async function prepareForWrite(options) {
  const running = typeof options.isRunning === 'function' ? Boolean(options.isRunning()) : isAppRunning();
  if (!running) return { wasRunning: false, killed: false };
  if (!options.restart && !options.forceKill) {
    const err = new Error(
      'OpenCode Desktop 正在运行，app.asar 被占用。请先关闭 OpenCode，或使用 --restart 自动重启 / --force-kill 强制结束进程后再操作。'
    );
    err.code = 'APP_RUNNING';
    throw err;
  }
  killApp();
  const exited = await waitForExit(6000);
  if (!exited) {
    const err = new Error('无法结束正在运行的 OpenCode Desktop 进程，请手动关闭后重试。');
    err.code = 'KILL_FAILED';
    throw err;
  }
  await sleep(500);
  return { wasRunning: true, killed: true };
}

async function installTheme(options = {}) {
  const guard = await prepareForWrite(options);
  const result = await autoPatcher.patchApp();
  let restarted = false;
  if (options.restart) {
    startApp();
    restarted = true;
  }
  return { ...result, wasRunning: guard.wasRunning, killed: guard.killed, restarted };
}

async function restoreOriginal(options = {}) {
  const guard = await prepareForWrite(options);
  const result = await autoPatcher.restoreOriginal();
  let restarted = false;
  if (options.restart) {
    startApp();
    restarted = true;
  }
  return { ...result, wasRunning: guard.wasRunning, killed: guard.killed, restarted };
}

async function uninstallCompletely(options = {}) {
  const guard = await prepareForWrite(options);
  const paths = autoPatcher.resolveAppPaths();
  let restored = false;
  let restoreResult = null;
  if (fs.existsSync(paths.backupPath)) {
    restoreResult = await autoPatcher.restoreOriginal();
    restored = true;
  } else if (autoPatcher.isAsarPatched(paths.asarPath)) {
    throw new Error('检测到已注入但缺少原版备份 app.asar.orig.bak，无法安全还原。请重新安装官方 OpenCode Desktop。');
  }
  const configDir = engine.getConfigDir();
  let configRemoved = false;
  if (fs.existsSync(configDir)) {
    fs.rmSync(configDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 });
    configRemoved = true;
  }
  let buildRemoved = false;
  try {
    const buildDir = engine.getBuildDir();
    if (fs.existsSync(buildDir)) {
      fs.rmSync(buildDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 });
      buildRemoved = true;
    }
  } catch {
    /* non-fatal */
  }
  let restarted = false;
  if (options.restart) {
    startApp();
    restarted = true;
  }
  return {
    ok: true,
    action: 'uninstalled',
    restored,
    restoredFrom: restoreResult ? restoreResult.restoredFrom : null,
    configDir,
    configRemoved,
    buildRemoved,
    wasRunning: guard.wasRunning,
    killed: guard.killed,
    restarted,
  };
}

function probePort(port, host = '127.0.0.1', timeoutMs = 400) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(value);
    };
    const socket = net.connect({ port, host });
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

async function getFullStatus() {
  const patch = autoPatcher.getPatchStatus();
  const config = engine.peekConfig();
  const [media, studio, cdp] = await Promise.all([
    probePort(engine.PORTS.media),
    probePort(engine.PORTS.studio),
    probePort(engine.PORTS.cdp),
  ]);
  return {
    injectorVersion: engine.VERSION,
    platform: process.platform,
    running: isAppRunning(),
    configDir: engine.getConfigDir(),
    configActive: Boolean(config && config.active),
    configInstalled: Boolean(config),
    slots: config ? engine.slotSummary(config) : [],
    wallpapers: config ? engine.listWallpapers() : [],
    presets: config ? engine.listPresets() : [],
    ports: { ...engine.PORTS, mediaOnline: media, studioOnline: studio, cdpOnline: cdp },
    patch,
  };
}

function isOpenDisabled() {
  return process.env.OPENCODE_THEME_NO_OPEN === '1';
}

function openInBrowser(url) {
  if (isOpenDisabled()) return false;
  try {
    if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
    return true;
  } catch {
    return false;
  }
}

function openFolder(dir) {
  const target = path.resolve(String(dir || ''));
  fs.mkdirSync(target, { recursive: true });
  if (isOpenDisabled()) return target;
  try {
    if (process.platform === 'win32') {
      // explorer.exe may return exit code 1 even when the folder opens successfully.
      spawn('explorer.exe', [target], { detached: true, stdio: 'ignore' }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [target], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [target], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch {
    /* ignore */
  }
  return target;
}

module.exports = {
  isAppRunning,
  killApp,
  waitForExit,
  startApp,
  installTheme,
  restoreOriginal,
  uninstallCompletely,
  probePort,
  getFullStatus,
  openInBrowser,
  openFolder,
};
