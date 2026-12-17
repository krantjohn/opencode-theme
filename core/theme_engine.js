#!/usr/bin/env node
'use strict';

/**
 * OpenCode Theme Engine
 * Core config / wallpaper / preset / CSS generation logic for the OpenCode Desktop theme injector.
 */

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const VERSION = '1.9.0';
const PORTS = { cdp: 8324, media: 8325, studio: 8326 };
const CONFIG_SCHEMA_VERSION = 3;
const PREFERRED_SAMPLES = ['sakura-night.svg', 'starry-sky.svg', 'cyber-neon.svg', 'aurora.svg'];

const VIDEO_EXTS = ['.mp4', '.webm', '.ogg', '.ogv', '.mov', '.m4v'];
const IMAGE_EXTS = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.svg', '.avif'];

const SLOTS_META = {
  left: {
    label: '主内容区',
    desc: '会话聊天区 / 新会话首页',
    targets: ['[data-slot="session-chat-panel"]', '[data-slot="home-panel"]', '[data-component="new-session"]'],
    defaultDim: 0.4,
  },
  sidebar: {
    label: '侧边栏',
    desc: '左侧会话与标签栏',
    targets: ['[data-slot="vertical-tabs-mount"]'],
    defaultDim: 0.5,
  },
  header: {
    label: '标题栏',
    desc: '顶部标签 / 菜单栏',
    targets: ['header[data-slot="titlebar-v2"]', '[data-slot="settings-window-titlebar"]'],
    defaultDim: 0.35,
  },
  bottom: {
    label: '底部输入区',
    desc: 'Composer 输入框（液态玻璃）',
    targets: ['form[data-component="composer"]'],
    defaultDim: 0.3,
  },
  settings: {
    label: '设置与弹窗',
    desc: '设置页 / 弹出对话框',
    targets: ['[data-testid="settings-screen"]', '[data-component="dialog-v2"] [data-slot="dialog-content"]'],
    defaultDim: 0.5,
  },
};

const SLOT_KEYS = Object.keys(SLOTS_META);
const FIT_VALUES = ['cover', 'contain', 'fill'];
const WE_KINDS = ['video', 'scene', 'preview'];
const SCENE_QUALITIES = ['low', 'balanced', 'high'];

function getConfigDir() {
  return process.env.OPENCODE_THEME_CONFIG_DIR || path.join(os.homedir(), '.config', 'opencode-theme');
}

function getWallpapersDir() {
  return path.join(getConfigDir(), 'wallpapers');
}

function getPresetsDir() {
  return path.join(getConfigDir(), 'presets');
}

function getBuildDir() {
  // Must live outside dot-directories (~/.config): @electron/asar matches the `unpack` glob without `dot:true`,
  // so a hidden path segment like `.config` or `.build` would stop `**` from matching native modules.
  return process.env.OPENCODE_THEME_BUILD_DIR || path.join(os.tmpdir(), 'opencode-theme-build');
}

function getConfigPath() {
  return path.join(getConfigDir(), 'config.json');
}

function getCssPath() {
  return path.join(getConfigDir(), 'custom_theme.css');
}

function getBundledWallpapersDir() {
  return path.join(__dirname, '..', 'wallpapers');
}

function clamp(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function isVideoFile(name) {
  return VIDEO_EXTS.includes(path.extname(String(name || '')).toLowerCase());
}

function isImageFile(name) {
  return IMAGE_EXTS.includes(path.extname(String(name || '')).toLowerCase());
}

function isSupportedWallpaper(name) {
  return isVideoFile(name) || isImageFile(name);
}

function sanitizeWallpaperName(name) {
  const base = path.basename(String(name || '')).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/\s+/g, '_');
  return base.replace(/^\.+/, '') || 'wallpaper';
}

function safeColor(value, fallback) {
  return /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(String(value || '')) ? String(value) : fallback;
}

function safePosition(value, fallback) {
  const s = String(value || '').trim();
  return /^[a-z0-9.% -]{1,32}$/i.test(s) ? s : fallback;
}

function defaultSlot(dim) {
  return { wallpaper: null, we: null, fit: 'cover', position: 'center center', offsetX: 0, offsetY: 0, opacity: 1, dim, blur: 0, enabled: true };
}

function defaultConfig(sampleNames = []) {
  const pick = (i) => (sampleNames.length ? sampleNames[i % sampleNames.length] : null);
  const slots = {
    left: { ...defaultSlot(0.35), wallpaper: pick(0) },
    sidebar: defaultSlot(0.55),
    header: defaultSlot(0.35),
    bottom: defaultSlot(0.25),
    settings: defaultSlot(0.55),
  };
  return {
    schema: CONFIG_SCHEMA_VERSION,
    active: true,
    revision: Date.now(),
    localization: { zh: true },
    theme: {
      accent: '#ff7eb6',
      accent2: '#8b5cf6',
      radius: 16,
      glass: { enabled: true, blur: 20, opacity: 0.42, border: false, glow: false },
      font: { enabled: false, family: '"LXGW WenKai Screen", "Microsoft YaHei UI", "PingFang SC", sans-serif' },
      effects: { petals: false, vignette: true },
      performance: { sceneFps: 30, sceneDpr: 0, sceneQuality: 'balanced' },
    },
    slots,
  };
}

function normalizeWe(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id === undefined || raw.id === null ? '' : raw.id).trim();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return null;
  const kind = WE_KINDS.includes(raw.kind) ? raw.kind : 'video';
  const title = String(raw.title === undefined || raw.title === null ? '' : raw.title).replace(/[<>]/g, '').trim().slice(0, 160);
  const stamp = String(raw.stamp === undefined || raw.stamp === null ? '' : raw.stamp).replace(/[^A-Za-z0-9.+_-]/g, '').slice(0, 120);
  return { id, title: title || `Workshop ${id}`, kind, stamp, preview: raw.preview === undefined ? true : Boolean(raw.preview) };
}

function normalizeSlot(raw, fallback) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const base = fallback || defaultSlot(0.4);
  let wallpaper = src.wallpaper === undefined ? base.wallpaper : src.wallpaper;
  if (wallpaper !== null && typeof wallpaper !== 'string') wallpaper = base.wallpaper;
  if (typeof wallpaper === 'string') {
    wallpaper = wallpaper.trim() || null;
    if (wallpaper && (wallpaper.includes('/') || wallpaper.includes('\\') || wallpaper.includes('..'))) wallpaper = null;
  }
  let we = src.we === undefined ? normalizeWe(base.we) : normalizeWe(src.we);
  if (wallpaper) we = null;
  else if (we) wallpaper = null;
  return {
    wallpaper: wallpaper || null,
    we,
    fit: FIT_VALUES.includes(src.fit) ? src.fit : base.fit,
    position: safePosition(src.position, base.position),
    offsetX: clamp(src.offsetX, -50, 50, base.offsetX === undefined ? 0 : base.offsetX),
    offsetY: clamp(src.offsetY, -50, 50, base.offsetY === undefined ? 0 : base.offsetY),
    opacity: clamp(src.opacity, 0, 1, base.opacity),
    dim: clamp(src.dim, 0, 1, base.dim),
    blur: clamp(src.blur, 0, 40, base.blur),
    enabled: src.enabled === undefined ? base.enabled : Boolean(src.enabled),
  };
}

