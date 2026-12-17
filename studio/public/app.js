/* OpenCode Theme Studio v1.3 front-end (vanilla JS, no build step) */
(function () {
  'use strict';

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  const VIDEO_RE = /\.(mp4|webm|ogg|ogv|mov|m4v)$/i;
  const PAGES = ['home', 'wallpapers', 'presets'];

  const state = {
    page: 'home',
    wpSource: 'we',
    theme: null,
    status: null,
    wallpapers: [],
    presets: [],
    we: null,
    weLoaded: false,
    weLoading: false,
    query: '',
    wpCategory: 'all',
    wpSort: 'default',
    wallpaperScroll: 0,
    draft: null,
    dirty: false,
    busy: false,
    focused: true,
  };

  function previewShouldRun() {
    return state.page === 'home' && document.visibilityState !== 'hidden' && state.focused;
  }

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function activeConfig() {
    return state.draft || (state.theme && state.theme.config) || null;
  }

  /* ------------------------------------------------------------------ */
  /* helpers                                                             */
  /* ------------------------------------------------------------------ */

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }

  function fmtBytes(n) {
    if (!Number.isFinite(n) || n <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB'];
    let i = 0;
    let v = n;
    while (v >= 1024 && i < units.length - 1) {
      v /= 1024;
      i += 1;
    }
    return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
  }

  function pct(v) {
    return `${Math.round(Number(v || 0) * 100)}%`;
  }

  function isVideo(name) {
    return VIDEO_RE.test(String(name || ''));
  }

  function mediaOrigin() {
    if (state.theme && state.theme.mediaUrl) return state.theme.mediaUrl;
    const port = (state.theme && state.theme.ports && state.theme.ports.media) || 8325;
    return `http://127.0.0.1:${port}`;
  }

  function weKindLabel(kind) {
    if (kind === 'scene') return '场景';
    if (kind === 'video') return '视频';
    if (kind === 'preview') return '预览图';
    if (kind === 'web') return '网页';
    return '不可用';
  }

  function weStamp(we) {
    if (!we) return '';
    const items = (state.we && state.we.items) || [];
    const live = items.find((x) => String(x.id) === String(we.id));
    return String((live && live.stamp) || we.stamp || '');
  }

  function wePreviewUrl(we) {
    const stamp = weStamp(we);
    return `/api/we/preview/${encodeURIComponent(we.id)}${stamp ? `?v=${encodeURIComponent(stamp)}` : ''}`;
  }

  function weMediaUrl(we, kind) {
    const stamp = weStamp(we);
    return `${mediaOrigin()}/we/${kind === 'preview' ? 'preview' : 'media'}/${encodeURIComponent(we.id)}${stamp ? `?v=${encodeURIComponent(stamp)}` : ''}`;
  }

  function wallpaperUrl(name) {
    const wp = state.wallpapers.find((w) => w.name === name);
    const stamp = wp ? `${Math.round(wp.mtime)}-${wp.size}` : '';
    return `/wallpapers/${encodeURIComponent(name)}${stamp ? `?v=${encodeURIComponent(stamp)}` : ''}`;
  }

  function scenePerf() {
    const cfg = activeConfig();
    const perf = (cfg && cfg.theme && cfg.theme.performance) || {};
    const fps = Number(perf.sceneFps);
    const dpr = Number(perf.sceneDpr);
    return {
      sceneFps: Number.isFinite(fps) ? Math.max(5, Math.min(60, Math.round(fps))) : 30,
      sceneDpr: Number.isFinite(dpr) ? Math.max(0, Math.min(2, dpr)) : 0,
      sceneQuality: ['low', 'balanced', 'high'].includes(perf.sceneQuality) ? perf.sceneQuality : 'balanced',
    };
  }

  function globalSlot() {
    const cfg = activeConfig();
    return cfg && cfg.slots ? cfg.slots.left : null;
  }

  function markDirty() {
    if (!state.draft) return;
    state.dirty = true;
    updateDirtyUI();
  }

  function updateDirtyUI() {
    const badge = $('#dirtyBadge');
    const apply = $('#btnApply');
    const discard = $('#btnDiscard');
    if (badge) badge.classList.toggle('hidden', !state.dirty);
    if (apply) {
      apply.disabled = !state.dirty || state.busy;
      apply.textContent = state.dirty ? '应用到 OpenCode' : '已应用到 OpenCode';
    }
    if (discard) discard.disabled = !state.dirty || state.busy;
  }

  function activeWeId() {
    const slot = globalSlot();
    return slot && slot.we ? String(slot.we.id) : '';
  }

  function activeLocalName() {
    const slot = globalSlot();
    return slot && !slot.we ? slot.wallpaper || '' : '';
  }

  function toast(message, type, ms) {
    const wrap = $('#toasts');
    const el = document.createElement('div');
    el.className = `toast ${type || 'info'}`;
    el.textContent = message;
    wrap.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transform = 'translateY(6px)';
      setTimeout(() => el.remove(), 220);
    }, ms || 3600);
  }

  async function api(path, options) {
    const opts = Object.assign({}, options || {});
    opts.headers = Object.assign({}, opts.headers || {});
    if (opts.body && typeof opts.body === 'object' && !(opts.body instanceof Blob) && !(opts.body instanceof File)) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(opts.body);
    }
    const res = await fetch(path, opts);
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    if (!res.ok || (data && data.ok === false)) {
      const err = new Error((data && data.error) || `请求失败 (HTTP ${res.status})`);
      err.code = data && data.code;
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function withBusy(btn, busyText, fn) {
    if (!btn) return fn();
    const original = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = `<span class="spin"></span>${esc(busyText || '处理中…')}`;
    return Promise.resolve()
      .then(fn)
      .finally(() => {
        btn.disabled = false;
        btn.innerHTML = original;
      });
  }

  /* ------------------------------------------------------------------ */
  /* navigation                                                          */
  /* ------------------------------------------------------------------ */

  function switchPage(page) {
    if (!PAGES.includes(page)) page = 'home';
    const prev = state.page;
    if (prev === 'wallpapers' && page !== 'wallpapers') {
      state.wallpaperScroll = window.scrollY || document.documentElement.scrollTop || 0;
    }
    state.page = page;
    $$('#mainNav .nav-item').forEach((b) => b.classList.toggle('active', b.dataset.page === page));
    PAGES.forEach((p) => $('#page-' + p).classList.toggle('active', p === page));
    if (page === 'wallpapers') {
      if (!state.weLoaded && !state.weLoading) loadWe(false, false);
      const weGrid = $('#weGrid');
      const localGrid = $('#wallpaperGrid');
      if (!weGrid || !weGrid.children.length) renderWe();
      if (!localGrid || !localGrid.children.length) renderLocal();
      const restoreY = Number(state.wallpaperScroll) || 0;
      requestAnimationFrame(() => {
        if (state.page === 'wallpapers') window.scrollTo(0, restoreY);
      });
    }
    if (page === 'home') {
      applyPreview();
      if (prev !== 'home') window.scrollTo(0, 0);
    } else if (page === 'presets' && prev !== 'presets') {
      window.scrollTo(0, 0);
    }
    setPreviewActive(previewShouldRun());
    try {
      history.replaceState(null, '', '#' + page);
    } catch {
      /* ignore */
    }
  }

  /* ------------------------------------------------------------------ */
  /* theme + global slot controls                                        */
  /* ------------------------------------------------------------------ */

  async function refreshTheme() {
    const data = await api('/api/theme');
    state.theme = data;
    state.draft = clone(data.config);
    state.dirty = false;
    renderThemeControls();
    renderSlotControls();
    updateDirtyUI();
    applyPreview();
    renderWe();
    renderLocal();
  }

  function applyServerTheme(data) {
    if (!data || !state.theme) return;
    if (data.config) state.theme.config = data.config;
    if (typeof data.css === 'string') state.theme.css = data.css;
    state.draft = clone(state.theme.config);
    state.dirty = false;
    renderThemeControls();
    renderSlotControls();
    updateDirtyUI();
    applyPreview();
    renderWe();
    renderLocal();
  }

  async function applyDraft() {
    if (!state.dirty || state.busy) return;
    state.busy = true;
    updateDirtyUI();
    renderStatus();
    await withBusy($('#btnApply'), '应用中…', async () => {
      try {
        const data = await api('/api/apply-config', { method: 'POST', body: { config: state.draft } });
        applyServerTheme(data);
        toast('已应用到 OpenCode（热更新生效）', 'ok', 3000);
      } catch (err) {
        toast(`应用失败：${err.message}`, 'err', 5000);
      }
    });
    state.busy = false;
    updateDirtyUI();
    renderStatus();
  }

  function discardDraft() {
    if (!state.dirty || !state.theme) return;
    state.draft = clone(state.theme.config);
    state.dirty = false;
    renderThemeControls();
    renderSlotControls();
    updateDirtyUI();
    applyPreview();
    renderWe();
    renderLocal();
    toast('已放弃未应用的修改', 'info', 2200);
  }

  function renderSlotControls() {
    const slot = globalSlot();
    if (!slot) return;
    const setVal = (sel, value) => {
      const el = $(sel);
      if (el) el.value = value;
    };
    setVal('#slotDim', slot.dim == null ? 0.35 : slot.dim);
    $('#dimVal').textContent = pct(slot.dim == null ? 0.35 : slot.dim);
    setVal('#slotOffsetX', slot.offsetX || 0);
    $('#posXVal').textContent = `${Math.round(Number(slot.offsetX) || 0)}%`;
    setVal('#slotOffsetY', slot.offsetY || 0);
    $('#posYVal').textContent = `${Math.round(Number(slot.offsetY) || 0)}%`;
    setVal('#slotOpacity', slot.opacity == null ? 1 : slot.opacity);
    $('#opacityVal').textContent = pct(slot.opacity == null ? 1 : slot.opacity);
    setVal('#slotBlur', slot.blur || 0);
    $('#blurVal').textContent = `${Math.round(Number(slot.blur) || 0)}px`;
    setVal('#slotFit', slot.fit || 'cover');
  }

  function renderThemeControls() {
    const t = activeConfig().theme;
    const setVal = (sel, value) => {
      const el = $(sel);
      if (el) el.value = value;
    };
    setVal('#accent', t.accent);
    setVal('#accentText', t.accent);
    setVal('#radius', t.radius);
    $('#radiusVal').textContent = `${t.radius}px`;
    setVal('#glassBlur', t.glass.blur);
    $('#glassBlurVal').textContent = `${t.glass.blur}px`;
    setVal('#glassOpacity', t.glass.opacity);
    $('#glassOpacityVal').textContent = pct(t.glass.opacity);
    $('#glassEnabled').checked = Boolean(t.glass.enabled);
    $('#fontEnabled').checked = Boolean(t.font.enabled);
    setVal('#fontFamily', t.font.family || '');
    const cfgLoc = activeConfig().localization || {};
    const zhBox = $('#zhLocalization');
    if (zhBox) zhBox.checked = cfgLoc.zh !== false;
    const perf = scenePerf();
    setVal('#sceneFps', String(perf.sceneFps));
    setVal('#sceneDpr', String(perf.sceneDpr));
    setVal('#sceneQuality', perf.sceneQuality);
  }

  /* ------------------------------------------------------------------ */
  /* preview (single fullscreen wallpaper + frosted sidebar)             */
  /* ------------------------------------------------------------------ */

  function parsePosition(pos) {
    const parts = String(pos || 'center center').toLowerCase().split(/\s+/);
    let x = 50;
    let y = 50;
    for (const p of parts) {
      if (p === 'left') x = 0;
      else if (p === 'right') x = 100;
      else if (p === 'top') y = 0;
      else if (p === 'bottom') y = 100;
    }
    return { x, y };
  }

  function clampNum(v, min, max) {
    return Math.max(min, Math.min(max, v));
  }

  function postScene(iframe, cmd, extra) {
    try {
      iframe.contentWindow.postMessage(Object.assign({ type: 'oct-scene-cmd', cmd }, extra || {}), '*');
    } catch {
      /* not ready */
    }
  }

  function removePreviewLayer(layer) {
    if (!layer) return;
    if (layer.__octCleanup) layer.__octCleanup();
    layer.remove();
  }

  function setPreviewActive(active) {
    const stage = $('#pvStage');
    const layer = stage && stage.querySelector(':scope > .oct-layer');
    if (!layer) return;
    layer.dataset.octPaused = active ? '0' : '1';
    const video = layer.querySelector('video');
    if (video) {
      if (active) {
        const p = video.play();
        if (p && p.catch) p.catch(() => {});
      } else {
        video.pause();
      }
    }
    const iframe = layer.querySelector('iframe.oct-scene-frame');
    if (iframe) postScene(iframe, active ? 'resume' : 'pause');
  }

  function fitPreview() {
    const win = $('#previewWindow');
    const stage = $('#pvStage');
    if (!win || !stage) return;
    const width = win.clientWidth || 1000;
    const scale = width / 1280;
    stage.style.transform = `scale(${scale})`;
    win.style.height = `${Math.round(800 * scale)}px`;
  }

  function buildPreviewLayer(slot) {
    const layer = document.createElement('div');
    layer.className = 'oct-layer';
    layer.setAttribute('aria-hidden', 'true');
    if (slot.we) {
      const we = slot.we;
      const kind = we.kind || 'video';
      if (kind === 'video') {
        const video = document.createElement('video');
        video.src = weMediaUrl(we, 'video');
        video.poster = wePreviewUrl(we);
        video.muted = true;
        video.defaultMuted = true;
        video.loop = true;
        video.autoplay = true;
        video.playsInline = true;
        video.preload = 'auto';
        video.setAttribute('muted', '');
        video.setAttribute('playsinline', '');
        video.setAttribute('loop', '');
        layer.appendChild(video);
        const p = video.play();
        if (p && p.catch) p.catch(() => {});
      } else if (kind === 'scene') {
        const poster = document.createElement('img');
        poster.className = 'oct-poster';
        poster.src = wePreviewUrl(we);
        poster.alt = '';
        poster.draggable = false;
        layer.appendChild(poster);
        const perf = scenePerf();
        const iframe = document.createElement('iframe');
        iframe.className = 'oct-scene-frame';
        iframe.setAttribute('tabindex', '-1');
        iframe.setAttribute('aria-hidden', 'true');
        iframe.setAttribute('allow', 'autoplay');
        iframe.style.opacity = '0';
        iframe.src =
          `${mediaOrigin()}/we/scene.html?id=${encodeURIComponent(we.id)}` +
          `&fit=${encodeURIComponent(slot.fit || 'cover')}` +
          `&fps=${encodeURIComponent(String(perf.sceneFps))}` +
          `&dpr=${encodeURIComponent(perf.sceneDpr === 0 ? '1' : String(perf.sceneDpr))}` +
          `&quality=${encodeURIComponent(perf.sceneQuality)}&localAssets=lazy`;
        layer.appendChild(iframe);
        layer.__octIframe = iframe;
        layer.__octFit = slot.fit || 'cover';
        const onMessage = (ev) => {
          if (!iframe.contentWindow || ev.source !== iframe.contentWindow) return;
          const data = ev.data;
          if (!data || data.type !== 'oct-scene') return;
          if (data.event === 'ready') {
            iframe.dataset.octReady = '1';
            applyPreviewMedia(layer, globalSlot() || slot);
            if (state.page !== 'home' || document.visibilityState === 'hidden') postScene(iframe, 'pause');
          }
        };
        window.addEventListener('message', onMessage);
        layer.__octCleanup = () => window.removeEventListener('message', onMessage);
      } else {
        const img = document.createElement('img');
        img.src = wePreviewUrl(we);
        img.alt = '';
        img.draggable = false;
        layer.appendChild(img);
      }
    } else if (slot.wallpaper) {
      const src = wallpaperUrl(slot.wallpaper);
      if (isVideo(slot.wallpaper)) {
        const video = document.createElement('video');
        video.src = src;
        video.muted = true;
        video.defaultMuted = true;
        video.loop = true;
        video.autoplay = true;
        video.playsInline = true;
        video.setAttribute('muted', '');
        video.setAttribute('playsinline', '');
        layer.appendChild(video);
        const p = video.play();
        if (p && p.catch) p.catch(() => {});
      } else {
        const img = document.createElement('img');
        img.src = src;
        img.alt = '';
        img.draggable = false;
        layer.appendChild(img);
      }
    }
    return layer;
  }

  function applyPreviewMedia(layer, slot) {
    const opacity = slot.opacity == null ? 1 : Number(slot.opacity);
    const blur = Number(slot.blur) || 0;
    const filter = blur > 0 ? `blur(${blur}px)` : '';
    const offsetX = Number(slot.offsetX) || 0;
    const offsetY = Number(slot.offsetY) || 0;
    const pad = Math.max(Math.abs(offsetX), Math.abs(offsetY));
    const il = offsetX - pad;
    const it = offsetY - pad;
    const iw = 100 + pad * 2;
    const ih = 100 + pad * 2;
    const base = parsePosition(slot.position);
    const posX = clampNum(base.x + offsetX, 0, 100);
    const posY = clampNum(base.y + offsetY, 0, 100);
    const objectPos = `${posX}% ${posY}%`;
    const poster = layer.querySelector('img.oct-poster');
    const iframe = layer.querySelector('iframe.oct-scene-frame');
    const ready = Boolean(iframe && iframe.dataset.octReady === '1');
    layer.querySelectorAll('img, video').forEach((media) => {
      media.style.objectFit = slot.fit || 'cover';
      media.style.objectPosition = media === poster ? '50% 50%' : objectPos;
      media.style.opacity = media === poster ? (ready ? '0' : String(opacity)) : String(opacity);
      media.style.display = media === poster && ready ? 'none' : '';
      media.style.filter = filter;
    });
    if (iframe) {
      iframe.style.opacity = ready ? String(opacity) : '0';
      iframe.style.filter = filter;
    }
    layer.style.setProperty('--oct-dim', String(slot.dim == null ? 0.35 : slot.dim));
    layer.style.setProperty('--oct-il', `${il}%`);
    layer.style.setProperty('--oct-it', `${it}%`);
    layer.style.setProperty('--oct-iw', `${iw}%`);
    layer.style.setProperty('--oct-ih', `${ih}%`);
    layer.style.setProperty('--oct-pos', objectPos);
    layer.style.setProperty('--oct-fit', slot.fit || 'cover');
  }

  function applyPreview() {
    if (!state.theme) return;
    const cfg = activeConfig();
    const theme = cfg.theme;
    const slot = cfg.slots.left;
    const win = $('#previewWindow');
    const stage = $('#pvStage');
    if (!win || !stage) return;
    win.style.setProperty('--pv-glass-blur', `${theme.glass.enabled ? theme.glass.blur : 0}px`);
    win.style.setProperty('--pv-glass-opacity', String(theme.glass.opacity));
    win.style.setProperty('--pv-sidebar-opacity', String(Math.min(0.92, Math.max(0.3, Number(theme.glass.opacity) + 0.14))));
    win.style.setProperty('--pv-radius', `${theme.radius}px`);
    win.style.setProperty('--pv-accent', theme.accent);
    win.classList.toggle('no-glass', !theme.glass.enabled);
    win.classList.toggle('no-blur', !theme.glass.enabled || !(Number(theme.glass.blur) > 0));
    win.classList.toggle('no-border', !theme.glass.border);
    win.classList.toggle('no-glow', !theme.glass.glow);
    fitPreview();

    const active = Boolean(cfg.active && slot && slot.enabled !== false && (slot.wallpaper || slot.we));
    const existing = stage.querySelector(':scope > .oct-layer');
    if (!active) {
      if (existing) removePreviewLayer(existing);
      return;
    }
    let key;
    if (slot.we) {
      const kind = slot.we.kind || 'video';
      const perf = scenePerf();
      key = `we|${slot.we.id}|${kind}|${weStamp(slot.we)}${kind === 'scene' ? `|${perf.sceneFps}|${perf.sceneDpr}|${perf.sceneQuality}` : ''}`;
    } else {
      const wp = state.wallpapers.find((w) => w.name === slot.wallpaper);
      const stamp = wp ? `${Math.round(wp.mtime)}-${wp.size}` : '';
      key = `${slot.wallpaper}|${isVideo(slot.wallpaper) ? 'video' : 'image'}|${stamp}`;
    }
    let layer = existing;
    if (!layer || layer.dataset.octKey !== key) {
      if (layer) removePreviewLayer(layer);
      layer = buildPreviewLayer(slot);
      layer.dataset.octKey = key;
      stage.insertBefore(layer, stage.firstChild);
    }
    applyPreviewMedia(layer, slot);
    if (slot.we && (slot.we.kind || 'video') === 'scene' && layer.__octIframe) {
      const nextFit = slot.fit || 'cover';
      if (layer.__octFit !== nextFit) {
        layer.__octFit = nextFit;
        postScene(layer.__octIframe, 'fit', { fit: nextFit });
      }
    }
    setPreviewActive(previewShouldRun());
  }

  /* ------------------------------------------------------------------ */
  /* wallpapers page                                                     */
  /* ------------------------------------------------------------------ */

  async function refreshWallpapers() {
    const data = await api('/api/wallpapers');
    state.wallpapers = data.wallpapers || [];
    const count = $('#localCount');
    if (count) count.textContent = String(state.wallpapers.length);
    renderLocal();
  }

  async function loadWe(showToast, force) {
    if (state.weLoading) return;
    state.weLoading = true;
    const hint = $('#weHint');
    if (hint && !state.we) hint.textContent = '正在扫描 Steam Wallpaper Engine 库…';
    const btn = $('#btnScanWe');
    try {
      const data = await api(`/api/we${force ? '?refresh=1' : ''}`);
      state.we = data;
      state.weLoaded = true;
      renderWe();
      if (showToast) toast(data.available ? `找到 ${data.count} 个 Wallpaper Engine 项目` : '未检测到 Wallpaper Engine 创意工坊目录', data.available ? 'ok' : 'info', 3500);
    } catch (err) {
      if (showToast) toast(`扫描 Wallpaper Engine 失败：${err.message}`, 'err');
      if (hint) hint.textContent = `扫描失败：${err.message}`;
    } finally {
      state.weLoading = false;
      if (btn) btn.disabled = false;
    }
  }

  function renderWe() {
    const grid = $('#weGrid');
    const hint = $('#weHint');
    const count = $('#weCount');
    if (!grid) return;
    if (grid.__octThumbObserver) {
      try { grid.__octThumbObserver.disconnect(); } catch { /* ignore */ }
      grid.__octThumbObserver = null;
    }
    const data = state.we;
    if (!data) {
      if (count) count.textContent = '—';
      if (hint) hint.textContent = state.weLoading ? '正在扫描 Steam Wallpaper Engine 库…' : '点击右上角「扫描 Wallpaper Engine」读取创意工坊壁纸。';
      return;
    }
    if (!data.available) {
      if (count) count.textContent = '0';
      if (hint) hint.textContent = '';
      grid.innerHTML = `<div class="wp-empty">未找到 Wallpaper Engine 壁纸。<br />请确认已安装 Steam 与 Wallpaper Engine，并订阅了壁纸。${data.steamRoot ? `<br /><span class="small">Steam: ${esc(data.steamRoot)}</span>` : ''}</div>`;
      return;
    }
    const q = state.query.trim().toLowerCase();
    let items = q ? data.items.filter((item) => [item.title, item.type, weKindLabel(item.kind), ...(item.tags || [])].join(' ').toLowerCase().includes(q)) : data.items.slice();
    if (state.wpCategory !== 'all') {
      if (state.wpCategory === 'other') items = items.filter((item) => !['scene', 'video', 'preview'].includes(item.kind));
      else items = items.filter((item) => item.kind === state.wpCategory);
    }
    if (state.wpSort === 'title-asc') items.sort((a, b) => String(a.title).localeCompare(String(b.title), 'zh-CN'));
    else if (state.wpSort === 'title-desc') items.sort((a, b) => String(b.title).localeCompare(String(a.title), 'zh-CN'));
    else if (state.wpSort === 'type') items.sort((a, b) => String(a.kind || '').localeCompare(String(b.kind || '')) || String(a.title).localeCompare(String(b.title), 'zh-CN'));
    else if (state.wpSort === 'added-desc') items.sort((a, b) => (Number(b.addedAt) || 0) - (Number(a.addedAt) || 0) || String(a.title).localeCompare(String(b.title), 'zh-CN'));
    else if (state.wpSort === 'added-asc') items.sort((a, b) => (Number(a.addedAt) || 0) - (Number(b.addedAt) || 0) || String(a.title).localeCompare(String(b.title), 'zh-CN'));
    else if (state.wpSort === 'size-desc') items.sort((a, b) => (Number(b.size) || 0) - (Number(a.size) || 0) || String(a.title).localeCompare(String(b.title), 'zh-CN'));
    else if (state.wpSort === 'size-asc') items.sort((a, b) => (Number(a.size) || 0) - (Number(b.size) || 0) || String(a.title).localeCompare(String(b.title), 'zh-CN'));
    const filtered = Boolean(q) || state.wpCategory !== 'all' || state.wpSort !== 'default';
    if (count) count.textContent = filtered ? `${items.length}/${data.count}` : String(data.count);
    if (hint) hint.textContent = `共 ${data.count} 个 Wallpaper Engine 项目${filtered ? ` · 当前显示 ${items.length} 个` : ''} · 点击「应用」即可铺满 OpenCode 全屏`;
    if (!items.length) {
      grid.innerHTML = `<div class="wp-empty">${data.count ? '没有符合筛选条件的 Wallpaper Engine 项目。' : '未找到 Wallpaper Engine 壁纸。'}</div>`;
      return;
    }
    const current = activeWeId();
    grid.innerHTML = items
      .map((item) => {
        const kindLabel = weKindLabel(item.kind);
        const badgeClass = item.kind === 'scene' ? 'scene' : '';
        const isCurrent = String(item.id) === current;
        const meta = (item.tags || []).slice(0, 2).map((t) => `#${esc(t)}`).join(' ');
        const thumbSrc = `/api/we/preview/${encodeURIComponent(item.id)}?v=${encodeURIComponent(item.stamp || '')}`;
        return `
        <div class="wp-card ${item.supported ? '' : 'wp-unsupported'} ${isCurrent ? 'active' : ''}" data-id="${esc(item.id)}">
          <div class="wp-thumb">
            <canvas class="wp-thumb-canvas" width="320" height="200" data-thumb-src="${esc(thumbSrc)}"></canvas>
            <span class="wp-badge ${badgeClass}">${esc(kindLabel)}</span>
            ${isCurrent ? '<span class="wp-current">当前使用</span>' : ''}
          </div>
          <div class="wp-body">
            <div class="wp-title" title="${esc(item.title)}">${esc(item.title)}</div>
            <div class="wp-meta">${esc(item.type || '')}${meta ? ' · ' + meta : ''}</div>
            <div class="wp-actions">
              <button class="btn btn-small btn-primary" data-action="we-apply" ${item.supported ? '' : 'disabled'}>${item.supported ? (isCurrent ? '重新应用' : '应用') : '暂不支持'}</button>
            </div>
          </div>
        </div>`;
      })
      .join('');
    hydrateStaticThumbs(grid);
  }

  function drawStaticThumb(canvas) {
    if (!canvas || canvas.dataset.thumbDrawn === '1') return;
    const src = canvas.dataset.thumbSrc;
    if (!src) return;
    if (!canvas.width || !canvas.height) {
      canvas.width = 320;
      canvas.height = 200;
    }
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      if (!canvas.isConnected || !canvas.width || !canvas.height || !img.naturalWidth || !img.naturalHeight) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const W = canvas.width;
      const H = canvas.height;
      const scale = Math.max(W / img.naturalWidth, H / img.naturalHeight);
      const w = img.naturalWidth * scale;
      const h = img.naturalHeight * scale;
      ctx.drawImage(img, (W - w) / 2, (H - h) / 2, w, h);
      canvas.dataset.thumbDrawn = '1';
    };
    img.onerror = () => { delete canvas.dataset.thumbDrawn; };
    img.src = src;
  }

  function hydrateStaticThumbs(root) {
    // Draw only the first frame of preview GIFs onto a small canvas, and only while near the viewport.
    // Offscreen canvases are resized to 0 so their backing stores are released (150 thumbnails used to hold ~85MB).
    if (root.__octThumbObserver) {
      try { root.__octThumbObserver.disconnect(); } catch { /* ignore */ }
      root.__octThumbObserver = null;
    }
    const canvases = Array.from(root.querySelectorAll('canvas[data-thumb-src]'));
    if (!canvases.length) return;
    if (typeof IntersectionObserver !== 'function') {
      canvases.forEach(drawStaticThumb);
      return;
    }
    const io = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        const canvas = entry.target;
        if (entry.isIntersecting) {
          drawStaticThumb(canvas);
        } else if (canvas.dataset.thumbDrawn === '1') {
          canvas.width = 0;
          canvas.height = 0;
          delete canvas.dataset.thumbDrawn;
        }
      });
    }, { rootMargin: '400px 0px' });
    root.__octThumbObserver = io;
    canvases.forEach((canvas) => io.observe(canvas));
  }

  function renderLocal() {
    const grid = $('#wallpaperGrid');
    const count = $('#localCount');
    if (!grid) return;
    const all = state.wallpapers;
    const q = state.query.trim().toLowerCase();
    let items = q ? all.filter((w) => [w.name, w.kind].join(' ').toLowerCase().includes(q)) : all.slice();
    if (state.wpCategory === 'image') items = items.filter((w) => w.kind !== 'video');
    else if (state.wpCategory === 'video') items = items.filter((w) => w.kind === 'video');
    if (state.wpSort === 'name-asc') items.sort((a, b) => String(a.name).localeCompare(String(b.name), 'zh-CN'));
    else if (state.wpSort === 'name-desc') items.sort((a, b) => String(b.name).localeCompare(String(a.name), 'zh-CN'));
    else if (state.wpSort === 'size-desc') items.sort((a, b) => (Number(b.size) || 0) - (Number(a.size) || 0));
    else if (state.wpSort === 'size-asc') items.sort((a, b) => (Number(a.size) || 0) - (Number(b.size) || 0));
    const filtered = Boolean(q) || state.wpCategory !== 'all' || state.wpSort !== 'default';
    if (count) count.textContent = filtered ? `${items.length}/${all.length}` : String(all.length);
    if (!items.length) {
      grid.innerHTML = `<div class="wp-empty">${all.length ? '没有符合筛选条件的本地壁纸。' : '壁纸库为空，点击右上角「上传壁纸」或把图片 / 视频拖到上方区域。'}</div>`;
      return;
    }
    const current = activeLocalName();
    grid.innerHTML = items
      .map((w) => {
        const isCurrent = w.name === current;
        const url = wallpaperUrl(w.name);
        const media = w.kind === 'video'
          ? `<video src="${url}" muted loop playsinline preload="metadata"></video>`
          : `<img src="${url}" alt="" loading="lazy" decoding="async" draggable="false" />`;
        return `
        <div class="wp-card ${isCurrent ? 'active' : ''}" data-name="${esc(w.name)}">
          <div class="wp-thumb">
            ${media}
            <span class="wp-badge local">${w.kind === 'video' ? '本地 · 视频' : '本地 · 图片'}</span>
            ${isCurrent ? '<span class="wp-current">当前使用</span>' : ''}
          </div>
          <div class="wp-body">
            <div class="wp-title" title="${esc(w.name)}">${esc(w.name)}</div>
            <div class="wp-meta">${esc(fmtBytes(w.size))} · ${esc(String(w.ext || '').replace('.', '').toUpperCase())}</div>
            <div class="wp-actions">
              <button class="btn btn-small btn-primary" data-action="wp-apply">${isCurrent ? '重新应用' : '应用'}</button>
              <button class="btn btn-small btn-ghost" data-action="wp-delete">删除</button>
            </div>
          </div>
        </div>`;
      })
      .join('');
  }

  function updateCategoryOptions() {
    const cat = $('#wpCategory');
    const sort = $('#wpSort');
    if (!cat || !sort) return;
    const isWe = state.wpSource === 'we';
    const cats = isWe
      ? [['all', '全部分类'], ['scene', '场景'], ['video', '视频'], ['preview', '预览图'], ['other', '其他']]
      : [['all', '全部类型'], ['image', '图片'], ['video', '视频']];
    const sorts = isWe
      ? [
          ['default', '默认排序'],
          ['title-asc', '标题 A → Z'],
          ['title-desc', '标题 Z → A'],
          ['type', '按类型'],
          ['added-desc', '下载时间（新 → 旧）'],
          ['added-asc', '下载时间（旧 → 新）'],
          ['size-desc', '文件大小（大 → 小）'],
          ['size-asc', '文件大小（小 → 大）'],
        ]
      : [
          ['default', '最近添加'],
          ['name-asc', '名称 A → Z'],
          ['name-desc', '名称 Z → A'],
          ['size-desc', '大小（大 → 小）'],
          ['size-asc', '大小（小 → 大）'],
        ];
    cat.innerHTML = cats.map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join('');
    sort.innerHTML = sorts.map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join('');
    if (!cats.some(([v]) => v === state.wpCategory)) state.wpCategory = 'all';
    if (!sorts.some(([v]) => v === state.wpSort)) state.wpSort = 'default';
    cat.value = state.wpCategory;
    sort.value = state.wpSort;
  }

  async function applyWe(id) {
    const item = ((state.we && state.we.items) || []).find((x) => String(x.id) === String(id));
    if (!item) {
      toast('未找到该 Wallpaper Engine 项目，请重新扫描', 'err');
      return;
    }
    const slot = globalSlot();
    if (!slot) return;
    slot.we = { id: item.id, title: item.title, kind: item.kind, stamp: item.stamp, preview: Boolean(item.previewPath) };
    slot.wallpaper = null;
    slot.enabled = true;
    markDirty();
    applyPreview();
    renderWe();
    renderLocal();
    switchPage('home');
    toast(`已载入首页预览：${item.title} · 调节位置/遮罩后点击「应用到 OpenCode」生效`, 'info', 4200);
  }

  async function applyLocal(name) {
    const slot = globalSlot();
    if (!slot) return;
    slot.wallpaper = name;
    slot.we = null;
    slot.enabled = true;
    markDirty();
    applyPreview();
    renderWe();
    renderLocal();
    switchPage('home');
    toast(`已载入首页预览：${name} · 调节后点击「应用到 OpenCode」生效`, 'info', 3800);
  }

  async function uploadFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    const btn = $('#btnPickWallpapers');
    await withBusy(btn, '上传中…', async () => {
      const uploaded = [];
      try {
        for (const file of files) {
          const res = await fetch(`/api/wallpapers?name=${encodeURIComponent(file.name)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/octet-stream' },
            body: file,
          });
          const data = await res.json().catch(() => null);
          if (!res.ok || !data || data.ok === false) throw new Error((data && data.error) || `上传失败 (HTTP ${res.status})`);
          uploaded.push(data.wallpaper.name);
        }
        await refreshWallpapers();
        if (uploaded.length) {
          await applyLocal(uploaded[0]);
          toast(uploaded.length > 1 ? `已上传 ${uploaded.length} 张壁纸，并载入「${uploaded[0]}」预览` : `已上传并载入「${uploaded[0]}」预览`, 'ok', 3500);
        }
      } catch (err) {
        toast(`上传失败：${err.message}`, 'err');
      }
    });
  }

  /* ------------------------------------------------------------------ */
  /* presets                                                             */
  /* ------------------------------------------------------------------ */

  async function refreshPresets() {
    const data = await api('/api/presets');
    state.presets = data.presets || [];
    renderPresets();
  }

  function renderPresets() {
    const list = $('#presetList');
    if (!list) return;
    if (!state.presets.length) {
      list.innerHTML = '<div class="empty">还没有预设。调整好壁纸与外观后，在上方输入名称点击「保存当前」。</div>';
      return;
    }
    list.innerHTML = state.presets
      .map((p) => {
        let when = '';
        try {
          when = p.savedAt ? new Date(p.savedAt).toLocaleString('zh-CN', { hour12: false }) : '';
        } catch {
          when = p.savedAt || '';
        }
        const wpCount = (p.wallpapers || []).length;
        const meta = `${when || '—'} · ${wpCount ? wpCount + ' 张本地壁纸' : '使用 Wallpaper Engine 引用或当前壁纸'}`;
        return `
        <div class="preset-item" data-name="${esc(p.name)}">
          <div class="preset-item-info">
            <div class="preset-item-name" title="${esc(p.name)}">${esc(p.name)}</div>
            <div class="preset-item-meta">${esc(meta)}</div>
          </div>
          <div class="preset-item-actions">
            <button class="btn btn-small btn-primary" data-action="preset-apply">应用</button>
            <button class="btn btn-small btn-secondary" data-action="preset-export">导出</button>
            <button class="btn btn-small btn-ghost btn-danger" data-action="preset-delete">删除</button>
          </div>
        </div>`;
      })
      .join('');
  }

  async function applyPreset(name) {
    try {
      const bundle = await api(`/api/presets/${encodeURIComponent(name)}`);
      if (!bundle || !bundle.config) throw new Error('预设内容为空');
      const draft = clone(bundle.config);
      const localNames = new Set(state.wallpapers.map((w) => w.name));
      for (const key of Object.keys(draft.slots || {})) {
        const slot = draft.slots[key];
        if (slot.wallpaper && !localNames.has(slot.wallpaper)) slot.wallpaper = null;
      }
      state.draft = draft;
      markDirty();
      renderThemeControls();
      renderSlotControls();
      applyPreview();
      renderWe();
      renderLocal();
      switchPage('home');
      toast(`已载入预设「${name}」到预览 · 点击「应用到 OpenCode」生效`, 'info', 3800);
    } catch (err) {
      toast(`载入预设失败：${err.message}`, 'err');
    }
  }

  async function exportPreset(name) {
    try {
      const res = await fetch(`/api/presets/${encodeURIComponent(name)}/export`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${name}.opencode-theme.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      toast(`已导出预设「${name}」`, 'ok');
    } catch (err) {
      toast(`导出失败：${err.message}`, 'err');
    }
  }

  /* ------------------------------------------------------------------ */
  /* status + inject / restore / uninstall                               */
  /* ------------------------------------------------------------------ */

  async function refreshStatus() {
    const data = await api('/api/status');
    state.status = data;
    renderStatus();
  }

  function renderStatus() {
    const s = state.status;
    if (!s) return;
    const patch = s.patch || {};
    const dot = $('#statusDot');
    const text = $('#statusText');
    const sub = $('#statusSub');
    if (!patch.found) {
      dot.className = 'status-dot err';
      text.textContent = '未找到 OpenCode';
      sub.textContent = '请确认已安装 OpenCode Desktop';
    } else if (patch.installed) {
      dot.className = 'status-dot ok';
      text.textContent = '已注入 OpenCode';
      sub.textContent = `${s.running ? '运行中' : '未运行'} · v${patch.appVersion || '?'}${s.ports && s.ports.mediaOnline ? ' · 热更新在线' : ''}`;
    } else {
      dot.className = 'status-dot warn';
      text.textContent = '尚未注入';
      sub.textContent = `${s.running ? 'OpenCode 运行中' : 'OpenCode 未运行'} · v${patch.appVersion || '?'}`;
    }
    const btnInstall = $('#btnInstall');
    btnInstall.textContent = patch.installed ? '重新注入 / 更新' : '注入到 OpenCode';
    btnInstall.disabled = !patch.found || state.busy;
    $('#btnRestore').disabled = !patch.backupExists || state.busy;
    $('#btnUninstall').disabled = state.busy;
    updateDirtyUI();
  }

  async function ensureRestartChoice(actionLabel) {
    if (!state.status || !state.status.running) return { ok: true, restart: false };
    const restart = window.confirm(`OpenCode Desktop 正在运行，${actionLabel}需要重启应用。\n\n点击「确定」自动重启 OpenCode；点击「取消」放弃本次操作。`);
    if (!restart) return { ok: false, restart: false };
    return { ok: true, restart: true };
  }

  async function doInstall() {
    if (state.busy) return;
    const choice = await ensureRestartChoice('注入主题');
    if (!choice.ok) return;
    const btn = $('#btnInstall');
    state.busy = true;
    renderStatus();
    await withBusy(btn, '注入中（约 1 分钟）…', async () => {
      try {
        const body = { restart: choice.restart, reapply: Boolean(state.status && state.status.patch && state.status.patch.installed) };
        let res;
        try {
          res = await api('/api/install', { method: 'POST', body });
        } catch (err) {
          if (err.code === 'APP_RUNNING') {
            if (!window.confirm('OpenCode Desktop 正在运行。是否结束进程、完成注入并自动重启？')) throw err;
            res = await api('/api/install', { method: 'POST', body: Object.assign({}, body, { restart: true }) });
          } else throw err;
        }
        toast(`注入成功${res.restarted ? '，正在重启 OpenCode' : ''}`, 'ok', 4500);
      } catch (err) {
        toast(`注入失败：${err.message}`, 'err', 6000);
      }
    });
    state.busy = false;
    await refreshStatus().catch(() => {});
  }

  async function doRestore() {
    if (state.busy) return;
    if (!window.confirm('确定恢复官方原版 app.asar 吗？\n主题配置、壁纸和预设会保留。')) return;
    const choice = await ensureRestartChoice('恢复原版');
    if (!choice.ok) return;
    state.busy = true;
    renderStatus();
    await withBusy($('#btnRestore'), '恢复中…', async () => {
      try {
        let res;
        try {
          res = await api('/api/restore', { method: 'POST', body: { restart: choice.restart } });
        } catch (err) {
          if (err.code === 'APP_RUNNING') {
            if (!window.confirm('OpenCode Desktop 正在运行。是否结束进程、恢复原版并自动重启？')) throw err;
            res = await api('/api/restore', { method: 'POST', body: { restart: true } });
          } else throw err;
        }
        toast(`已恢复官方原版${res.restarted ? '，正在重启 OpenCode' : ''}`, 'ok', 4000);
      } catch (err) {
        toast(`恢复失败：${err.message}`, 'err', 6000);
      }
    });
    state.busy = false;
    await refreshStatus().catch(() => {});
  }

  async function doUninstall() {
    if (state.busy) return;
    if (!window.confirm('确定彻底卸载吗？\n\n将恢复官方原版 app.asar，并删除配置目录（全部壁纸、预设、CSS）。此操作不可撤销。')) return;
    const choice = await ensureRestartChoice('彻底卸载');
    if (!choice.ok) return;
    state.busy = true;
    renderStatus();
    await withBusy($('#btnUninstall'), '卸载中…', async () => {
      try {
        let res;
        try {
          res = await api('/api/uninstall', { method: 'POST', body: { restart: choice.restart } });
        } catch (err) {
          if (err.code === 'APP_RUNNING') {
            if (!window.confirm('OpenCode Desktop 正在运行。是否结束进程、彻底卸载并自动重启？')) throw err;
            res = await api('/api/uninstall', { method: 'POST', body: { restart: true } });
          } else throw err;
        }
        toast(`已彻底卸载${res.restarted ? '，正在重启 OpenCode' : ''}`, 'ok', 4500);
        await Promise.all([refreshTheme(), refreshWallpapers(), refreshPresets()]).catch(() => {});
      } catch (err) {
        toast(`卸载失败：${err.message}`, 'err', 6000);
      }
    });
    state.busy = false;
    await refreshStatus().catch(() => {});
  }

  /* ------------------------------------------------------------------ */
  /* events                                                              */
  /* ------------------------------------------------------------------ */

  function bindEvents() {
    $('#mainNav').addEventListener('click', (e) => {
      const btn = e.target.closest('.nav-item');
      if (btn) switchPage(btn.dataset.page);
    });

    $('#btnApply').addEventListener('click', applyDraft);
    $('#btnDiscard').addEventListener('click', discardDraft);

    $('#btnRefresh').addEventListener('click', () => {
      if (state.dirty && !window.confirm('刷新会丢弃尚未应用到 OpenCode 的修改，继续吗？')) return;
      withBusy($('#btnRefresh'), '刷新中…', async () => {
        try {
          await Promise.all([refreshStatus(), refreshTheme(), refreshWallpapers(), refreshPresets()]);
          toast('已刷新', 'ok', 1800);
        } catch (err) {
          toast(`刷新失败：${err.message}`, 'err');
        }
      });
    });

    $('#btnOpenConfig').addEventListener('click', async () => {
      try {
        await api('/api/open-config', { method: 'POST', body: {} });
        toast('已在文件管理器中打开配置目录', 'ok', 2200);
      } catch (err) {
        toast(`打开失败：${err.message}`, 'err');
      }
    });

    $('#btnInstall').addEventListener('click', doInstall);
    $('#btnRestore').addEventListener('click', doRestore);
    $('#btnUninstall').addEventListener('click', doUninstall);

    /* ---- home: global wallpaper adjustments (draft only until Apply) ---- */
    const bindSlotRange = (id, key, labelId, fmt) => {
      const el = $(id);
      el.addEventListener('input', () => {
        const v = Number(el.value);
        const slot = globalSlot();
        if (slot) slot[key] = v;
        const label = $(labelId);
        if (label) label.textContent = fmt(v);
        markDirty();
        applyPreview();
      });
    };
    bindSlotRange('#slotDim', 'dim', '#dimVal', (v) => pct(v));
    bindSlotRange('#slotOffsetX', 'offsetX', '#posXVal', (v) => `${Math.round(v)}%`);
    bindSlotRange('#slotOffsetY', 'offsetY', '#posYVal', (v) => `${Math.round(v)}%`);
    bindSlotRange('#slotOpacity', 'opacity', '#opacityVal', (v) => pct(v));
    bindSlotRange('#slotBlur', 'blur', '#blurVal', (v) => `${Math.round(v)}px`);
    $('#slotFit').addEventListener('change', (e) => {
      const slot = globalSlot();
      if (slot) slot.fit = e.target.value;
      markDirty();
      applyPreview();
    });

    /* ---- home: appearance / performance (draft only until Apply) ---- */
    const color = $('#accent');
    const colorText = $('#accentText');
    color.addEventListener('input', () => {
      colorText.value = color.value;
      activeConfig().theme.accent = color.value;
      markDirty();
      applyPreview();
    });
    colorText.addEventListener('change', () => {
      const v = colorText.value.trim();
      if (!/^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(v)) {
        toast('请输入合法的十六进制颜色，例如 #ff7eb6', 'err');
        colorText.value = activeConfig().theme.accent;
        return;
      }
      color.value = v;
      activeConfig().theme.accent = v;
      markDirty();
      applyPreview();
    });
    $('#glassEnabled').addEventListener('change', (e) => {
      activeConfig().theme.glass.enabled = e.target.checked;
      markDirty();
      applyPreview();
    });
    $('#glassBlur').addEventListener('input', (e) => {
      const v = Number(e.target.value);
      $('#glassBlurVal').textContent = `${v}px`;
      activeConfig().theme.glass.blur = v;
      markDirty();
      applyPreview();
    });
    $('#glassOpacity').addEventListener('input', (e) => {
      const v = Number(e.target.value);
      $('#glassOpacityVal').textContent = pct(v);
      activeConfig().theme.glass.opacity = v;
      markDirty();
      applyPreview();
    });
    $('#radius').addEventListener('input', (e) => {
      const v = Number(e.target.value);
      $('#radiusVal').textContent = `${v}px`;
      activeConfig().theme.radius = v;
      markDirty();
      applyPreview();
    });
    $('#fontEnabled').addEventListener('change', (e) => {
      activeConfig().theme.font.enabled = e.target.checked;
      markDirty();
    });
    $('#fontFamily').addEventListener('change', (e) => {
      const v = e.target.value.trim();
      if (!v) return;
      activeConfig().theme.font.family = v;
      markDirty();
    });
    $('#zhLocalization').addEventListener('change', (e) => {
      const cfg = activeConfig();
      cfg.localization = Object.assign({}, cfg.localization, { zh: e.target.checked });
      markDirty();
    });
    $('#sceneFps').addEventListener('change', (e) => {
      const v = Number(e.target.value);
      activeConfig().theme.performance = Object.assign(scenePerf(), { sceneFps: v });
      markDirty();
      applyPreview();
    });
    $('#sceneDpr').addEventListener('change', (e) => {
      const v = Number(e.target.value);
      activeConfig().theme.performance = Object.assign(scenePerf(), { sceneDpr: v });
      markDirty();
      applyPreview();
    });
    $('#sceneQuality').addEventListener('change', (e) => {
      const v = e.target.value;
      activeConfig().theme.performance = Object.assign(scenePerf(), { sceneQuality: v });
      markDirty();
      applyPreview();
    });

    /* ---- wallpapers page ---- */
    $('#wpSourceTabs').addEventListener('click', (e) => {
      const btn = e.target.closest('.seg-btn');
      if (!btn) return;
      state.wpSource = btn.dataset.source;
      state.wpCategory = 'all';
      state.wpSort = 'default';
      $$('#wpSourceTabs .seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
      $('#wePanel').classList.toggle('hidden', state.wpSource !== 'we');
      $('#localPanel').classList.toggle('hidden', state.wpSource !== 'local');
      updateCategoryOptions();
      if (state.wpSource === 'we') {
        if (!state.weLoaded && !state.weLoading) loadWe(false, false);
        renderWe();
      } else {
        renderLocal();
      }
    });
    $('#wpCategory').addEventListener('change', (e) => {
      state.wpCategory = e.target.value;
      if (state.wpSource === 'we') renderWe();
      else renderLocal();
    });
    $('#wpSort').addEventListener('change', (e) => {
      state.wpSort = e.target.value;
      if (state.wpSource === 'we') renderWe();
      else renderLocal();
    });
    $('#wpSearch').addEventListener('input', (e) => {
      state.query = e.target.value;
      renderWe();
      renderLocal();
    });
    $('#btnScanWe').addEventListener('click', () => withBusy($('#btnScanWe'), '扫描中…', () => loadWe(true, true)));

    $('#btnPickWallpapers').addEventListener('click', () => $('#wallpaperInput').click());
    $('#wallpaperInput').addEventListener('change', (e) => {
      const files = Array.from(e.target.files || []);
      e.target.value = '';
      uploadFiles(files);
    });
    const dz = $('#dropzone');
    ['dragenter', 'dragover'].forEach((ev) =>
      dz.addEventListener(ev, (e) => {
        e.preventDefault();
        dz.classList.add('dragover');
      })
    );
    ['dragleave', 'drop'].forEach((ev) =>
      dz.addEventListener(ev, (e) => {
        e.preventDefault();
        dz.classList.remove('dragover');
      })
    );
    dz.addEventListener('drop', (e) => {
      if (e.dataTransfer && e.dataTransfer.files) uploadFiles(e.dataTransfer.files);
    });
    dz.addEventListener('click', () => $('#wallpaperInput').click());
    $('#btnUrlImport').addEventListener('click', () =>
      withBusy($('#btnUrlImport'), '导入中…', async () => {
        const url = $('#wallpaperUrl').value.trim();
        if (!/^https?:\/\//i.test(url)) {
          toast('请输入 http/https 开头的图片或视频直链', 'err');
          return;
        }
        try {
          const data = await api('/api/wallpapers/from-url', { method: 'POST', body: { url } });
          $('#wallpaperUrl').value = '';
          await refreshWallpapers();
          await applyLocal(data.wallpaper.name);
          toast(`已导入并载入「${data.wallpaper.name}」预览`, 'ok');
        } catch (err) {
          toast(`导入失败：${err.message}`, 'err');
        }
      })
    );

    $('#weGrid').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-action="we-apply"]');
      if (!btn) return;
      const card = btn.closest('.wp-card');
      if (!card) return;
      await withBusy(btn, '应用中…', () => applyWe(card.dataset.id));
    });

    const localGrid = $('#wallpaperGrid');
    localGrid.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      const card = btn.closest('.wp-card');
      const name = card.dataset.name;
      if (btn.dataset.action === 'wp-apply') {
        await withBusy(btn, '应用中…', () => applyLocal(name));
      } else if (btn.dataset.action === 'wp-delete') {
        if (!window.confirm(`确定从壁纸库删除「${name}」吗？`)) return;
        try {
          await api(`/api/wallpapers/${encodeURIComponent(name)}`, { method: 'DELETE' });
          await Promise.all([refreshWallpapers(), refreshTheme()]);
          toast(`已删除壁纸「${name}」`, 'ok');
        } catch (err) {
          toast(`删除失败：${err.message}`, 'err');
        }
      }
    });
    localGrid.addEventListener('mouseover', (e) => {
      if (e.target.tagName === 'VIDEO') {
        const p = e.target.play();
        if (p && p.catch) p.catch(() => {});
      }
    });
    localGrid.addEventListener('mouseout', (e) => {
      if (e.target.tagName === 'VIDEO') e.target.pause();
    });

    /* ---- presets page ---- */
    $('#btnSavePreset').addEventListener('click', () =>
      withBusy($('#btnSavePreset'), '保存中…', async () => {
        const input = $('#presetName');
        const name = input.value.trim() || `预设 ${new Date().toLocaleString('zh-CN', { hour12: false })}`;
        try {
          await api('/api/presets', { method: 'POST', body: { name, config: state.draft } });
          input.value = '';
          await refreshPresets();
          toast(`已保存预设「${name}」（包含当前预览中的修改）`, 'ok');
        } catch (err) {
          toast(`保存预设失败：${err.message}`, 'err');
        }
      })
    );
    $('#presetList').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      const item = btn.closest('.preset-item');
      const name = item.dataset.name;
      if (btn.dataset.action === 'preset-apply') await applyPreset(name);
      else if (btn.dataset.action === 'preset-export') await exportPreset(name);
      else if (btn.dataset.action === 'preset-delete') {
        if (!window.confirm(`确定删除预设「${name}」吗？`)) return;
        try {
          await api(`/api/presets/${encodeURIComponent(name)}`, { method: 'DELETE' });
          await refreshPresets();
          toast(`已删除预设「${name}」`, 'ok');
        } catch (err) {
          toast(`删除预设失败：${err.message}`, 'err');
        }
      }
    });
    $('#btnImportPreset').addEventListener('click', () => $('#presetInput').click());
    $('#presetInput').addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try {
        const parsed = JSON.parse(await file.text());
        const data = await api('/api/presets/import', {
          method: 'POST',
          body: { data: parsed, saveAs: parsed.name || file.name.replace(/\.opencode-theme\.json$|\.json$/i, '') },
        });
        applyServerTheme(data);
        await Promise.all([refreshTheme(), refreshWallpapers(), refreshPresets()]);
        toast(`已导入并应用预设「${parsed.name || file.name}」`, 'ok', 4000);
        switchPage('home');
      } catch (err) {
        toast(`导入预设失败：${err.message}`, 'err', 5000);
      }
    });
  }

  async function init() {
    bindEvents();
    updateCategoryOptions();
    fitPreview();
    if (typeof ResizeObserver === 'function') {
      const win = $('#previewWindow');
      if (win) new ResizeObserver(() => fitPreview()).observe(win);
    }
    window.addEventListener('resize', fitPreview);
    window.addEventListener('beforeunload', (e) => {
      if (!state.dirty) return;
      e.preventDefault();
      e.returnValue = '';
    });
    document.addEventListener('visibilitychange', () => {
      setPreviewActive(previewShouldRun());
    });
    // Pause the preview video/WebGL scene while another window (e.g. OpenCode) has focus.
    window.addEventListener('blur', () => {
      state.focused = false;
      setPreviewActive(false);
    });
    window.addEventListener('focus', () => {
      state.focused = true;
      setPreviewActive(previewShouldRun());
    });
    const hash = (location.hash || '').replace(/^#/, '');
    if (PAGES.includes(hash)) state.page = hash;
    try {
      await Promise.all([refreshStatus(), refreshTheme(), refreshWallpapers(), refreshPresets()]);
    } catch (err) {
      toast(`初始化失败：${err.message}`, 'err', 6000);
    }
    fitPreview();
    switchPage(state.page);
    loadWe(false, false);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
