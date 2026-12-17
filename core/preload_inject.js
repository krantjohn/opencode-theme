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
    safe(function () { applyLocalization(state.config); });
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
    safe(function () { applyLocalization(state.config); });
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
      safe(function () { applyLocalization(state.config); });
    }
    fetchTheme();
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', startDomLoop, { once: true });
    } else {
      startDomLoop();
    }
  }

  /* ------------------------------------------------------------------ */
  /* Optional Chinese localization for OpenCode's settings UI            */
  /* ------------------------------------------------------------------ */
  var ZH_DICT = {
  "Hidden": "已隐藏",
  "New Code Mode timeline": "新版 Code Mode 时间线",
  "Flatten Code Mode scripts into native timeline rows when New timeline is enabled": "启用“新版时间线”时，将 Code Mode 脚本展开为原生时间线行",
  "Media in the timeline": "时间线中的媒体",
  "Show the images, video and audio a reply names, under the line that names them": "在提及图片、视频和音频的回复下方显示这些媒体",
  "Model favorites": "模型收藏",
  "Switch model, effort and speed from one menu of favorites, grouped by who you pay": "在一个按付费方分组的收藏菜单中切换模型、推理强度和速度",
  "New question UI": "新版提问界面",
  "Answer with a click, a number key or by typing": "点击、按数字键或直接输入来回答",
  "MCP Apps": "MCP 应用",
  "Show the interactive views MCP servers attach to their tools. Changing it reloads this computer's server.": "显示 MCP 服务器附加到工具上的交互式视图。更改后会重新加载本机服务器。",
  "OPENCODE_FLAGS or a project's config sets MCP Apps, so this setting has no effect.": "OPENCODE_FLAGS 或项目配置已设置 MCP 应用，因此此设置不会生效。",
  "Model roles": "模型角色",
  "Assign specific models to subagents and background tasks on a dedicated Roles page": "在专门的“角色”页面为子智能体和后台任务分配特定模型",
  "Tab groups": "标签页分组",
  "Group session tabs in side tabs with inline session search": "在侧边标签页中分组会话标签页，并支持内联会话搜索",
  "Consolidated": "合并显示",
  "Navigation": "导航",
  "Keep the sessions you're working on as tabs, or see every session in one list.": "将正在处理的会话保留为标签页，或在一个列表中查看所有会话。",
  "Tabs": "标签页",
  "List": "列表",
  "Tab position": "标签页位置",
  "Group tabs": "分组标签页",
  "None": "无",
  "By project": "按项目",
  "By server": "按服务器",
  "Check for updates": "检查更新",
  "Checking for updates": "正在检查更新",
  "Update": "更新",
  "Updating": "正在更新",
  "Update {{name}}": "更新 {{name}}",
  "The code and terminal font. It is built on Iosevka.": "代码和终端字体，基于 Iosevka 构建。",
  "The terminal icons in OpenMono.": "OpenMono 中的终端图标。",
  "Help & feedback": "帮助与反馈",
  "Wrap code blocks": "代码块自动换行",
  "Wrap long lines in code blocks instead of scrolling. Each block can still switch on hover": "在代码块中自动换行长行而不是滚动，每个代码块仍可悬停切换",
  "Search themes": "搜索主题",
  "Clear filter": "清除筛选",
  "Keep side panel open across sessions": "跨会话保持侧边栏打开",
  "Opening or closing it in one session applies to all": "在一个会话中打开或关闭会应用到所有会话",
  "Submit question answers with": "提交问题答案的按键",
  "The key that moves to the next question or submits. {{keybind}} selects an answer or starts a new line in your own answer.": "用于移到下一个问题或提交答案的按键。{{keybind}} 可选择答案或在自定义回答中换行。",
  "Smooth scrolling": "平滑滚动",
  "Animate mouse-wheel scrolling. Applies after restarting OpenCode": "为鼠标滚轮滚动添加动画，重启 OpenCode 后生效",
  "Keep running in the background": "后台保持运行",
  "Keep sessions, terminals and MCP servers going after you quit. Turn off to stop OpenCode, including for the CLI, when the app quits": "退出后继续运行会话、终端和 MCP 服务器。关闭后，退出应用时会停止 OpenCode（包括 CLI）。",
  "Add a key": "添加按键",
  "Remove {{account}}?": "移除 {{account}}？",
  "{{provider}} will no longer use this account.": "{{provider}} 将不再使用此账号。",
  "This is your only {{provider}} account, so {{provider}} will be disconnected.": "这是你唯一的 {{provider}} 账号，因此 {{provider}} 将被断开连接。",
  "This is your {{identity}} sign-in, so every provider and MCP server that uses {{identity}} will be signed out.": "这是你的 {{identity}} 登录，因此所有使用 {{identity}} 的提供商和 MCP 服务器都将退出登录。",
  "Disconnect {{provider}}?": "断开 {{provider}}？",
  "Its saved credentials will be removed and its models will no longer be available.": "已保存的凭据将被移除，其模型将不再可用。",
  "Your sign-in will be removed and {{count}} provider from {{workspace}} will no longer be available.": "你的登录将被移除，来自 {{workspace}} 的 {{count}} 个提供商将不再可用。",
  "Your sign-in will be removed and {{count}} providers from {{workspace}} will no longer be available.": "你的登录将被移除，来自 {{workspace}} 的 {{count}} 个提供商将不再可用。",
  "Title generation model": "标题生成模型",
  "Model used to generate and regenerate session titles": "用于生成和重新生成会话标题的模型",
  "Automatic": "自动",
  "Reset title generation model": "重置标题生成模型",
  "Roles": "角色",
  "Choose models for subagents and background tasks": "为子智能体和后台任务选择模型",
  "Subagents": "子智能体",
  "Background": "后台任务",
  "Same as session": "与会话相同",
  "General": "通用",
  "Model used for the general-purpose subagent": "用于通用子智能体的模型",
  "Explore": "探索",
  "Model used for the codebase exploration subagent": "用于代码库探索子智能体的模型",
  "Model used for this subagent": "用于此子智能体的模型",
  "Model for {{agent}} subagent": "为 {{agent}} 子智能体选择模型",
  "Reset {{agent}} subagent model": "重置 {{agent}} 子智能体模型",
  "Shell": "Shell",
  "Subagent": "子智能体",
  "Secrets": "密钥",
  "Write-only environment variables injected into shell commands and best-effort scrubbed from tool output.": "只写环境变量，会注入 Shell 命令，并尽力从工具输出中清除。",
  "Global secrets": "全局密钥",
  "Project secrets": "项目密钥",
  "No environment secrets yet": "还没有环境密钥",
  "Add API keys like ELEVENLABS_API_KEY here or with /secret. Values are write-only and best-effort scrubbed from tool output.": "在此处或通过 /secret 添加诸如 ELEVENLABS_API_KEY 的 API 密钥。值仅可写入，并会尽力从工具输出中清除。",
  "Add secret": "添加密钥",
  "Save secret": "保存密钥",
  "Rotate": "轮换",
  "Show secret value": "显示密钥值",
  "Hide secret value": "隐藏密钥值",
  "Add environment secret": "添加环境密钥",
  "Rotate {{name}}": "轮换 {{name}}",
  "Stored write-only in OpenCode's local database. Injected into shell process.env and best-effort scrubbed from tool output.": "以只写方式存储在 OpenCode 本地数据库中，会注入 Shell 的 process.env，并尽力从工具输出中清除。",
  "Variable name": "变量名",
  "Secret value": "密钥值",
  "Stored write-only in OpenCode's local database, never written to opencode.json or chat history.": "以只写方式存储在 OpenCode 本地数据库中，绝不会写入 opencode.json 或聊天记录。",
  "Paste secret value": "粘贴密钥值",
  "Scope": "作用域",
  "Project": "项目",
  "Current project": "当前项目",
  "Available only in this project (overrides global secret with same name).": "仅在当前项目中可用（会覆盖同名的全局密钥）。",
  "Global": "全局",
  "Available across all projects on this server.": "在此服务器上的所有项目中可用。",
  "Updated {{date}}": "更新于 {{date}}",
  "Write-only. Saved directly to OpenCode's secret store; never shared with the model.": "只写。直接保存到 OpenCode 的密钥存储中，绝不会与模型共享。",
  "{{name}} saved": "已保存 {{name}}",
  "{{name}} rotated": "已轮换 {{name}}",
  "{{name}} deleted": "已删除 {{name}}",
  "Use uppercase letters, numbers, and underscores (e.g. ELEVENLABS_API_KEY).": "请使用大写字母、数字和下划线（例如 ELEVENLABS_API_KEY）。",
  "Enter a secret value.": "请输入密钥值。",
  "Select a project for project-scoped secrets.": "请为项目作用域的密钥选择项目。",
  "Open settings in new window": "在新窗口中打开设置",
  "Archive session": "归档会话",
  "Unarchive session": "取消归档会话",
  "Generate session title": "生成会话标题",
  "Stop session": "停止会话",
  "Set environment secret": "设置环境密钥",
  "Automations": "自动化",
  "Prompt": "提示词",
  "Pairing": "配对",
  "Browser": "浏览器",
  "Pair device": "配对设备",
  "Ask a side question": "侧边提问",
  "Keep screen active": "保持屏幕常亮",
  "Connect another device to this machine's OpenCode server.": "将另一台设备连接到此计算机的 OpenCode 服务器。",
  "Pair a device": "配对设备",
  "Connect a phone, tablet, or another computer from anywhere through an end-to-end encrypted tunnel.": "通过端到端加密隧道，从任意位置连接手机、平板或其他电脑。",
  "Remote access": "远程访问",
  "Paired devices reach this computer's OpenCode server over the internet. Turning it off disconnects them until you pair them again.": "已配对设备可通过互联网访问此计算机的 OpenCode 服务器。关闭后它们会断开连接，直到再次配对。",
  "Import from another browser": "从其他浏览器导入",
  "Import": "导入",
  "Extensions": "扩展",
  "Add an extension": "添加扩展",
  "Install from the Chrome Web Store, Edge Add-ons, or your other browsers": "从 Chrome 应用商店、Edge 加载项或其他浏览器安装",
  "Add": "添加",
  "Some extensions may not work here yet": "部分扩展可能暂时无法在此使用",
  "Open links in OpenCode": "在 OpenCode 中打开链接",
  "Hold Shift and click a link to use your default browser": "按住 Shift 并点击链接以使用默认浏览器",
  "Advanced": "高级",
  "Remote servers, site permissions, browsing data, cookie file": "远程服务器、站点权限、浏览数据、Cookie 文件",
  "Title generation model:": "标题生成模型：",
  "Save": "保存",
  "Remove": "移除",
  "Disconnect": "断开连接",
  "Reset": "重置",
  "Hide": "隐藏",
  "Show": "显示",
  "Copy": "复制",
  "Copied": "已复制",
  "Delete": "删除",
  "Cancel": "取消",
  "Confirm": "确认",
  "Close": "关闭",
  "Back": "返回",
  "Loading…": "加载中…",
  "Search": "搜索",
  "Filter": "筛选",
  "Clear": "清除",
  "Reset to default": "恢复默认",
  "Reset all": "全部重置",
  "Check for updates automatically": "自动检查更新",
  "Check when OpenCode starts and every 10 minutes while it runs": "在 OpenCode 启动时及运行期间每 10 分钟检查一次",
  "Install updates on quit": "退出时安装更新",
  "Automatically install downloaded updates when you quit OpenCode": "退出 OpenCode 时自动安装已下载的更新"
};
  var ZH_TEMPLATES = [["The key that moves to the next question or submits\\. (.+?) selects an answer or starts a new line in your own answer\\.","用于移到下一个问题或提交答案的按键。$1 可选择答案或在自定义回答中换行。"],["This is your (.+?) sign-in, so every provider and MCP server that uses (.+?) will be signed out\\.","这是你的 $1 登录，因此所有使用 $2 的提供商和 MCP 服务器都将退出登录。"],["Your sign-in will be removed and (.+?) providers from (.+?) will no longer be available\\.","你的登录将被移除，来自 $1 的 $2 个提供商将不再可用。"],["Your sign-in will be removed and (.+?) provider from (.+?) will no longer be available\\.","你的登录将被移除，来自 $1 的 $2 个提供商将不再可用。"],["This is your only (.+?) account, so (.+?) will be disconnected\\.","这是你唯一的 $1 账号，因此 $2 将被断开连接。"],["(.+?) will no longer use this account\\.","$1 将不再使用此账号。"],["Reset (.+?) subagent model","重置 $1 子智能体模型"],["Model for (.+?) subagent","为 $1 子智能体选择模型"],["Disconnect (.+?)\\?","断开 $1？"],["Remove (.+?)\\?","移除 $1？"],["Updated (.+?)","更新于 $1"],["(.+?) rotated","已轮换 $1"],["(.+?) deleted","已删除 $1"],["Update (.+?)","更新 $1"],["Rotate (.+?)","轮换 $1"],["(.+?) saved","已保存 $1"]].map(function (pair) {
    return [new RegExp(pair[0]), pair[1]];
  });
  var ZH_ROOT_SELECTOR = '[data-testid="settings-screen"], [data-slot="settings-window-shell"]';
  var ZH_DIALOG_SELECTOR = '[data-component="dialog-v2"] [data-slot="dialog-content"], [role="dialog"]';
  var ZH_SKIP_TAGS = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEXTAREA: 1, CODE: 1, PRE: 1 };
  var LOCALIZATION = {
    enabled: false,
    observer: null,
    timer: null,
    translated: new Set(),
    origins: new WeakMap(),
    attrOrigins: new WeakMap(),
    attrEls: new Set()
  };

  function localizationEnabled(cfg) {
    return !(cfg && cfg.localization && cfg.localization.zh === false);
  }

  function zhRoots() {
    var roots = [];
    var list = document.querySelectorAll(ZH_ROOT_SELECTOR);
    for (var i = 0; i < list.length; i++) roots.push(list[i]);
    if (roots.length) {
      var dialogs = document.querySelectorAll(ZH_DIALOG_SELECTOR);
      for (var j = 0; j < dialogs.length; j++) roots.push(dialogs[j]);
    }
    return roots;
  }

  function inRoots(node, roots) {
    for (var i = 0; i < roots.length; i++) {
      if (roots[i] === node || roots[i].contains(node)) return true;
    }
    return false;
  }

  function translateValue(text) {
    var trimmed = String(text || '').trim();
    if (!trimmed) return null;
    if (Object.prototype.hasOwnProperty.call(ZH_DICT, trimmed)) return ZH_DICT[trimmed];
    for (var i = 0; i < ZH_TEMPLATES.length; i++) {
      var t = ZH_TEMPLATES[i];
      if (t[0].test(trimmed)) return trimmed.replace(t[0], t[1]);
    }
    return null;
  }

  function translateTextNode(node) {
    if (!node || node.nodeType !== 3) return;
    var parent = node.parentNode;
    if (!parent || parent.nodeType !== 1 || ZH_SKIP_TAGS[parent.nodeName]) return;
    var raw = node.nodeValue;
    var trimmed = raw.trim();
    if (!trimmed) return;
    var rec = LOCALIZATION.origins.get(node);
    if (rec && raw === rec.last) return;
    var hit = translateValue(trimmed);
    if (!hit) {
      if (rec) {
        if (node.nodeValue !== rec.orig) node.nodeValue = rec.orig;
        LOCALIZATION.origins.delete(node);
        LOCALIZATION.translated.delete(node);
      }
      return;
    }
    var start = raw.indexOf(trimmed);
    var next = raw.slice(0, start) + hit + raw.slice(start + trimmed.length);
    LOCALIZATION.origins.set(node, { orig: raw, last: next });
    LOCALIZATION.translated.add(node);
    if (raw !== next) node.nodeValue = next;
  }

  function translateAttr(el, name) {
    if (!el || !el.getAttribute) return;
    var raw = el.getAttribute(name);
    if (raw === null || raw === '') return;
    var map = LOCALIZATION.attrOrigins.get(el);
    var rec = map && map[name];
    if (rec && raw === rec.last) return;
    var hit = translateValue(raw);
    if (!hit) {
      if (rec) {
        if (raw !== rec.orig) el.setAttribute(name, rec.orig);
        delete map[name];
        if (!Object.keys(map).length) {
          LOCALIZATION.attrOrigins.delete(el);
          LOCALIZATION.attrEls.delete(el);
        }
      }
      return;
    }
    if (!map) {
      map = {};
      LOCALIZATION.attrOrigins.set(el, map);
    }
    map[name] = { orig: raw, last: hit };
    LOCALIZATION.attrEls.add(el);
    if (raw !== hit) el.setAttribute(name, hit);
  }

  function translateElementAttrs(el) {
    translateAttr(el, 'placeholder');
    translateAttr(el, 'aria-label');
    translateAttr(el, 'title');
    translateAttr(el, 'alt');
  }

  function translateTree(root) {
    if (!root) return;
    if (root.nodeType === 3) {
      translateTextNode(root);
      return;
    }
    if (root.nodeType !== 1 && root.nodeType !== 11) return;
    if (root.nodeType === 1) translateElementAttrs(root);
    if (typeof document.createTreeWalker !== 'function') return;
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: function (node) {
        if (node.nodeType === 1) {
          if (ZH_SKIP_TAGS[node.nodeName]) return NodeFilter.FILTER_REJECT;
          if (node.isContentEditable) return NodeFilter.FILTER_REJECT;
          return NodeFilter.FILTER_ACCEPT;
        }
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    var n;
    while ((n = walker.nextNode())) {
      if (n.nodeType === 3) translateTextNode(n);
      else if (n.nodeType === 1) translateElementAttrs(n);
    }
  }

  function pruneLocalization() {
    LOCALIZATION.translated.forEach(function (node) {
      if (!node.isConnected) {
        LOCALIZATION.translated.delete(node);
        LOCALIZATION.origins.delete(node);
      }
    });
    LOCALIZATION.attrEls.forEach(function (el) {
      if (!el.isConnected) {
        LOCALIZATION.attrEls.delete(el);
        LOCALIZATION.attrOrigins.delete(el);
      }
    });
  }

  function translateNow() {
    if (!LOCALIZATION.enabled) return;
    var roots = zhRoots();
    if (!roots.length) return;
    for (var i = 0; i < roots.length; i++) translateTree(roots[i]);
    if (LOCALIZATION.translated.size > 2000) pruneLocalization();
  }

  function scheduleTranslate() {
    if (!LOCALIZATION.enabled || LOCALIZATION.timer) return;
    LOCALIZATION.timer = true;
    var run = function () {
      LOCALIZATION.timer = null;
      safe(translateNow);
    };
    if (typeof queueMicrotask === 'function') queueMicrotask(run);
    else setTimeout(run, 0);
  }

  function restoreLocalization() {
    LOCALIZATION.translated.forEach(function (node) {
      var rec = LOCALIZATION.origins.get(node);
      if (rec && node.nodeValue !== rec.orig) node.nodeValue = rec.orig;
      LOCALIZATION.origins.delete(node);
    });
    LOCALIZATION.translated.clear();
    LOCALIZATION.attrEls.forEach(function (el) {
      var map = LOCALIZATION.attrOrigins.get(el);
      if (!map) return;
      Object.keys(map).forEach(function (name) {
        if (el.getAttribute(name) !== map[name].orig) el.setAttribute(name, map[name].orig);
      });
      LOCALIZATION.attrOrigins.delete(el);
    });
    LOCALIZATION.attrEls.clear();
  }

  function onLocalizationMutations(mutations) {
    if (!LOCALIZATION.enabled) return;
    var roots = zhRoots();
    if (!roots.length) return;
    var relevant = false;
    for (var i = 0; i < mutations.length && !relevant; i++) {
      var m = mutations[i];
      if (m.type === 'characterData') {
        if (inRoots(m.target, roots)) relevant = true;
        continue;
      }
      if (m.type !== 'childList') continue;
      if (inRoots(m.target, roots)) {
        relevant = true;
        break;
      }
      for (var j = 0; j < m.addedNodes.length; j++) {
        var n = m.addedNodes[j];
        if (n.nodeType !== 1) continue;
        if (
          (n.matches && (n.matches(ZH_ROOT_SELECTOR) || n.matches(ZH_DIALOG_SELECTOR))) ||
          (n.querySelector && (n.querySelector(ZH_ROOT_SELECTOR) || n.querySelector(ZH_DIALOG_SELECTOR)))
        ) {
          relevant = true;
          break;
        }
      }
    }
    if (relevant) scheduleTranslate();
  }

  function ensureLocalizationObserver() {
    if (LOCALIZATION.observer || typeof MutationObserver !== 'function') return;
    var target = document.body || document.documentElement;
    if (!target) return;
    LOCALIZATION.observer = new MutationObserver(function (mutations) {
      safe(function () { onLocalizationMutations(mutations); });
    });
    LOCALIZATION.observer.observe(target, { childList: true, subtree: true, characterData: true });
  }

  function startLocalization() {
    if (LOCALIZATION.enabled) {
      ensureLocalizationObserver();
      scheduleTranslate();
      return;
    }
    LOCALIZATION.enabled = true;
    ensureLocalizationObserver();
    scheduleTranslate();
  }

  function stopLocalization() {
    if (!LOCALIZATION.enabled) return;
    LOCALIZATION.enabled = false;
    if (LOCALIZATION.timer) {
      LOCALIZATION.timer = null;
    }
    if (LOCALIZATION.observer) {
      LOCALIZATION.observer.disconnect();
      LOCALIZATION.observer = null;
    }
    restoreLocalization();
  }

  function applyLocalization(cfg) {
    if (localizationEnabled(cfg)) startLocalization();
    else stopLocalization();
  }

  safe(boot);
})();
/* OPENCODE_THEME_PRELOAD_END */