function normalizeConfig(raw, fallback) {
  const base = fallback || defaultConfig();
  const src = raw && typeof raw === 'object' ? raw : {};
  const themeSrc = src.theme && typeof src.theme === 'object' ? src.theme : {};
  const glassSrc = themeSrc.glass && typeof themeSrc.glass === 'object' ? themeSrc.glass : {};
  const fontSrc = themeSrc.font && typeof themeSrc.font === 'object' ? themeSrc.font : {};
  const effectsSrc = themeSrc.effects && typeof themeSrc.effects === 'object' ? themeSrc.effects : {};
  const perfSrc = themeSrc.performance && typeof themeSrc.performance === 'object' ? themeSrc.performance : {};
  const locSrc = src.localization && typeof src.localization === 'object' ? src.localization : {};
  const slotsSrc = src.slots && typeof src.slots === 'object' ? src.slots : {};
  // Schema 3: one fullscreen wallpaper (left) + frosted glass regions; migrate old per-slot samples and 1x/45fps scene settings.
  const legacySchema = src.schema !== undefined && Number(src.schema) < CONFIG_SCHEMA_VERSION;
  const slots = {};
  for (const key of SLOT_KEYS) {
    const slot = normalizeSlot(slotsSrc[key], base.slots[key]);
    if (legacySchema && key !== 'left') {
      slot.wallpaper = null;
      slot.we = null;
    }
    slots[key] = slot;
  }
  return {
    schema: CONFIG_SCHEMA_VERSION,
    active: src.active === undefined ? base.active : Boolean(src.active),
    revision: Number.isFinite(Number(src.revision)) ? Number(src.revision) : Date.now(),
    localization: {
      zh: locSrc.zh === undefined ? base.localization.zh : Boolean(locSrc.zh),
    },
    theme: {
      accent: safeColor(themeSrc.accent, base.theme.accent),
      accent2: safeColor(themeSrc.accent2, base.theme.accent2),
      radius: clamp(themeSrc.radius, 0, 32, base.theme.radius),
      glass: {
        enabled: glassSrc.enabled === undefined ? base.theme.glass.enabled : Boolean(glassSrc.enabled),
        blur: clamp(glassSrc.blur, 0, 60, base.theme.glass.blur),
        opacity: clamp(glassSrc.opacity, 0.05, 0.95, base.theme.glass.opacity),
        // Border / neon glow were removed in v1.6: always off for a cleaner glass look.
        border: false,
        glow: false,
      },
      font: {
        enabled: fontSrc.enabled === undefined ? base.theme.font.enabled : Boolean(fontSrc.enabled),
        family:
          typeof fontSrc.family === 'string' && fontSrc.family.trim()
            ? fontSrc.family.replace(/[;{}<>]/g, '').slice(0, 240)
            : base.theme.font.family,
      },
      effects: {
        petals: effectsSrc.petals === undefined ? base.theme.effects.petals : Boolean(effectsSrc.petals),
        vignette: effectsSrc.vignette === undefined ? base.theme.effects.vignette : Boolean(effectsSrc.vignette),
      },
      performance: {
        sceneFps: legacySchema ? 30 : Math.round(clamp(perfSrc.sceneFps, 5, 60, base.theme.performance.sceneFps)),
        // Old defaults (1x DPR / 45fps) looked blurry on HiDPI or laggy; migrate to auto DPR + 30fps.
        sceneDpr: legacySchema ? 0 : clamp(perfSrc.sceneDpr, 0, 2, base.theme.performance.sceneDpr),
        sceneQuality: legacySchema ? 'balanced' : SCENE_QUALITIES.includes(perfSrc.sceneQuality) ? perfSrc.sceneQuality : base.theme.performance.sceneQuality,
      },
    },
    slots,
  };
}

function writeFileAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

function writeConfigFile(config) {
  writeFileAtomic(getConfigPath(), JSON.stringify(config, null, 2));
}

function readConfigFile() {
  try {
    return JSON.parse(fs.readFileSync(getConfigPath(), 'utf8'));
  } catch {
    return null;
  }
}

function copyBundledSamples() {
  const srcDir = getBundledWallpapersDir();
  const dstDir = getWallpapersDir();
  const copied = [];
  if (!fs.existsSync(srcDir)) return copied;
  for (const entry of fs.readdirSync(srcDir)) {
    if (!isSupportedWallpaper(entry)) continue;
    const src = path.join(srcDir, entry);
    const dst = path.join(dstDir, entry);
    try {
      if (!fs.existsSync(dst)) fs.copyFileSync(src, dst);
      copied.push(entry);
    } catch {
      /* ignore sample copy errors */
    }
  }
  const rank = (name) => {
    const i = PREFERRED_SAMPLES.indexOf(name);
    return i === -1 ? PREFERRED_SAMPLES.length : i;
  };
  copied.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  return copied;
}

function orderedSampleNames() {
  return listWallpapers()
    .map((w) => w.name)
    .sort((a, b) => {
      const ra = PREFERRED_SAMPLES.indexOf(a);
      const rb = PREFERRED_SAMPLES.indexOf(b);
      return (ra === -1 ? PREFERRED_SAMPLES.length : ra) - (rb === -1 ? PREFERRED_SAMPLES.length : rb) || a.localeCompare(b);
    });
}

function ensureConfigDir() {
  fs.mkdirSync(getWallpapersDir(), { recursive: true });
  fs.mkdirSync(getPresetsDir(), { recursive: true });
  let config = readConfigFile();
  if (!config) {
    const samples = copyBundledSamples();
    config = defaultConfig(samples);
    writeConfigFile(config);
    writeFileAtomic(getCssPath(), generateCss(config));
    return config;
  }
  const normalized = normalizeConfig(config);
  if (JSON.stringify(normalized) !== JSON.stringify(config)) {
    writeConfigFile(normalized);
  }
  // Always keep custom_theme.css in sync with the current generator (upgrades can change CSS without a config change).
  const css = generateCss(normalized);
  let currentCss = null;
  try {
    currentCss = fs.readFileSync(getCssPath(), 'utf8');
  } catch {
    currentCss = null;
  }
  if (currentCss !== css) writeFileAtomic(getCssPath(), css);
  return normalized;
}

function loadConfig() {
  ensureConfigDir();
  return normalizeConfig(readConfigFile());
}

function peekConfig() {
  const raw = readConfigFile();
  return raw ? normalizeConfig(raw) : null;
}

function saveConfig(next) {
  fs.mkdirSync(getWallpapersDir(), { recursive: true });
  fs.mkdirSync(getPresetsDir(), { recursive: true });
  const config = normalizeConfig(next);
  config.revision = Math.max(Date.now(), Number(config.revision) + 1 || 0);
  writeConfigFile(config);
  writeFileAtomic(getCssPath(), generateCss(config));
  return config;
}

/* ------------------------------------------------------------------ */
/* CSS generation                                                      */
/* ------------------------------------------------------------------ */

function slotHasWallpaper(config, slot) {
  const s = config.slots[slot];
  return Boolean(config.active && s && s.enabled && (s.wallpaper || s.we));
}

