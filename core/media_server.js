'use strict';

/**
 * OpenCode Theme media server.
 * Self-contained (Node builtins only) because this file is copied into OpenCode's app.asar as out/main/media_server.cjs.
 * Serves theme JSON/CSS, SSE hot-reload events and wallpapers with RFC 7233 Range (HTTP 206) streaming.
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');

const DEFAULT_PORT = 8325;
const HOST = '127.0.0.1';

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
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.ogg': 'video/ogg',
  '.ogv': 'video/ogg',
  '.mov': 'video/quicktime',
  '.m4v': 'video/mp4',
  '.pkg': 'application/octet-stream',
  '.tex': 'application/octet-stream',
  '.frag': 'text/plain; charset=utf-8',
  '.vert': 'text/plain; charset=utf-8',
  '.h': 'text/plain; charset=utf-8',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
};

function getConfigDir(explicit) {
  return explicit || process.env.OPENCODE_THEME_CONFIG_DIR || path.join(os.homedir(), '.config', 'opencode-theme');
}

function getMime(file) {
  return MIME[path.extname(String(file || '')).toLowerCase()] || 'application/octet-stream';
}

function corsHeaders(extra) {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Expose-Headers': 'Content-Range, Accept-Ranges, Content-Length, Content-Type, ETag, Last-Modified',
    ...(extra || {}),
  };
}

function sendJson(res, status, data, extra) {
  const body = Buffer.from(JSON.stringify(data));
  res.writeHead(status, {
    ...corsHeaders(),
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    ...(extra || {}),
  });
  res.end(body);
}

function readWeIndex(configDir) {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(configDir, 'we_index.json'), 'utf8'));
    if (data && data.items && typeof data.items === 'object') return data;
  } catch {
    /* WE index may not exist yet */
  }
  return { items: {}, assetsDir: null, steamRoot: null, libraries: [] };
}

const materialNamesCache = new Map();

