/* OPENCODE_THEME_PRELOAD_START */
;(function () {
  'use strict';

  var SERVER_URL = 'http://127.0.0.1:8325';
  var CACHE_KEY = 'opencode-theme-injector-cache-v2';
  var VIDEO_RE = /\.(mp4|webm|ogg|ogv|mov|m4v)$/i;

  if (window.__octThemeInjector) return;
  window.__octThemeInjector = true;

  var state = {
    version: null,
    config: null,
    css: '',
    stamps: {},
    connected: false,
    styleEl: null,
    layer: null,
    es: null,
    pollTimer: null,
    ensureTimer: null,
    syncTimer: null,
    sseRetry: null,
    started: false
  };

  function safe(fn) {
    try {
      return fn();
    } catch (err) {
      return undefined;
    }
  }

  function isVideo(name) {
    return VIDEO_RE.test(String(name || ''));
  }

  function ensureStyleEl() {
    if (state.styleEl && state.styleEl.isConnected) return state.styleEl;
    var existing = document.getElementById('oct-theme-style');
    if (existing) {
      state.styleEl = existing;
      return existing;
    }
    var parent = document.head || document.documentElement;
    if (!parent) return null;
    var el = document.createElement('style');
    el.id = 'oct-theme-style';
    el.setAttribute('data-oct-theme', '1');
    parent.appendChild(el);
    state.styleEl = el;
    return el;
  }

  function applyCss(css) {
    var el = ensureStyleEl();
    if (el && el.textContent !== css) el.textContent = css || '';
  }

  function saveCache() {
    safe(function () {
      localStorage.setItem(
        CACHE_KEY,
        JSON.stringify({ version: state.version, config: state.config, css: state.css, stamps: state.stamps, ts: Date.now() })
      );
    });
  }

  function loadCache() {
    return safe(function () {
      var raw = localStorage.getItem(CACHE_KEY);
      if (!raw) return null;
      var data = JSON.parse(raw);
      if (!data || typeof data !== 'object' || !data.config) return null;
      return data;
    });
  }

  function readPerf() {
    var cfg = state.config;
    var perf = (cfg && cfg.theme && cfg.theme.performance) || {};
    var fps = Number(perf.sceneFps);
    var dpr = Number(perf.sceneDpr);
    var quality = perf.sceneQuality === 'low' || perf.sceneQuality === 'high' ? perf.sceneQuality : 'balanced';
    return {
      sceneFps: Number.isFinite(fps) ? Math.max(5, Math.min(60, Math.round(fps))) : 30,
      sceneDpr: Number.isFinite(dpr) ? Math.max(0, Math.min(2, dpr)) : 0,
      sceneQuality: quality
    };
  }

  function perfKey() {
    var p = readPerf();
    return p.sceneFps + '|' + p.sceneDpr + '|' + p.sceneQuality;
  }

  function parsePosition(pos) {
    var parts = String(pos || 'center center').toLowerCase().split(/\s+/);
    var x = 50;
    var y = 50;
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      if (p === 'left') x = 0;
      else if (p === 'right') x = 100;
      else if (p === 'top') y = 0;
      else if (p === 'bottom') y = 100;
    }
    return { x: x, y: y };
  }

  function clampNum(v, min, max) {
    return Math.max(min, Math.min(max, v));
  }

  function setMediaStyle(layer, slot) {
    layer.__octSlot = slot;
    var poster = layer.querySelector('img.oct-poster');
    var iframe = layer.querySelector('iframe.oct-scene-frame');
    var iframeReady = Boolean(iframe && iframe.dataset.octReady === '1');
    var sig = [
      slot.opacity, slot.blur, slot.offsetX, slot.offsetY, slot.position, slot.dim, slot.fit, slot.enabled,
      poster ? 1 : 0, iframe ? (iframeReady ? 1 : 0) : 0
    ].join('|');
    if (layer.__octStyleSig === sig) return;
    layer.__octStyleSig = sig;
    var opacity = slot.opacity === undefined ? 1 : Number(slot.opacity);
    if (!Number.isFinite(opacity)) opacity = 1;
    var slotOpacity = String(opacity);
    var blur = Number(slot.blur) || 0;
    var filter = blur > 0 ? 'blur(' + blur + 'px)' : '';
    var offsetX = Number(slot.offsetX) || 0;
    var offsetY = Number(slot.offsetY) || 0;
    var pad = Math.max(Math.abs(offsetX), Math.abs(offsetY));
    // Pan/zoom box for scene iframe + poster (layout size, no CSS scale, so WebGL stays sharp).
    var il = offsetX - pad;
    var it = offsetY - pad;
    var iw = 100 + pad * 2;
    var ih = 100 + pad * 2;
    // Object-position for plain images/videos (no gap, no upscale blur).
    var base = parsePosition(slot.position);
    var posX = clampNum(base.x + offsetX, 0, 100);
    var posY = clampNum(base.y + offsetY, 0, 100);
    var objectPos = posX + '% ' + posY + '%';
    var media = layer.querySelectorAll('img, video');
    for (var i = 0; i < media.length; i++) {
      var m = media[i];
      m.style.objectFit = slot.fit || 'cover';
      m.style.objectPosition = m === poster ? '50% 50%' : objectPos;
      if (m !== poster) m.style.opacity = slotOpacity;
      m.style.filter = filter;
    }
    if (poster) {
      poster.style.opacity = iframeReady ? '0' : slotOpacity;
      poster.style.display = iframeReady ? 'none' : '';
    }
    if (iframe) {
      iframe.style.opacity = iframeReady ? slotOpacity : '0';
      iframe.style.filter = filter;
    }
    layer.style.setProperty('--oct-dim', String(slot.dim === undefined ? 0 : slot.dim));
    layer.style.setProperty('--oct-il', il + '%');
    layer.style.setProperty('--oct-it', it + '%');
    layer.style.setProperty('--oct-iw', iw + '%');
    layer.style.setProperty('--oct-ih', ih + '%');
    layer.style.setProperty('--oct-pos', objectPos);
    layer.style.setProperty('--oct-opacity', slotOpacity);
    layer.style.setProperty('--oct-fit', slot.fit || 'cover');
  }

  function guardVideo(video) {
    if (!video || video.dataset.octGuarded === '1') return;
    video.dataset.octGuarded = '1';
    video.dataset.octWanted = '1';
    var retry = null;
    function play() {
      if (video.dataset.octWanted !== '1') return;
      safe(function () {
        var p = video.play();
        if (p && typeof p.catch === 'function') p.catch(function () {});
      });
    }
    function schedule(ms) {
      if (retry) clearTimeout(retry);
      retry = setTimeout(function () {
        retry = null;
        if (video.isConnected && video.dataset.octWanted === '1' && document.visibilityState !== 'hidden') play();
      }, ms);
    }
    video.addEventListener('ended', function () {
      safe(function () {
        video.currentTime = 0;
      });
      play();
    });
    video.addEventListener('pause', function () {
      if (video.dataset.octWanted === '1' && document.visibilityState !== 'hidden') schedule(350);
    });
    video.addEventListener('stalled', function () {
      schedule(1200);
    });
    video.addEventListener('waiting', function () {
      schedule(900);
    });
    video.addEventListener('error', function () {
      schedule(3000);
    });
    video.dataset.octSchedule = '1';
    video.__octSchedule = schedule;
    play();
  }

  function wallpaperStamp(name) {
    var stamps = state.stamps;
    return stamps && typeof stamps === 'object' && stamps[name] ? String(stamps[name]) : '';
  }

  function weStamp(we) {
    if (!we) return '';
    var stamps = state.stamps;
    var key = 'we:' + we.id;
    var fromServer = stamps && typeof stamps === 'object' && stamps[key] ? String(stamps[key]) : '';
    return fromServer || (we.stamp ? String(we.stamp) : '');
  }

  function postScene(iframe, cmd, extra) {
    if (!iframe || !iframe.contentWindow) return;
    safe(function () {
      var msg = { type: 'oct-scene-cmd', cmd: cmd };
      if (extra) {
        for (var k in extra) msg[k] = extra[k];
      }
      iframe.contentWindow.postMessage(msg, '*');
    });
  }

  function buildWeLayer(layer, we, slot) {
    var id = encodeURIComponent(we.id);
    var stamp = weStamp(we);
    var q = stamp ? '?v=' + encodeURIComponent(stamp) : '';
    var previewUrl = SERVER_URL + '/we/preview/' + id + q;
    var previewOk = we.preview !== false;
    var kind = we.kind || 'video';
    if (kind === 'video') {
      var video = document.createElement('video');
      video.src = SERVER_URL + '/we/media/' + id + q;
      if (previewOk) video.poster = previewUrl;
      video.autoplay = true;
      video.muted = true;
      video.defaultMuted = true;
      video.loop = true;
      video.playsInline = true;
      video.preload = 'auto';
      video.disablePictureInPicture = true;
      video.disableRemotePlayback = true;
      video.setAttribute('muted', '');
      video.setAttribute('playsinline', '');
      video.setAttribute('loop', '');
      layer.appendChild(video);
      guardVideo(video);
      return;
    }
    if (kind === 'scene') {
      if (previewOk) {
        var poster = document.createElement('img');
        poster.className = 'oct-poster';
        poster.src = previewUrl;
        poster.alt = '';
        poster.decoding = 'async';
        poster.draggable = false;
        layer.appendChild(poster);
      }
      var perf = readPerf();
      var iframe = document.createElement('iframe');
      iframe.className = 'oct-scene-frame';
      iframe.setAttribute('aria-hidden', 'true');
      iframe.setAttribute('tabindex', '-1');
      iframe.setAttribute('allow', 'autoplay');
      iframe.style.opacity = '0';
      iframe.src =
        SERVER_URL +
        '/we/scene.html?id=' +
        id +
        '&fit=' +
        encodeURIComponent(slot.fit || 'cover') +
        '&fps=' +
        encodeURIComponent(String(perf.sceneFps)) +
        '&dpr=' +
        encodeURIComponent(perf.sceneDpr === 0 ? 'auto' : String(perf.sceneDpr)) +
        '&quality=' +
        encodeURIComponent(perf.sceneQuality) +
        '&localAssets=lazy';
      layer.appendChild(iframe);
      layer.__octIframe = iframe;
      layer.__octFit = slot.fit || 'cover';
      var onMessage = function (ev) {
        if (!iframe.contentWindow || ev.source !== iframe.contentWindow) return;
        var data = ev.data;
        if (!data || data.type !== 'oct-scene') return;
        if (data.event === 'ready') {
          iframe.dataset.octReady = '1';
          layer.dataset.octScene = 'ready';
          setMediaStyle(layer, layer.__octSlot || slot);
        } else if (data.event === 'error') {
          layer.dataset.octScene = 'error';
        }
      };
      window.addEventListener('message', onMessage);
      layer.__octCleanup = function () {
        window.removeEventListener('message', onMessage);
      };
      iframe.addEventListener('load', function () {
        if (layer.__octPaused) postScene(iframe, 'pause');
      });
      return;
    }
    if (previewOk) {
      var img = document.createElement('img');
      img.src = previewUrl;
      img.alt = '';
      img.decoding = 'async';
      img.draggable = false;
      layer.appendChild(img);
    }
  }

  function buildLayer(slot) {
    var layer = document.createElement('div');
    layer.className = 'oct-layer oct-global-layer';
    layer.setAttribute('aria-hidden', 'true');
    layer.setAttribute('data-oct-global', '1');
    layer.__octSlot = slot;
    if (slot.we) {
      layer.dataset.octWe = slot.we.id;
      layer.dataset.octWeKind = slot.we.kind || 'video';
      buildWeLayer(layer, slot.we, slot);
    } else {
      layer.dataset.octWallpaper = slot.wallpaper;
      var stamp = wallpaperStamp(slot.wallpaper);
      var src = SERVER_URL + '/wallpapers/' + encodeURIComponent(slot.wallpaper) + (stamp ? '?v=' + encodeURIComponent(stamp) : '');
      if (isVideo(slot.wallpaper)) {
        var video = document.createElement('video');
        video.src = src;
        video.autoplay = true;
        video.muted = true;
        video.defaultMuted = true;
        video.loop = true;
        video.playsInline = true;
        video.preload = 'auto';
        video.disablePictureInPicture = true;
        video.disableRemotePlayback = true;
        video.setAttribute('muted', '');
        video.setAttribute('playsinline', '');
        video.setAttribute('loop', '');
        layer.appendChild(video);
        guardVideo(video);
      } else {
        var img = document.createElement('img');
        img.src = src;
        img.alt = '';
        img.decoding = 'async';
        img.draggable = false;
        layer.appendChild(img);
      }
    }
    setMediaStyle(layer, slot);
    return layer;
  }

  function cleanupLayer(layer) {
    if (!layer) return;
    var v = layer.querySelector('video');
    if (v) {
      v.dataset.octWanted = '0';
      safe(function () {
        v.pause();
        // Release the decoder / buffered frames as soon as a layer is replaced or removed.
        v.removeAttribute('src');
        if (typeof v.load === 'function') v.load();
      });
    }
    if (layer.__octIframe) {
      postScene(layer.__octIframe, 'pause');
      safe(function () {
        try { layer.__octIframe.src = 'about:blank'; } catch (e) {}
      });
    }
    if (layer.__octCleanup) safe(layer.__octCleanup);
  }

  function pauseLayer(layer) {
    if (!layer) return;
    layer.__octPaused = true;
    var v = layer.querySelector('video');
    if (v) {
      v.dataset.octWanted = '0';
      safe(function () {
        v.pause();
      });
    }
    if (layer.__octIframe) postScene(layer.__octIframe, 'pause');
  }

  function resumeLayer(layer) {
    if (!layer || document.visibilityState === 'hidden') return;
    layer.__octPaused = false;
    var v = layer.querySelector('video');
    if (v) {
      v.dataset.octWanted = '1';
      if (typeof v.__octSchedule === 'function') v.__octSchedule(0);
      else safe(function () {
        var p = v.play();
        if (p && typeof p.catch === 'function') p.catch(function () {});
      });
    }
    if (layer.__octIframe) postScene(layer.__octIframe, 'resume');
  }

  function removeLayer(layer) {
    if (!layer) return;
    cleanupLayer(layer);
    layer.remove();
    if (state.layer === layer) state.layer = null;
  }

  function desiredSlot() {
    var cfg = state.config;
    if (!cfg || cfg.active === false || !cfg.slots) return null;
    var slot = cfg.slots.left;
    if (!slot || slot.enabled === false || (!slot.wallpaper && !slot.we)) return null;
    return slot;
  }

  function slotLayerKey(slot) {
    if (slot.we) {
      var kind = slot.we.kind || 'video';
      return 'we|' + slot.we.id + '|' + kind + '|' + weStamp(slot.we) + (kind === 'scene' ? '|' + perfKey() : '');
    }
    return 'lib|' + slot.wallpaper + '|' + (isVideo(slot.wallpaper) ? 'video' : 'image') + '|' + wallpaperStamp(slot.wallpaper);
  }

  function sync() {
    if (!document.documentElement) return;
    var slot = desiredSlot();
    var existing = document.querySelectorAll('.oct-global-layer');
    if (!slot) {
      for (var i = 0; i < existing.length; i++) removeLayer(existing[i]);
      document.documentElement.removeAttribute('data-oct-global');
      return;
    }
    var root = document.getElementById('root') || document.body;
    if (!root) return;
    document.documentElement.setAttribute('data-oct-global', '1');
    var layer = null;
    for (var j = 0; j < existing.length; j++) {
      if (existing[j].parentNode === root) layer = existing[j];
      else removeLayer(existing[j]);
    }
    var key = slotLayerKey(slot);
    if (!layer || layer.dataset.octKey !== key) {
      if (layer) removeLayer(layer);
      layer = buildLayer(slot);
      layer.dataset.octKey = key;
      root.insertBefore(layer, root.firstChild);
      state.layer = layer;
      if (document.visibilityState === 'hidden') pauseLayer(layer);
    } else {
      setMediaStyle(layer, slot);
      if (slot.we && (slot.we.kind || 'video') === 'scene' && layer.__octIframe) {
        var nextFit = slot.fit || 'cover';
        if (layer.__octFit !== nextFit) {
          layer.__octFit = nextFit;
          postScene(layer.__octIframe, 'fit', { fit: nextFit });
        }
      }
    }
  }

  function scheduleSync() {
    if (state.syncTimer) return;
    state.syncTimer = setTimeout(function () {
      state.syncTimer = null;
      safe(sync);
    }, 60);
  }

  function applyState(data, persist) {
    if (!data || typeof data !== 'object') return;
    if (!data.config) return;
    var changed = data.version !== state.version || data.css !== state.css;
    state.version = data.version || null;
    state.config = data.config;
    state.css = typeof data.css === 'string' ? data.css : state.css;
    if (data.stamps && typeof data.stamps === 'object') state.stamps = data.stamps;
    applyCss(state.css);
    if (persist !== false) saveCache();
    safe(sync);
    return changed;
  }

  function fetchTheme() {
    if (typeof fetch !== 'function') return Promise.resolve();
    var controller = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = controller ? setTimeout(function () { safe(function () { controller.abort(); }); }, 4000) : null;
    return fetch(SERVER_URL + '/api/theme?t=' + Date.now(), {
      cache: 'no-store',
      signal: controller ? controller.signal : undefined
    })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (data) {
        if (timer) clearTimeout(timer);
        state.connected = true;
        if (data && data.config && (data.version !== state.version || data.css !== state.css || !state.config)) {
          applyState(data, true);
        }
      })
      .catch(function () {
        if (timer) clearTimeout(timer);
        state.connected = false;
      });
  }

  function connectEvents() {
    if (typeof EventSource !== 'function') return;
    if (state.es) safe(function () { state.es.close(); });
    safe(function () {
      var es = new EventSource(SERVER_URL + '/api/events');
      state.es = es;
      es.addEventListener('theme', function () {
        state.connected = true;
        fetchTheme();
      });
      es.onopen = function () {
        state.connected = true;
        fetchTheme();
      };
      es.onerror = function () {
        state.connected = false;
        safe(function () { es.close(); });
        if (state.es === es) state.es = null;
        if (state.sseRetry) clearTimeout(state.sseRetry);
        state.sseRetry = setTimeout(connectEvents, 2500);
      };
    });
  }

  function startDomLoop() {
    if (state.started) return;
    state.started = true;
    ensureStyleEl();
    applyCss(state.css);
    safe(sync);
    state.ensureTimer = setInterval(function () {
      if (document.visibilityState === 'hidden') return;
      safe(sync);
    }, 2000);
    // SSE drives hot reload; polling is only a fallback when SSE is unavailable/disconnected.
    state.pollTimer = setInterval(function () {
      if (document.visibilityState === 'hidden') return;
      if (!state.es || !state.connected) fetchTheme();
    }, 3000);
    document.addEventListener('visibilitychange', function () {
      safe(function () {
        var hidden = document.visibilityState === 'hidden';
        var layers = document.querySelectorAll('.oct-global-layer');
        for (var i = 0; i < layers.length; i++) {
          if (hidden) pauseLayer(layers[i]);
          else resumeLayer(layers[i]);
        }
        if (!hidden) {
          sync();
          if (!state.es || !state.connected) fetchTheme();
        }
      });
    });
    window.addEventListener('pagehide', function () {
      safe(function () {
        var layers = document.querySelectorAll('.oct-global-layer');
        for (var i = 0; i < layers.length; i++) pauseLayer(layers[i]);
      });
    });
    connectEvents();
  }

  function boot() {
    var cached = loadCache();
    if (cached) {
      state.version = cached.version || null;
      state.config = cached.config;
      state.css = typeof cached.css === 'string' ? cached.css : '';
      state.stamps = cached.stamps && typeof cached.stamps === 'object' ? cached.stamps : {};
      applyCss(state.css);
    }
    fetchTheme();
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', startDomLoop, { once: true });
    } else {
      startDomLoop();
    }
  }

  safe(boot);
})();
/* OPENCODE_THEME_PRELOAD_END */