function generateCss(config) {
  const theme = config.theme;
  const glass = theme.glass;
  const left = config.slots.left;
  const globalActive = Boolean(config.active && left && left.enabled !== false && (left.wallpaper || left.we));
  const sidebarOpacity = Math.min(0.92, Math.max(0.3, Number(glass.opacity || 0.42) + 0.14));
  // blur(0px) backdrop-filter still forces an expensive backdrop readback over playing video; only emit it when blur > 0.
  const blurActive = Boolean(glass.enabled && Number(glass.blur) > 0);
  const lines = [];
  const push = (...xs) => lines.push(...xs);

  push('/* OPENCODE THEME - generated by opencode-theme; do not edit by hand */');
  push(':root {');
  push(`  --oct-accent: ${theme.accent};`);
  push(`  --oct-accent-2: ${theme.accent2};`);
  push(`  --oct-radius: ${theme.radius}px;`);
  push(`  --oct-glass-opacity: ${glass.opacity};`);
  push(`  --oct-glass-blur: ${glass.blur}px;`);
  push(`  --oct-sidebar-opacity: ${sidebarOpacity};`);
  push('}');

  if (!config.active) return lines.join('\n') + '\n';

  push(':root {');
  push('  --v2-background-bg-accent: var(--oct-accent) !important;');
  push('  --v2-icon-icon-accent: var(--oct-accent) !important;');
  push('  --v2-icon-icon-accent-hover: var(--oct-accent-2) !important;');
  push('  --v2-text-text-accent: var(--oct-accent) !important;');
  push('  --v2-text-text-accent-hover: var(--oct-accent-2) !important;');
  push('  --v2-border-border-focus: var(--oct-accent) !important;');
  push('}');

  // Fullscreen wallpaper layer + media rules (used by the global layer injected into #root).
  push('.oct-layer { position: absolute; inset: 0; overflow: hidden; pointer-events: none; background: #0b0b14; }');
  push('.oct-global-layer {');
  push('  position: fixed !important; inset: 0 !important; z-index: -1 !important; width: 100vw !important; height: 100vh !important;');
  push('  border-radius: 0 !important; pointer-events: none; overflow: hidden; background: #0b0b14;');
  push('}');
  push('.oct-layer > img, .oct-layer > video, .oct-layer > iframe {');
  push('  position: absolute; inset: 0; width: 100%; height: 100%; display: block; z-index: 0;');
  push('  opacity: var(--oct-opacity, 1);');
  push('  pointer-events: none; user-select: none; border: 0;');
  push('}');
  push('.oct-layer > img, .oct-layer > video {');
  push('  object-fit: var(--oct-fit, cover); object-position: var(--oct-pos, 50% 50%);');
  push('}');
  // Scene iframe + poster use an oversized pan box (layout size, not CSS transform) so WebGL stays pixel-sharp at any offset.
  push('.oct-layer > iframe, .oct-layer > img.oct-poster {');
  push('  inset: auto !important; left: var(--oct-il, 0%) !important; top: var(--oct-it, 0%) !important;');
  push('  width: var(--oct-iw, 100%) !important; height: var(--oct-ih, 100%) !important;');
  push('}');
  push('.oct-layer > iframe { background: transparent; }');
  if (theme.effects && theme.effects.petals) {
    push('.oct-layer::before {');
    push('  content: ""; position: absolute; inset: -25%; pointer-events: none; z-index: 1;');
    push('  background-image:');
    push('    radial-gradient(ellipse 8px 12px at 22% 24%, rgba(255, 170, 205, 0.85), transparent 70%),');
    push('    radial-gradient(ellipse 6px 10px at 68% 58%, rgba(255, 226, 240, 0.75), transparent 70%),');
    push('    radial-gradient(ellipse 9px 13px at 44% 82%, rgba(255, 128, 182, 0.7), transparent 70%),');
    push('    radial-gradient(ellipse 5px 9px at 84% 18%, rgba(214, 188, 255, 0.75), transparent 70%);');
    push('  background-size: 240px 260px, 300px 320px, 360px 380px, 200px 220px;');
    push('  background-repeat: repeat; opacity: 0.55; mix-blend-mode: screen;');
    push('  animation: oct-petals-fall 16s linear infinite;');
    push('}');
    push('@keyframes oct-petals-fall {');
    push('  from { transform: translate3d(0, -10%, 0) rotate(0deg); }');
    push('  to { transform: translate3d(6%, 10%, 0) rotate(6deg); }');
    push('}');
    push('@media (prefers-reduced-motion: reduce) { .oct-layer::before { animation: none; } }');
  }
  push('.oct-layer::after {');
  push('  content: ""; position: absolute; inset: 0; pointer-events: none; z-index: 2;');
  if (theme.effects && theme.effects.vignette) {
    push('  background: radial-gradient(ellipse at center, rgba(5, 5, 12, 0) 42%, rgba(5, 5, 12, 0.55) 100%), rgba(5, 5, 12, var(--oct-dim, 0));');
  } else {
    push('  background: rgba(5, 5, 12, var(--oct-dim, 0));');
  }
  push('}');

  // Fullscreen wallpaper: make the OpenCode shell transparent so one wallpaper fills the entire window.
  push('html[data-oct-global="1"], html[data-oct-global="1"] body { background: transparent !important; }');
  push('html[data-oct-global="1"] #root { position: relative; isolation: isolate; background: transparent !important; }');
  push('html[data-oct-global="1"] #root > .bg-v2-background-bg-deep, html[data-oct-global="1"] [data-slot="settings-window-shell"] { background-color: transparent !important; }');
  push('html[data-oct-global="1"] main,');
  push('html[data-oct-global="1"] [data-slot="session-chat-panel"],');
  push('html[data-oct-global="1"] [data-slot="home-panel"],');
  push('html[data-oct-global="1"] [data-component="new-session"],');
  push('html[data-oct-global="1"] [data-slot="session-timeline-scroll"],');
  push('html[data-oct-global="1"] [data-component="session-timeline"] { background-color: transparent !important; }');
  push('html[data-oct-global="1"] [data-slot="session-chat-panel"] > div { background-color: transparent !important; box-shadow: none !important; }');
  push('html[data-oct-global="1"] [data-component="new-session"] { box-shadow: none !important; }');
  push('html[data-oct-global="1"] main .pointer-events-auto.bg-v2-background-bg-base,');
  push('html[data-oct-global="1"] main .pointer-events-auto.bg-v2-background-bg-deep,');
  push('html[data-oct-global="1"] [data-slot="session-location-bar"] { background-color: transparent !important; border-color: rgba(255, 255, 255, 0.08) !important; }');

  // Sidebar: frosted / liquid glass over the same wallpaper so history and controls stay readable.
  push('html[data-oct-global="1"] aside#vertical-tabs-sidebar { width: 204px !important; --sidebar-peek-width: 204px !important; }');
  push('html[data-oct-global="1"] aside#vertical-tabs-sidebar,');
  push('html[data-oct-global="1"] [data-slot="vertical-tabs-panel"],');
  push('html[data-oct-global="1"] [data-slot="vertical-tabs-peek-surface"] { background: transparent !important; }');
  push('html[data-oct-global="1"] [data-slot="vertical-tabs-mount"] {');
  push('  background: linear-gradient(180deg, rgba(14, 14, 28, var(--oct-sidebar-opacity)), rgba(8, 8, 18, calc(var(--oct-sidebar-opacity) + 0.08))) !important;');
  if (blurActive) {
    push('  -webkit-backdrop-filter: blur(var(--oct-glass-blur)) saturate(1.45) brightness(1.03) !important;');
    push('  backdrop-filter: blur(var(--oct-glass-blur)) saturate(1.45) brightness(1.03) !important;');
  }
  push('  border-right: 1px solid rgba(255, 255, 255, 0.11) !important;');
  push('  box-shadow: inset -1px 0 0 rgba(255, 255, 255, 0.05), 10px 0 34px rgba(0, 0, 0, 0.26) !important;');
  push('}');
  // Sidebar rows/buttons: OpenCode paints them with --tab-base = bg-deep (opaque black pills). Make them glass.
  push('html[data-oct-global="1"] [data-slot="vertical-tabs-mount"] [data-titlebar-tab],');
  push('html[data-oct-global="1"] [data-slot="vertical-tabs-mount"] [data-titlebar-tab-action] {');
  push('  --tab-base: transparent !important;');
  push('  --tab-overlay: transparent !important;');
  push('  background: linear-gradient(var(--tab-overlay), var(--tab-overlay)), var(--tab-base) !important;');
  push('  border-radius: 8px !important;');
  push('  transition: background-color .15s ease, color .15s ease;');
  push('}');
  push('html[data-oct-global="1"] [data-slot="vertical-tabs-mount"] [data-titlebar-tab]:hover,');
  push('html[data-oct-global="1"] [data-slot="vertical-tabs-mount"] [data-titlebar-tab-action]:hover,');
  push('html[data-oct-global="1"] [data-slot="vertical-tabs-mount"] [data-titlebar-tab]:focus-visible,');
  push('html[data-oct-global="1"] [data-slot="vertical-tabs-mount"] [data-titlebar-tab-action]:focus-visible {');
  push('  --tab-overlay: rgba(255, 255, 255, 0.09) !important;');
  push('}');
  push('html[data-oct-global="1"] [data-slot="vertical-tabs-mount"] [data-titlebar-tab][data-active="true"],');
  push('html[data-oct-global="1"] [data-slot="vertical-tabs-mount"] [data-titlebar-tab][data-state="pressed"],');
  push('html[data-oct-global="1"] [data-slot="vertical-tabs-mount"] [data-titlebar-tab]:has([aria-current="page"]),');
  push('html[data-oct-global="1"] [data-slot="vertical-tabs-mount"] [data-titlebar-tab-action][data-state="pressed"],');
  push('html[data-oct-global="1"] [data-slot="vertical-tabs-mount"] [data-titlebar-tab-action][aria-pressed="true"] {');
  push('  --tab-overlay: rgba(255, 255, 255, 0.14) !important;');
  push('}');
  push('html[data-oct-global="1"] [data-slot="vertical-tabs-mount"] .bg-v2-background-bg-deep,');
  push('html[data-oct-global="1"] [data-slot="vertical-tabs-mount"] .bg-v2-background-bg-base { background-color: transparent !important; }');

  // Title bar: fully transparent over the wallpaper (no dark strip at the top).
  push('html[data-oct-global="1"] header[data-slot="titlebar-v2"],');
  push('html[data-oct-global="1"] [data-slot="settings-window-titlebar"] {');
  push('  background: transparent !important;');
  push('  -webkit-backdrop-filter: none !important;');
  push('  backdrop-filter: none !important;');
  push('  border-bottom: 0 !important;');
  push('}');
  push('html[data-oct-global="1"] header[data-slot="titlebar-v2"] .bg-v2-background-bg-deep,');
  push('html[data-oct-global="1"] header[data-slot="titlebar-v2"] .bg-v2-background-bg-base,');
  push('html[data-oct-global="1"] [data-slot="settings-window-titlebar"] .bg-v2-background-bg-deep,');
  push('html[data-oct-global="1"] [data-slot="settings-window-titlebar"] .bg-v2-background-bg-base { background-color: transparent !important; }');
  push('html[data-oct-global="1"] [data-slot="titlebar-tabs-fade-left"],');
  push('html[data-oct-global="1"] [data-slot="titlebar-tabs-fade-right"] { background-image: none !important; background-color: transparent !important; }');
  // Horizontal titlebar tabs are opaque dark pills (--tab-base); make them glassy like the sidebar rows.
  push('html[data-oct-global="1"] header[data-slot="titlebar-v2"] [data-titlebar-tab],');
  push('html[data-oct-global="1"] header[data-slot="titlebar-v2"] [data-titlebar-tab-action],');
  push('html[data-oct-global="1"] header[data-slot="titlebar-v2"] [data-slot="titlebar-tab-item"] {');
  push('  --tab-base: transparent !important;');
  push('  --tab-overlay: rgba(255, 255, 255, 0.10) !important;');
  push('  background: linear-gradient(var(--tab-overlay), var(--tab-overlay)), var(--tab-base) !important;');
  push('  border-radius: 8px !important;');
  push('}');
  push('html[data-oct-global="1"] header[data-slot="titlebar-v2"] [data-titlebar-tab]:hover,');
  push('html[data-oct-global="1"] header[data-slot="titlebar-v2"] [data-slot="titlebar-tab-item"]:hover { --tab-overlay: rgba(255, 255, 255, 0.16) !important; }');
  // Session header scroll fade uses a dark gradient strip; remove it so no dark band sits under the titlebar.
  push('html[data-oct-global="1"] .session-header-fade { background-image: none !important; background-color: transparent !important; }');
  push('html[data-oct-global="1"] [data-slot="session-header-drag"] { background: transparent !important; }');
  push('html[data-oct-global="1"] [data-testid="settings-screen"] {');
  push('  background: linear-gradient(180deg, rgba(12, 12, 24, 0.30), rgba(8, 8, 16, 0.42)) !important;');
  if (blurActive) {
    push('  -webkit-backdrop-filter: blur(var(--oct-glass-blur)) saturate(1.3) !important;');
    push('  backdrop-filter: blur(var(--oct-glass-blur)) saturate(1.3) !important;');
  }
  push('}');
  // Settings screen inner containers use bg-base/bg-deep; keep them transparent so the glass shows instead of a black half.
  push('html[data-oct-global="1"] [data-testid="settings-screen"] .bg-v2-background-bg-base,');
  push('html[data-oct-global="1"] [data-testid="settings-screen"] .bg-v2-background-bg-deep,');
  push('html[data-oct-global="1"] [data-testid="settings-screen"] [class*="bg-v2-background-bg-layer"],');
  push('html[data-oct-global="1"] [data-testid="settings-screen"] .settings-tab-header,');
  push('html[data-oct-global="1"] [data-testid="settings-screen"] .settings-tab-body,');
  push('html[data-oct-global="1"] [data-testid="settings-screen"] .settings-section,');
  push('html[data-oct-global="1"] [data-testid="settings-screen"] > div,');
  push('html[data-oct-global="1"] [data-testid="settings-screen"] [class*="settings-header"],');
  push('html[data-oct-global="1"] [data-testid="settings-screen"] [data-component="settings-list"] {');
  push('  background-color: transparent !important;');
  push('}');
  // Sticky settings header + its 24px dark fade strip (::before) were the black bar under the title.
  push('html[data-oct-global="1"] [data-testid="settings-screen"] .settings-tab-header { background: transparent !important; }');
  push('html[data-oct-global="1"] [data-testid="settings-screen"] .settings-tab-header::before,');
  push('html[data-oct-global="1"] [data-testid="settings-screen"] .settings-mobile-nav,');
  push('html[data-oct-global="1"] [data-testid="settings-screen"] .settings-mobile-nav::after { background: transparent !important; }');
  // Interface layout cards and their preview sketches are opaque bg-base/black by default; make them subtle glass.
  push('html[data-oct-global="1"] [data-testid="settings-screen"] [data-slot="interface-mode-option"],');
  push('html[data-oct-global="1"] [data-testid="settings-screen"] [data-slot="navigation-mode-option"] { background: rgba(255, 255, 255, 0.07) !important; }');
  push('html[data-oct-global="1"] [data-testid="settings-screen"] [data-slot="interface-mode-sketch"],');
  push('html[data-oct-global="1"] [data-testid="settings-screen"] [data-slot="navigation-mode-sketch"] { background-color: rgba(255, 255, 255, 0.05) !important; }');
  push('html[data-oct-global="1"] [data-testid="settings-screen"] .settings-nav-groups [data-slot="tabs-v2-trigger-wrapper"]:has([data-selected]) { background-color: rgba(255, 255, 255, 0.10) !important; }');

  // Home + Automations: remove opaque bg-base bars/panels so the wallpaper shows through.
  push('html[data-oct-global="1"] [data-slot="home-panel"] { background: transparent !important; box-shadow: none !important; }');
  push('html[data-oct-global="1"] [data-slot="home-panel"] .bg-v2-background-bg-base,');
  push('html[data-oct-global="1"] [data-slot="home-panel"] .bg-v2-background-bg-deep,');
  push('html[data-oct-global="1"] [data-slot="home-panel"] .home-session-group-header { background-color: transparent !important; }');
  // Home rows paint opaque --home-row-background pills (selected project / hovered session); make them translucent glass.
  push('html[data-oct-global="1"] [data-slot="home-panel"] [data-home-row] {');
  push('  --home-row-surface: transparent !important; --home-row-background: transparent !important; background: transparent !important;');
  push('}');
  push('html[data-oct-global="1"] [data-slot="home-panel"] [data-home-row]:hover,');
  push('html[data-oct-global="1"] [data-slot="home-panel"] [data-home-row]:focus-within,');
  push('html[data-oct-global="1"] [data-slot="home-panel"] [data-home-row][data-selected] {');
  push('  --home-row-surface: rgba(255, 255, 255, 0.10) !important; --home-row-background: rgba(255, 255, 255, 0.10) !important; background: rgba(255, 255, 255, 0.10) !important;');
  push('}');
  push('html[data-oct-global="1"] [data-slot="home-panel"] .home-session-group-header::before,');
  push('html[data-oct-global="1"] [data-slot="home-panel"] .home-session-group-header::after { background: none !important; }');
  push('html[data-oct-global="1"] [data-slot="home-panel"] [class*="from-v2-background-bg-base"] { background-image: none !important; }');
  push('html[data-oct-global="1"] [data-slot="home-panel"] [data-component="home-session-search-panel"] {');
  push('  background: linear-gradient(180deg, rgba(14, 14, 28, 0.46), rgba(8, 8, 18, 0.60)) !important;');
  push('  box-shadow: 0 18px 44px rgba(0, 0, 0, 0.34) !important;');
  if (blurActive) {
    push('  -webkit-backdrop-filter: blur(var(--oct-glass-blur)) saturate(1.35) !important;');
    push('  backdrop-filter: blur(var(--oct-glass-blur)) saturate(1.35) !important;');
  }
  push('}');
  push('html[data-oct-global="1"] [data-slot="home-session-search-field"] { background-color: rgba(255, 255, 255, 0.09) !important; }');
  push('html[data-oct-global="1"] [data-slot="home-panel"] [data-component="home-projects-dropdown"] { background-color: rgba(255, 255, 255, 0.10) !important; }');
  push('html[data-oct-global="1"] [data-slot="automations-panel"],');
  push('html[data-oct-global="1"] .automations-screen {');
  push('  background: linear-gradient(180deg, rgba(12, 12, 24, 0.30), rgba(8, 8, 16, 0.42)) !important;');
  push('  box-shadow: none !important;');
  if (blurActive) {
    push('  -webkit-backdrop-filter: blur(var(--oct-glass-blur)) saturate(1.3) !important;');
    push('  backdrop-filter: blur(var(--oct-glass-blur)) saturate(1.3) !important;');
  }
  push('}');
  push('html[data-oct-global="1"] [data-slot="automations-panel"] .bg-v2-background-bg-base,');
  push('html[data-oct-global="1"] [data-slot="automations-panel"] .bg-v2-background-bg-deep,');
  push('html[data-oct-global="1"] [data-slot="automations-panel"] [class*="bg-v2-background-bg-layer"] { background-color: transparent !important; }');

  // Chat timeline + markdown: replace opaque black tool bars, file cards, code blocks and tables with translucent liquid-glass surfaces.
  push('html[data-oct-global="1"] [data-component="collapsed-tool-group"] > [data-component="collapsible"].tool-collapsible > [data-slot="collapsible-trigger"][aria-expanded="true"],');
  push('html[data-oct-global="1"] :is([data-component="edit-tool"], [data-component="write-tool"], [data-component="apply-patch-tool"]) > [data-component="collapsible"] > [data-slot="collapsible-trigger"][aria-expanded="true"],');
  push('html[data-oct-global="1"] :is([data-component="edit-tool"], [data-component="write-tool"], [data-component="apply-patch-tool"]) > [data-component="collapsible"] > [data-slot="collapsible-trigger"][data-locked],');
  push('html[data-oct-global="1"] [data-component="accordion"][data-scope="apply-patch"] [data-slot="accordion-header"] {');
  push('  background: linear-gradient(135deg, rgba(30, 28, 56, 0.52), rgba(12, 12, 24, 0.62)) !important;');
  push('  border: 1px solid rgba(255, 255, 255, 0.10) !important;');
  push('  border-radius: 10px !important;');
  push('  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.10), 0 6px 18px rgba(0, 0, 0, 0.16) !important;');
  push('}');
  push('html[data-oct-global="1"] [data-component="accordion"][data-scope="apply-patch"] [data-slot="accordion-header"] { overflow: hidden; }');
  push('html[data-oct-global="1"] [data-component="markdown"] [data-component="markdown-code"] {');
  push('  --markdown-code-background: transparent !important;');
  push('  --markdown-shell-code-background: transparent !important;');
  push('}');
  push('html[data-oct-global="1"] [data-component="markdown"] [data-component="markdown-code"] > pre,');
  push('html[data-oct-global="1"] [data-component="markdown"] [data-component="markdown-code"] pre.highlights,');
  push('html[data-oct-global="1"] [data-component="markdown"] [data-component="markdown-code"] .highlights {');
  push('  background: linear-gradient(135deg, rgba(28, 26, 54, 0.50), rgba(10, 10, 22, 0.62)) !important;');
  push('  background-color: rgba(12, 12, 24, 0.54) !important;');
  push('  border: 1px solid rgba(255, 255, 255, 0.10) !important;');
  push('  border-radius: 10px !important;');
  push('  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08), 0 6px 18px rgba(0, 0, 0, 0.16) !important;');
  push('}');
  push('html[data-oct-global="1"] [data-component="markdown"] [data-component="markdown-table"] {');
  push('  background: linear-gradient(135deg, rgba(28, 26, 54, 0.46), rgba(10, 10, 22, 0.56)) !important;');
  push('  box-shadow: inset 0 0 0 0.5px rgba(255, 255, 255, 0.12), 0 8px 22px rgba(0, 0, 0, 0.16) !important;');
  push('  border-radius: 10px !important;');
  push('}');
  push('html[data-oct-global="1"] [data-component="markdown"] [data-component="markdown-table"] tbody {');
  push('  background: transparent !important;');
  push('  box-shadow: none !important;');
  push('}');
  push('html[data-oct-global="1"] [data-slot="user-message-text"] {');
  push('  background: linear-gradient(135deg, rgba(34, 30, 58, 0.50), rgba(14, 14, 28, 0.58)) !important;');
  push('  border: 1px solid rgba(255, 255, 255, 0.10) !important;');
  push('  border-radius: 12px !important;');
  push('  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.10), 0 6px 18px rgba(0, 0, 0, 0.16) !important;');
  push('}');
  push('html[data-oct-global="1"] [data-slot="user-message-attachment"] { background: rgba(255, 255, 255, 0.06) !important; border-radius: 10px !important; }');

  // Liquid glass composer + dialogs.
  if (glass.enabled) {
    push('form[data-component="composer"] {');
    push('  border-radius: var(--oct-radius) !important;');
    if (glass.border) {
      push('  border: 1px solid transparent !important;');
      push('  background: linear-gradient(135deg, rgba(32, 30, 56, calc(var(--oct-glass-opacity) + 0.10)), rgba(12, 12, 26, var(--oct-glass-opacity))) padding-box, linear-gradient(135deg, rgba(255, 255, 255, 0.34), rgba(255, 255, 255, 0.06) 38%, color-mix(in srgb, var(--oct-accent) 55%, transparent)) border-box !important;');
    } else {
      push('  border: 0 !important;');
      push('  background: linear-gradient(135deg, rgba(32, 30, 56, calc(var(--oct-glass-opacity) + 0.10)), rgba(12, 12, 26, var(--oct-glass-opacity))) !important;');
    }
    if (blurActive) {
      push('  -webkit-backdrop-filter: blur(var(--oct-glass-blur)) saturate(1.6) brightness(1.04) !important;');
      push('  backdrop-filter: blur(var(--oct-glass-blur)) saturate(1.6) brightness(1.04) !important;');
    }
    push('  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.42), 0 2px 10px rgba(0, 0, 0, 0.22), inset 0 1px 0 rgba(255, 255, 255, 0.22), inset 0 -1px 0 rgba(255, 255, 255, 0.05)');
    push(glass.glow ? '    , 0 0 30px color-mix(in srgb, var(--oct-accent) 30%, transparent) !important;' : '    !important;');
    push('  transition: box-shadow .22s ease, border-color .22s ease, background .22s ease;');
    push('}');
    push('form[data-component="composer"]:focus-within {');
    if (glass.border) {
      push('  background: linear-gradient(135deg, rgba(34, 32, 60, calc(var(--oct-glass-opacity) + 0.12)), rgba(12, 12, 26, var(--oct-glass-opacity))) padding-box, linear-gradient(135deg, rgba(255, 255, 255, 0.42), color-mix(in srgb, var(--oct-accent) 75%, transparent) 55%, color-mix(in srgb, var(--oct-accent-2) 65%, transparent)) border-box !important;');
    }
    push('  box-shadow: 0 20px 52px rgba(0, 0, 0, 0.46), inset 0 1px 0 rgba(255, 255, 255, 0.26), inset 0 -1px 0 rgba(255, 255, 255, 0.06),');
    push(glass.glow ? '    0 0 44px color-mix(in srgb, var(--oct-accent) 52%, transparent) !important;' : '    0 0 0 1px color-mix(in srgb, var(--oct-accent) 45%, transparent) !important;');
    push('}');
    push('[data-component="dialog-v2"] [data-slot="dialog-container"] { background: transparent !important; box-shadow: none !important; }');
    push('[data-component="dialog-v2"] [data-slot="dialog-content"] {');
    push('  border-radius: var(--oct-radius) !important;');
    push('  background: linear-gradient(145deg, rgba(24, 24, 42, calc(var(--oct-glass-opacity) + 0.08)), rgba(10, 10, 20, var(--oct-glass-opacity))) !important;');
    if (blurActive) {
      push('  -webkit-backdrop-filter: blur(var(--oct-glass-blur)) saturate(1.35) !important;');
      push('  backdrop-filter: blur(var(--oct-glass-blur)) saturate(1.35) !important;');
    }
    push('  border: 1px solid rgba(255, 255, 255, 0.14) !important;');
    push(glass.glow
      ? '  box-shadow: 0 18px 60px rgba(0, 0, 0, 0.5), 0 0 32px color-mix(in srgb, var(--oct-accent) 28%, transparent) !important;'
      : '  box-shadow: 0 18px 60px rgba(0, 0, 0, 0.5) !important;');
    push('}');
    if (blurActive) {
      push('[data-testid="settings-screen"] [data-component="settings-list"] {');
      push('  -webkit-backdrop-filter: blur(calc(var(--oct-glass-blur) * 0.6));');
      push('  backdrop-filter: blur(calc(var(--oct-glass-blur) * 0.6));');
      push('}');
    }
  }

  if (theme.font.enabled) {
    push(`body, body * { font-family: ${theme.font.family} !important; }`);
    push('code, pre, kbd, samp, [data-component="composer-editor"] code { font-family: var(--v2-font-family-code, ui-monospace, monospace) !important; }');
  }

  return lines.join('\n') + '\n';
}

