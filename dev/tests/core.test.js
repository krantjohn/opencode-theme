'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { once } = require('node:events');

const ROOT = path.join(__dirname, '..', '..');
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-theme-test-'));
const configDir = path.join(tempRoot, 'config');
const resourcesDir = path.join(tempRoot, 'resources');
const fixtureDir = path.join(tempRoot, 'fixture-app');
const originalAsarPath = path.join(tempRoot, 'fixture-original.asar');

process.env.OPENCODE_THEME_CONFIG_DIR = configDir;
process.env.OPENCODE_THEME_RESOURCES = resourcesDir;

const engine = require('../../core/theme_engine.js');
const autoPatcher = require('../../core/auto_patcher.js');
const mediaServer = require('../../core/media_server.js');
const patchCore = require('../../core/patch_core.js');
const we = require('../../core/wallpaper_engine_bridge.js');
const studioServer = require('../../studio/server.js');

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lk3J7wAAAABJRU5ErkJggg==',
  'base64'
);

test.before(async () => {
  // Build a small synthetic OpenCode-like app.asar with one unpacked native module.
  fs.mkdirSync(path.join(fixtureDir, 'out', 'main'), { recursive: true });
  fs.mkdirSync(path.join(fixtureDir, 'out', 'preload'), { recursive: true });
  fs.mkdirSync(path.join(fixtureDir, 'out', 'renderer'), { recursive: true });
  fs.mkdirSync(path.join(fixtureDir, 'node_modules', 'ffi-rs'), { recursive: true });
  fs.writeFileSync(
    path.join(fixtureDir, 'package.json'),
    JSON.stringify({ name: '@opencode/desktop', version: '9.9.9-test', type: 'module', main: './out/main/index.js' })
  );
  fs.writeFileSync(path.join(fixtureDir, 'out', 'main', 'index.js'), 'import{app}from"electron";console.log("fixture main");\n');
  fs.writeFileSync(path.join(fixtureDir, 'out', 'preload', 'index.cjs'), 'let e=require("electron");console.log("fixture preload");\n');
  fs.writeFileSync(path.join(fixtureDir, 'out', 'renderer', 'index.html'), '<!doctype html><div id="root"></div>\n');
  fs.writeFileSync(path.join(fixtureDir, 'node_modules', 'ffi-rs', 'addon.node'), Buffer.from('native-addon-bytes'));

  const asar = await import('@electron/asar');
  await asar.createPackageWithOptions(fixtureDir, originalAsarPath, {
    unpack: '**/node_modules/ffi-rs/**',
  });

  fs.mkdirSync(resourcesDir, { recursive: true });
  fs.copyFileSync(originalAsarPath, path.join(resourcesDir, 'app.asar'));
  fs.cpSync(`${originalAsarPath}.unpacked`, path.join(resourcesDir, 'app.asar.unpacked'), { recursive: true });
});

test.after(() => {
  fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 120 });
  if (!process.env.OPENCODE_THEME_BUILD_DIR) {
    try {
      fs.rmSync(path.join(os.tmpdir(), 'opencode-theme-build'), { recursive: true, force: true, maxRetries: 3, retryDelay: 120 });
    } catch {
      /* ignore */
    }
  }
});