function getWeMaterialNames(assetsDir) {
  if (materialNamesCache.has(assetsDir)) return materialNamesCache.get(assetsDir);
  const names = [];
  const walk = (dir, base) => {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const rel = base ? `${base}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path.join(dir, entry.name), rel);
      else if (entry.isFile() && entry.name.toLowerCase().endsWith('.tex')) names.push(rel.slice(0, -4));
    }
  };
  walk(path.join(assetsDir, 'materials'), '');
  names.sort();
  materialNamesCache.set(assetsDir, names);
  return names;
}

function readWallpaperStamps(configDir) {
  const dir = path.join(configDir, 'wallpapers');
  const stamps = {};
  try {
    for (const name of fs.readdirSync(dir).sort()) {
      try {
        const stat = fs.statSync(path.join(dir, name));
        if (!stat.isFile()) continue;
        stamps[name] = `${stat.size}-${Math.round(stat.mtimeMs)}`;
      } catch {
        /* wallpaper removed between readdir and stat */
      }
    }
  } catch {
    /* wallpapers dir may not exist yet */
  }
  const weIndex = readWeIndex(configDir);
  for (const id of Object.keys(weIndex.items).sort()) {
    const item = weIndex.items[id];
    if (item && typeof item === 'object') stamps[`we:${id}`] = String(item.stamp || '0');
  }
  return stamps;
}

function readTheme(configDir) {
  const configPath = path.join(configDir, 'config.json');
  const cssPath = path.join(configDir, 'custom_theme.css');
  let config = null;
  let css = '';
  let version = '0';
  const stamps = readWallpaperStamps(configDir);
  const stampPart = crypto.createHash('sha1').update(JSON.stringify(stamps)).digest('hex').slice(0, 16);
  try {
    const cfgStat = fs.statSync(configPath);
    config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    let cssPart = '0';
    try {
      const cssStat = fs.statSync(cssPath);
      css = fs.readFileSync(cssPath, 'utf8');
      cssPart = `${Math.round(cssStat.mtimeMs)}-${cssStat.size}`;
    } catch {
      /* css may not exist yet */
    }
    version = `${Math.round(cfgStat.mtimeMs)}-${cfgStat.size}-${cssPart}-${stampPart}`;
  } catch {
    /* config may not exist yet */
  }
  return { config, css, version, stamps };
}

function parseRange(header, size) {
  if (!header || typeof header !== 'string') return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return { invalid: true };
  const [, a, b] = m;
  if (a === '' && b === '') return { invalid: true };
  let start;
  let end;
  if (a === '') {
    const suffix = Number(b);
    if (!Number.isFinite(suffix) || suffix <= 0) return { invalid: true };
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(a);
    end = b === '' ? size - 1 : Number(b);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) return { invalid: true };
  end = Math.min(end, size - 1);
  return { start, end };
}

function serveWallpaper(req, res, file, options = {}) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    return sendJson(res, 404, { ok: false, error: 'file not found' });
  }
  if (!stat.isFile()) return sendJson(res, 404, { ok: false, error: 'file not found' });

  const size = stat.size;
  const etag = `"${size.toString(16)}-${Math.round(stat.mtimeMs).toString(16)}"`;
  const lastModified = new Date(stat.mtimeMs).toUTCString();
  const baseHeaders = {
    ...corsHeaders(),
    'Content-Type': options.contentType || getMime(file),
    'Accept-Ranges': 'bytes',
    'Cache-Control': options.cacheControl || 'no-cache',
    ETag: etag,
    'Last-Modified': lastModified,
    'Cross-Origin-Resource-Policy': 'cross-origin',
  };

  if (req.headers['if-none-match'] === etag && !req.headers.range) {
    res.writeHead(304, baseHeaders);
    return res.end();
  }

  const range = parseRange(req.headers.range, size);
  if (range && range.invalid) {
    res.writeHead(416, { ...baseHeaders, 'Content-Range': `bytes */${size}`, 'Content-Length': 0 });
    return res.end();
  }

  const head = req.method === 'HEAD';
  if (range) {
    const { start, end } = range;
    const length = end - start + 1;
    res.writeHead(206, {
      ...baseHeaders,
      'Content-Range': `bytes ${start}-${end}/${size}`,
      'Content-Length': length,
    });
    if (head) return res.end();
    const stream = fs.createReadStream(file, { start, end, highWaterMark: 256 * 1024 });
    stream.on('error', () => res.destroy());
    res.on('close', () => stream.destroy());
    return stream.pipe(res);
  }

  res.writeHead(200, { ...baseHeaders, 'Content-Length': size });
  if (head) return res.end();
  const stream = fs.createReadStream(file, { highWaterMark: 256 * 1024 });
  stream.on('error', () => res.destroy());
  res.on('close', () => stream.destroy());
  return stream.pipe(res);
}

function findVendorFile(name, patchedName) {
  const candidates = [path.join(__dirname, 'vendor', name), path.join(__dirname, patchedName)];
  for (const file of candidates) {
    try {
      if (fs.statSync(file).isFile()) return file;
    } catch {
      /* try next candidate */
    }
  }
  return null;
}

function handleLocalAssets(req, res, method, pathname, configDir) {
  const index = readWeIndex(configDir);
  let assetsDir = index.assetsDir || null;
  if (assetsDir) {
    try {
      if (!fs.statSync(assetsDir).isDirectory()) assetsDir = null;
    } catch {
      assetsDir = null;
    }
  }
  if (pathname === '/api/local-assets' || pathname === '/api/local-assets/') {
    return sendJson(res, 200, { ok: Boolean(assetsDir), roots: assetsDir ? [{ id: 'we' }] : [] });
  }
  const prefix = '/api/local-assets/we/';
  if (!pathname.startsWith(prefix)) return sendJson(res, 404, { ok: false, error: 'local assets not found' });
  if (!assetsDir) return sendJson(res, 404, { ok: false, error: 'Wallpaper Engine assets not found' });
  const rest = pathname.slice(prefix.length);
  if (rest === 'materials/index.json') {
    const body = Buffer.from(JSON.stringify({ names: getWeMaterialNames(assetsDir) }));
    res.writeHead(200, {
      ...corsHeaders(),
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': body.length,
      'Cache-Control': 'public, max-age=3600',
    });
    return res.end(method === 'HEAD' ? undefined : body);
  }
  let rel;
  try {
    rel = decodeURIComponent(rest);
  } catch {
    return sendJson(res, 400, { ok: false, error: 'bad asset path' });
  }
  if (!rel || rel.includes('\0') || rel.includes('\\')) return sendJson(res, 400, { ok: false, error: 'bad asset path' });
  const segments = rel.split('/');
  if (segments.some((seg) => !seg || seg === '..' || seg === '.')) return sendJson(res, 400, { ok: false, error: 'bad asset path' });
  const root = path.resolve(assetsDir);
  const file = path.resolve(root, ...segments);
  if (!file.startsWith(root + path.sep)) return sendJson(res, 400, { ok: false, error: 'bad asset path' });
  return serveWallpaper(req, res, file, { cacheControl: 'public, max-age=86400' });
}

function handleWeRequest(req, res, method, pathname, configDir) {
  const parts = pathname.split('/').filter(Boolean);
  if (parts.length < 3 || parts[0] !== 'we') return sendJson(res, 404, { ok: false, error: 'not found' });
  const action = parts[1];
  let id;
  try {
    id = decodeURIComponent(parts[2]);
  } catch {
    return sendJson(res, 400, { ok: false, error: 'bad workshop id' });
  }
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return sendJson(res, 400, { ok: false, error: 'bad workshop id' });
  const index = readWeIndex(configDir);
  const item = index.items[id];
  if (!item || typeof item !== 'object') return sendJson(res, 404, { ok: false, error: 'Wallpaper Engine item not found' });
  if (action === 'media') {
    if (parts.length !== 3 || item.kind !== 'video' || !item.videoPath) return sendJson(res, 404, { ok: false, error: 'video not found' });
    return serveWallpaper(req, res, item.videoPath, { cacheControl: 'public, max-age=86400' });
  }
  if (action === 'preview') {
    if (parts.length !== 3 || !item.previewPath) return sendJson(res, 404, { ok: false, error: 'preview not found' });
    return serveWallpaper(req, res, item.previewPath, { cacheControl: 'public, max-age=86400' });
  }
  if (action === 'project') {
    const rawSegs = parts.slice(3);
    let segments;
    try {
      segments = rawSegs.length ? rawSegs.map((seg) => decodeURIComponent(seg)) : ['project.json'];
    } catch {
      return sendJson(res, 400, { ok: false, error: 'bad project path' });
    }
    if (segments.some((seg) => !seg || seg === '..' || seg === '.' || seg.includes('\\') || seg.includes('\0'))) {
      return sendJson(res, 400, { ok: false, error: 'bad project path' });
    }
    if (!item.workshopDir) return sendJson(res, 404, { ok: false, error: 'project not found' });
    const root = path.resolve(item.workshopDir);
    const file = path.resolve(root, ...segments);
    if (!file.startsWith(root + path.sep)) return sendJson(res, 400, { ok: false, error: 'bad project path' });
    return serveWallpaper(req, res, file, { cacheControl: 'no-cache' });
  }
  return sendJson(res, 404, { ok: false, error: 'not found' });
}

function createMediaServer(options = {}) {
  const configDir = getConfigDir(options.configDir);
  const host = options.host || HOST;
  const clients = new Set();
  let pollTimer = null;
  let lastVersion = null;

  function broadcast(version) {
    for (const res of clients) {
      try {
        res.write(`event: theme\ndata: ${JSON.stringify({ version })}\n\n`);
      } catch {
        clients.delete(res);
      }
    }
  }

  function ensurePolling() {
    if (pollTimer) return;
    pollTimer = setInterval(() => {
      const { version } = readTheme(configDir);
      if (version !== lastVersion) {
        lastVersion = version;
        broadcast(version);
      }
    }, 600);
    if (pollTimer.unref) pollTimer.unref();
  }

  function handle(req, res) {
    const method = req.method || 'GET';
    if (method === 'OPTIONS') {
      res.writeHead(204, corsHeaders({ 'Access-Control-Max-Age': '86400', 'Content-Length': 0 }));
      return res.end();
    }
    if (method !== 'GET' && method !== 'HEAD') return sendJson(res, 405, { ok: false, error: 'method not allowed' });

    let url;
    try {
      url = new URL(req.url || '/', `http://${host}`);
    } catch {
      return sendJson(res, 400, { ok: false, error: 'bad request' });
    }
    const pathname = url.pathname;

    if (pathname === '/health' || pathname === '/ping' || pathname === '/api/health' || pathname === '/api/ping') {
      const body = Buffer.from('OK');
      res.writeHead(200, { ...corsHeaders(), 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
      return res.end(method === 'HEAD' ? undefined : body);
    }

    if (pathname === '/api/theme') {
      const { config, css, version, stamps } = readTheme(configDir);
      return sendJson(res, 200, { ok: true, version, config, css, stamps, port: server.address()?.port || null });
    }

    if (pathname === '/theme.css' || pathname === '/custom_theme.css') {
      const { css } = readTheme(configDir);
      const body = Buffer.from(css || '');
      res.writeHead(200, { ...corsHeaders(), 'Content-Type': 'text/css; charset=utf-8', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
      return res.end(method === 'HEAD' ? undefined : body);
    }

    if (pathname === '/api/events') {
      res.writeHead(200, {
        ...corsHeaders(),
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      const { version } = readTheme(configDir);
      lastVersion = version;
      res.write(`retry: 1000\n\nevent: theme\ndata: ${JSON.stringify({ version })}\n\n`);
      clients.add(res);
      ensurePolling();
      const heartbeat = setInterval(() => {
        try {
          res.write(': keep-alive\n\n');
        } catch {
          /* ignore */
        }
      }, 15000);
      if (heartbeat.unref) heartbeat.unref();
      req.on('close', () => {
        clearInterval(heartbeat);
        clients.delete(res);
      });
      return undefined;
    }

    if (pathname === '/we/scene.html' || pathname === '/we/webwallgl.js') {
      const isScene = pathname === '/we/scene.html';
      const file = findVendorFile(isScene ? 'scene.html' : 'webwallgl.global.min.js', isScene ? 'oct_scene.html' : 'oct_webwallgl.js');
      if (!file) return sendJson(res, 404, { ok: false, error: 'scene runtime not found' });
      return serveWallpaper(req, res, file, {
        cacheControl: 'public, max-age=3600',
        contentType: isScene ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8',
      });
    }

    if (pathname === '/api/local-assets' || pathname.startsWith('/api/local-assets/')) {
      return handleLocalAssets(req, res, method, pathname, configDir);
    }

    if (pathname === '/we/media' || pathname.startsWith('/we/media/') || pathname === '/we/preview' || pathname.startsWith('/we/preview/') || pathname === '/we/project' || pathname.startsWith('/we/project/')) {
      return handleWeRequest(req, res, method, pathname, configDir);
    }

    if (pathname.startsWith('/wallpapers/')) {
      let name;
      try {
        name = decodeURIComponent(pathname.slice('/wallpapers/'.length));
      } catch {
        return sendJson(res, 400, { ok: false, error: 'bad wallpaper name' });
      }
      if (!name || name.includes('/') || name.includes('\\') || name.includes('..') || name.includes('\0')) {
        return sendJson(res, 400, { ok: false, error: 'bad wallpaper name' });
      }
      const wallpapersDir = path.resolve(configDir, 'wallpapers');
      const file = path.resolve(wallpapersDir, name);
      if (!file.startsWith(wallpapersDir + path.sep)) return sendJson(res, 400, { ok: false, error: 'bad wallpaper name' });
      return serveWallpaper(req, res, file);
    }

    return sendJson(res, 404, { ok: false, error: 'not found' });
  }

  const server = http.createServer((req, res) => {
    try {
      handle(req, res);
    } catch (err) {
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: String(err && err.message ? err.message : err) });
      else res.destroy();
    }
  });
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000;
  server.on('clientError', (err, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
  });
  return server;
}

function startMediaServer(options = {}) {
  const port = options.port === undefined ? Number(process.env.OPENCODE_THEME_PORT) || DEFAULT_PORT : Number(options.port);
  const host = options.host || HOST;
  const server = createMediaServer(options);
  const state = { server, port, host, started: false };

  server.on('error', (err) => {
    if (options.onError) options.onError(err);
    if (err && err.code === 'EADDRINUSE' && !options.silent) {
      // Another instance/window is already serving; not fatal.
    } else if (!options.silent) {
      console.error('[opencode-theme] media server error:', err && err.message ? err.message : err);
    }
  });

  server.listen(port, host, () => {
    state.started = true;
    state.port = server.address()?.port || port;
    if (options.unref && server.unref) server.unref();
    if (options.onReady) options.onReady(state.port);
  });

  return state;
}

/**
 * Called from patched out/main/index.js at Electron startup.
 * Never throws: if the port is taken or anything fails, OpenCode still boots normally.
 */
function startInProcess() {
  try {
    const port = Number(process.env.OPENCODE_THEME_PORT) || DEFAULT_PORT;
    const configDir = getConfigDir();
    const state = startMediaServer({ configDir, port, host: HOST, silent: true, unref: true });
    state.server.on('error', () => {});
    return state;
  } catch {
    return null;
  }
}

module.exports = {
  DEFAULT_PORT,
  HOST,
  MIME,
  getMime,
  getConfigDir,
  createMediaServer,
  startMediaServer,
  startInProcess,
  readTheme,
  readWeIndex,
  getWeMaterialNames,
};

if (require.main === module) {
  const port = Number(process.argv[2]) || Number(process.env.OPENCODE_THEME_PORT) || DEFAULT_PORT;
  startMediaServer({ port, onReady: (p) => console.log(`[opencode-theme] media server http://127.0.0.1:${p}`) });
}