/* ------------------------------------------------------------------ */
/* Wallpapers                                                          */
/* ------------------------------------------------------------------ */

function ensureWallpaperDir() {
  fs.mkdirSync(getWallpapersDir(), { recursive: true });
}

function uniqueWallpaperPath(name) {
  const safe = sanitizeWallpaperName(name);
  const ext = path.extname(safe);
  const stem = safe.slice(0, safe.length - ext.length);
  let candidate = safe;
  let i = 2;
  while (fs.existsSync(path.join(getWallpapersDir(), candidate))) {
    candidate = `${stem}-${i}${ext}`;
    i += 1;
  }
  return { name: candidate, full: path.join(getWallpapersDir(), candidate) };
}

function listWallpapers() {
  const dir = getWallpapersDir();
  if (!fs.existsSync(dir)) return [];
  const items = [];
  for (const name of fs.readdirSync(dir)) {
    if (!isSupportedWallpaper(name)) continue;
    try {
      const stat = fs.statSync(path.join(dir, name));
      if (!stat.isFile()) continue;
      items.push({
        name,
        kind: isVideoFile(name) ? 'video' : 'image',
        ext: path.extname(name).toLowerCase(),
        size: stat.size,
        mtime: stat.mtimeMs,
        url: `/wallpapers/${encodeURIComponent(name)}`,
      });
    } catch {
      /* ignore */
    }
  }
  items.sort((a, b) => b.mtime - a.mtime);
  return items;
}

