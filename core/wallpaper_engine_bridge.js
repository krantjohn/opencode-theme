'use strict';

/**
 * Steam Wallpaper Engine bridge (AppID 431960).
 * Scans Steam libraries, lists workshop wallpapers and binds video / scene wallpapers natively:
 * files stay in the Steam workshop directory and are streamed by the local media server (no copying).
 */

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const engine = require('./theme_engine.js');

const WE_APP_ID = '431960';
const SCAN_CACHE_TTL_MS = 8000;
const WE_INDEX_FILE = 'we_index.json';
let scanCache = null;

function clearWeCache() {
  scanCache = null;
}

function pathKey(p) {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function getSteamRoot() {
  if (process.env.STEAM_PATH && fs.existsSync(process.env.STEAM_PATH)) return process.env.STEAM_PATH;
  const home = os.homedir();
  const candidates = [];
  if (process.platform === 'win32') {
    try {
      const out = execFileSync('reg', ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 4000,
      });
      const m = /SteamPath\s+REG_SZ\s+(.+)/i.exec(out);
      if (m) candidates.push(m[1].trim().replace(/\//g, '\\'));
    } catch {
      /* registry unavailable */
    }
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    candidates.push(path.join(pf86, 'Steam'), path.join(pf, 'Steam'), 'C:\\Steam');
  } else if (process.platform === 'darwin') {
    candidates.push(path.join(home, 'Library', 'Application Support', 'Steam'));
  } else {
    candidates.push(path.join(home, '.steam', 'steam'), path.join(home, '.local', 'share', 'Steam'));
  }
  for (const c of candidates) {
    if (c && fs.existsSync(path.join(c, 'steamapps'))) return c;
  }
  return null;
}

function unescapeVdf(value) {
  return String(value || '').replace(/\\\\/g, '\\').replace(/\\"/g, '"');
}

function getSteamLibraries(steamRoot) {
  const libs = new Map();
  if (!steamRoot) return [];
  const add = (p) => {
    if (!p) return;
    const resolved = path.resolve(p);
    const key = pathKey(resolved);
    if (!libs.has(key) && fs.existsSync(resolved)) libs.set(key, resolved);
  };
  add(steamRoot);
  const vdf = path.join(steamRoot, 'steamapps', 'libraryfolders.vdf');
  try {
    const text = fs.readFileSync(vdf, 'utf8');
    const re = /"path"\s+"([^"]+)"/g;
    let m;
    while ((m = re.exec(text))) add(unescapeVdf(m[1]));
  } catch {
    /* no libraryfolders.vdf */
  }
  return [...libs.values()];
}

function readProjectJson(dir) {
  const file = path.join(dir, 'project.json');
  try {
    let raw = fs.readFileSync(file, 'utf8');
    if (raw.charCodeAt(0) === 0xfeff) raw = raw.slice(1);
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function findVideoFile(dir, project) {
  const declared = project && typeof project.file === 'string' ? project.file : null;
  if (declared && engine.isVideoFile(declared)) {
    const full = path.join(dir, declared);
    if (fs.existsSync(full)) return full;
  }
  try {
    for (const name of fs.readdirSync(dir)) {
      if (engine.isVideoFile(name)) return path.join(dir, name);
    }
  } catch {
    /* ignore */
  }
  return null;
}

function findScenePkg(dir, project) {
  const declared = project && typeof project.file === 'string' ? project.file.trim().replace(/^\/+/, '') : '';
  const candidates = [];
  if (declared && /\.pkg$/i.test(declared) && !declared.includes('..')) candidates.push(declared);
  candidates.push('scene.pkg', 'scenes/scene.pkg', 'gifscene.pkg');
  for (const name of candidates) {
    const full = path.join(dir, name);
    try {
      if (fs.statSync(full).isFile()) return full;
    } catch {
      /* missing candidate */
    }
  }
  return null;
}

function findPreviewFile(dir, project) {
  const candidates = [];
  if (project && typeof project.preview === 'string') candidates.push(project.preview);
  candidates.push('preview.jpg', 'preview.jpeg', 'preview.png', 'preview.gif', 'preview.webp');
  for (const name of candidates) {
    if (!name || name.includes('/') || name.includes('\\')) continue;
    const full = path.join(dir, name);
    if (engine.isImageFile(name) && fs.existsSync(full)) return full;
  }
  return null;
}

function fileStamp(file) {
  if (!file) return '0';
  try {
    const st = fs.statSync(file);
    return `${st.size}-${Math.round(st.mtimeMs)}`;
  } catch {
    return '0';
  }
}

function findWeAssetsDir(libraries) {
  if (process.env.WE_ASSETS_DIR && fs.existsSync(process.env.WE_ASSETS_DIR)) return process.env.WE_ASSETS_DIR;
  for (const lib of libraries || []) {
    const dir = path.join(lib, 'steamapps', 'common', 'wallpaper_engine', 'assets');
    try {
      if (fs.statSync(dir).isDirectory()) return dir;
    } catch {
      /* not installed in this library */
    }
  }
  return null;
}

function getWeIndexPath() {
  return path.join(engine.getConfigDir(), WE_INDEX_FILE);
}

function writeWeIndex(scan) {
  const items = {};
  for (const item of scan.items) {
    items[item.id] = {
      id: item.id,
      title: item.title,
      type: item.type,
      kind: item.kind,
      supported: item.supported,
      workshopDir: item.workshopDir,
      videoPath: item.videoPath || null,
      scenePkg: item.scenePkg || null,
      previewPath: item.previewPath || null,
      file: item.file || '',
      stamp: item.stamp,
      addedAt: item.addedAt || 0,
      size: item.size || 0,
      tags: item.tags,
    };
  }
  const data = {
    version: 1,
    updatedAt: new Date().toISOString(),
    steamRoot: scan.steamRoot,
    assetsDir: scan.assetsDir || null,
    libraries: scan.libraries,
    items,
  };
  try {
    fs.mkdirSync(engine.getConfigDir(), { recursive: true });
    const target = getWeIndexPath();
    const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data));
    fs.renameSync(tmp, target);
  } catch {
    /* index is a cache for the media server; never fail a scan because of it */
  }
  return data;
}

function scanWorkshopItems(options = {}) {
  const force = Boolean(options && options.force);
  const now = Date.now();
  if (!force && scanCache && now - scanCache.ts < SCAN_CACHE_TTL_MS) return scanCache.value;
  const steamRoot = getSteamRoot();
  const libraries = getSteamLibraries(steamRoot);
  const assetsDir = findWeAssetsDir(libraries);
  const items = [];
  const seenDirs = new Set();
  const seenIds = new Set();
  for (const lib of libraries) {
    const contentDir = path.join(lib, 'steamapps', 'workshop', 'content', WE_APP_ID);
    const dirKey = pathKey(contentDir);
    if (seenDirs.has(dirKey) || !fs.existsSync(contentDir)) continue;
    seenDirs.add(dirKey);
    let entries = [];
    try {
      entries = fs.readdirSync(contentDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(contentDir, entry.name);
      const project = readProjectJson(dir);
      if (!project) continue;
      const id = String(project.workshopid || entry.name);
      if (seenIds.has(id)) continue;
      seenIds.add(id);
      const type = String(project.type || 'unknown');
      const typeLower = type.toLowerCase();
      const previewPath = findPreviewFile(dir, project);
      let kind = null;
      let supported = false;
      let sourcePath = null;
      let videoPath = null;
      let scenePkg = null;
      if (typeLower === 'video') {
        videoPath = findVideoFile(dir, project);
        if (videoPath) {
          kind = 'video';
          supported = true;
          sourcePath = videoPath;
        } else if (previewPath) {
          kind = 'preview';
          supported = true;
          sourcePath = previewPath;
        }
      } else if (typeLower === 'scene') {
        scenePkg = findScenePkg(dir, project);
        if (scenePkg) {
          kind = 'scene';
          supported = true;
          sourcePath = scenePkg;
        } else if (previewPath) {
          kind = 'preview';
          supported = true;
          sourcePath = previewPath;
        }
      } else if (typeLower === 'web') {
        kind = 'web';
      } else if (previewPath) {
        kind = 'preview';
      }
      const stamp = [fileStamp(sourcePath), fileStamp(previewPath), fileStamp(path.join(dir, 'project.json'))].join('+');
      let addedAt = 0;
      try {
        const dst = fs.statSync(dir);
        addedAt = Math.round(dst.birthtimeMs || dst.mtimeMs || 0);
      } catch {
        /* ignore */
      }
      let size = 0;
      if (sourcePath) {
        try {
          size = fs.statSync(sourcePath).size;
        } catch {
          /* ignore */
        }
      }
      items.push({
        id,
        title: project.title || `Workshop ${entry.name}`,
        type,
        supported,
        kind,
        sourcePath,
        videoPath,
        scenePkg,
        previewPath,
        workshopDir: dir,
        library: lib,
        tags: Array.isArray(project.tags) ? project.tags : [],
        description: project.description || '',
        file: typeof project.file === 'string' ? project.file : '',
        stamp,
        addedAt,
        size,
      });
    }
  }
  items.sort((a, b) => a.title.localeCompare(b.title));
  const value = { steamRoot, libraries, assetsDir, items };
  writeWeIndex(value);
  scanCache = { ts: Date.now(), value };
  return value;
}

async function listWallpaperEngineWallpapers(options = {}) {
  const scan = scanWorkshopItems(options);
  return {
    available: scan.items.length > 0,
    appId: WE_APP_ID,
    steamRoot: scan.steamRoot,
    libraries: scan.libraries,
    count: scan.items.length,
    items: scan.items.map((item) => ({
      id: item.id,
      title: item.title,
      type: item.type,
      supported: item.supported,
      kind: item.kind,
      previewPath: item.previewPath,
      tags: item.tags,
      stamp: item.stamp,
      addedAt: item.addedAt || 0,
      size: item.size || 0,
    })),
  };
}

function findWorkshopItem(id, options = {}) {
  const scan = scanWorkshopItems(options);
  const item = scan.items.find((x) => String(x.id) === String(id));
  if (!item) throw new Error(`未找到 Wallpaper Engine 项目: ${id}`);
  return item;
}

async function swapWallpaperFromWE(slot, id) {
  if (!engine.SLOT_KEYS.includes(slot)) throw new Error(`未知槽位: ${slot}`);
  const item = findWorkshopItem(id, { force: true });
  if (!item.supported || !item.kind) throw new Error(`该 Wallpaper Engine 项目暂不支持: ${item.title} (${item.type})`);
  // Keep the reference only: the media server streams directly from the Steam workshop folder.
  const weRef = {
    id: item.id,
    title: item.title,
    kind: item.kind,
    stamp: item.stamp,
    preview: Boolean(item.previewPath),
  };
  const config = engine.setSlot(slot, { we: weRef, enabled: true });
  return {
    ...config,
    __we: { id: item.id, title: item.title, kind: item.kind, stamp: item.stamp, previewOnly: item.kind === 'preview' },
  };
}

module.exports = {
  WE_APP_ID,
  WE_INDEX_FILE,
  SCAN_CACHE_TTL_MS,
  clearWeCache,
  getSteamRoot,
  getSteamLibraries,
  getWeIndexPath,
  findWeAssetsDir,
  scanWorkshopItems,
  listWallpaperEngineWallpapers,
  findWorkshopItem,
  swapWallpaperFromWE,
};