test('engine: config, CSS generation, slot and theme updates', () => {
  const config = engine.ensureConfigDir();
  assert.equal(config.active, true);
  const samples = engine.listWallpapers().map((w) => w.name);
  assert.ok(samples.includes('sakura-night.svg'));
  assert.equal(engine.listWallpapers().length, 4);
  assert.equal(config.schema, 3);
  assert.equal(config.slots.left.wallpaper, 'sakura-night.svg');
  assert.equal(config.slots.sidebar.wallpaper, null);
  assert.equal(config.slots.settings.wallpaper, null);
  assert.deepEqual(config.theme.effects, { petals: false, vignette: true });
  assert.equal(config.theme.performance.sceneDpr, 0);
  assert.equal(config.theme.glass.border, false);
  assert.equal(config.theme.glass.glow, false);
  assert.deepEqual(config.localization, { zh: true });
  assert.equal(require('../../package.json').version, engine.VERSION);
  assert.equal(engine.normalizeConfig({ schema: 3, localization: { zh: false } }).localization.zh, false);
  assert.equal(engine.setLocalization({ zh: false }).localization.zh, false);
  assert.equal(engine.setLocalization({ zh: true }).localization.zh, true);

  // Legacy schema 1/2 configs keep the main wallpaper but drop extra per-slot sample images and old blurry/laggy scene settings.
  const migrated = engine.normalizeConfig({
    schema: 1,
    slots: {
      left: { wallpaper: 'aurora.svg' },
      sidebar: { wallpaper: 'starry-sky.svg' },
      settings: { wallpaper: 'sakura-night.svg' },
    },
    theme: { performance: { sceneFps: 45, sceneDpr: 1, sceneQuality: 'high' } },
  });
  assert.equal(migrated.schema, 3);
  assert.equal(migrated.slots.left.wallpaper, 'aurora.svg');
  assert.equal(migrated.slots.sidebar.wallpaper, null);
  assert.equal(migrated.slots.settings.wallpaper, null);
  assert.deepEqual(migrated.theme.performance, { sceneFps: 30, sceneDpr: 0, sceneQuality: 'balanced' }, 'legacy scene settings migrate to 30fps + auto DPR');
  const migrated2 = engine.normalizeConfig({ schema: 2, theme: { performance: { sceneFps: 45, sceneDpr: 1, sceneQuality: 'balanced' } }, slots: { left: { wallpaper: 'aurora.svg' } } });
  assert.equal(migrated2.theme.performance.sceneDpr, 0);
  assert.equal(migrated2.theme.performance.sceneFps, 30);
  // Schema 3 keeps explicit user performance choices.
  const kept = engine.normalizeConfig({ schema: 3, theme: { performance: { sceneFps: 60, sceneDpr: 1.25, sceneQuality: 'high' } } });
  assert.deepEqual(kept.theme.performance, { sceneFps: 60, sceneDpr: 1.25, sceneQuality: 'high' });

  let css = engine.generateCss(config);
  assert.match(css, /\.oct-global-layer/);
  assert.match(css, /html\[data-oct-global="1"\] #root/);
  assert.match(css, /html\[data-oct-global="1"\] \[data-slot="vertical-tabs-mount"\]/);
  assert.match(css, /aside#vertical-tabs-sidebar \{ width: 204px !important; --sidebar-peek-width: 204px !important; \}/);
  assert.match(css, /backdrop-filter: blur\(var\(--oct-glass-blur\)\) saturate\(1\.45\)/);
  assert.match(css, /\[data-slot="titlebar-tabs-fade-left"\]/);
  assert.match(css, /header\[data-slot="titlebar-v2"\] \[data-slot="titlebar-tab-item"\]/);
  assert.match(css, /\.session-header-fade \{ background-image: none !important; background-color: transparent !important; \}/);
  // glass.blur = 0 must not emit any backdrop-filter (blur(0px) still forces expensive backdrop readback over video).
  const zeroBlur = engine.setTheme({ glass: { enabled: true, blur: 0 } });
  const zeroCss = engine.generateCss(zeroBlur);
  assert.match(zeroCss, /--oct-glass-blur: 0px/);
  assert.doesNotMatch(zeroCss, /backdrop-filter: blur/);
  assert.match(zeroCss, /form\[data-component="composer"\]/);
  const blurred = engine.setTheme({ glass: { enabled: true, blur: 12 } });
  assert.match(engine.generateCss(blurred), /backdrop-filter: blur\(var\(--oct-glass-blur\)\)/);
  engine.setTheme({ glass: { enabled: true, blur: 20 } });
  css = engine.generateCss(engine.loadConfig());
  assert.match(css, /left: var\(--oct-il, 0%\) !important/);
  assert.match(css, /\.oct-layer > iframe/);
  assert.match(css, /--oct-sidebar-opacity/);
  // ensureConfigDir refreshes a stale custom_theme.css even when config.json is unchanged.
  fs.writeFileSync(engine.getCssPath(), '/* stale css */');
  engine.ensureConfigDir();
  assert.match(fs.readFileSync(engine.getCssPath(), 'utf8'), /--tab-base: transparent !important/);
  assert.match(fs.readFileSync(engine.getCssPath(), 'utf8'), /settings-tab-header/);
  assert.match(css, /header\[data-slot="titlebar-v2"\][\s\S]*?background: transparent !important;[\s\S]*?backdrop-filter: none !important;/);
  assert.match(css, /main \.pointer-events-auto\.bg-v2-background-bg-base/);
  assert.match(css, /\[data-slot="vertical-tabs-mount"\] \[data-titlebar-tab\][\s\S]*?--tab-base: transparent !important;/);
  assert.match(css, /\[data-slot="vertical-tabs-mount"\] \[data-titlebar-tab-action\]\[data-state="pressed"\]/);
  assert.match(css, /\[data-testid="settings-screen"\] \.settings-tab-header/);
  assert.match(css, /\[data-testid="settings-screen"\] \.bg-v2-background-bg-base/);
  assert.match(css, /settings-tab-header::before/);
  assert.match(css, /interface-mode-option/);
  assert.match(css, /data-slot="automations-panel"/);
  assert.match(css, /data-component="home-session-search-panel"/);
  assert.match(css, /home-session-group-header/);
  assert.match(css, /\[data-home-row\]/);
  assert.match(css, /home-session-search-field/);
  assert.match(css, /markdown-table/);
  assert.match(css, /pre\.highlights/);
  assert.match(css, /data-scope="apply-patch"/);
  assert.match(css, /user-message-text/);
  assert.match(css, /linear-gradient\(135deg, rgba\(32, 30, 56/);
  assert.doesNotMatch(css, /oct-petals-fall/);
  assert.match(css, /radial-gradient\(ellipse at center/);

  let next = engine.setSlot('left', { dim: 0.77, opacity: 0.5, fit: 'contain', position: 'top left', offsetX: 12, offsetY: -18, blur: 12, enabled: true });
  assert.equal(next.slots.left.dim, 0.77);
  assert.equal(next.slots.left.fit, 'contain');
  assert.equal(next.slots.left.position, 'top left');
  assert.equal(next.slots.left.offsetX, 12);
  assert.equal(next.slots.left.offsetY, -18);
  assert.equal(next.slots.left.blur, 12);
  const clampedOffset = engine.setSlot('left', { offsetX: 999, offsetY: -999 });
  assert.equal(clampedOffset.slots.left.offsetX, 50);
  assert.equal(clampedOffset.slots.left.offsetY, -50);
  css = engine.generateCss(next);
  assert.match(css, /--oct-glass-blur/);

  next = engine.setTheme({ accent: '#00ffcc', glass: { blur: 30, enabled: false }, radius: 22, font: { enabled: true, family: 'Test Font' } });
  assert.equal(next.theme.accent, '#00ffcc');
  assert.equal(next.theme.glass.blur, 30);
  assert.equal(next.theme.glass.enabled, false);
  assert.equal(next.theme.radius, 22);
  css = engine.generateCss(next);
  assert.match(css, /--oct-accent: #00ffcc/);
  assert.match(css, /font-family: Test Font/);
  assert.doesNotMatch(css, /backdrop-filter: blur/);

  let fx = engine.setTheme({ effects: { petals: true, vignette: false } });
  assert.deepEqual(fx.theme.effects, { petals: true, vignette: false });
  css = engine.generateCss(fx);
  assert.match(css, /@keyframes oct-petals-fall/);
  assert.match(css, /\.oct-layer::before/);
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.doesNotMatch(css, /radial-gradient\(ellipse at center/);
  fx = engine.setTheme({ 'effects.petals': 'false', 'effects.vignette': 'true' });
  assert.deepEqual(fx.theme.effects, { petals: false, vignette: true });
  css = engine.generateCss(fx);
  assert.doesNotMatch(css, /oct-petals-fall/);
  assert.match(css, /radial-gradient\(ellipse at center/);

  assert.throws(() => engine.setSlot('nope', { dim: 0.2 }), /未知槽位/);
  assert.throws(() => engine.setSlot('left', { wallpaper: 'missing.png' }), /壁纸库中没有/);
  // invalid values are clamped / rejected by normalization
  const clamped = engine.setTheme({ accent: 'not-a-color', radius: 999 });
  assert.equal(clamped.theme.accent, '#ff7eb6');
  assert.equal(clamped.theme.radius, 32);
  engine.setTheme({ accent: '#ff7eb6', radius: 16, glass: { enabled: true, blur: 20 }, effects: { petals: false, vignette: true } });
  engine.setSlot('left', { offsetX: 0, offsetY: 0, blur: 0, fit: 'cover', position: 'center center', opacity: 1, dim: 0.35 });
});

test('engine: wallpaper import, clear and delete', async () => {
  const src = path.join(tempRoot, 'my wallpaper.png');
  fs.writeFileSync(src, PNG_1X1);
  const name = engine.importWallpaperFromFile(src);
  assert.equal(name, 'my_wallpaper.png');
  assert.ok(fs.existsSync(path.join(engine.getWallpapersDir(), name)));
  assert.throws(() => engine.importWallpaperFromFile(path.join(tempRoot, 'nope.png')), /不存在/);

  let config = engine.setSlot('bottom', { wallpaper: name, dim: 0.2 });
  assert.equal(config.slots.bottom.wallpaper, name);
  const removed = engine.removeWallpaper(name);
  assert.equal(removed.removed, name);
  assert.equal(removed.config.slots.bottom.wallpaper, null);
  assert.equal(fs.existsSync(path.join(engine.getWallpapersDir(), name)), false);

  await assert.rejects(() => engine.importWallpaperFromUrl('ftp://example.com/a.png'), /http/);
});

test('engine: presets save, apply, export and import with wallpapers', () => {
  const config = engine.setSlot('left', { dim: 0.66, wallpaper: 'cyber-neon.svg', position: 'bottom right' });
  assert.equal(config.slots.left.wallpaper, 'cyber-neon.svg');
  engine.setTheme({ effects: { petals: true, vignette: false } });
  const saved = engine.savePreset('测试预设 A');
  assert.equal(saved.name, '测试预设 A');
  const list = engine.listPresets();
  assert.ok(list.some((p) => p.name === '测试预设 A'));

  engine.setSlot('left', { dim: 0.1, wallpaper: 'aurora.svg' });
  engine.setTheme({ effects: { petals: false, vignette: true } });
  const applied = engine.applyPreset('测试预设 A');
  assert.equal(applied.slots.left.dim, 0.66);
  assert.equal(applied.slots.left.wallpaper, 'cyber-neon.svg');
  assert.equal(applied.slots.left.position, 'bottom right');
  assert.deepEqual(applied.theme.effects, { petals: true, vignette: false });

  const bundle = engine.exportPreset('测试预设 A');
  assert.equal(bundle.format, 'opencode-theme-bundle');
  assert.ok(bundle.wallpapers['cyber-neon.svg']);
  assert.ok(Buffer.from(bundle.wallpapers['cyber-neon.svg'], 'base64').toString('utf8').includes('<svg'));

  fs.unlinkSync(path.join(engine.getWallpapersDir(), 'cyber-neon.svg'));
  const imported = engine.importPreset(bundle, { name: '导入预设' });
  assert.equal(imported.slots.left.wallpaper, 'cyber-neon.svg');
  assert.ok(fs.existsSync(path.join(engine.getWallpapersDir(), 'cyber-neon.svg')));
  assert.ok(engine.listPresets().some((p) => p.name === '导入预设'));
  assert.throws(() => engine.importPreset({ format: 'other' }), /不是 opencode-theme 预设/);

  engine.deletePreset('导入预设');
  assert.ok(!engine.listPresets().some((p) => p.name === '导入预设'));
  engine.applyPreset('测试预设 A');
  engine.setTheme({ effects: { petals: false, vignette: true } });
});

test('engine: native Wallpaper Engine slot refs, scene performance config and CSS', () => {
  const cfg = engine.setSlot('left', {
    we: { id: '123456', title: 'Test Scene', kind: 'scene', stamp: '100-200', preview: true },
    enabled: true,
  });
  assert.equal(cfg.slots.left.wallpaper, null);
  assert.equal(cfg.slots.left.we.id, '123456');
  assert.equal(cfg.slots.left.we.kind, 'scene');
  assert.match(engine.generateCss(cfg), /\.oct-global-layer/);
  assert.match(engine.generateCss(cfg), /html\[data-oct-global="1"\] #root/);
  assert.match(engine.generateCss(cfg), /\.oct-layer > iframe/);
  const summary = engine.slotSummary(cfg).find((s) => s.slot === 'left');
  assert.equal(summary.hasWallpaper, true);
  assert.equal(summary.we.id, '123456');
  assert.throws(() => engine.setSlot('left', { we: { id: '../bad' } }), /无效的 Wallpaper Engine 引用/);

  const perf = engine.setTheme({ performance: { sceneFps: 24, sceneDpr: 1.25, sceneQuality: 'low' } });
  assert.deepEqual(perf.theme.performance, { sceneFps: 24, sceneDpr: 1.25, sceneQuality: 'low' });
  const autoDpr = engine.setTheme({ performance: { sceneDpr: 0 } });
  assert.equal(autoDpr.theme.performance.sceneDpr, 0, '0 means auto DPR');
  const clamped = engine.setTheme({ performance: { sceneFps: 200, sceneDpr: 9, sceneQuality: 'ultra' } });
  assert.deepEqual(clamped.theme.performance, { sceneFps: 60, sceneDpr: 2, sceneQuality: 'balanced' });
  const dotted = engine.setTheme({ 'performance.sceneFps': '45', 'performance.sceneQuality': 'balanced' });
  assert.equal(dotted.theme.performance.sceneFps, 45);
  assert.equal(dotted.theme.performance.sceneQuality, 'balanced');

  const lib = engine.setSlot('left', { wallpaper: 'cyber-neon.svg' });
  assert.equal(lib.slots.left.we, null);
  assert.equal(lib.slots.left.wallpaper, 'cyber-neon.svg');
  const we2 = engine.setSlot('left', { we: { id: '777', title: 'Video', kind: 'video', stamp: '1-2', preview: true } });
  assert.equal(we2.slots.left.wallpaper, null);
  const cleared = engine.clearSlot('left');
  assert.equal(cleared.slots.left.we, null);
  assert.equal(cleared.slots.left.wallpaper, null);
  engine.setSlot('left', { wallpaper: 'cyber-neon.svg', enabled: true });
  engine.setTheme({ performance: { sceneFps: 30, sceneDpr: 0, sceneQuality: 'balanced' } });
});

test('media server: theme API, SSE, Range 206 streaming and path guards', async () => {
  const state = mediaServer.startMediaServer({ configDir, port: 0, silent: true });
  if (!state.server.listening) await once(state.server, 'listening');
  const port = state.server.address().port;
  const base = `http://127.0.0.1:${port}`;
  try {
    const health = await fetch(`${base}/health`);
    assert.equal(health.status, 200);
    assert.equal(await health.text(), 'OK');
    assert.equal(health.headers.get('access-control-allow-origin'), '*');

    const theme = await (await fetch(`${base}/api/theme`)).json();
    assert.equal(theme.ok, true);
    assert.equal(theme.config.slots.left.wallpaper, 'cyber-neon.svg');
    assert.match(theme.css, /\.oct-global-layer/);
    assert.match(theme.css, /html\[data-oct-global="1"\] #root/);
    assert.match(theme.css, /\[data-slot="vertical-tabs-mount"\]/);
    assert.equal(theme.config.theme.performance.sceneDpr, 0);
    assert.ok(theme.version);
    assert.ok(theme.stamps && typeof theme.stamps === 'object');
    assert.ok(theme.stamps['sakura-night.svg']);

    const css = await fetch(`${base}/theme.css`);
    assert.equal(css.status, 200);
    assert.match(css.headers.get('content-type'), /text\/css/);
    assert.match(await css.text(), /OPENCODE THEME/);

    const head = await fetch(`${base}/wallpapers/sakura-night.svg`, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('accept-ranges'), 'bytes');
    const size = Number(head.headers.get('content-length'));
    assert.ok(size > 1000);

    const part = await fetch(`${base}/wallpapers/sakura-night.svg`, { headers: { Range: 'bytes=0-9' } });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get('content-range'), `bytes 0-9/${size}`);
    assert.equal(part.headers.get('content-length'), '10');
    assert.equal((await part.arrayBuffer()).byteLength, 10);

    const suffix = await fetch(`${base}/wallpapers/sakura-night.svg`, { headers: { Range: 'bytes=-16' } });
    assert.equal(suffix.status, 206);
    assert.equal((await suffix.arrayBuffer()).byteLength, 16);

    const open = await fetch(`${base}/wallpapers/sakura-night.svg`, { headers: { Range: `bytes=${size - 5}-` } });
    assert.equal(open.status, 206);
    assert.equal(open.headers.get('content-range'), `bytes ${size - 5}-${size - 1}/${size}`);

    const bad = await fetch(`${base}/wallpapers/sakura-night.svg`, { headers: { Range: `bytes=${size + 100}-` } });
    assert.equal(bad.status, 416);
    assert.equal(bad.headers.get('content-range'), `bytes */${size}`);

    const traversal = await fetch(`${base}/wallpapers/..%2Fconfig.json`);
    assert.equal(traversal.status, 400);
    const missing = await fetch(`${base}/wallpapers/missing.png`);
    assert.equal(missing.status, 404);

    // Wallpaper overwrite with the same name must change stamps/version and push an SSE event.
    const stampFile = path.join(engine.getWallpapersDir(), 'stamp-test.png');
    fs.writeFileSync(stampFile, PNG_1X1);
    let controller = null;
    try {
      const themed = await (await fetch(`${base}/api/theme`)).json();
      assert.ok(themed.stamps['stamp-test.png']);
      assert.notEqual(themed.version, theme.version);

      controller = new AbortController();
      const sse = await fetch(`${base}/api/events`, { signal: controller.signal });
      assert.equal(sse.status, 200);
      assert.match(sse.headers.get('content-type'), /text\/event-stream/);
      const reader = sse.body.getReader();
      const readNext = () =>
        new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('SSE timeout')), 4000);
          reader.read().then(
            (chunk) => {
              clearTimeout(timer);
              resolve(chunk);
            },
            (err) => {
              clearTimeout(timer);
              reject(err);
            }
          );
        });
      const first = await readNext();
      const text = Buffer.from(first.value).toString('utf8');
      assert.match(text, /event: theme/);

      fs.writeFileSync(stampFile, Buffer.concat([PNG_1X1, Buffer.from('extra-bytes')]));
      const updated = await (await fetch(`${base}/api/theme`)).json();
      assert.notEqual(updated.stamps['stamp-test.png'], themed.stamps['stamp-test.png']);
      assert.notEqual(updated.version, themed.version);
      const next = await readNext();
      assert.equal(next.done, false);
      const eventText = Buffer.from(next.value).toString('utf8');
      assert.match(eventText, /event: theme/);
      assert.ok(eventText.includes(updated.version), 'SSE event carries the new theme version');
    } finally {
      if (controller) controller.abort();
      fs.rmSync(stampFile, { force: true });
    }
  } finally {
    await new Promise((resolve) => state.server.close(resolve));
  }
});

test('auto patcher: backup, inject, preserve unpacked files, idempotent reapply, update refresh, restore', async () => {
  let status = autoPatcher.getPatchStatus();
  assert.equal(status.found, true);
  assert.equal(status.installed, false);
  assert.equal(status.backupExists, false);
  assert.equal(status.appVersion, '9.9.9-test');

  const originalBytes = fs.readFileSync(originalAsarPath);
  const res = await autoPatcher.patchApp();
  assert.equal(res.ok, true);
  assert.equal(res.backupCreated, true);
  assert.equal(res.injectorVersion, engine.VERSION);
  assert.ok(fs.existsSync(path.join(resourcesDir, 'app.asar.orig.bak')));
  assert.ok(fs.readFileSync(path.join(resourcesDir, 'app.asar.orig.bak')).equals(originalBytes));
  assert.equal(fs.existsSync(path.join(engine.getBuildDir(), 'patched')), false, 'temp patched archive cleaned up');
  assert.equal(fs.existsSync(path.join(engine.getBuildDir(), 'app')), false, 'temp extracted app cleaned up');

  status = autoPatcher.getPatchStatus();
  assert.equal(status.installed, true);
  assert.equal(status.backupExists, true);
  assert.equal(status.backupPatched, false);

  const asarPath = path.join(resourcesDir, 'app.asar');
  const header = autoPatcher.readAsarHeader(asarPath);
  const counts = autoPatcher.countAsarEntries(header.header);
  assert.ok(counts.unpacked >= 1, 'unpacked file flag preserved');
  const unpackedAddon = path.join(resourcesDir, 'app.asar.unpacked', 'node_modules', 'ffi-rs', 'addon.node');
  assert.equal(fs.readFileSync(unpackedAddon, 'utf8'), 'native-addon-bytes');

  const main = autoPatcher.readAsarFile(asarPath, 'out/main/index.js').toString('utf8');
  assert.ok(main.startsWith(autoPatcher.MAIN_MARKER));
  assert.ok(main.includes('startInProcess'));
  assert.ok(main.includes('enable-gpu-rasterization'));
  assert.ok(main.includes('fixture main'));
  const preload = autoPatcher.readAsarFile(asarPath, 'out/preload/index.cjs').toString('utf8');
  assert.ok(preload.includes(autoPatcher.PRELOAD_START));
  assert.ok(preload.includes('fixture preload'));
  assert.ok(preload.trimEnd().endsWith(autoPatcher.PRELOAD_END));
  const serverSrc = autoPatcher.readAsarFile(asarPath, 'out/main/media_server.cjs').toString('utf8');
  assert.ok(serverSrc.includes('function startInProcess'));
  assert.ok(!serverSrc.includes("require('@electron/asar')"));
  const sceneHtml = autoPatcher.readAsarFile(asarPath, 'out/main/oct_scene.html').toString('utf8');
  assert.ok(sceneHtml.includes('WebWallGL'));
  assert.ok(sceneHtml.includes('oct-scene-cmd'));
  const webwall = autoPatcher.readAsarFile(asarPath, 'out/main/oct_webwallgl.js');
  assert.ok(webwall.length > 100000, 'webwallgl runtime bundled into asar');

  // Idempotent re-patch must not duplicate markers and must keep backup intact.
  const res2 = await autoPatcher.patchApp();
  assert.equal(res2.backupCreated, false);
  assert.equal(res2.backupRefreshed, false);
  const main2 = autoPatcher.readAsarFile(asarPath, 'out/main/index.js').toString('utf8');
  assert.equal(main2.split(autoPatcher.MAIN_MARKER).length - 1, 1);
  const preload2 = autoPatcher.readAsarFile(asarPath, 'out/preload/index.cjs').toString('utf8');
  assert.equal(preload2.split(autoPatcher.PRELOAD_START).length - 1, 1);
  assert.ok(fs.readFileSync(path.join(resourcesDir, 'app.asar.orig.bak')).equals(originalBytes));
  assert.equal(fs.existsSync(path.join(engine.getBuildDir(), 'patched')), false, 'temp patched archive cleaned up on reapply');

  // Simulate an official OpenCode update overwriting app.asar with an unpatched archive.
  fs.copyFileSync(originalAsarPath, asarPath);
  const future = new Date(Date.now() + 60000);
  fs.utimesSync(asarPath, future, future);
  assert.equal(autoPatcher.isAsarPatched(asarPath), false);
  const res3 = await autoPatcher.patchApp();
  assert.equal(res3.backupRefreshed, true);
  assert.equal(res3.updateDetected, true);
  assert.equal(autoPatcher.isAsarPatched(asarPath), true);
  assert.equal(fs.existsSync(path.join(engine.getBuildDir(), 'patched')), false, 'temp patched archive cleaned up after update');

  // Restore original.
  const restored = await autoPatcher.restoreOriginal();
  assert.equal(restored.installed, false);
  assert.ok(fs.readFileSync(asarPath).equals(originalBytes));
  assert.equal(autoPatcher.isAsarPatched(asarPath), false);
  assert.equal(fs.existsSync(autoPatcher.getPatchStatePath()), false);
});

test('preload injector source: sandbox-safe fullscreen wallpaper layer', () => {
  const src = fs.readFileSync(path.join(ROOT, 'core', 'preload_inject.js'), 'utf8');
  assert.ok(src.includes(autoPatcher.PRELOAD_START));
  assert.ok(src.includes(autoPatcher.PRELOAD_END));
  assert.ok(src.includes('http://127.0.0.1:8325'));
  assert.ok(!/require\(['"]fs['"]\)/.test(src));
  assert.ok(!/require\(['"]path['"]\)/.test(src));
  assert.ok(src.includes('oct-global-layer'));
  assert.ok(src.includes("setAttribute('data-oct-global', '1')"));
  assert.ok(src.includes('data-oct-global'));
  assert.ok(src.includes("getElementById('root')"));
  assert.ok(src.includes('--oct-il'));
  assert.ok(src.includes('--oct-it'));
  assert.ok(src.includes('--oct-iw'));
  assert.ok(src.includes('--oct-ih'));
  assert.ok(src.includes('--oct-dim'));
  assert.ok(src.includes('offsetX'));
  assert.ok(src.includes('offsetY'));
  assert.ok(src.includes('sceneDpr'));
  assert.ok(src.includes("'auto'"));
  assert.ok(src.includes('EventSource'));
  assert.ok(src.includes('visibilitychange'));
  assert.ok(src.includes('pauseLayer'));
  assert.ok(src.includes('resumeLayer'));
  assert.ok(src.includes('stamps'));
  assert.ok(src.includes('?v='));
  assert.ok(src.includes('wallpaperStamp'));
  assert.ok(src.includes('weStamp'));
  assert.ok(src.includes('__octStyleSig'));
  assert.ok(src.includes('/we/scene.html'));
  assert.ok(src.includes('/we/media/'));
  assert.ok(src.includes('/we/preview/'));
  assert.ok(src.includes('oct-scene-cmd'));
  assert.ok(src.includes('localAssets=lazy'));
  assert.ok(src.includes("removeAttribute('src')"));
  assert.ok(src.includes('disableRemotePlayback'));
  assert.ok(src.includes("document.visibilityState === 'hidden'"));
  assert.ok(src.includes('!state.es || !state.connected'));
  // Optional Chinese localization for settings: dictionary + live toggle + microtask scanning.
  assert.ok(src.includes('var ZH_DICT = '));
  assert.ok(src.includes('标题生成模型'));
  assert.ok(src.includes('settings-screen'));
  assert.ok(src.includes('applyLocalization'));
  assert.ok(src.includes('translateTextNode'));
  assert.ok(src.includes('MutationObserver'));
  assert.ok(src.includes('queueMicrotask'));
  assert.ok(src.includes('localization.zh === false'));
  // The source itself must parse as a standalone script.
  assert.doesNotThrow(() => new Function(src));
});

test('patch core: port probing and full status (with fake resources)', async () => {
  const state = mediaServer.startMediaServer({ configDir, port: 0, silent: true });
  if (!state.server.listening) await once(state.server, 'listening');
  const port = state.server.address().port;
  try {
    assert.equal(await patchCore.probePort(port), true);
    assert.equal(await patchCore.probePort(1), false);
  } finally {
    await new Promise((resolve) => state.server.close(resolve));
  }
  const status = await patchCore.getFullStatus();
  assert.equal(status.injectorVersion, engine.VERSION);
  assert.equal(status.patch.found, true);
  assert.equal(status.patch.resourcesDir, resourcesDir);
  assert.equal(status.slots.length, 5);
  assert.ok(status.ports && typeof status.ports.mediaOnline === 'boolean');
});

test('wallpaper engine bridge returns a stable listing shape', async () => {
  const listing = await we.listWallpaperEngineWallpapers();
  assert.equal(listing.appId, '431960');
  assert.equal(typeof listing.available, 'boolean');
  assert.ok(Array.isArray(listing.items));
  await assert.rejects(() => we.swapWallpaperFromWE('left', 'definitely-not-installed'), /未找到/);
});

test('wallpaper engine bridge: TTL cache, force refresh and fake Steam library', async () => {
  const fakeSteam = path.join(tempRoot, 'fake-steam');
  const content = path.join(fakeSteam, 'steamapps', 'workshop', 'content', '431960');
  const videoDir = path.join(content, '123456');
  const sceneDir = path.join(content, '777');
  fs.mkdirSync(videoDir, { recursive: true });
  fs.mkdirSync(sceneDir, { recursive: true });
  fs.writeFileSync(
    path.join(videoDir, 'project.json'),
    JSON.stringify({ workshopid: '123456', title: 'Fake Video', type: 'video', file: 'video.mp4', preview: 'preview.jpg', tags: ['anime'] })
  );
  fs.writeFileSync(path.join(videoDir, 'video.mp4'), Buffer.from('fake-mp4-bytes'));
  fs.writeFileSync(path.join(videoDir, 'preview.jpg'), PNG_1X1);
  fs.writeFileSync(
    path.join(sceneDir, 'project.json'),
    JSON.stringify({ workshopid: '777', title: 'Fake Scene', type: 'scene', file: 'scene.json', preview: 'preview.png', tags: ['scene'] })
  );
  fs.writeFileSync(path.join(sceneDir, 'preview.png'), PNG_1X1);
  fs.writeFileSync(path.join(sceneDir, 'scene.pkg'), Buffer.from('FAKE-PKG-SCENE-DATA-'.repeat(64)));
  // Fake WE install assets for /api/local-assets.
  const fakeAssets = path.join(fakeSteam, 'steamapps', 'common', 'wallpaper_engine', 'assets');
  fs.mkdirSync(path.join(fakeAssets, 'materials', 'util'), { recursive: true });
  fs.mkdirSync(path.join(fakeAssets, 'shaders'), { recursive: true });
  fs.writeFileSync(path.join(fakeAssets, 'materials', 'util', 'a.tex'), Buffer.from('TEXDATA'));
  fs.writeFileSync(path.join(fakeAssets, 'shaders', 'common.h'), '// header');
  // Duplicate library entry with different casing must not duplicate items on Windows.
  fs.writeFileSync(
    path.join(fakeSteam, 'steamapps', 'libraryfolders.vdf'),
    `"libraryfolders" { "0" { "path" "${fakeSteam.replace(/\\/g, '\\\\')}" } }`
  );

  const prevSteam = process.env.STEAM_PATH;
  process.env.STEAM_PATH = fakeSteam;
  we.clearWeCache();
  try {
    const listing = await we.listWallpaperEngineWallpapers();
    assert.equal(listing.available, true);
    assert.equal(listing.count, 2);
    if (process.platform === 'win32') assert.equal(listing.libraries.length, 1, 'libraries deduped case-insensitively');
    const video = listing.items.find((x) => x.id === '123456');
    const scene = listing.items.find((x) => x.id === '777');
    assert.equal(video.kind, 'video');
    assert.equal(scene.kind, 'scene');
    assert.equal(scene.supported, true);
    assert.deepEqual(video.tags, ['anime']);
    assert.ok(video.addedAt > 0, 'workshop item exposes download timestamp');
    assert.ok(video.size > 0, 'workshop item exposes source size');

    // Scene item binds natively without copying huge workshop files into the wallpaper library.
    const wallpapersBefore = fs.readdirSync(engine.getWallpapersDir()).sort();
    const swapped = await we.swapWallpaperFromWE('left', '777');
    assert.equal(swapped.slots.left.wallpaper, null);
    assert.equal(swapped.slots.left.we.id, '777');
    assert.equal(swapped.slots.left.we.kind, 'scene');
    assert.equal(swapped.__we.kind, 'scene');
    assert.deepEqual(fs.readdirSync(engine.getWallpapersDir()).sort(), wallpapersBefore, 'no file copied for WE scene');
    const weIndex = JSON.parse(fs.readFileSync(path.join(configDir, 'we_index.json'), 'utf8'));
    assert.equal(weIndex.items['777'].scenePkg, path.join(sceneDir, 'scene.pkg'));
    assert.ok(weIndex.assetsDir, 'WE assets dir discovered');
    // Restore the default left slot so later tests still see the seeded wallpaper.
    engine.setSlot('left', { wallpaper: 'cyber-neon.svg', enabled: true });

    fs.writeFileSync(
      path.join(videoDir, 'project.json'),
      JSON.stringify({ workshopid: '123456', title: 'Updated Title', type: 'video', file: 'video.mp4', preview: 'preview.jpg', tags: ['anime'] })
    );
    const cached = await we.listWallpaperEngineWallpapers();
    assert.equal(cached.items.find((x) => x.id === '123456').title, 'Fake Video', 'cached within TTL');
    const refreshed = await we.listWallpaperEngineWallpapers({ force: true });
    assert.equal(refreshed.items.find((x) => x.id === '123456').title, 'Updated Title');
    assert.equal(we.findWorkshopItem('123456', { force: true }).kind, 'video');
  } finally {
    if (prevSteam === undefined) delete process.env.STEAM_PATH;
    else process.env.STEAM_PATH = prevSteam;
    we.clearWeCache();
  }
});

test('media server: Wallpaper Engine media streaming, scene runtime, project files and local assets', async () => {
  const state = mediaServer.startMediaServer({ configDir, port: 0, silent: true });
  if (!state.server.listening) await once(state.server, 'listening');
  const port = state.server.address().port;
  const base = `http://127.0.0.1:${port}`;
  try {
    const theme = await (await fetch(`${base}/api/theme`)).json();
    assert.ok(theme.stamps['we:123456']);
    assert.ok(theme.stamps['we:777']);
    assert.equal(theme.config.slots.left.wallpaper, 'cyber-neon.svg');

    const sceneHtml = await fetch(`${base}/we/scene.html`);
    assert.equal(sceneHtml.status, 200);
    assert.match(await sceneHtml.text(), /WebWallGL/);
    const webwall = await fetch(`${base}/we/webwallgl.js`);
    assert.equal(webwall.status, 200);
    assert.match(webwall.headers.get('content-type'), /javascript/);
    assert.ok((await webwall.arrayBuffer()).byteLength > 100000);

    const video = await fetch(`${base}/we/media/123456`, { headers: { Range: 'bytes=0-9' } });
    assert.equal(video.status, 206);
    assert.equal(video.headers.get('content-range'), 'bytes 0-9/14');
    assert.equal((await video.arrayBuffer()).byteLength, 10);
    const preview = await fetch(`${base}/we/preview/777`);
    assert.equal(preview.status, 200);
    assert.ok(Buffer.from(await preview.arrayBuffer()).equals(PNG_1X1));

    const project = await fetch(`${base}/we/project/777/project.json`);
    assert.equal(project.status, 200);
    assert.equal((await project.json()).title, 'Fake Scene');
    const pkg = await fetch(`${base}/we/project/777/scene.pkg`, { headers: { Range: 'bytes=0-15' } });
    assert.equal(pkg.status, 206);
    assert.equal((await pkg.arrayBuffer()).byteLength, 16);
    const traversal = await fetch(`${base}/we/project/777/..%2F..%2F..%2Fproject.json`);
    assert.equal(traversal.status, 400);
    const missing = await fetch(`${base}/we/media/missing`);
    assert.equal(missing.status, 404);

    const localRoot = await (await fetch(`${base}/api/local-assets`)).json();
    assert.equal(localRoot.ok, true);
    assert.deepEqual(localRoot.roots, [{ id: 'we' }]);
    const mats = await (await fetch(`${base}/api/local-assets/we/materials/index.json`)).json();
    assert.deepEqual(mats.names, ['util/a']);
    const tex = await fetch(`${base}/api/local-assets/we/materials/util/a.tex`);
    assert.equal(tex.status, 200);
    assert.equal(await tex.text(), 'TEXDATA');
    const header = await fetch(`${base}/api/local-assets/we/shaders/common.h`);
    assert.equal(await header.text(), '// header');
    const badAsset = await fetch(`${base}/api/local-assets/we/..%2Fsecret.txt`);
    assert.equal(badAsset.status, 400);
  } finally {
    await new Promise((resolve) => state.server.close(resolve));
  }
});

test('studio server: static UI, theme/slot APIs, uploads, presets, Wallpaper Engine endpoint', async () => {
  const server = studioServer.createStudioServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  try {
    const page = await fetch(`${base}/`);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /OpenCode Theme Studio/);
    assert.match(html, /data-page="home"/);
    assert.match(html, /data-page="wallpapers"/);
    assert.match(html, /data-page="presets"/);
    assert.match(html, /id="page-home"/);
    assert.match(html, /id="previewWindow"/);
    assert.match(html, /id="page-wallpapers"/);
    assert.match(html, /id="weGrid"/);
    assert.match(html, /id="wallpaperGrid"/);
    assert.match(html, /id="page-presets"/);
    assert.match(html, /id="presetList"/);
    assert.match(html, /id="slotDim"/);
    assert.match(html, /id="slotOffsetX"/);
    assert.match(html, /id="slotOffsetY"/);
    assert.match(html, /亮度遮罩/);
    assert.match(html, /左右位置/);
    assert.match(html, /上下位置/);
    assert.match(html, /id="sceneFps"/);
    assert.match(html, /id="sceneDpr"/);
    assert.match(html, /<option value="0">自动（高清）<\/option>/);
    assert.match(html, /id="sceneQuality"/);
    assert.match(html, /id="pvStage"/);
    assert.match(html, /id="wpCategory"/);
    assert.match(html, /id="wpSort"/);
    assert.match(html, /id="btnApply"/);
    assert.match(html, /id="btnDiscard"/);
    assert.match(html, /id="dirtyBadge"/);
    assert.match(html, /id="radius"/);
    assert.match(html, /id="fontEnabled"/);
    assert.doesNotMatch(html, /id="glassBorder"|id="glassGlow"/);
    assert.match(html, /class="home-layout"/);
    assert.match(html, /rel="icon" type="image\/png" href="\/icon\.png"/);
    assert.match(html, /class="brand-icon"><img src="\/icon\.png"/);
    const iconRes = await fetch(`${base}/icon.png`);
    assert.equal(iconRes.status, 200);
    assert.match(iconRes.headers.get('content-type'), /image\/png/);
    assert.match(html, /v1\.9\.0/);
    assert.match(html, /id="zhLocalization"/);
    assert.match(html, /设置页中文汉化/);
    assert.match(html, /class="topbar"/);
    assert.doesNotMatch(html, /class="sidebar"/);
    assert.match(html, /class="brand-icon"><img src="\/icon\.png"/);
    assert.doesNotMatch(html, /id="fxPetals"|id="btnRandom"/);

    const js = await fetch(`${base}/app.js`);
    assert.equal(js.status, 200);
    assert.match(js.headers.get('content-type'), /javascript/);
    const jsSrc = await js.text();
    assert.match(jsSrc, /no-blur/);
    assert.match(jsSrc, /sceneDpr === 0 \? '1'/);
    assert.match(jsSrc, /previewShouldRun/);
    assert.match(jsSrc, /wallpaperScroll/);
    assert.match(jsSrc, /added-desc/);
    assert.match(jsSrc, /size-asc/);
    assert.match(jsSrc, /name-desc/);
    assert.match(jsSrc, /IntersectionObserver/);
    assert.match(jsSrc, /width="320" height="200"/);
    assert.match(jsSrc, /thumbDrawn/);
    assert.match(jsSrc, /rootMargin: '400px 0px'/);
    assert.match(jsSrc, /#zhLocalization/);
    assert.match(jsSrc, /localization = Object\.assign/);
    const cssRes = await fetch(`${base}/style.css`);
    const studioCss = await cssRes.text();
    assert.match(studioCss, /\.preview-window\.no-blur \.pv-sidebar/);
    assert.match(studioCss, /grid-template-columns: minmax\(0, 1fr\) 310px/);
    assert.match(studioCss, /\.topbar \{/);
    assert.doesNotMatch(studioCss, /\.panel \{[^}]*backdrop-filter/);

    const themeRes = await (await fetch(`${base}/api/theme`)).json();
    assert.equal(themeRes.ok, true);
    assert.equal(themeRes.slotsMeta.length, 5);
    assert.ok(themeRes.css.length > 1000);
    assert.equal(themeRes.mediaUrl, `http://127.0.0.1:${engine.PORTS.media}`);

    const perfPost = await (
      await fetch(`${base}/api/theme`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ performance: { sceneFps: 24, sceneDpr: 1.25, sceneQuality: 'low' } }),
      })
    ).json();
    assert.equal(perfPost.config.theme.performance.sceneFps, 24);
    assert.equal(perfPost.config.theme.performance.sceneDpr, 1.25);
    assert.equal(perfPost.config.theme.performance.sceneQuality, 'low');
    await fetch(`${base}/api/theme`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ performance: { sceneFps: 30, sceneDpr: 0, sceneQuality: 'balanced' } }),
    });

    const weSlot = await (
      await fetch(`${base}/api/slot/left`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ we: { id: '777', title: 'Fake Scene', kind: 'scene', stamp: '1-2', preview: true }, enabled: true }),
      })
    ).json();
    assert.equal(weSlot.ok, true);
    assert.equal(weSlot.config.slots.left.wallpaper, null);
    assert.equal(weSlot.config.slots.left.we.id, '777');
    assert.match(weSlot.css, /html\[data-oct-global="1"\] #root/);
    const clearedWe = await (
      await fetch(`${base}/api/slot/left`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ wallpaper: null, we: null }),
      })
    ).json();
    assert.equal(clearedWe.config.slots.left.we, null);
    assert.equal(clearedWe.config.slots.left.wallpaper, null);
    const restoredLeft = await (
      await fetch(`${base}/api/slot/left`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ wallpaper: 'cyber-neon.svg', enabled: true }),
      })
    ).json();
    assert.equal(restoredLeft.config.slots.left.wallpaper, 'cyber-neon.svg');

    // Studio draft preview applies the whole config only when the user clicks Apply.
    const draftConfig = JSON.parse(JSON.stringify(restoredLeft.config));
    draftConfig.slots.left.dim = 0.61;
    draftConfig.slots.left.offsetX = 12;
    draftConfig.slots.left.offsetY = -6;
    draftConfig.theme.radius = 24;
    draftConfig.theme.glass.border = false;
    draftConfig.theme.glass.glow = false;
    draftConfig.localization = { zh: false };
    const appliedDraft = await (
      await fetch(`${base}/api/apply-config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ config: draftConfig }),
      })
    ).json();
    assert.equal(appliedDraft.ok, true);
    assert.equal(appliedDraft.config.slots.left.dim, 0.61);
    assert.equal(appliedDraft.config.slots.left.offsetX, 12);
    assert.equal(appliedDraft.config.slots.left.offsetY, -6);
    assert.equal(appliedDraft.config.theme.radius, 24);
    assert.equal(appliedDraft.config.theme.glass.border, false);
    assert.equal(appliedDraft.config.theme.glass.glow, false);
    assert.equal(appliedDraft.config.localization.zh, false);
    assert.equal(engine.setLocalization({ zh: true }).localization.zh, true);
    const badApply = await fetch(`${base}/api/apply-config`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) });
    assert.equal(badApply.status, 400);

    const slotRes = await (
      await fetch(`${base}/api/slot/left`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dim: 0.42, offsetX: 10, offsetY: -15, enabled: true }),
      })
    ).json();
    assert.equal(slotRes.ok, true);
    assert.equal(slotRes.config.slots.left.dim, 0.42);
    assert.equal(slotRes.config.slots.left.offsetX, 10);
    assert.equal(slotRes.config.slots.left.offsetY, -15);
    assert.match(slotRes.css, /html\[data-oct-global="1"\] #root/);

    const themePost = await (
      await fetch(`${base}/api/theme`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accent: '#22d3ee', glass: { blur: 28 } }),
      })
    ).json();
    assert.equal(themePost.config.theme.accent, '#22d3ee');
    assert.equal(themePost.config.theme.glass.blur, 28);
    assert.match(themePost.css, /--oct-accent: #22d3ee/);

    const fxPost = await (
      await fetch(`${base}/api/theme`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ effects: { petals: true } }),
      })
    ).json();
    assert.equal(fxPost.ok, true);
    assert.equal(fxPost.config.theme.effects.petals, true);
    assert.match(fxPost.css, /@keyframes oct-petals-fall/);
    const fxReset = await (
      await fetch(`${base}/api/theme`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ effects: { petals: false, vignette: true } }),
      })
    ).json();
    assert.equal(fxReset.config.theme.effects.petals, false);

    const upload = await fetch(`${base}/api/wallpapers?name=${encodeURIComponent('上传 测试.png')}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: PNG_1X1,
    });
    const uploadJson = await upload.json();
    assert.equal(upload.status, 200, JSON.stringify(uploadJson));
    assert.equal(uploadJson.wallpaper.name, '上传_测试.png');
    assert.ok(fs.existsSync(path.join(engine.getWallpapersDir(), '上传_测试.png')));
    const fileRes = await fetch(`${base}/wallpapers/${encodeURIComponent('上传_测试.png')}`);
    assert.equal(fileRes.status, 200);
    assert.ok(Buffer.from(await fileRes.arrayBuffer()).equals(PNG_1X1));
    const ranged = await fetch(`${base}/wallpapers/${encodeURIComponent('上传_测试.png')}`, { headers: { Range: 'bytes=0-7' } });
    assert.equal(ranged.status, 206);
    assert.equal((await ranged.arrayBuffer()).byteLength, 8);

    const badExt = await fetch(`${base}/api/wallpapers?name=evil.exe`, { method: 'POST', body: Buffer.from('MZ') });
    assert.equal(badExt.status, 400);

    const savedPreset = await (
      await fetch(`${base}/api/presets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Studio 预设' }),
      })
    ).json();
    assert.equal(savedPreset.ok, true);
    assert.ok(savedPreset.presets.some((p) => p.name === 'Studio 预设'));
    const applied = await (await fetch(`${base}/api/presets/${encodeURIComponent('Studio 预设')}/apply`, { method: 'POST', body: '{}' })).json();
    assert.equal(applied.ok, true);
    assert.equal(applied.config.slots.left.dim, 0.42);
    assert.equal(applied.config.slots.left.offsetX, 10);
    const exported = await (await fetch(`${base}/api/presets/${encodeURIComponent('Studio 预设')}/export`)).json();
    assert.equal(exported.format, 'opencode-theme-bundle');
    assert.ok(exported.wallpapers['cyber-neon.svg']);
    const deleted = await (await fetch(`${base}/api/presets/${encodeURIComponent('Studio 预设')}`, { method: 'DELETE' })).json();
    assert.equal(deleted.ok, true);

    const deletedWallpaper = await (await fetch(`${base}/api/wallpapers/${encodeURIComponent('上传_测试.png')}`, { method: 'DELETE' })).json();
    assert.equal(deletedWallpaper.ok, true);

    const weRes = await (await fetch(`${base}/api/we`)).json();
    assert.equal(weRes.ok, true);
    assert.equal(weRes.appId, '431960');

    const statusRes = await (await fetch(`${base}/api/status`)).json();
    assert.equal(statusRes.ok, true);
    assert.equal(statusRes.patch.resourcesDir, resourcesDir);

    const prevNoOpen = process.env.OPENCODE_THEME_NO_OPEN;
    process.env.OPENCODE_THEME_NO_OPEN = '1';
    try {
      const opened = await (await fetch(`${base}/api/open-config`, { method: 'POST', body: '{}' })).json();
      assert.equal(opened.ok, true);
      assert.equal(opened.configDir, engine.getConfigDir());
      const openedFolder = path.join(tempRoot, 'opened-folder');
      assert.equal(patchCore.openFolder(openedFolder), openedFolder);
      assert.equal(fs.existsSync(openedFolder), true);
    } finally {
      if (prevNoOpen === undefined) delete process.env.OPENCODE_THEME_NO_OPEN;
      else process.env.OPENCODE_THEME_NO_OPEN = prevNoOpen;
    }
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('CLI: help and list-slots produce valid output', () => {
  const { spawnSync } = require('node:child_process');
  const env = { ...process.env, OPENCODE_THEME_CONFIG_DIR: configDir, OPENCODE_THEME_RESOURCES: resourcesDir };
  const help = spawnSync(process.execPath, [path.join(ROOT, 'core', 'theme_engine.js'), '--help'], { encoding: 'utf8', env });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /opencode-theme/);
  const slots = spawnSync(process.execPath, [path.join(ROOT, 'core', 'theme_engine.js'), '--list-slots'], { encoding: 'utf8', env });
  assert.equal(slots.status, 0);
  const parsed = JSON.parse(slots.stdout);
  assert.equal(parsed.length, 5);
  assert.ok(parsed.some((s) => s.slot === 'left' && s.wallpaper === 'cyber-neon.svg'));
  const zhOff = spawnSync(process.execPath, [path.join(ROOT, 'core', 'theme_engine.js'), '--set-localization', 'zh=off'], { encoding: 'utf8', env });
  assert.equal(zhOff.status, 0, zhOff.stderr);
  assert.equal(engine.loadConfig().localization.zh, false);
  const zhOn = spawnSync(process.execPath, [path.join(ROOT, 'core', 'theme_engine.js'), '--set-localization', 'zh=on'], { encoding: 'utf8', env });
  assert.equal(zhOn.status, 0, zhOn.stderr);
  assert.equal(engine.loadConfig().localization.zh, true);
});

test('engine: resetAll prefers bundled samples even after uploads', () => {
  const upload = path.join(engine.getWallpapersDir(), 'zzz-upload.png');
  fs.writeFileSync(upload, PNG_1X1);
  const future = new Date(Date.now() + 120000);
  fs.utimesSync(upload, future, future);
  engine.setSlot('header', { wallpaper: 'zzz-upload.png', enabled: true });
  engine.setTheme({ effects: { petals: true, vignette: false } });

  const reset = engine.resetAll();
  assert.equal(reset.schema, 3);
  assert.equal(reset.slots.left.wallpaper, 'sakura-night.svg');
  assert.equal(reset.slots.sidebar.wallpaper, null);
  assert.equal(reset.slots.settings.wallpaper, null);
  assert.equal(reset.slots.header.wallpaper, null);
  assert.deepEqual(reset.theme.effects, { petals: false, vignette: true });
  assert.equal(reset.theme.performance.sceneDpr, 0);
  assert.ok(fs.existsSync(upload), 'uploaded wallpaper file kept in library');
  fs.rmSync(upload, { force: true });
});

test('patch core: process guard, install and complete uninstall', async () => {
  const asarPath = path.join(resourcesDir, 'app.asar');
  const backupPath = path.join(resourcesDir, 'app.asar.orig.bak');
  assert.equal(autoPatcher.isAsarPatched(asarPath), false);

  await assert.rejects(
    () => patchCore.installTheme({ isRunning: () => true }),
    (err) => err && err.code === 'APP_RUNNING'
  );
  assert.equal(autoPatcher.isAsarPatched(asarPath), false, 'asar untouched when app is running');

  const installed = await patchCore.installTheme({ isRunning: () => false });
  assert.equal(installed.ok, true);
  assert.equal(autoPatcher.isAsarPatched(asarPath), true);
  assert.equal(fs.existsSync(path.join(engine.getBuildDir(), 'patched')), false);

  const backupBytes = fs.readFileSync(backupPath);
  const result = await patchCore.uninstallCompletely({ isRunning: () => false });
  assert.equal(result.ok, true);
  assert.equal(result.restored, true);
  assert.equal(result.configRemoved, true);
  assert.equal(result.buildRemoved, true);
  assert.equal(autoPatcher.isAsarPatched(asarPath), false);
  assert.ok(fs.readFileSync(asarPath).equals(backupBytes), 'asar restored byte-for-byte from backup');
  assert.equal(fs.existsSync(engine.getConfigDir()), false, 'config dir removed');
  assert.equal(fs.existsSync(engine.getBuildDir()), false, 'build dir removed');
});