function importWallpaperFromFile(filePath) {
  ensureWallpaperDir();
  if (!filePath || !fs.existsSync(filePath)) throw new Error(`壁纸文件不存在: ${filePath}`);
  const stat = fs.statSync(filePath);
  if (!stat.isFile()) throw new Error(`不是文件: ${filePath}`);
  if (!isSupportedWallpaper(filePath)) throw new Error(`不支持的壁纸格式: ${path.extname(filePath) || '(无扩展名)'}`);
  const dst = path.join(getWallpapersDir(), sanitizeWallpaperName(path.basename(filePath)));
  if (path.resolve(filePath) !== path.resolve(dst)) fs.copyFileSync(filePath, dst);
  return path.basename(dst);
}

function guessExtFromContentType(contentType, url) {
  const ct = String(contentType || '').toLowerCase();
  if (ct.includes('video/mp4')) return '.mp4';
  if (ct.includes('video/webm')) return '.webm';
  if (ct.includes('video/ogg')) return '.ogv';
  if (ct.includes('video/quicktime')) return '.mov';
  if (ct.includes('image/png')) return '.png';
  if (ct.includes('image/jpeg')) return '.jpg';
  if (ct.includes('image/webp')) return '.webp';
  if (ct.includes('image/gif')) return '.gif';
  if (ct.includes('image/svg')) return '.svg';
  try {
    const ext = path.extname(new URL(url).pathname).toLowerCase();
    if (isSupportedWallpaper(`x${ext}`)) return ext;
  } catch {
    /* ignore */
  }
  return '.jpg';
}

