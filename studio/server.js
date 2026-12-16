'use strict';

/**
 * OpenCode Theme Studio — local web workbench (default http://127.0.0.1:8326).
 * Zero build step: serves studio/public and exposes a small JSON API over theme_engine / patch_core.
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const engine = require('../core/theme_engine.js');
const patchCore = require('../core/patch_core.js');
const we = require('../core/wallpaper_engine_bridge.js');

const PUBLIC_DIR = path.join(__dirname, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.ogg': 'video/ogg',
  '.ogv': 'video/ogg',
  '.mov': 'video/quicktime',
  '.m4v': 'video/mp4',
};

function mimeOf(file) {
  return MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
}

function cors(extra) {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    ...(extra || {}),
  };
}

function sendJson(res, status, data, extra) {
  const body = Buffer.from(JSON.stringify(data));
  res.writeHead(status, {
    ...cors(),
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    ...(extra || {}),
  });
  res.end(body);
}

function readJsonBody(req, limit = 256 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error('请求体过大'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('JSON 格式错误'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function serveFile(req, res, file, options = {}) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    return sendJson(res, 404, { ok: false, error: '文件不存在' });
  }
  if (!stat.isFile()) return sendJson(res, 404, { ok: false, error: '文件不存在' });
  const size = stat.size;
  const etag = `"${size.toString(16)}-${Math.round(stat.mtimeMs).toString(16)}"`;
  const headers = {
    ...cors(),
    'Content-Type': options.contentType || mimeOf(file),
    'Accept-Ranges': options.range ? 'bytes' : 'none',
    'Cache-Control': options.cache || 'no-cache',
    ETag: etag,
    'Last-Modified': new Date(stat.mtimeMs).toUTCString(),
  };
  if (options.download) headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(options.download)}`;

  if (options.range && req.headers.range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range).trim());
    if (m) {
      let start;
      let end;
      if (m[1] === '' && m[2] !== '') {
        start = Math.max(0, size - Number(m[2]));
        end = size - 1;
      } else {
        start = Number(m[1]);
        end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
      }
      if (Number.isFinite(start) && Number.isFinite(end) && start <= end && start < size) {
        res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
        if (req.method === 'HEAD') return res.end();
        const stream = fs.createReadStream(file, { start, end });
        stream.on('error', () => res.destroy());
        return stream.pipe(res);
      }
      res.writeHead(416, { ...headers, 'Content-Range': `bytes */${size}`, 'Content-Length': 0 });
      return res.end();
    }
  }
  res.writeHead(200, { ...headers, 'Content-Length': size });
  if (req.method === 'HEAD') return res.end();
  const stream = fs.createReadStream(file);
  stream.on('error', () => res.destroy());
  return stream.pipe(res);
}

function streamUpload(req, destTemp) {
  return new Promise((resolve, reject) => {
    const out = fs.createWriteStream(destTemp);
    let size = 0;
    const maxSize = 1024 * 1024 * 1024;
    let failed = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxSize && !failed) {
        failed = true;
        out.destroy();
        reject(Object.assign(new Error('文件超过 1GB 限制'), { status: 413 }));
        req.destroy();
      }
    });
    req.on('error', (err) => {
      if (!failed) reject(err);
    });
    out.on('error', (err) => {
      if (!failed) reject(err);
    });
    out.on('finish', () => {
      if (!failed) resolve(size);
    });
    req.pipe(out);
  });
}

function makeHandler() {
  return async function handle(req, res) {
    const method = req.method || 'GET';
    if (method === 'OPTIONS') {
      res.writeHead(204, cors({ 'Access-Control-Max-Age': '86400', 'Content-Length': 0 }));
      return res.end();
    }
    let url;
    try {
      url = new URL(req.url || '/', 'http://127.0.0.1');
    } catch {
      return sendJson(res, 400, { ok: false, error: 'bad request' });
    }
    const pathname = url.pathname;
    const segs = pathname
      .split('/')
      .filter(Boolean)
      .map((s) => {
        try {
          return decodeURIComponent(s);
        } catch {
          return s;
        }
      });

    try {
      /* ---------------- static ---------------- */
      if (!pathname.startsWith('/api/') && !pathname.startsWith('/wallpapers/')) {
        if (method !== 'GET' && method !== 'HEAD') return sendJson(res, 405, { ok: false, error: 'method not allowed' });
        const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
        const file = path.resolve(PUBLIC_DIR, rel);
        if (!file.startsWith(path.resolve(PUBLIC_DIR) + path.sep)) return sendJson(res, 403, { ok: false, error: 'forbidden' });
        if (!fs.existsSync(file)) {
          // SPA fallback
          return serveFile(req, res, path.join(PUBLIC_DIR, 'index.html'));
        }
        return serveFile(req, res, file, { contentType: mimeOf(file) });
      }

      /* ---------------- wallpapers (library files) ---------------- */
      if (pathname.startsWith('/wallpapers/')) {
        if (method !== 'GET' && method !== 'HEAD') return sendJson(res, 405, { ok: false, error: 'method not allowed' });
        const name = segs.slice(1).join('/');
        if (!name || name.includes('..') || name.includes('/') || name.includes('\\')) return sendJson(res, 400, { ok: false, error: 'bad name' });
        const dir = path.resolve(engine.getWallpapersDir());
        const file = path.resolve(dir, name);
        if (!file.startsWith(dir + path.sep)) return sendJson(res, 400, { ok: false, error: 'bad name' });
        return serveFile(req, res, file, { range: true, cache: 'no-cache' });
      }

      /* ---------------- API ---------------- */
      const route = segs.slice(1); // drop 'api'
      const head = route[0] || '';

      if (head === 'status' && method === 'GET') {
        const status = await patchCore.getFullStatus();
        return sendJson(res, 200, { ok: true, ...status });
      }

      if (head === 'theme' && method === 'GET') {
        const config = engine.peekConfig() || engine.defaultConfig();
        return sendJson(res, 200, {
          ok: true,
          config,
          css: engine.generateCss(config),
          slotsMeta: engine.SLOT_KEYS.map((key) => ({ key, ...engine.SLOTS_META[key] })),
          ports: engine.PORTS,
          mediaUrl: `http://127.0.0.1:${engine.PORTS.media}`,
          version: engine.VERSION,
        });
      }

      if (head === 'theme' && method === 'POST') {
        const body = await readJsonBody(req);
        const config = engine.setTheme(body);
        return sendJson(res, 200, { ok: true, config, css: engine.generateCss(config) });
      }

      if (head === 'apply-config' && method === 'POST') {
        const body = await readJsonBody(req);
        if (!body || typeof body.config !== 'object' || body.config === null) return sendJson(res, 400, { ok: false, error: '缺少 config' });
        const config = engine.saveConfig(body.config);
        return sendJson(res, 200, { ok: true, config, css: engine.generateCss(config) });
      }

      if (head === 'reset-all' && method === 'POST') {
        const config = engine.resetAll();
        return sendJson(res, 200, { ok: true, config, css: engine.generateCss(config) });
      }

      if (head === 'slot' && route[1]) {
        const slot = route[1];
        if (method === 'POST' && route[2] === 'reset') {
          const config = engine.resetSlot(slot);
          return sendJson(res, 200, { ok: true, config, css: engine.generateCss(config) });
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          const config = engine.setSlot(slot, body);
          return sendJson(res, 200, { ok: true, config, css: engine.generateCss(config) });
        }
      }

      if (head === 'wallpapers') {
        if (route.length === 1 && method === 'GET') return sendJson(res, 200, { ok: true, wallpapers: engine.listWallpapers() });
        if (route.length === 1 && method === 'POST') {
          const originalName = url.searchParams.get('name') || `upload-${Date.now()}.png`;
          const safe = engine.sanitizeWallpaperName(originalName);
          if (!engine.isSupportedWallpaper(safe)) {
            return sendJson(res, 400, {
              ok: false,
              error: `不支持的壁纸格式: ${path.extname(safe) || '(无扩展名)'}。支持图片 (jpg/png/webp/gif/svg/avif) 与视频 (mp4/webm/mov/ogg)`,
            });
          }
          fs.mkdirSync(engine.getBuildDir(), { recursive: true });
          const tmp = path.join(engine.getBuildDir(), `upload-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.tmp`);
          try {
            const size = await streamUpload(req, tmp);
            if (!size) return sendJson(res, 400, { ok: false, error: '上传内容为空' });
            const finalName = engine.sanitizeWallpaperName(safe);
            const target = path.join(engine.getWallpapersDir(), finalName);
            fs.mkdirSync(engine.getWallpapersDir(), { recursive: true });
            // Keep the uploaded bytes as-is; overwrite only after the full body arrived.
            fs.copyFileSync(tmp, target);
            const info = engine.listWallpapers().find((w) => w.name === finalName) || {
              name: finalName,
              kind: engine.isVideoFile(finalName) ? 'video' : 'image',
              url: `/wallpapers/${encodeURIComponent(finalName)}`,
            };
            return sendJson(res, 200, { ok: true, wallpaper: info });
          } finally {
            try {
              fs.rmSync(tmp, { force: true });
            } catch {
              /* ignore */
            }
          }
        }
        if (route[1] === 'from-url' && method === 'POST') {
          const body = await readJsonBody(req);
          const name = await engine.importWallpaperFromUrl(body.url);
          return sendJson(res, 200, { ok: true, wallpaper: engine.listWallpapers().find((w) => w.name === name) });
        }
        if (route.length === 2 && method === 'DELETE') {
          const result = engine.removeWallpaper(route[1]);
          return sendJson(res, 200, { ok: true, ...result });
        }
      }

      if (head === 'presets') {
        if (route.length === 1 && method === 'GET') return sendJson(res, 200, { ok: true, presets: engine.listPresets() });
        if (route.length === 1 && method === 'POST') {
          const body = await readJsonBody(req);
          const data = engine.savePreset(body.name, body.config && typeof body.config === 'object' ? body.config : undefined);
          return sendJson(res, 200, { ok: true, preset: data, presets: engine.listPresets() });
        }
        if (route[1] === 'import' && method === 'POST') {
          const body = await readJsonBody(req);
          const config = engine.importPreset(body && body.data ? body.data : body, { name: body && body.saveAs });
          return sendJson(res, 200, { ok: true, config, css: engine.generateCss(config), presets: engine.listPresets() });
        }
        if (route.length === 2 && method === 'DELETE') {
          return sendJson(res, 200, { ok: true, ...engine.deletePreset(route[1]), presets: engine.listPresets() });
        }
        if (route.length === 2 && method === 'GET') {
          return sendJson(res, 200, { ok: true, ...engine.exportPreset(route[1]) });
        }
        if (route.length === 3 && route[2] === 'apply' && method === 'POST') {
          const config = engine.applyPreset(route[1]);
          return sendJson(res, 200, { ok: true, config, css: engine.generateCss(config) });
        }
        if (route.length === 3 && route[2] === 'export' && method === 'GET') {
          const bundle = engine.exportPreset(route[1]);
          return sendJson(res, 200, { ok: true, ...bundle }, { 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(bundle.name)}.opencode-theme.json` });
        }
      }

      if (head === 'install' && method === 'POST') {
        const body = await readJsonBody(req);
        const result = await patchCore.installTheme({ restart: Boolean(body.restart), forceKill: Boolean(body.forceKill), reapply: Boolean(body.reapply) });
        return sendJson(res, 200, result);
      }
      if (head === 'restore' && method === 'POST') {
        const body = await readJsonBody(req);
        const result = await patchCore.restoreOriginal({ restart: Boolean(body.restart), forceKill: Boolean(body.forceKill) });
        return sendJson(res, 200, result);
      }
      if (head === 'uninstall' && method === 'POST') {
        const body = await readJsonBody(req);
        const result = await patchCore.uninstallCompletely({ restart: Boolean(body.restart), forceKill: Boolean(body.forceKill) });
        return sendJson(res, 200, result);
      }

      if (head === 'we') {
        if (route.length === 1 && method === 'GET') {
          const force = url.searchParams.get('refresh') === '1';
          const list = await we.listWallpaperEngineWallpapers({ force });
          return sendJson(res, 200, { ok: true, ...list });
        }
        if (route[1] === 'swap' && method === 'POST') {
          const body = await readJsonBody(req);
          const config = await we.swapWallpaperFromWE(body.slot, body.id);
          return sendJson(res, 200, { ok: true, config, css: engine.generateCss(config) });
        }
        if (route[1] === 'preview' && route[2] && method === 'GET') {
          let item = null;
          try {
            const index = JSON.parse(fs.readFileSync(path.join(engine.getConfigDir(), 'we_index.json'), 'utf8'));
            item = index && index.items ? index.items[route[2]] : null;
          } catch {
            item = null;
          }
          if (!item) item = we.findWorkshopItem(route[2]);
          const file = item.previewPath || (item.kind === 'video' ? item.videoPath || item.sourcePath : null);
          if (!file) return sendJson(res, 404, { ok: false, error: '没有预览图' });
          return serveFile(req, res, file, { range: true });
        }
      }

      if (head === 'open-config' && method === 'POST') {
        patchCore.openFolder(engine.getConfigDir());
        return sendJson(res, 200, { ok: true, configDir: engine.getConfigDir() });
      }

      return sendJson(res, 404, { ok: false, error: `未知接口: ${method} ${pathname}` });
    } catch (err) {
      const status = err && err.status ? err.status : err && err.code === 'APP_RUNNING' ? 409 : 400;
      if (!res.headersSent) {
        sendJson(res, status, { ok: false, error: err && err.message ? err.message : String(err), code: err && err.code ? err.code : undefined });
      } else {
        res.destroy();
      }
    }
  };
}

function createStudioServer() {
  const server = http.createServer((req, res) => {
    makeHandler()(req, res).catch((err) => {
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: String(err && err.message ? err.message : err) });
      else res.destroy();
    });
  });
  server.keepAliveTimeout = 65000;
  return server;
}

function startStudio(options = {}) {
  const port = options.port === undefined ? Number(process.env.OPENCODE_THEME_STUDIO_PORT) || engine.PORTS.studio : Number(options.port);
  const host = options.host || '127.0.0.1';
  try {
    // Seed config + bundled sample wallpapers on a fresh PC before the UI loads.
    engine.ensureConfigDir();
  } catch (err) {
    console.error('[opencode-theme] 初始化配置目录失败:', err && err.message ? err.message : err);
  }
  try {
    const mediaServer = require('../core/media_server.js');
    mediaServer.startMediaServer({
      configDir: engine.getConfigDir(),
      port: engine.PORTS.media,
      host: '127.0.0.1',
      silent: true,
      unref: true,
    });
  } catch {
    /* Studio still works without live WE preview */
  }
  const server = createStudioServer();
  server.on('error', (err) => {
    if (err && err.code === 'EADDRINUSE') {
      const url = `http://${host}:${port}/`;
      console.log(`[opencode-theme] Studio 端口 ${port} 已被占用，可能已在运行: ${url}`);
      if (options.open) patchCore.openInBrowser(url);
    } else {
      console.error('[opencode-theme] Studio 启动失败:', err && err.message ? err.message : err);
    }
  });
  server.listen(port, host, () => {
    const actual = server.address()?.port || port;
    const url = `http://${host}:${actual}/`;
    console.log(`[opencode-theme] Studio 工作台已启动: ${url}`);
    if (options.open) patchCore.openInBrowser(url);
  });
  return { server, port, host };
}

module.exports = { PUBLIC_DIR, createStudioServer, startStudio };

if (require.main === module) {
  startStudio({ open: !process.argv.includes('--no-open') });
}