async function importWallpaperFromUrl(url) {
  ensureWallpaperDir();
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`无效的 URL: ${url}`);
  }
  if (!/^https?:$/.test(parsed.protocol)) throw new Error('只支持 http/https 壁纸链接');
  const res = await fetch(parsed.href, { redirect: 'follow', signal: AbortSignal.timeout(120000) });
  if (!res.ok) throw new Error(`下载失败 HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (!buf.length) throw new Error('下载内容为空');
  let base = path.basename(parsed.pathname) || 'wallpaper';
  if (!isSupportedWallpaper(base)) base += guessExtFromContentType(res.headers.get('content-type'), parsed.href);
  const target = uniqueWallpaperPath(base);
  fs.writeFileSync(target.full, buf);
  return target.name;
}

async function resolveWallpaperSource(source) {
  if (!source) return null;
  if (typeof source !== 'string') throw new Error('无效的壁纸来源');
  if (/^https?:\/\//i.test(source)) return importWallpaperFromUrl(source);
  const inLibrary = path.join(getWallpapersDir(), path.basename(source));
  if (!source.includes('/') && !source.includes('\\') && fs.existsSync(inLibrary)) return path.basename(source);
  if (fs.existsSync(source)) return importWallpaperFromFile(source);
  throw new Error(`找不到壁纸: ${source}`);
}

function removeWallpaper(name) {
  const safe = sanitizeWallpaperName(name);
  const file = path.join(getWallpapersDir(), safe);
  if (!fs.existsSync(file)) throw new Error(`壁纸不存在: ${name}`);
  const config = loadConfig();
  let changed = false;
  for (const slot of SLOT_KEYS) {
    if (config.slots[slot].wallpaper === safe) {
      config.slots[slot].wallpaper = null;
      changed = true;
    }
  }
  fs.unlinkSync(file);
  if (changed) saveConfig(config);
  return { removed: safe, config: changed ? loadConfig() : config };
}

/* ------------------------------------------------------------------ */
/* Slots & theme                                                       */
/* ------------------------------------------------------------------ */

function parseBool(value) {
  return value === true || value === 'true' || value === '1' || value === 'on';
}

function parseSlotValue(key, value) {
  if (['opacity', 'dim', 'blur', 'offsetX', 'offsetY'].includes(key)) {
    const n = Number(value);
    if (!Number.isFinite(n)) throw new Error(`${key} 需要数字`);
    return n;
  }
  if (key === 'enabled') return parseBool(value);
  return value;
}

function setSlot(slot, patch) {
  if (!SLOT_KEYS.includes(slot)) throw new Error(`未知槽位: ${slot}（可用: ${SLOT_KEYS.join(', ')}）`);
  const config = loadConfig();
  const next = { ...config.slots[slot] };
  for (const [key, rawValue] of Object.entries(patch || {})) {
    if (!['wallpaper', 'we', 'fit', 'position', 'offsetX', 'offsetY', 'opacity', 'dim', 'blur', 'enabled'].includes(key)) continue;
    if (key === 'wallpaper') {
      if (rawValue === null || rawValue === '' || rawValue === false) {
        next.wallpaper = null;
        next.we = null;
      } else {
        const name = String(rawValue);
        if (!fs.existsSync(path.join(getWallpapersDir(), name))) throw new Error(`壁纸库中没有: ${name}`);
        next.wallpaper = name;
        next.we = null;
      }
      continue;
    }
    if (key === 'we') {
      if (rawValue === null || rawValue === '' || rawValue === false) {
        next.we = null;
      } else {
        const we = normalizeWe(rawValue);
        if (!we) throw new Error('无效的 Wallpaper Engine 引用');
        next.we = we;
        next.wallpaper = null;
      }
      continue;
    }
    next[key] = parseSlotValue(key, rawValue);
  }
  config.slots[slot] = normalizeSlot(next, config.slots[slot]);
  return saveConfig(config);
}

async function swapWallpaper(slot, source, options = {}) {
  if (!SLOT_KEYS.includes(slot)) throw new Error(`未知槽位: ${slot}`);
  const name = await resolveWallpaperSource(source);
  const patch = { wallpaper: name, enabled: true };
  for (const key of ['fit', 'position', 'offsetX', 'offsetY', 'opacity', 'dim', 'blur']) {
    if (options[key] !== undefined) patch[key] = parseSlotValue(key, options[key]);
  }
  return setSlot(slot, patch);
}

function clearSlot(slot) {
  return setSlot(slot, { wallpaper: null, we: null });
}

function setTheme(patch) {
  const config = loadConfig();
  const next = JSON.parse(JSON.stringify(config));
  const src = patch && typeof patch === 'object' ? patch : {};
  for (const [key, value] of Object.entries(src)) {
    if (key === 'glass' && value && typeof value === 'object') {
      Object.assign(next.theme.glass, value);
    } else if (key === 'font' && value && typeof value === 'object') {
      Object.assign(next.theme.font, value);
    } else if (key === 'effects' && value && typeof value === 'object') {
      Object.assign(next.theme.effects, value);
    } else if (key === 'performance' && value && typeof value === 'object') {
      Object.assign(next.theme.performance, value);
    } else if (['accent', 'accent2', 'radius'].includes(key)) {
      next.theme[key] = parseSlotValue(key, value);
    } else if (['glass.blur', 'glass.opacity', 'glass.enabled', 'glass.border', 'glass.glow'].includes(key)) {
      next.theme.glass[key.slice(6)] = parseSlotValue(key.slice(6), value);
    } else if (key === 'font.enabled' || key === 'font.family') {
      next.theme.font[key.slice(5)] = value;
    } else if (key === 'effects.petals' || key === 'effects.vignette') {
      next.theme.effects[key.slice(8)] = parseBool(value);
    } else if (key === 'performance.sceneFps' || key === 'performance.sceneDpr') {
      next.theme.performance[key.slice(12)] = parseSlotValue(key.slice(12), value);
    } else if (key === 'performance.sceneQuality') {
      next.theme.performance.sceneQuality = value;
    }
  }
  return saveConfig(next);
}

function setLocalization(patch) {
  const config = loadConfig();
  const next = JSON.parse(JSON.stringify(config));
  const src = patch && typeof patch === 'object' ? patch : {};
  if (src.zh !== undefined) next.localization.zh = parseBool(src.zh);
  return saveConfig(next);
}

function resetSlot(slot) {
  if (!SLOT_KEYS.includes(slot)) throw new Error(`未知槽位: ${slot}`);
  const config = loadConfig();
  config.slots[slot] = defaultSlot(SLOTS_META[slot].defaultDim);
  return saveConfig(config);
}

function resetAll() {
  const samples = orderedSampleNames();
  const config = defaultConfig(samples);
  return saveConfig(config);
}

/* ------------------------------------------------------------------ */
/* Presets                                                             */
/* ------------------------------------------------------------------ */

function sanitizePresetName(name) {
  const s = String(name || '').trim().replace(/[\\/:*?"<>|]/g, '_');
  if (!s) throw new Error('预设名称不能为空');
  return s.slice(0, 80);
}

function presetPath(name) {
  return path.join(getPresetsDir(), `${sanitizePresetName(name)}.json`);
}

function savePreset(name, config) {
  fs.mkdirSync(getPresetsDir(), { recursive: true });
  const presetName = sanitizePresetName(name);
  const source = config ? normalizeConfig(config) : loadConfig();
  const data = { format: 'opencode-theme-preset', version: 1, name: presetName, savedAt: new Date().toISOString(), config: source };
  writeFileAtomic(presetPath(presetName), JSON.stringify(data, null, 2));
  return data;
}

function listPresets() {
  const dir = getPresetsDir();
  if (!fs.existsSync(dir)) return [];
  const result = [];
  for (const file of fs.readdirSync(dir)) {
    if (!file.endsWith('.json')) continue;
    try {
      const data = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
      result.push({
        name: data.name || file.slice(0, -5),
        savedAt: data.savedAt || null,
        wallpapers: SLOT_KEYS.map((k) => data.config?.slots?.[k]?.wallpaper).filter(Boolean),
      });
    } catch {
      /* ignore broken preset */
    }
  }
  result.sort((a, b) => String(b.savedAt || '').localeCompare(String(a.savedAt || '')));
  return result;
}

function readPreset(name) {
  const file = presetPath(name);
  if (!fs.existsSync(file)) throw new Error(`预设不存在: ${name}`);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function applyPreset(name) {
  const data = readPreset(name);
  const config = normalizeConfig(data.config);
  for (const slot of SLOT_KEYS) {
    const wp = config.slots[slot].wallpaper;
    if (wp && !fs.existsSync(path.join(getWallpapersDir(), wp))) config.slots[slot].wallpaper = null;
  }
  return saveConfig(config);
}

function deletePreset(name) {
  const file = presetPath(name);
  if (!fs.existsSync(file)) throw new Error(`预设不存在: ${name}`);
  fs.unlinkSync(file);
  return { deleted: sanitizePresetName(name) };
}

function exportPreset(name) {
  const data = readPreset(name);
  const wallpapers = {};
  for (const slot of SLOT_KEYS) {
    const wp = data.config?.slots?.[slot]?.wallpaper;
    if (!wp || wallpapers[wp]) continue;
    const file = path.join(getWallpapersDir(), wp);
    if (fs.existsSync(file)) wallpapers[wp] = fs.readFileSync(file).toString('base64');
  }
  return {
    format: 'opencode-theme-bundle',
    version: 1,
    name: data.name || sanitizePresetName(name),
    exportedAt: new Date().toISOString(),
    config: data.config,
    wallpapers,
  };
}

function importPreset(payload, options = {}) {
  let data = payload;
  if (typeof payload === 'string') data = JSON.parse(payload);
  if (!data || typeof data !== 'object') throw new Error('无效的预设文件');
  if (data.format !== 'opencode-theme-bundle' && data.format !== 'opencode-theme-preset') {
    throw new Error('不是 opencode-theme 预设文件');
  }
  ensureWallpaperDir();
  if (data.wallpapers && typeof data.wallpapers === 'object') {
    for (const [rawName, b64] of Object.entries(data.wallpapers)) {
      const name = sanitizeWallpaperName(rawName);
      if (!isSupportedWallpaper(name) || typeof b64 !== 'string') continue;
      const file = path.join(getWallpapersDir(), name);
      if (!fs.existsSync(file)) fs.writeFileSync(file, Buffer.from(b64, 'base64'));
    }
  }
  const config = normalizeConfig(data.config);
  for (const slot of SLOT_KEYS) {
    const wp = config.slots[slot].wallpaper;
    if (wp && !fs.existsSync(path.join(getWallpapersDir(), wp))) config.slots[slot].wallpaper = null;
  }
  const saved = saveConfig(config);
  const presetName = options.name || data.name;
  if (presetName && options.savePreset !== false) {
    try {
      savePreset(presetName, saved);
    } catch {
      /* non-fatal */
    }
  }
  return saved;
}

/* ------------------------------------------------------------------ */
/* CLI                                                                 */
/* ------------------------------------------------------------------ */

function printHelp() {
  console.log(`opencode-theme v${VERSION} — OpenCode Desktop 二次元主题注入器

用法: node core/theme_engine.js <命令> [参数]

安装 / 维护:
  --status                         查看安装、补丁、服务与当前主题状态
  --install [--restart|--force-kill]  注入主题到 OpenCode Desktop (自动备份原版 app.asar)
  --reapply [--restart|--force-kill]  重新应用注入 (OpenCode 更新后修复)
  --restore-original               恢复官方原版 app.asar (保留主题配置)
  --uninstall-completely           彻底卸载: 恢复原版并删除配置/壁纸/预设

主题配置:
  --swap <slot> <file|url>         为槽位设置壁纸 (left = 全屏壁纸；其余槽位为兼容保留)
  --clear-slot <slot>              清除槽位壁纸
  --set-slot <slot> key=value ...  修改槽位参数 (fit, position, offsetX, offsetY, opacity, dim, blur, enabled)
  --set-theme key=value ...        修改主题参数 (accent, accent2, radius, glass.blur, performance.sceneFps, performance.sceneDpr=0 自动高清, ...)
  --set-localization zh=on|off     打开或关闭设置页中文汉化
  --reset-all                      恢复默认主题配置
  --list-slots                     列出槽位状态
  --list-wallpapers                列出壁纸库

预设:
  --list-presets                   列出预设
  --save-preset <name>             保存当前主题为预设
  --apply-preset <name>            应用预设
  --delete-preset <name>           删除预设
  --export-preset <name> [out]     导出预设 (含壁纸 base64) 为 .json 文件
  --import-preset <file>           导入预设并应用

其他:
  --list-we                        列出 Steam Wallpaper Engine 壁纸 (视频 / 场景)
  --swap-we <slot> <id>            使用 Wallpaper Engine 壁纸 (推荐 slot: left，全屏流式/WebGL 渲染，不复制文件)
  --start-media-server             启动本地媒体服务 (端口 ${PORTS.media})
  --studio [--no-open]             启动 Studio 工作台 (端口 ${PORTS.studio})
  --help                           显示帮助`);
}

function parseKeyValues(args) {
  const out = {};
  for (const arg of args) {
    const idx = arg.indexOf('=');
    if (idx === -1) throw new Error(`参数应为 key=value: ${arg}`);
    out[arg.slice(0, idx)] = arg.slice(idx + 1);
  }
  return out;
}

function slotSummary(configArg) {
  const config = configArg || loadConfig();
  return SLOT_KEYS.map((slot) => ({
    slot,
    label: SLOTS_META[slot].label,
    ...config.slots[slot],
    hasWallpaper: Boolean(
      (config.slots[slot].wallpaper && fs.existsSync(path.join(getWallpapersDir(), config.slots[slot].wallpaper))) ||
        config.slots[slot].we
    ),
  }));
}

async function main(argv) {
  const args = argv.slice();
  const has = (flag) => args.includes(flag);
  const take = (flag) => {
    const i = args.indexOf(flag);
    if (i === -1) return null;
    const v = args[i + 1];
    if (v === undefined || v.startsWith('--')) throw new Error(`${flag} 缺少参数`);
    args.splice(i, 2);
    return v;
  };
  const rest = () => args.filter((a) => !a.startsWith('--'));

  if (!args.length || has('--help') || has('-h')) return printHelp();

  if (has('--start-media-server')) {
    const { startMediaServer } = require('./media_server.js');
    startMediaServer({ configDir: getConfigDir(), port: Number(process.env.OPENCODE_THEME_PORT) || PORTS.media, onReady: (p) => console.log(`[opencode-theme] media server http://127.0.0.1:${p}`) });
    return;
  }

  if (has('--studio')) {
    const { startStudio } = require('../studio/server.js');
    const open = !has('--no-open');
    startStudio({ port: Number(process.env.OPENCODE_THEME_STUDIO_PORT) || PORTS.studio, open });
    return;
  }

  if (has('--status')) {
    const pc = require('./patch_core.js');
    console.log(JSON.stringify(await pc.getFullStatus(), null, 2));
    return;
  }
  if (has('--install') || has('--reapply')) {
    const pc = require('./patch_core.js');
    const res = await pc.installTheme({ restart: has('--restart'), forceKill: has('--force-kill'), reapply: has('--reapply') });
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  if (has('--restore-original')) {
    const pc = require('./patch_core.js');
    const res = await pc.restoreOriginal({ restart: has('--restart'), forceKill: has('--force-kill') });
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  if (has('--uninstall-completely')) {
    const pc = require('./patch_core.js');
    const res = await pc.uninstallCompletely({ restart: has('--restart'), forceKill: has('--force-kill') });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (has('--list-slots')) {
    console.log(JSON.stringify(slotSummary(), null, 2));
    return;
  }
  if (has('--list-wallpapers')) {
    console.log(JSON.stringify(listWallpapers(), null, 2));
    return;
  }
  if (has('--list-presets')) {
    console.log(JSON.stringify(listPresets(), null, 2));
    return;
  }
  if (has('--list-we')) {
    const we = require('./wallpaper_engine_bridge.js');
    console.log(JSON.stringify(await we.listWallpaperEngineWallpapers(), null, 2));
    return;
  }

  const swapSlot = take('--swap');
  if (swapSlot) {
    const source = args.find((a) => !a.startsWith('--'));
    if (!source) throw new Error('--swap 需要 <slot> <file|url>');
    args.splice(args.indexOf(source), 1);
    const position = take('--position');
    const fit = take('--fit');
    const dim = take('--dim');
    const config = await swapWallpaper(swapSlot, source, { position, fit, dim });
    console.log(`已为 ${swapSlot} 设置壁纸: ${config.slots[swapSlot].wallpaper}`);
    return;
  }
  const clear = take('--clear-slot');
  if (clear) {
    clearSlot(clear);
    console.log(`已清除槽位壁纸: ${clear}`);
    return;
  }
  const setSlotName = take('--set-slot');
  if (setSlotName) {
    const patch = parseKeyValues(rest());
    setSlot(setSlotName, patch);
    console.log(`已更新槽位 ${setSlotName}: ${JSON.stringify(patch)}`);
    return;
  }
  if (has('--set-theme')) {
    args.splice(args.indexOf('--set-theme'), 1);
    const patch = parseKeyValues(rest());
    setTheme(patch);
    console.log(`已更新主题: ${JSON.stringify(patch)}`);
    return;
  }
  if (has('--set-localization')) {
    args.splice(args.indexOf('--set-localization'), 1);
    const patch = parseKeyValues(rest());
    setLocalization(patch);
    console.log(`已更新设置页汉化: ${JSON.stringify(patch)}`);
    return;
  }
  if (has('--reset-all')) {
    resetAll();
    console.log('已恢复默认主题配置');
    return;
  }
  const savePresetName = take('--save-preset');
  if (savePresetName) {
    const data = savePreset(savePresetName);
    console.log(`已保存预设: ${data.name}`);
    return;
  }
  const applyPresetName = take('--apply-preset');
  if (applyPresetName) {
    applyPreset(applyPresetName);
    console.log(`已应用预设: ${applyPresetName}`);
    return;
  }
  const delPresetName = take('--delete-preset');
  if (delPresetName) {
    deletePreset(delPresetName);
    console.log(`已删除预设: ${delPresetName}`);
    return;
  }
  const exportName = take('--export-preset');
  if (exportName) {
    const out = args.find((a) => !a.startsWith('--'));
    const bundle = exportPreset(exportName);
    if (out) {
      fs.writeFileSync(out, JSON.stringify(bundle, null, 2));
      console.log(`已导出预设到: ${out}`);
    } else {
      console.log(JSON.stringify(bundle));
    }
    return;
  }
  const importFile = take('--import-preset');
  if (importFile) {
    const config = importPreset(fs.readFileSync(importFile, 'utf8'));
    console.log(`已导入并应用预设，槽位: ${SLOT_KEYS.map((k) => `${k}=${config.slots[k].wallpaper || '-'}`).join(', ')}`);
    return;
  }
  const swapWeSlot = take('--swap-we');
  if (swapWeSlot) {
    const id = args.find((a) => !a.startsWith('--'));
    if (!id) throw new Error('--swap-we 需要 <slot> <workshopId>');
    const we = require('./wallpaper_engine_bridge.js');
    const config = await we.swapWallpaperFromWE(swapWeSlot, id);
    const ref = config.slots[swapWeSlot].we;
    console.log(`已为 ${swapWeSlot} 设置 Wallpaper Engine 壁纸: ${ref ? `${ref.title} [${ref.kind}]` : '-'}`);
    return;
  }

  throw new Error('未知命令。使用 --help 查看帮助。');
}

module.exports = {
  VERSION,
  PORTS,
  VIDEO_EXTS,
  IMAGE_EXTS,
  SLOTS_META,
  SLOT_KEYS,
  FIT_VALUES,
  getConfigDir,
  getWallpapersDir,
  getPresetsDir,
  getBuildDir,
  getConfigPath,
  getCssPath,
  getBundledWallpapersDir,
  isVideoFile,
  isImageFile,
  isSupportedWallpaper,
  sanitizeWallpaperName,
  defaultConfig,
  normalizeConfig,
  ensureConfigDir,
  loadConfig,
  peekConfig,
  saveConfig,
  generateCss,
  listWallpapers,
  importWallpaperFromFile,
  importWallpaperFromUrl,
  resolveWallpaperSource,
  removeWallpaper,
  setSlot,
  swapWallpaper,
  clearSlot,
  setTheme,
  setLocalization,
  resetSlot,
  resetAll,
  savePreset,
  listPresets,
  readPreset,
  applyPreset,
  deletePreset,
  exportPreset,
  importPreset,
  slotSummary,
};

if (require.main === module) {
  main(process.argv.slice(2)).catch((err) => {
    console.error(`[opencode-theme] 错误: ${err && err.message ? err.message : err}`);
    process.exitCode = 1;
  });
}
