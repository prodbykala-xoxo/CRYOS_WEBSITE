/*! =====================================================================================
   CRY OS — PUBLIC BUILD  ·  engine  ·  v1.0.0
   -------------------------------------------------------------------------------------
   A visitor-facing, read-only CRY OS desktop. No editing tools — just a desktop full of
   things to find: images, videos (with VHS fx overlays), MP3s, notepads, folders, links,
   embedded pages, and (later) apps ported from the private CRY OS.

   You normally never edit this file. Content lives in  content/content.js
   Full docs for developers:  HANDOFF.md

   Public API (window.CRYOS):
     CRYOS.mount(target?, options?)   build the OS (no target = full-viewport overlay)
     CRYOS.destroy()                  tear it down (for SPA route changes)
     CRYOS.open(id)                   open an item by id (respects locks)
     CRYOS.reveal(wordOrId)           reveal a secret item
     CRYOS.registerApp(def)           add a program (see apps/example-app.js)
     CRYOS.register(def)              same, using the private CRY OS module signature
     CRYOS.toast(msg)                 little OS notification
     CRYOS.hash(str)                  -> Promise<sha256 hex>, for making lock hashes
     CRYOS.items()                    flat list of every content item (debugging)
   Events (on window): cryos:ready  cryos:open  cryos:unlock  cryos:reveal  cryos:exit
   ===================================================================================== */
(function (window, document) {
  'use strict';

  var CRYOS = window.CRYOS = window.CRYOS || {};
  CRYOS.version = '1.0.0';
  CRYOS._apps = CRYOS._apps || {};          // app registry survives re-mounts
  var S = null;                              // the single mounted instance

  /* =====================================================================================
     UTILITIES
     ===================================================================================== */
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };

  function el(tag, props) {
    var e = document.createElement(tag);
    props = props || {};
    for (var k in props) {
      var v = props[k];
      if (k === 'class') e.className = v;
      else if (k === 'html') e.innerHTML = v;
      else if (k === 'style') e.style.cssText = v;
      else if (k.slice(0, 2) === 'on' && typeof v === 'function') e.addEventListener(k.slice(2), v);
      else if (v !== false && v != null) e.setAttribute(k, v);
    }
    for (var i = 2; i < arguments.length; i++) append(e, arguments[i]);
    return e;
  }
  function append(parent, kid) {
    if (kid == null || kid === false) return;
    if (Array.isArray(kid)) { kid.forEach(function (k) { append(parent, k); }); return; }
    parent.appendChild(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  function svgEl(markup) { var t = document.createElement('template'); t.innerHTML = markup.trim(); return t.content.firstElementChild; }
  function ui(name) { return svgEl('<svg class="cy-ico" viewBox="0 0 16 16" aria-hidden="true">' + UI[name] + '</svg>'); }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function fmtTime(s) { s = Math.max(0, Math.floor(s || 0)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }
  function slug(s) { return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'item'; }
  function isPlainObj(o) { return o && typeof o === 'object' && !Array.isArray(o); }
  function merge(a, b) {
    var out = Object.assign({}, a);
    if (!isPlainObj(b)) return out;
    Object.keys(b).forEach(function (k) { out[k] = (isPlainObj(a[k]) && isPlainObj(b[k])) ? merge(a[k], b[k]) : b[k]; });
    return out;
  }
  function warn() { var a = Array.prototype.slice.call(arguments); a.unshift('[CRY OS]'); console.warn.apply(console, a); }
  function sameOrigin(url) { try { return new URL(url, location.href).origin === location.origin; } catch (e) { return false; } }
  function extOf(src) { var m = /\.([a-z0-9]{2,4})(?:[?#]|$)/i.exec(src || ''); return m ? m[1].toUpperCase() : ''; }
  function openUrl(url, newTab) {
    if (!url) return;
    if (newTab === false) { location.href = url; return; }
    var a = document.createElement('a'); a.href = url; a.target = '_blank'; a.rel = 'noopener noreferrer';
    a.style.display = 'none'; document.body.appendChild(a); a.click(); a.remove();
  }
  function isTyping(e) { var t = e.target; return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable); }

  /* resolve a content path: absolute URLs, /root paths, data: and blob: are left alone;
     anything else is prefixed with basePath (default '' = relative to the page). */
  function resolve(src) {
    if (!src) return src;
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|\/)/i.test(src)) return src;
    return ((S && S.basePath) || '') + src;
  }

  /* namespaced, crash-proof storage (private mode / blocked storage just returns defaults) */
  var store = {
    k: function (key) { return 'cryos.pub.' + ((S && S.settings.storageKey) || 'v1') + '.' + key; },
    get: function (key, def) { try { var v = localStorage.getItem(this.k(key)); return v == null ? def : JSON.parse(v); } catch (e) { return def; } },
    set: function (key, val) { try { localStorage.setItem(this.k(key), JSON.stringify(val)); } catch (e) { } },
    sget: function (key, def) { try { var v = sessionStorage.getItem(this.k(key)); return v == null ? def : JSON.parse(v); } catch (e) { return def; } },
    sset: function (key, val) { try { sessionStorage.setItem(this.k(key), JSON.stringify(val)); } catch (e) { } }
  };

  function emit(name, detail) {
    var ev = new CustomEvent('cryos:' + name, { detail: detail || {}, cancelable: true });
    window.dispatchEvent(ev);
    return !ev.defaultPrevented;
  }
  function itemInfo(it) { return it ? { id: it.id, name: it.name, type: it.type, path: it.path } : {}; }

  /* listeners / timers registered here are removed by CRYOS.destroy() */
  function listen(target, ev, fn, opts) { target.addEventListener(ev, fn, opts); S.cleanups.push(function () { target.removeEventListener(ev, fn, opts); }); }

  async function sha256(str) {
    if (!(window.crypto && crypto.subtle)) throw new Error('crypto.subtle unavailable (needs https or localhost)');
    var buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
    return Array.prototype.map.call(new Uint8Array(buf), function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  }

  /* =====================================================================================
     ICONS  (inline SVG — no emoji, so they look the same on every device)
     ===================================================================================== */
  var UI = {
    play: '<path d="M4 2l10 6-10 6z"/>',
    pause: '<path d="M3 2h4v12H3zM9 2h4v12H9z"/>',
    stop: '<path d="M3 3h10v10H3z"/>',
    prev: '<path d="M2 2h2.4v12H2zM14 2v12L5 8z"/>',
    next: '<path d="M11.6 2H14v12h-2.4zM2 2v12l9-6z"/>',
    vol: '<path d="M1 5h3l4-3v12l-4-3H1z"/><path d="M10.5 5.2c1.4 1.3 1.4 4.3 0 5.6M12.5 3.2c2.6 2.4 2.6 7.2 0 9.6" fill="none" stroke="currentColor" stroke-width="1.4"/>',
    mute: '<path d="M1 5h3l4-3v12l-4-3H1z"/><path d="M10 5.5l5 5M15 5.5l-5 5" fill="none" stroke="currentColor" stroke-width="1.6"/>',
    fs: '<path d="M1 1h5v2H3v3H1zM10 1h5v5h-2V3h-3zM1 10h2v3h3v2H1zM13 10h2v5h-5v-2h3z"/>',
    min: '<path d="M3 11h10v2.6H3z"/>',
    max: '<path d="M2 3h12v10H2z" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M2 3h12v3H2z"/>',
    close: '<path d="M3 3l10 10M13 3L3 13" fill="none" stroke="currentColor" stroke-width="2.4"/>',
    back: '<path d="M7 2L1 8l6 6V10h8V6H7z"/>',
    up: '<path d="M8 1l6 6h-4v8H6V7H2z"/>',
    lock: '<path d="M4 7V5a4 4 0 0 1 8 0v2h1.2v8H2.8V7zm2 0h4V5a2 2 0 0 0-4 0z"/>',
    key: '<circle cx="5" cy="8" r="3.4" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M8 7.2h7v1.6h-1.4V11h-1.6V8.8h-1V10.4H9.4V8.8H8z"/>',
    run: '<path d="M1 2h14v12H1z" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M4 6l3 2-3 2M8 11h4" fill="none" stroke="currentColor" stroke-width="1.6"/>',
    power: '<path d="M8 1v7" stroke="currentColor" stroke-width="2" fill="none"/><path d="M4.4 3.6a5.5 5.5 0 1 0 7.2 0" fill="none" stroke="currentColor" stroke-width="2"/>',
    globe: '<circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M1.5 8h13M8 1.5c-3 3.4-3 9.6 0 13M8 1.5c3 3.4 3 9.6 0 13" fill="none" stroke="currentColor" stroke-width="1.2"/>',
    warn: '<path d="M8 1l7.5 14H.5z"/><path d="M7.1 6h1.8l-.3 4.6H7.4zM7.1 11.6h1.8v1.8H7.1z" fill="#000"/>'
  };
  var GLYPH = {
    folder: '<svg viewBox="0 0 48 48"><path d="M4 11h15l4 4h21v25H4z" fill="#0b2a44" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M4 19h40v21H4z" fill="currentColor" fill-opacity=".25" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>',
    audio: '<svg viewBox="0 0 48 48" fill="currentColor"><circle cx="15" cy="35" r="5.5"/><circle cx="34" cy="31" r="5.5"/><path d="M18.5 35V13l21-5v23" fill="none" stroke="currentColor" stroke-width="3"/><path d="M18.5 13l21-5v6l-21 5z"/></svg>',
    video: '<svg viewBox="0 0 48 48" fill="currentColor"><rect x="5" y="9" width="38" height="30" rx="2" fill="none" stroke="currentColor" stroke-width="2.5"/><path d="M5 15h38M5 33h38" stroke="currentColor" stroke-width="1.5"/><path d="M8 10.5h3v3H8zM14 10.5h3v3h-3zM20 10.5h3v3h-3zM26 10.5h3v3h-3zM32 10.5h3v3h-3zM38 10.5h3v3h-3zM8 34.5h3v3H8zM14 34.5h3v3h-3zM20 34.5h3v3h-3zM26 34.5h3v3h-3zM32 34.5h3v3h-3zM38 34.5h3v3h-3z"/><path d="M20 18l11 6-11 6z"/></svg>',
    image: '<svg viewBox="0 0 48 48" fill="currentColor"><rect x="5" y="9" width="38" height="30" fill="none" stroke="currentColor" stroke-width="2.5"/><circle cx="16" cy="18" r="3.5"/><path d="M7 37l11-12 7 7 6-5 10 10z"/></svg>',
    link: '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.4"><circle cx="24" cy="24" r="17"/><path d="M7 24h34M24 7c-8 9-8 25 0 34M24 7c8 9 8 25 0 34M10 15h28M10 33h28"/></svg>',
    page: '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M10 5h20l8 8v30H10z" stroke-linejoin="round"/><path d="M30 5v8h8"/><path d="M20 22l-5 5 5 5M28 22l5 5-5 5"/></svg>',
    app: '<svg viewBox="0 0 48 48" fill="currentColor"><rect x="5" y="8" width="38" height="32" rx="2" fill="none" stroke="currentColor" stroke-width="2.5"/><path d="M5 8h38v7H5z"/><path d="M11 22h12v2.5H11zM11 28h20v2.5H11zM11 34h8v2.5h-8z" fill-opacity=".7"/></svg>'
  };
  var NOTE_COLORS = { classic: ['#ffffff', '#7a8aa0', '#0a246a'], cryos: ['#0a1852', '#8fe9ff', '#ecffff'], term: ['#020a04', '#39ff8a', '#39ff8a'], amber: ['#140a00', '#ffb347', '#ffb347'] };
  function noteGlyph(theme) {
    var c = NOTE_COLORS[theme] || NOTE_COLORS.classic;
    return '<svg viewBox="0 0 48 48"><path d="M9 4h22l8 8v32H9z" fill="' + c[0] + '" stroke="' + c[2] + '" stroke-width="1.6" stroke-linejoin="round"/>' +
      '<path d="M31 4v8h8" fill="none" stroke="' + c[2] + '" stroke-width="1.6"/>' +
      '<g stroke="' + c[1] + '" stroke-width="2"><path d="M14 19h18M14 24h20M14 29h14M14 34h19M14 39h10"/></g></svg>';
  }
  var BADGE = { image: 'IMG', video: 'VID', audio: 'MP3', text: 'TXT', link: 'URL', page: 'HTM', app: 'APP', folder: '' };
  var NOTE_FONTS = { mono: '"Lucida Console","Courier New",monospace', sans: 'Tahoma,"Segoe UI",sans-serif', serif: '"Times New Roman",Georgia,serif' };
  var SIZES = { image: [760, 520], video: [800, 480], page: [820, 560], text: [600, 500], folder: [640, 440], audio: [440, 250], app: [760, 520] };
  var TYPES = { image: 1, video: 1, audio: 1, text: 1, folder: 1, link: 1, page: 1, app: 1 };

  /* =====================================================================================
     DEFAULT SETTINGS  (content.js → settings overrides any of these)
     ===================================================================================== */
  var DEFAULTS = {
    osName: 'CRY OS',
    tagline: 'LIGHT FADE',
    theme: 'ice',
    accent: null,
    glow: null,
    wallpaper: { type: 'image', src: '' },
    logos: { start: '', menu: '', wallmark: '', boot: '', audioArt: '' },
    boot: {
      enabled: true,
      once: 'session',            // 'session' | 'visitor' | false (= every visit)
      lineDelay: 230,
      lines: [
        'CRY OS  v1.0   (alternate build 2002)',
        'Copyright (c) LIGHT FADE — all feelings reserved', '',
        'Detecting memory ............. 65536 KB OK',
        'Initializing ice-glow display adapter ... OK',
        'Mounting /dev/cry0 ........... OK',
        'Loading emotional core ....... OK', '',
        'Welcome.'
      ]
    },
    crt: { scanlines: true, flicker: false, noise: false, toggle: true },
    sounds: true,
    swordCursor: true,
    rememberIconPositions: true,
    storageKey: 'v1',
    welcome: 'Welcome to CRY OS — tap START',
    startMenu: { items: null, links: [], run: true, shutdown: true },
    exitUrl: '',
    deepLinkParam: 'open'
  };

  /* =====================================================================================
     UI SOUNDS  (synthesised retro blips — no audio files)
     ===================================================================================== */
  function actx() {
    if (!S) return null;
    if (!S.actx) { var AC = window.AudioContext || window.webkitAudioContext; if (!AC) return null; S.actx = new AC(); }
    if (S.actx.state === 'suspended') S.actx.resume();
    return S.actx;
  }
  CRYOS.audio = {
    blip: function (freq) {
      if (!S || !S.soundOn || !S.gestured) return; var c = actx(); if (!c) return;
      var t = c.currentTime, o = c.createOscillator(), g = c.createGain();
      o.type = 'square'; o.frequency.value = (freq || 720) + (Math.random() * 80 - 40);
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.12, t + 0.004); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.045);
      o.connect(g).connect(c.destination); o.start(t); o.stop(t + 0.05);
    },
    chord: function (freqs, dur) {
      if (!S || !S.soundOn || !S.gestured) return; var c = actx(); if (!c) return; dur = dur || 0.12;
      freqs.forEach(function (f, i) {
        var t = c.currentTime + i * 0.05, o = c.createOscillator(), g = c.createGain();
        o.type = 'square'; o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.13, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
        o.connect(g).connect(c.destination); o.start(t); o.stop(t + dur + 0.02);
      });
    },
    open: function () { this.chord([520, 780]); },
    error: function () { this.chord([300, 200], 0.18); },
    reveal: function () { this.chord([523, 659, 784, 1046], 0.2); }
  };

  /* =====================================================================================
     CONTENT  →  normalised item tree
     ===================================================================================== */
  function normalize(list, parent, ids) {
    if (!Array.isArray(list)) { warn('expected an array of items, got', list); return []; }
    return list.map(function (raw, i) {
      if (!raw || typeof raw !== 'object') return null;
      var it = Object.assign({}, raw);
      if (it.type === 'notepad' || it.type === 'note') it.type = 'text';
      if (it.type === 'html') it.type = 'page';
      if (!TYPES[it.type]) { warn('unknown type "' + it.type + '" on', raw); return null; }
      it.name = String(it.name || it.title || 'untitled');
      it.parent = parent || null;
      it.path = parent ? parent.path + '/' + it.name : it.name;
      var id = it.id ? String(it.id) : slug(it.path);
      if (ids[id]) { warn('duplicate id "' + id + '" — renamed to "' + id + '-' + i + '"'); id = id + '-' + i; }
      ids[id] = it; it.id = id;
      if (typeof it.reveal === 'string') it.reveal = { word: it.reveal };
      if (it.reveal && it.reveal.word) it.reveal.word = String(it.reveal.word).toLowerCase().replace(/[^a-z0-9]/g, '');
      if ((it.type === 'image' || it.type === 'video' || it.type === 'audio' || it.type === 'page') && !it.src) warn('"' + it.path + '" has no src');
      if (it.type === 'link' && !it.url) warn('"' + it.path + '" (link) has no url');
      if (it.type === 'app' && !it.app) warn('"' + it.path + '" (app) has no app id');
      if (it.type === 'folder') it.children = normalize(it.children || [], it, ids);
      return it;
    }).filter(Boolean);
  }
  function revealed(it) { return S.revealed.indexOf(it.id) >= 0; }
  function isVisible(it) { if (it.reveal && it.reveal.word) return revealed(it); if (it.hidden) return revealed(it); return true; }
  function siblingsOf(it) { return it.parent ? it.parent.children : S.tree; }
  function findItem(q) {
    if (!S || q == null) return null;
    if (typeof q === 'object') return q;
    return S.ids[q] || S.all.find(function (x) { return x.name.toLowerCase() === String(q).toLowerCase(); }) || null;
  }

  /* =====================================================================================
     MOUNT / DESTROY
     ===================================================================================== */
  CRYOS.mount = function (target, opts) {
    if (target && !opts && isPlainObj(target) && !target.nodeType) { opts = target; target = null; }
    opts = opts || {};
    if (!document.body) { document.addEventListener('DOMContentLoaded', function () { CRYOS.mount(target, opts); }, { once: true }); return CRYOS; }
    if (S) CRYOS.destroy();

    var content = opts.content || window.CRYOS_CONTENT || {};
    var settings = merge(DEFAULTS, content.settings || {});
    settings = merge(settings, opts.settings || {});

    var host = null;
    if (typeof target === 'string') { host = document.querySelector(target); if (!host) warn('mount target "' + target + '" not found — mounting full-screen'); }
    else if (target && target.nodeType === 1) host = target;
    var full = !host || opts.fullscreen === true;

    S = {
      opts: opts, settings: settings, cleanups: [], wins: new Map(), z: 100, players: new Set(), folderViews: new Set(),
      basePath: opts.basePath != null ? opts.basePath : (content.basePath || ''),
      appsEnabled: content.apps || [], gestured: false, typed: '', narrow: false
    };
    S.ids = {};
    S.tree = normalize(content.desktop || [], null, S.ids);
    S.all = Object.keys(S.ids).map(function (k) { return S.ids[k]; });
    S.revealed = store.get('revealed', []);
    S.unlocked = store.sget('unlocked', []);
    S.soundOn = store.get('sound', settings.sounds !== false);
    S.crtOn = store.get('crt', !!(settings.crt && settings.crt.scanlines));

    /* ---- DOM skeleton ---- */
    var root = S.root = el('div', {
      class: 'cryos' + (full ? ' cy-full' : '') + (settings.swordCursor ? ' cy-sword' : '') + (S.crtOn ? ' cy-crt' : '') +
        (settings.crt && settings.crt.flicker ? ' cy-flick' : '') + (settings.crt && settings.crt.noise ? ' cy-noise' : ''),
      'data-theme': settings.theme || 'ice', role: 'application', 'aria-label': settings.osName
    });
    if (settings.accent) root.style.setProperty('--accent', settings.accent);
    if (settings.glow) root.style.setProperty('--glow', settings.glow);

    S.wall = el('div', { class: 'cy-wall' });
    var markSrc = settings.logos.wallmark;
    S.wallmark = el('div', { class: 'cy-wallmark' }, markSrc ? el('img', { src: resolve(markSrc), alt: '', class: 'cy-logo-light', draggable: 'false' }) : null);
    S.tagline = settings.tagline ? el('div', { class: 'cy-tagline' }, settings.tagline) : null;
    S.iconLayer = el('div', { class: 'cy-icons' });
    S.winLayer = el('div', { class: 'cy-windows' });
    S.menu = el('div', { class: 'cy-menu', role: 'menu' });
    S.toasts = el('div', { class: 'cy-toasts', 'aria-live': 'polite' });
    S.tasks = el('div', { class: 'cy-tasks' });
    S.clock = el('span', { class: 'cy-clock' }, '--:--');
    var startLogo = settings.logos.start;
    S.startBtn = el('button', { class: 'cy-start', type: 'button', 'aria-haspopup': 'menu' },
      startLogo ? el('img', { src: resolve(startLogo), alt: '', class: 'cy-logo-light', draggable: 'false' }) : null, el('span', null, 'START'));
    var tray = el('div', { class: 'cy-tray' });
    if (settings.crt && settings.crt.toggle !== false) {
      S.crtBtn = el('button', { class: 'cy-traybtn' + (S.crtOn ? '' : ' cy-off'), type: 'button', title: 'CRT scanlines' }, 'CRT');
      tray.append(S.crtBtn);
    }
    S.sndBtn = el('button', { class: 'cy-traybtn' + (S.soundOn ? '' : ' cy-off'), type: 'button', title: 'UI sounds', 'aria-label': 'UI sounds' }, ui(S.soundOn ? 'vol' : 'mute'));
    tray.append(S.sndBtn, S.clock);
    S.taskbar = el('div', { class: 'cy-taskbar' }, S.startBtn, S.tasks, tray);
    S.noiseCv = el('canvas', { class: 'cy-fx cy-fx-noise', width: 240, height: 135 });

    root.append(S.wall, S.wallmark, S.tagline, S.iconLayer, S.winLayer, S.menu, S.taskbar, S.toasts,
      el('div', { class: 'cy-fx cy-fx-scan' }), el('div', { class: 'cy-fx cy-fx-vig' }), el('div', { class: 'cy-fx cy-fx-flick' }), S.noiseCv);
    (host || document.body).appendChild(root);
    if (full) document.documentElement.classList.add('cy-noscroll');
    S.full = full;

    setWallpaper();
    bindChrome();
    renderDesktop();
    startClock();
    if (settings.crt && settings.crt.noise) startGlobalNoise();

    /* responsive: narrow (phone) mode + keep icons/windows on screen */
    var onResize = function () {
      if (!S) return;
      var narrow = root.clientWidth < 700;
      if (narrow !== S.narrow) { S.narrow = narrow; root.classList.toggle('cy-narrow', narrow); S.wins.forEach(function (w) { if (!w.dialog && narrow) setMax(w, true); }); }
      layoutIcons(); S.wins.forEach(clampWin);
    };
    if (window.ResizeObserver) { var ro = new ResizeObserver(onResize); ro.observe(root); S.cleanups.push(function () { ro.disconnect(); }); }
    else listen(window, 'resize', onResize);
    onResize();

    boot(function () {
      if (!S) return;
      if (settings.welcome) toast(settings.welcome);
      openFromHash();
      emit('ready', { version: CRYOS.version });
    });
    return CRYOS;
  };

  CRYOS.destroy = function () {
    if (!S) return;
    Array.from(S.wins.values()).forEach(function (w) { closeWin(w, true); });
    S.cleanups.forEach(function (fn) { try { fn(); } catch (e) { } });
    if (S.actx) try { S.actx.close(); } catch (e) { }
    if (S.root && S.root.parentNode) S.root.parentNode.removeChild(S.root);
    if (S.full) document.documentElement.classList.remove('cy-noscroll');
    S = null;
  };

  /* =====================================================================================
     CHROME: wallpaper, taskbar, tray, clock, global keys
     ===================================================================================== */
  function setWallpaper() {
    var w = S.settings.wallpaper || {};
    if (typeof w === 'string') w = { type: /\.(mp4|webm|mov)(\?|$)/i.test(w) ? 'video' : 'image', src: w };
    S.wall.innerHTML = ''; S.wall.style.backgroundImage = 'none';
    if (!w.src) return;
    if (w.type === 'video') {
      var v = el('video', { autoplay: '', loop: '', muted: '', playsinline: '', preload: 'auto' });
      v.muted = true; v.src = resolve(w.src); if (w.poster) v.poster = resolve(w.poster);
      S.wall.append(v); var p = v.play(); if (p && p.catch) p.catch(function () { });
    } else {
      S.wall.style.backgroundImage = 'url("' + resolve(w.src) + '")';
      S.wall.style.backgroundSize = w.fit === 'contain' ? 'contain' : 'cover';
    }
  }

  function bindChrome() {
    var root = S.root;
    listen(S.startBtn, 'click', function (e) { e.stopPropagation(); toggleMenu(); });
    if (S.crtBtn) listen(S.crtBtn, 'click', function () {
      S.crtOn = !S.crtOn; root.classList.toggle('cy-crt', S.crtOn); S.crtBtn.classList.toggle('cy-off', !S.crtOn); store.set('crt', S.crtOn); CRYOS.audio.blip(600);
    });
    listen(S.sndBtn, 'click', function () {
      S.soundOn = !S.soundOn; store.set('sound', S.soundOn); S.sndBtn.classList.toggle('cy-off', !S.soundOn);
      S.sndBtn.innerHTML = ''; S.sndBtn.append(ui(S.soundOn ? 'vol' : 'mute')); CRYOS.audio.blip(700);
    });
    /* first real gesture unlocks WebAudio (browsers block sound before one) */
    listen(root, 'pointerdown', function (e) {
      S.gestured = true; S.lastPointer = e.pointerType;
      if (!e.target.closest('.cy-menu') && !e.target.closest('.cy-start')) toggleMenu(false);
    }, true);
    listen(root, 'keydown', function () { S.gestured = true; }, true);
    listen(S.iconLayer, 'pointerdown', function (e) { if (e.target === S.iconLayer) selectIcon(null); });
    listen(S.wall, 'pointerdown', function () { selectIcon(null); });
    listen(document, 'keydown', onGlobalKey);
    listen(window, 'hashchange', openFromHash);
  }

  function onGlobalKey(e) {
    if (!S || !S.root.isConnected) return;
    if (e.key === 'Escape') {
      toggleMenu(false);
      S.wins.forEach(function (w) { if (w.el.classList.contains('cy-pfs')) setPfs(w, false); });
      return;
    }
    /* secret words: type them anywhere on the desktop */
    if (isTyping(e) || e.ctrlKey || e.metaKey || e.altKey || !e.key || e.key.length !== 1) return;
    if (!/[a-z0-9]/i.test(e.key)) return;
    S.typed = (S.typed + e.key.toLowerCase()).slice(-40);
    S.all.forEach(function (it) {
      if (it.reveal && it.reveal.word && !revealed(it) && S.typed.slice(-it.reveal.word.length) === it.reveal.word) revealItems(it.reveal.word);
    });
  }

  function startClock() {
    var tick = function () { if (S) S.clock.textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); };
    tick(); var iv = setInterval(tick, 1000); S.cleanups.push(function () { clearInterval(iv); });
  }
  function startGlobalNoise() {
    var c = S.noiseCv.getContext('2d'), last = 0, raf;
    var loop = function (t) {
      if (!S) return;
      if (t - last > 55) { last = t; var im = c.createImageData(240, 135), d = im.data; for (var i = 0; i < d.length; i += 4) { var v = Math.random() * 255; d[i] = d[i + 1] = d[i + 2] = v; d[i + 3] = 255; } c.putImageData(im, 0, 0); }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop); S.cleanups.push(function () { cancelAnimationFrame(raf); });
  }

  function toast(msg, ms) {
    if (!S) return;
    var t = el('div', { class: 'cy-toast' }, msg); S.toasts.append(t);
    setTimeout(function () { t.remove(); }, ms || 2800);
  }
  CRYOS.toast = toast;

  /* =====================================================================================
     DESKTOP ICONS
     ===================================================================================== */
  function renderDesktop() {
    S.iconLayer.innerHTML = '';
    S.iconNodes = [];
    S.tree.filter(isVisible).forEach(function (it) {
      var node = makeIcon(it);
      bindIcon(node, it, true);
      S.iconLayer.append(node); S.iconNodes.push(node);
    });
    layoutIcons();
  }

  function makeIcon(it) {
    var thumb = el('div', { class: 'cy-thumb' });
    var glyph = function (markup) { thumb.append(el('div', { class: 'cy-glyph', html: markup })); };
    var icon = it.icon ? resolve(it.icon) : null;
    if (icon) thumb.style.backgroundImage = 'url("' + icon + '")';
    else if (it.type === 'image') thumb.style.backgroundImage = 'url("' + resolve(it.src) + '")';
    else if (it.type === 'video') {
      if (it.poster) thumb.style.backgroundImage = 'url("' + resolve(it.poster) + '")';
      else {
        glyph(GLYPH.video);
        if (it.thumb !== false && it.src) {
          var tv = el('video', { muted: '', playsinline: '', preload: 'metadata', 'aria-hidden': 'true', tabindex: '-1' });
          tv.muted = true; tv.src = resolve(it.src) + '#t=0.1'; thumb.append(tv);
        }
      }
    }
    else if (it.type === 'audio') { if (it.cover) thumb.style.backgroundImage = 'url("' + resolve(it.cover) + '")'; else glyph(GLYPH.audio); }
    else if (it.type === 'text') { thumb.classList.add('cy-bare'); glyph(noteGlyph((it.look && it.look.theme) || 'classic')); }
    else if (it.type === 'folder') { thumb.classList.add('cy-bare'); glyph(GLYPH.folder); }
    else if (it.type === 'link') glyph(GLYPH.link);
    else if (it.type === 'page') glyph(GLYPH.page);
    else if (it.type === 'app') {
      var app = CRYOS._apps[it.app];
      if (app && app.icon) thumb.style.backgroundImage = 'url("' + resolve(app.icon) + '")'; else glyph(GLYPH.app);
    }
    var badge = it.badge !== undefined ? it.badge : (it.type === 'audio' ? (extOf(it.src) || 'MP3') : BADGE[it.type]);
    if (badge) thumb.append(el('span', { class: 'cy-badge' }, badge));
    if (it.lock && S.unlocked.indexOf(it.id) < 0) thumb.append(el('span', { class: 'cy-lockmark', title: 'locked' }, ui('lock')));
    var node = el('div', { class: 'cy-icon', role: 'button', tabindex: '0', title: it.name, 'aria-label': it.name + (badge ? ' (' + badge + ')' : '') },
      thumb, el('div', { class: 'cy-name' }, it.name));
    node._item = it;
    return node;
  }

  function selectIcon(node) {
    $$('.cy-icon.cy-sel', S.root).forEach(function (n) { if (n !== node) n.classList.remove('cy-sel'); });
    if (node) node.classList.add('cy-sel');
  }

  /* mouse: click selects, double-click opens, drag moves (desktop only)
     touch: tap opens, drag moves (desktop only, not in phone layout)
     keyboard: Enter / Space opens */
  function bindIcon(node, it, draggable) {
    var down = null, moved = false;
    node.addEventListener('pointerdown', function (e) {
      if (e.button !== 0) return;
      e.stopPropagation(); selectIcon(node);
      down = { x: e.clientX, y: e.clientY, l: node.offsetLeft, t: node.offsetTop, type: e.pointerType };
      moved = false;
      if (draggable && !S.narrow) try { node.setPointerCapture(e.pointerId); } catch (err) { }
    });
    node.addEventListener('pointermove', function (e) {
      if (!down || !draggable || S.narrow) return;
      var dx = e.clientX - down.x, dy = e.clientY - down.y;
      if (!moved && Math.abs(dx) + Math.abs(dy) < (down.type === 'mouse' ? 4 : 10)) return;
      moved = true; node.classList.add('cy-dragging');
      var W = S.iconLayer.clientWidth, H = S.iconLayer.clientHeight;
      node.style.left = clamp(down.l + dx, 0, Math.max(0, W - node.offsetWidth)) + 'px';
      node.style.top = clamp(down.t + dy, 0, Math.max(0, H - node.offsetHeight)) + 'px';
    });
    var end = function () {
      if (!down) return;
      var wasTap = !moved && down.type !== 'mouse';
      if (moved && S.settings.rememberIconPositions) {
        var pos = store.get('pos', {}); pos[it.id] = [node.offsetLeft, node.offsetTop]; store.set('pos', pos);
      }
      node.classList.remove('cy-dragging'); down = null;
      if (wasTap) openItem(it);
    };
    node.addEventListener('pointerup', end);
    node.addEventListener('pointercancel', function () { if (down) { node.classList.remove('cy-dragging'); down = null; } });
    node.addEventListener('dblclick', function () { if (S.lastPointer === 'mouse' || !S.lastPointer) openItem(it); });
    node.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openItem(it); } });
  }

  /* auto-grid layout. Explicit x/y in content.js win (negative = from right/bottom),
     then each visitor's own dragged positions, then the auto grid fills the gaps.
     On phones everything flows into a simple home-screen grid. */
  function layoutIcons() {
    if (!S || !S.iconNodes) return;
    var W = S.iconLayer.clientWidth, H = S.iconLayer.clientHeight;
    if (!W || !H) return;
    var saved = S.settings.rememberIconPositions ? store.get('pos', {}) : {};
    var cw = S.narrow ? 84 : 100, ch = S.narrow ? 96 : 96, pad = S.narrow ? 8 : 16;
    var iw = S.narrow ? 80 : 88, ih = 92;
    var cols = Math.max(1, Math.floor((W - pad) / cw)), rows = Math.max(1, Math.floor((H - pad) / ch));
    var taken = {}, auto = [];
    S.iconNodes.forEach(function (node) {
      var it = node._item, x = null, y = null;
      if (!S.narrow) {
        if (saved[it.id]) { x = saved[it.id][0]; y = saved[it.id][1]; }
        else if (it.x != null || it.y != null) {
          x = it.x == null ? pad : (it.x < 0 ? W + it.x - iw : it.x);
          y = it.y == null ? pad : (it.y < 0 ? H + it.y - ih : it.y);
        }
      }
      if (x == null) { auto.push(node); return; }
      x = clamp(x, 0, Math.max(0, W - iw)); y = clamp(y, 0, Math.max(0, H - ih));
      node.style.left = x + 'px'; node.style.top = y + 'px';
      taken[Math.round((x - pad) / cw) + ',' + Math.round((y - pad) / ch)] = 1;
    });
    var n = 0;
    auto.forEach(function (node) {
      var c, r, guard = 0;
      do {
        if (S.narrow) { c = n % cols; r = Math.floor(n / cols); } else { c = Math.floor(n / rows); r = n % rows; }
        n++; guard++;
      } while (taken[c + ',' + r] && guard < 2000);
      node.style.left = (pad + c * cw) + 'px'; node.style.top = (pad + r * ch) + 'px';
    });
  }

  /* =====================================================================================
     WINDOW MANAGER
     ===================================================================================== */
  function openWindow(o) {
    var existing = S.wins.get(o.key);
    if (existing) { showWin(existing); return existing; }
    var L = S.winLayer, LW = L.clientWidth || 800, LH = L.clientHeight || 600;
    var w = Math.min(o.w || 640, LW - 10), h = Math.min(o.h || 440, LH - 10);
    var n = S.wins.size;
    var x = o.x != null ? o.x : (o.dialog ? (LW - w) / 2 : Math.min(130 + (n % 8) * 26, Math.max(0, LW - w - 10)));
    var y = o.y != null ? o.y : (o.dialog ? (LH - h) / 2.4 : 30 + (n % 8) * 22);

    var title = el('span', { class: 'cy-title' }, o.title || '');
    var gl = el('span', { class: 'cy-g' });
    if (o.glyph && o.glyph.indexOf('<') === 0) gl.innerHTML = o.glyph; else gl.textContent = o.glyph || '\u25A0';
    var tb = el('div', { class: 'cy-tb' }, gl, title);
    var btnMin = !o.dialog ? el('button', { class: 'cy-wbtn', type: 'button', title: 'Minimize', 'aria-label': 'Minimize' }, ui('min')) : null;
    var btnMax = !o.dialog && o.resizable !== false ? el('button', { class: 'cy-wbtn', type: 'button', title: 'Maximize', 'aria-label': 'Maximize' }, ui('max')) : null;
    var btnX = el('button', { class: 'cy-wbtn', type: 'button', title: 'Close', 'aria-label': 'Close' }, ui('close'));
    append(tb, [btnMin, btnMax, btnX]);
    var body = el('div', { class: 'cy-body' });
    var rs = !o.dialog && o.resizable !== false ? el('div', { class: 'cy-resize', 'aria-hidden': 'true' }) : null;
    var node = el('div', { class: 'cy-win cy-opening', role: 'dialog', 'aria-label': o.title || 'window' }, tb, body, rs);
    node.style.width = w + 'px'; node.style.height = h + 'px';
    node.style.left = Math.max(0, x) + 'px'; node.style.top = Math.max(0, y) + 'px';
    setTimeout(function () { node.classList.remove('cy-opening'); }, 220);

    var win = {
      key: o.key, el: node, body: body, titleEl: title, dialog: !!o.dialog, item: o.item, closers: [], userSized: false,
      setTitle: function (t) { title.textContent = t; node.setAttribute('aria-label', t); if (win.taskLabel) win.taskLabel.textContent = t; },
      onClose: function (fn) { win.closers.push(fn); },
      close: function () { closeWin(win); },
      shake: function () { node.classList.remove('cy-shake'); void node.offsetWidth; node.classList.add('cy-shake'); },
      focus: function () { focusWin(win); },
      fitTo: function (aspect) { fitWin(win, aspect); }
    };
    L.append(node); S.wins.set(o.key, win);

    if (!o.dialog) {
      win.taskLabel = el('span', null, o.title || '');
      var tg = el('span', { class: 'cy-g' }); tg.innerHTML = gl.innerHTML || '';
      if (!tg.innerHTML) tg.textContent = gl.textContent;
      win.task = el('button', { class: 'cy-task', type: 'button', title: o.title || '' }, tg, win.taskLabel);
      win.task.addEventListener('click', function () {
        if (node.classList.contains('cy-hidden')) showWin(win);
        else if (node.classList.contains('cy-focus')) minimize(win);
        else focusWin(win);
      });
      S.tasks.append(win.task);
    }

    node.addEventListener('pointerdown', function () { focusWin(win); });
    if (btnMin) btnMin.addEventListener('click', function (e) { e.stopPropagation(); minimize(win); });
    if (btnMax) btnMax.addEventListener('click', function (e) { e.stopPropagation(); setMax(win, !node.classList.contains('cy-max')); });
    btnX.addEventListener('click', function (e) { e.stopPropagation(); closeWin(win); });
    if (btnMax) tb.addEventListener('dblclick', function (e) { if (!e.target.closest('.cy-wbtn')) setMax(win, !node.classList.contains('cy-max')); });
    dragify(win, tb); if (rs) resizify(win, rs);

    focusWin(win);
    if (S.narrow && !o.dialog) setMax(win, true);
    else if (o.max) setMax(win, true);
    clampWin(win);
    if (o.build) {
      try { o.build(body, win); }
      catch (err) { console.error('[CRY OS] window build failed', err); showErr(body, 'This file could not be opened.', String(err && err.message || err)); }
    }
    CRYOS.audio.open();
    return win;
  }

  function focusWin(win) {
    S.z++; win.el.style.zIndex = S.z;
    S.wins.forEach(function (w) { w.el.classList.toggle('cy-focus', w === win); if (w.task) w.task.classList.toggle('cy-active', w === win); });
  }
  function showWin(win) { win.el.classList.remove('cy-hidden'); focusWin(win); }
  function minimize(win) {
    win.el.classList.add('cy-hidden'); win.el.classList.remove('cy-focus');
    if (win.task) win.task.classList.remove('cy-active');
  }
  function setMax(win, on) { win.el.classList.toggle('cy-max', !!on); }
  function setPfs(win, on) {
    if (!win) return;
    win.el.classList.toggle('cy-pfs', !!on);
    var any = false; S.wins.forEach(function (w) { if (w.el.classList.contains('cy-pfs')) any = true; });
    S.root.classList.toggle('cy-pfs-on', any);
    if (on) focusWin(win);
  }
  function closeWin(win, silent) {
    if (!S || !S.wins.has(win.key)) return;
    S.wins.delete(win.key);
    win.closers.forEach(function (fn) { try { fn(); } catch (e) { } });
    win.el.remove(); if (win.task) win.task.remove();
    if (win.el.classList.contains('cy-pfs')) setPfs(win, false);
    if (!silent) CRYOS.audio.blip(420);
  }
  function clampWin(win) {
    if (!S || win.el.classList.contains('cy-max')) return;
    var L = S.winLayer, n = win.el, LW = L.clientWidth, LH = L.clientHeight;
    if (!LW || !LH) return;
    if (n.offsetWidth > LW) n.style.width = LW + 'px';
    if (n.offsetHeight > LH) n.style.height = LH + 'px';
    n.style.left = clamp(n.offsetLeft, -(n.offsetWidth - 90), LW - 90) + 'px';
    n.style.top = clamp(n.offsetTop, 0, Math.max(0, LH - 34)) + 'px';
  }
  /* size a fresh media window to the media's aspect ratio (only if the visitor hasn't resized it) */
  function fitWin(win, aspect) {
    if (!S || !aspect || win.userSized || win.el.classList.contains('cy-max') || (win.item && win.item.window && win.item.window.h)) return;
    var L = S.winLayer, maxW = L.clientWidth - 20, maxH = L.clientHeight - 20, chrome = 34;
    var w = win.el.offsetWidth, h = Math.round((w - 6) / aspect) + chrome;
    if (h > maxH) { h = maxH; w = Math.round((h - chrome) * aspect) + 6; }
    w = clamp(w, 280, maxW);
    win.el.style.width = w + 'px'; win.el.style.height = h + 'px'; clampWin(win);
  }
  function dragify(win, handle) {
    handle.addEventListener('pointerdown', function (e) {
      if (e.button !== 0 || e.target.closest('.cy-wbtn') || win.el.classList.contains('cy-max') || S.narrow) return;
      var sx = e.clientX, sy = e.clientY, ox = win.el.offsetLeft, oy = win.el.offsetTop;
      try { handle.setPointerCapture(e.pointerId); } catch (err) { }
      var mv = function (ev) {
        var LW = S.winLayer.clientWidth, LH = S.winLayer.clientHeight;
        win.el.style.left = clamp(ox + ev.clientX - sx, -(win.el.offsetWidth - 90), LW - 90) + 'px';
        win.el.style.top = clamp(oy + ev.clientY - sy, 0, LH - 34) + 'px';
      };
      var up = function () { handle.removeEventListener('pointermove', mv); handle.removeEventListener('pointerup', up); handle.removeEventListener('pointercancel', up); };
      handle.addEventListener('pointermove', mv); handle.addEventListener('pointerup', up); handle.addEventListener('pointercancel', up);
    });
  }
  function resizify(win, handle) {
    handle.addEventListener('pointerdown', function (e) {
      if (e.button !== 0) return; e.stopPropagation(); e.preventDefault();
      var sx = e.clientX, sy = e.clientY, ow = win.el.offsetWidth, oh = win.el.offsetHeight;
      try { handle.setPointerCapture(e.pointerId); } catch (err) { }
      var mv = function (ev) { win.userSized = true; win.el.style.width = Math.max(260, ow + ev.clientX - sx) + 'px'; win.el.style.height = Math.max(150, oh + ev.clientY - sy) + 'px'; };
      var up = function () { handle.removeEventListener('pointermove', mv); handle.removeEventListener('pointerup', up); handle.removeEventListener('pointercancel', up); };
      handle.addEventListener('pointermove', mv); handle.addEventListener('pointerup', up); handle.addEventListener('pointercancel', up);
    });
  }

  /* real fullscreen where the browser allows it; otherwise (iPhone) fill the whole OS view */
  function toggleFullscreen(target, win) {
    var d = document, fsEl = d.fullscreenElement || d.webkitFullscreenElement;
    if (fsEl) { (d.exitFullscreen || d.webkitExitFullscreen).call(d); return; }
    if (win && win.el.classList.contains('cy-pfs')) { setPfs(win, false); return; }
    var req = target.requestFullscreen || target.webkitRequestFullscreen;
    if (req) {
      try { var p = req.call(target); if (p && p.catch) p.catch(function () { setPfs(win, true); }); return; }
      catch (e) { }
    }
    setPfs(win, true);
  }

  function showErr(host, msg, detail) {
    host.querySelectorAll('.cy-err').forEach(function (n) { n.remove(); });
    host.append(el('div', { class: 'cy-err' }, el('div', { style: 'width:28px;height:28px;color:#ffd27a' }, ui('warn')), msg, detail ? el('small', null, detail) : null));
  }

  /* =====================================================================================
     OPENING THINGS
     ===================================================================================== */
  function openItem(q) {
    var it = findItem(q);
    if (!it || !S) { if (q) warn('no item "' + q + '"'); return; }
    toggleMenu(false);
    requireUnlock(it).then(function (ok) {
      if (!ok || !S) return;
      if (it.type === 'link') return openLink(it);
      if (it.type === 'app') return openApp(it.app, it);
      var size = SIZES[it.type] || [640, 440], wo = it.window || {};
      var builders = { image: viewImage, video: viewVideo, page: viewPage, text: viewText, folder: viewFolder, audio: viewAudio };
      var glyphs = { image: '\u25A3', video: '\u25B6\uFE0E', page: '\u25C8', text: '\u270E', folder: '\u25A4', audio: '\u266A' };
      openWindow({
        key: 'item:' + it.id, item: it, title: it.title || it.name, glyph: glyphs[it.type],
        w: wo.w || (it.type === 'audio' && siblingsOf(it).filter(function (x) { return x.type === 'audio' && isVisible(x); }).length > 1 ? 440 : size[0]),
        h: wo.h || (it.type === 'audio' && siblingsOf(it).filter(function (x) { return x.type === 'audio' && isVisible(x); }).length > 1 ? 400 : size[1]),
        x: wo.x, y: wo.y, max: wo.max,
        build: function (body, win) { builders[it.type](it, body, win); }
      });
      emit('open', itemInfo(it));
    });
  }
  CRYOS.open = function (q) { openItem(q); };
  CRYOS.items = function () { return S ? S.all.slice() : []; };

  function openLink(it) {
    emit('open', itemInfo(it));
    openUrl(it.url, it.newTab);
  }

  function openFromHash() {
    if (!S) return;
    var p = S.settings.deepLinkParam || 'open';
    var m = new RegExp('[#&]' + p + '=([^&]+)').exec(location.hash);
    if (m) openItem(decodeURIComponent(m[1]));
  }

  /* ---------- shared: VHS-style fx overlays on any <img>/<video> (nothing is re-rendered) ----------
     fx = { chroma, grade, scan, noise, vign, track, wobble, stamp, intensity }  — same keys as the
     private CRY OS VHS Player, so settings copy across 1:1. */
  function applyFx(screen, media, fx, isVideo) {
    if (!fx || typeof fx !== 'object') return { stop: function () { } };
    var I = clamp(fx.intensity == null ? 5 : fx.intensity, 1, 10), sh = Math.round(I * 0.8) + 1;
    var uid = 'cyfx' + Math.random().toString(36).slice(2, 8), filters = '';
    if (fx.chroma) {
      screen.append(svgEl('<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs><filter id="' + uid + '" x="-8%" y="-8%" width="116%" height="116%">' +
        '<feColorMatrix in="SourceGraphic" result="r" type="matrix" values="1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0"/>' +
        '<feOffset in="r" dx="-' + sh + '" dy="0" result="ro"/>' +
        '<feColorMatrix in="SourceGraphic" result="g" type="matrix" values="0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0"/>' +
        '<feColorMatrix in="SourceGraphic" result="b" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0"/>' +
        '<feOffset in="b" dx="' + sh + '" dy="0" result="bo"/>' +
        '<feBlend mode="screen" in="ro" in2="g" result="rg"/><feBlend mode="screen" in="rg" in2="bo"/></filter></defs></svg>'));
      filters += 'url(#' + uid + ') ';
    }
    if (fx.grade) filters += 'contrast(1.15) saturate(1.25) brightness(1.02)';
    if (filters) media.style.filter = filters.trim();
    if (fx.wobble) media.classList.add('cy-wob');
    if (fx.scan) screen.append(el('div', { class: 'cy-ov cy-ov-scan', style: 'opacity:' + (0.45 + 0.06 * I) }));
    var noise = fx.noise ? el('canvas', { class: 'cy-ov cy-ov-noise', width: 220, height: 124, style: 'opacity:' + (0.05 + 0.02 * I) }) : null;
    if (noise) screen.append(noise);
    if (fx.vign) screen.append(el('div', { class: 'cy-ov cy-ov-vign' }));
    var track = fx.track ? el('div', { class: 'cy-ov cy-ov-track' }) : null;
    if (track) screen.append(track);
    var stamp = (fx.stamp && isVideo) ? el('div', { class: 'cy-ov cy-ov-stamp' }, '\u25B6\uFE0E PLAY  SP  0:00') : null;
    if (stamp) screen.append(stamp);
    if (!noise && !track && !stamp) return { stop: function () { } };
    var nctx = noise ? noise.getContext('2d') : null, raf = 0, last = 0, stopped = false;
    var loop = function (t) {
      if (stopped || !screen.isConnected) return;
      if (t - last > 33) {
        last = t;
        if (nctx) { var im = nctx.createImageData(220, 124), d = im.data; for (var i = 0; i < d.length; i += 4) { var v = Math.random() * 255; d[i] = d[i + 1] = d[i + 2] = v; d[i + 3] = 255; } nctx.putImageData(im, 0, 0); }
        if (stamp) stamp.textContent = (media.paused ? '\u275A\u275A PAUSE' : '\u25B6\uFE0E PLAY ') + ' SP  ' + fmtTime(media.currentTime);
        if (track && Math.random() < 0.03) { track.style.top = (Math.random() * 80) + '%'; track.style.opacity = 0.6; setTimeout(function () { track.style.opacity = 0; }, 90); }
      }
      raf = requestAnimationFrame(loop);
    };
    setTimeout(function () { raf = requestAnimationFrame(loop); }, 0);
    return { stop: function () { stopped = true; cancelAnimationFrame(raf); } };
  }

  /* shared media-screen gestures: double-click = fullscreen; tap shows controls on touch */
  function bindScreen(scr, win, onClickToggle) {
    var timer = null, hideT = null;
    var show = function () { scr.classList.add('cy-show-ctl'); clearTimeout(hideT); hideT = setTimeout(function () { scr.classList.remove('cy-show-ctl'); }, 2600); };
    scr.addEventListener('pointerup', function (e) {
      if (e.target.closest('.cy-mbtn, .cy-seek, .cy-unmute')) return;
      if (e.pointerType !== 'mouse') { show(); return; }
      if (!onClickToggle) return;
      clearTimeout(timer); timer = setTimeout(onClickToggle, 230);
    });
    scr.addEventListener('dblclick', function (e) {
      if (e.target.closest('.cy-mbtn, .cy-seek')) return;
      clearTimeout(timer); toggleFullscreen(scr, win);
    });
    return show;
  }
  function fsButton(scr, win, inline) {
    var b = el('button', { class: 'cy-mbtn' + (inline ? '' : ' cy-fsbtn'), type: 'button', title: 'Fullscreen (or double-click)', 'aria-label': 'Fullscreen' }, ui('fs'));
    b.addEventListener('click', function (e) { e.stopPropagation(); toggleFullscreen(scr, win); });
    return b;
  }
  /* draggable seek/volume bar (pointer events, works with touch) */
  function slider(onSeek, value) {
    var bar = el('div', { class: 'cy-seek', role: 'slider', tabindex: '0', 'aria-valuemin': '0', 'aria-valuemax': '100' }), fill = el('i'), knob = el('b');
    bar.append(fill, knob);
    var set = function (p) { p = clamp(p, 0, 1); fill.style.width = (p * 100) + '%'; knob.style.left = (p * 100) + '%'; bar.setAttribute('aria-valuenow', Math.round(p * 100)); };
    var at = function (e) { var r = bar.getBoundingClientRect(); return clamp((e.clientX - r.left) / r.width, 0, 1); };
    bar.addEventListener('pointerdown', function (e) {
      e.stopPropagation(); try { bar.setPointerCapture(e.pointerId); } catch (err) { }
      bar._drag = true; var p = at(e); set(p); onSeek(p);
      var mv = function (ev) { var q = at(ev); set(q); onSeek(q); };
      var up = function () { bar._drag = false; bar.removeEventListener('pointermove', mv); bar.removeEventListener('pointerup', up); bar.removeEventListener('pointercancel', up); };
      bar.addEventListener('pointermove', mv); bar.addEventListener('pointerup', up); bar.addEventListener('pointercancel', up);
    });
    bar.addEventListener('keydown', function (e) {
      var cur = parseFloat(bar.getAttribute('aria-valuenow') || 0) / 100;
      if (e.key === 'ArrowRight' || e.key === 'ArrowUp') { e.preventDefault(); set(cur + 0.05); onSeek(cur + 0.05); }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') { e.preventDefault(); set(cur - 0.05); onSeek(cur - 0.05); }
    });
    set(value || 0);
    return { el: bar, set: function (p) { if (!bar._drag) set(p); } };
  }

  /* ---------- IMAGE ---------- */
  function viewImage(it, body, win) {
    body.classList.add('cy-flush');
    var scr = el('div', { class: 'cy-media' + (it.fit === 'contain' ? ' cy-contain' : '') });
    var img = el('img', { alt: it.alt || it.name, draggable: 'false', decoding: 'async' });
    img.addEventListener('error', function () { showErr(scr, 'Image not found.', it.src); });
    img.addEventListener('load', function () { if (img.naturalHeight) win.fitTo(img.naturalWidth / img.naturalHeight); });
    img.src = resolve(it.src);
    scr.append(img);
    var fx = applyFx(scr, img, it.fx, false);
    if (it.caption) scr.append(el('div', { class: 'cy-caption' }, it.caption));
    scr.append(fsButton(scr, win));
    bindScreen(scr, win, null);
    body.append(scr);
    win.onClose(function () { fx.stop(); });
  }

  /* ---------- VIDEO ---------- */
  function viewVideo(it, body, win) {
    body.classList.add('cy-flush');
    var scr = el('div', { class: 'cy-media' + (it.fit === 'contain' ? ' cy-contain' : '') });
    var v = el('video', { playsinline: '', 'webkit-playsinline': '', preload: 'auto' });
    var startMuted = it.muted !== false;
    v.muted = startMuted; if (startMuted) v.setAttribute('muted', '');
    v.loop = it.loop !== false;
    if (it.poster) v.poster = resolve(it.poster);
    v.addEventListener('error', function () {
      showErr(scr, 'This browser can\u2019t play this video.', 'Convert it to H.264 MP4 or WebM (see HANDOFF.md) \u2014 ' + it.src);
    });
    v.addEventListener('loadedmetadata', function () { if (v.videoHeight) win.fitTo(v.videoWidth / v.videoHeight); });
    v.src = resolve(it.src);
    scr.append(v);
    var fx = applyFx(scr, v, it.fx, true);

    var playBtn = el('button', { class: 'cy-mbtn', type: 'button', 'aria-label': 'Play / pause' }, ui('pause'));
    var time = el('span', { class: 'cy-mtime' }, '0:00');
    var seek = slider(function (p) { if (v.duration) v.currentTime = p * v.duration; });
    var muteBtn = el('button', { class: 'cy-mbtn', type: 'button', 'aria-label': 'Sound on / off' }, ui(v.muted ? 'mute' : 'vol'));
    var unmute = null;
    var syncMute = function () { muteBtn.innerHTML = ''; muteBtn.append(ui(v.muted ? 'mute' : 'vol')); if (unmute && !v.muted) { unmute.remove(); unmute = null; } };
    var syncPlay = function () { playBtn.innerHTML = ''; playBtn.append(ui(v.paused ? 'play' : 'pause')); scr.classList.toggle('cy-paused', v.paused); };
    var toggle = function () { if (v.paused) { var p = v.play(); if (p && p.catch) p.catch(function () { }); } else v.pause(); };
    playBtn.addEventListener('click', function (e) { e.stopPropagation(); toggle(); });
    muteBtn.addEventListener('click', function (e) { e.stopPropagation(); v.muted = !v.muted; if (v.paused) toggle(); syncMute(); });
    v.addEventListener('play', syncPlay); v.addEventListener('pause', syncPlay);
    v.addEventListener('volumechange', syncMute);
    v.addEventListener('timeupdate', function () { time.textContent = fmtTime(v.currentTime) + (v.duration && isFinite(v.duration) ? ' / ' + fmtTime(v.duration) : ''); if (v.duration) seek.set(v.currentTime / v.duration); });

    if (it.controls === 'none') scr.append(fsButton(scr, win));
    else {
      var bar = el('div', { class: 'cy-mctl' }, playBtn, time, seek.el, it.sound === false ? null : muteBtn, fsButton(scr, win, true));
      scr.append(bar);
    }
    if (it.sound === true && startMuted) {
      unmute = el('button', { class: 'cy-unmute', type: 'button' }, ui('mute'), 'TAP FOR SOUND');
      unmute.addEventListener('click', function (e) { e.stopPropagation(); v.muted = false; if (v.paused) toggle(); syncMute(); });
      scr.append(unmute);
    }
    bindScreen(scr, win, toggle);
    body.append(scr);
    if (it.autoplay !== false) {
      var p = v.play();
      if (p && p.catch) p.catch(function () {
        if (!v.muted) { v.muted = true; v.play().catch(function () { syncPlay(); }); syncMute(); }
        else syncPlay();
      });
    } else syncPlay();
    win.onClose(function () { fx.stop(); v.pause(); v.removeAttribute('src'); try { v.load(); } catch (e) { } });
  }

  /* ---------- PAGE (embed any self-contained HTML, e.g. a "Print → Local" export) ---------- */
  function viewPage(it, body, win) {
    body.classList.add('cy-flush');
    var scr = el('div', { class: 'cy-media' });
    var f = el('iframe', { src: resolve(it.src), title: it.name, allow: 'autoplay; fullscreen', loading: 'lazy', referrerpolicy: 'no-referrer-when-downgrade' });
    scr.append(f, fsButton(scr, win));
    bindScreen(scr, win, null);
    body.append(scr);
  }

  /* ---------- NOTEPAD ----------
     look = { theme:'classic|cryos|term|amber', font:'mono|sans|serif', fontSize:18, wrap:true }
     Same keys as the private CRY OS notepad print settings. */
  function viewText(it, body, win) {
    var look = Object.assign({ theme: 'classic', font: 'mono', fontSize: 18, wrap: true }, it.look || {});
    var paper = el('div', { class: 'cy-np-paper', spellcheck: 'false', 'aria-label': it.name, role: 'document' });
    paper.style.fontFamily = NOTE_FONTS[look.font] || look.font;
    paper.style.fontSize = (look.fontSize || 18) + 'px';
    paper.style.whiteSpace = look.wrap === false ? 'pre' : 'pre-wrap';
    var ln = el('span', null, 'Ln 1'), ct = el('span', null, '0 chars'), note = el('span', null, it.editable ? '' : 'Read-only');
    var np = el('div', { class: 'cy-np look-' + (look.theme || 'classic') },
      el('div', { class: 'cy-np-menu', 'aria-hidden': 'true' }, ['File', 'Edit', 'Format', 'View', 'Help'].map(function (m) { return el('span', null, m); })),
      el('div', { class: 'cy-np-wrap' }, paper),
      el('div', { class: 'cy-np-status' }, ln, el('span', { class: 'cy-sp' }), note, ct));
    var count = function () { var t = paper.innerText || ''; ct.textContent = t.replace(/\n$/, '').length + ' chars'; ln.textContent = 'Ln ' + t.split('\n').length; };
    var setText = function (t) { paper.textContent = t; count(); };
    if (it.editable) {
      paper.setAttribute('contenteditable', 'true');
      var saveT = null;
      paper.addEventListener('input', function () {
        count(); clearTimeout(saveT);
        saveT = setTimeout(function () { var all = store.get('notes', {}); all[it.id] = paper.innerText; store.set('notes', all); note.textContent = 'Saved on this device'; }, 400);
      });
    }
    body.classList.add('cy-flush');
    body.append(np);
    var saved = it.editable ? store.get('notes', {})[it.id] : null;
    if (saved != null) setText(saved);
    else if (it.text != null) setText(it.text);
    else if (it.src) {
      setText('loading\u2026');
      fetch(resolve(it.src)).then(function (r) { if (!r.ok) throw new Error(r.status); return r.text(); })
        .then(setText).catch(function () { setText('[ could not load ' + it.src + ' ]\n\n' + (location.protocol === 'file:' ? 'Separate .txt files only load once the site is on a server (or a local one).\nInline text in content.js works everywhere.' : 'Check the path in content.js.')); });
    } else setText('');
  }

  /* ---------- FOLDER ---------- */
  function viewFolder(root, body, win) {
    var cur = root, history = [];
    var back = el('button', { class: 'cy-ex-btn', type: 'button', title: 'Back' }, ui('back'), 'Back');
    var up = el('button', { class: 'cy-ex-btn', type: 'button', title: 'Up one level' }, ui('up'));
    var addr = el('div', { class: 'cy-ex-addr' });
    var grid = el('div', { class: 'cy-ex-grid', role: 'list' });
    var stL = el('span'), stR = el('span');
    body.classList.add('cy-flush');
    body.append(el('div', { class: 'cy-ex' }, el('div', { class: 'cy-ex-bar' }, back, up, addr), grid, el('div', { class: 'cy-ex-status' }, stL, stR)));
    body.style.background = '';

    var go = function (f, noHistory) {
      requireUnlock(f).then(function (ok) {
        if (!ok) return;
        if (!noHistory && cur !== f) history.push(cur);
        cur = f; render();
      });
    };
    var render = function () {
      if (!win.el.isConnected) return;
      win.setTitle(cur.title || cur.name);
      back.disabled = !history.length; up.disabled = !cur.parent;
      addr.innerHTML = '';
      var chain = []; for (var p = cur; p; p = p.parent) chain.unshift(p);
      addr.append(el('span', null, (S.settings.osName || 'CRY OS') + ' \u203A '));
      chain.forEach(function (f, i) {
        var c = el('button', { class: 'cy-ex-crumb', type: 'button' }, f.name);
        c.addEventListener('click', function () { if (f !== cur) go(f); });
        addr.append(c); if (i < chain.length - 1) addr.append(el('span', null, '\\'));
      });
      grid.innerHTML = '';
      var kids = (cur.children || []).filter(isVisible);
      if (!kids.length) grid.append(el('div', { class: 'cy-ex-empty' }, 'This folder is empty.'));
      kids.forEach(function (it) {
        var node = makeIcon(it); node.setAttribute('role', 'listitem');
        bindIcon(node, it, false);
        /* folders navigate inside this window instead of opening a new one */
        if (it.type === 'folder') {
          var openHere = function (e) { if (e) { e.stopImmediatePropagation(); e.preventDefault(); } go(it); };
          node.addEventListener('dblclick', openHere, true);
          node.addEventListener('pointerup', function (e) { if (e.pointerType !== 'mouse') openHere(e); }, true);
          node.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') openHere(e); }, true);
        }
        grid.append(node);
      });
      stL.textContent = kids.length + ' object(s)';
      stR.textContent = cur.note || '';
    };
    back.addEventListener('click', function () { if (history.length) { cur = history.pop(); render(); } });
    up.addEventListener('click', function () { if (cur.parent) go(cur.parent); });
    grid.addEventListener('pointerdown', function (e) { if (e.target === grid) selectIcon(null); });
    S.folderViews.add(render);
    win.onClose(function () { if (S) S.folderViews.delete(render); });
    render();
  }

  /* ---------- AUDIO PLAYER ----------
     Plays one file; every other audio file in the same folder becomes its playlist. */
  function viewAudio(it, body, win) {
    var list = siblingsOf(it).filter(function (x) { return x.type === 'audio' && isVisible(x) && (x === it || !x.lock || S.unlocked.indexOf(x.id) >= 0); });
    var idx = list.indexOf(it); if (idx < 0) { list = [it]; idx = 0; }
    var a = new Audio(); a.preload = 'auto';
    var vol = store.get('vol', 0.8); a.volume = vol;
    var player = { pause: function () { a.pause(); } }; S.players.add(player);

    var art = el('div', { class: 'cy-amp-art' });
    var marq = el('div', { class: 'cy-amp-marq' }, el('span'));
    var tNow = el('div', { class: 'cy-amp-time' }, '0:00');
    var tDur = el('span', null, '0:00'), meta = el('span', null, '');
    var viz = el('canvas', { class: 'cy-amp-viz', width: 300, height: 40 });
    var seek = slider(function (p) { if (a.duration) a.currentTime = p * a.duration; });
    var bPrev = el('button', { class: 'cy-abtn', type: 'button', 'aria-label': 'Previous' }, ui('prev'));
    var bPlay = el('button', { class: 'cy-abtn', type: 'button', 'aria-label': 'Play / pause' }, ui('play'));
    var bStop = el('button', { class: 'cy-abtn', type: 'button', 'aria-label': 'Stop' }, ui('stop'));
    var bNext = el('button', { class: 'cy-abtn', type: 'button', 'aria-label': 'Next' }, ui('next'));
    var volBar = slider(function (p) { a.volume = p; store.set('vol', p); }, vol);
    var listEl = list.length > 1 ? el('div', { class: 'cy-amp-list', role: 'list' }) : null;

    body.classList.add('cy-flush');
    body.append(el('div', { class: 'cy-amp' },
      el('div', { class: 'cy-amp-top' }, art,
        el('div', { class: 'cy-amp-lcd' }, marq, el('div', { class: 'cy-amp-meta' }, tNow, el('span', { style: 'align-self:flex-end' }, tDur)), meta, viz)),
      seek.el,
      el('div', { class: 'cy-amp-row' }, bPrev, bPlay, bStop, bNext, el('div', { class: 'cy-amp-vol' }, ui('vol'), volBar.el)),
      listEl));

    if (listEl) list.forEach(function (x, i) {
      var row = el('button', { class: 'cy-amp-row-btn', type: 'button', role: 'listitem' }, el('span', null, String(i + 1).padStart(2, '0') + '.'), el('span', null, x.title || x.name), el('span', null, x.duration || ''));
      row.addEventListener('click', function () { load(i, true); });
      listEl.append(row);
    });

    /* visualiser: real spectrum when the file is same-origin, a convincing fake otherwise
       (WebAudio silences cross-origin audio that isn't served with CORS headers) */
    var analyser = null, data = null, wantReal = it.visualizer !== false && sameOrigin(resolve(it.src));
    var ensureAnalyser = function () {
      if (analyser || !wantReal || !S.gestured) return;
      var c = actx(); if (!c) return;
      try { var src = c.createMediaElementSource(a); analyser = c.createAnalyser(); analyser.fftSize = 64; src.connect(analyser); analyser.connect(c.destination); data = new Uint8Array(analyser.frequencyBinCount); }
      catch (e) { wantReal = false; }
    };
    var vctx = viz.getContext('2d'), raf = 0, fake = new Array(24).fill(0);
    var accent = getComputedStyle(S.root).getPropertyValue('--accent').trim() || '#8fe9ff';
    var draw = function () {
      if (!win.el.isConnected) return;
      var W = viz.width, H = viz.height, n = 24, bw = W / n;
      vctx.clearRect(0, 0, W, H); vctx.fillStyle = accent;
      if (analyser && !a.paused) analyser.getByteFrequencyData(data);
      for (var i = 0; i < n; i++) {
        var v;
        if (analyser && !a.paused) v = data[Math.floor(i * data.length / n)] / 255;
        else { fake[i] = a.paused ? fake[i] * 0.85 : clamp(fake[i] * 0.7 + Math.random() * 0.55 * (1 - i / n * 0.6), 0, 1); v = fake[i]; }
        var bh = Math.max(1, Math.round(v * H));
        for (var y = H - bh; y < H; y += 3) vctx.fillRect(i * bw + 1, y, bw - 2, 2);
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);

    var cover = function (x) {
      art.innerHTML = ''; art.className = 'cy-amp-art'; art.style.backgroundImage = '';
      var src = x.cover || S.settings.logos.audioArt;
      if (x.cover) art.style.backgroundImage = 'url("' + resolve(x.cover) + '")';
      else if (src) { art.classList.add('cy-noart'); art.append(el('img', { src: resolve(src), alt: '', class: 'cy-logo-light' })); }
      else { art.classList.add('cy-noart'); art.innerHTML = GLYPH.audio; }
    };
    var syncPlay = function () { bPlay.innerHTML = ''; bPlay.append(ui(a.paused ? 'play' : 'pause')); bPlay.classList.toggle('cy-on', !a.paused); marq.classList.toggle('cy-still', a.paused); };
    var play = function () {
      S.players.forEach(function (p) { if (p !== player) p.pause(); });
      ensureAnalyser();
      if (analyser && S.actx && S.actx.state === 'suspended') S.actx.resume();
      var p = a.play(); if (p && p.catch) p.catch(function () { syncPlay(); });
    };
    var load = function (i, autoplay) {
      idx = (i + list.length) % list.length; var x = list[idx];
      a.src = resolve(x.src);
      marq.firstChild.textContent = (x.artist ? x.artist + ' \u2014 ' : '') + (x.title || x.name) + '   \u2022   ';
      meta.textContent = [x.album, x.year].filter(Boolean).join(' \u00B7 ');
      cover(x); win.setTitle(x.title || x.name);
      if (listEl) $$('button', listEl).forEach(function (b, j) { b.classList.toggle('cy-cur', j === idx); });
      tNow.textContent = '0:00'; tDur.textContent = '0:00'; seek.set(0);
      if (autoplay) play(); else syncPlay();
    };
    bPlay.addEventListener('click', function () { if (a.paused) play(); else a.pause(); });
    bStop.addEventListener('click', function () { a.pause(); a.currentTime = 0; });
    bPrev.addEventListener('click', function () { if (a.currentTime > 3) a.currentTime = 0; else load(idx - 1, !a.paused); });
    bNext.addEventListener('click', function () { load(idx + 1, !a.paused); });
    bPrev.disabled = bNext.disabled = list.length < 2;
    a.addEventListener('play', syncPlay); a.addEventListener('pause', syncPlay);
    a.addEventListener('timeupdate', function () { tNow.textContent = fmtTime(a.currentTime); if (a.duration) seek.set(a.currentTime / a.duration); });
    a.addEventListener('loadedmetadata', function () { tDur.textContent = fmtTime(a.duration); });
    a.addEventListener('ended', function () { if (list[idx].loop) { a.currentTime = 0; play(); } else if (list.length > 1) load(idx + 1, true); else syncPlay(); });
    a.addEventListener('error', function () { marq.firstChild.textContent = '[ file not found: ' + list[idx].src + ' ]   '; syncPlay(); });
    load(idx, it.autoplay !== false);
    win.onClose(function () { cancelAnimationFrame(raf); a.pause(); a.removeAttribute('src'); try { a.load(); } catch (e) { } if (S) S.players.delete(player); });
  }

  /* =====================================================================================
     LOCKS  (cosmetic! anything on a public site can be downloaded by a determined visitor)
     lock: { password:'word' }  or  { passwordSha256:'<hex of the lowercase word>' }, + hint
     ===================================================================================== */
  function requireUnlock(it) {
    if (!it.lock || S.unlocked.indexOf(it.id) >= 0) return Promise.resolve(true);
    return new Promise(function (resolveP) {
      var done = false, tries = 0;
      var finish = function (v) { if (!done) { done = true; resolveP(v); } };
      openWindow({
        key: 'lock:' + it.id, title: 'ENTER PASSWORD', glyph: '<svg class="cy-ico" viewBox="0 0 16 16">' + UI.key + '</svg>', w: 360, h: 210, dialog: true,
        build: function (body, win) {
          var input = el('input', { type: 'password', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Password' });
          var msg = el('div', { class: 'cy-dlg-msg' }, '');
          var hintBtn = it.lock.hint ? el('button', { class: 'cy-btn', type: 'button', style: 'display:none' }, 'Hint') : null;
          var ok = el('button', { class: 'cy-btn cy-go', type: 'button' }, 'OK');
          var cancel = el('button', { class: 'cy-btn', type: 'button' }, 'Cancel');
          body.append(el('div', { class: 'cy-dlg' },
            el('div', { class: 'cy-dlg-row' }, el('div', { class: 'cy-dlg-ico' }, ui('lock')),
              el('div', { style: 'flex:1;min-width:0' }, el('p', null, '\u201C' + it.name + '\u201D is locked.'), el('p', { style: 'opacity:.75' }, it.lock.prompt || 'Enter the password to open it.'))),
            input, msg, el('div', { class: 'cy-dlg-btns' }, hintBtn, cancel, ok)));
          var submit = function () {
            checkPassword(it.lock, input.value).then(function (good) {
              if (!S) return;
              if (good) {
                S.unlocked.push(it.id); store.sset('unlocked', S.unlocked);
                msg.className = 'cy-dlg-msg cy-good'; msg.textContent = 'ACCESS GRANTED';
                CRYOS.audio.chord([523, 784], 0.15); emit('unlock', itemInfo(it));
                renderDesktop(); S.folderViews.forEach(function (r) { r(); });
                setTimeout(function () { finish(true); win.close(); }, 450);
              } else {
                tries++; win.shake(); CRYOS.audio.error();
                msg.className = 'cy-dlg-msg cy-bad'; msg.textContent = 'ACCESS DENIED';
                if (hintBtn && tries >= 1) hintBtn.style.display = '';
                input.select();
              }
            });
          };
          ok.addEventListener('click', submit);
          cancel.addEventListener('click', function () { win.close(); });
          input.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
          if (hintBtn) hintBtn.addEventListener('click', function () { msg.className = 'cy-dlg-msg'; msg.textContent = 'Hint: ' + it.lock.hint; });
          win.onClose(function () { finish(false); });
          setTimeout(function () { try { input.focus(); } catch (e) { } }, 60);
        }
      });
    });
  }
  function checkPassword(lock, value) {
    var v = String(value || '').trim(), cs = !!lock.caseSensitive;
    if (!cs) v = v.toLowerCase();
    if (lock.passwordSha256) {
      return sha256(v).then(function (h) { return h === String(lock.passwordSha256).toLowerCase(); })
        .catch(function (e) { warn(e.message); return false; });
    }
    if (lock.password != null) { var p = String(lock.password); return Promise.resolve(v === (cs ? p : p.toLowerCase())); }
    return Promise.resolve(false);
  }
  CRYOS.hash = function (str) { return sha256(String(str).trim().toLowerCase()); };

  /* =====================================================================================
     SECRETS  (reveal: 'word' → hidden until the visitor types the word on the desktop
               or enters it in Start ▸ Run…. Found secrets stay found for that visitor.)
     ===================================================================================== */
  function revealItems(word) {
    word = String(word || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    var found = S.all.filter(function (it) { return it.reveal && it.reveal.word === word && !revealed(it); });
    if (!found.length) return [];
    found.forEach(function (it) { S.revealed.push(it.id); });
    store.set('revealed', S.revealed);
    renderDesktop(); S.folderViews.forEach(function (r) { r(); });
    found.forEach(function (it) { var n = S.iconNodes.find(function (x) { return x._item === it; }); if (n) n.classList.add('cy-revealed'); });
    S.root.classList.add('cy-flick'); setTimeout(function () { if (S && !(S.settings.crt && S.settings.crt.flicker)) S.root.classList.remove('cy-flick'); }, 700);
    CRYOS.audio.reveal();
    toast(found[0].reveal.toast || 'Something appeared\u2026', 3600);
    emit('reveal', { word: word, items: found.map(itemInfo) });
    return found;
  }
  CRYOS.reveal = function (q) {
    if (!S) return [];
    var it = S.ids[q];
    if (it && it.reveal) return revealItems(it.reveal.word);
    if (it && it.hidden && !revealed(it)) { S.revealed.push(it.id); store.set('revealed', S.revealed); renderDesktop(); return [it]; }
    return revealItems(q);
  };

  function runDialog() {
    toggleMenu(false);
    openWindow({
      key: 'run', title: 'Run', glyph: '<svg class="cy-ico" viewBox="0 0 16 16">' + UI.run + '</svg>', w: 380, h: 200, dialog: true,
      build: function (body, win) {
        var input = el('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Open' });
        var msg = el('div', { class: 'cy-dlg-msg' });
        var ok = el('button', { class: 'cy-btn cy-go', type: 'button' }, 'OK'), cancel = el('button', { class: 'cy-btn', type: 'button' }, 'Cancel');
        body.append(el('div', { class: 'cy-dlg' },
          el('div', { class: 'cy-dlg-row' }, el('div', { class: 'cy-dlg-ico', style: 'color:var(--accent)' }, ui('run')),
            el('p', null, 'Type the name of a program, folder, document, or secret, and CRY OS will open it for you.')),
          input, msg, el('div', { class: 'cy-dlg-btns' }, cancel, ok)));
        var submit = function () {
          var raw = input.value.trim(), word = raw.toLowerCase().replace(/[^a-z0-9]/g, '');
          if (!word) return;
          if (revealItems(word).length) { win.close(); return; }
          var target = S.all.find(function (it) { return (it.reveal && it.reveal.word === word) || (it.command && String(it.command).toLowerCase() === raw.toLowerCase()); });
          if (target) { win.close(); openItem(target); return; }
          win.shake(); CRYOS.audio.error();
          msg.className = 'cy-dlg-msg cy-bad'; msg.textContent = 'Cannot find \u2018' + raw + '\u2019. Make sure you typed the name correctly.';
          input.select();
        };
        ok.addEventListener('click', submit); cancel.addEventListener('click', function () { win.close(); });
        input.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
        setTimeout(function () { try { input.focus(); } catch (e) { } }, 60);
      }
    });
  }

  /* =====================================================================================
     START MENU
     ===================================================================================== */
  function toggleMenu(force) {
    if (!S) return;
    var open = force !== undefined ? force : !S.menu.classList.contains('cy-open');
    if (open) buildMenu();
    S.menu.classList.toggle('cy-open', open); S.startBtn.classList.toggle('cy-on', open);
    S.startBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) CRYOS.audio.blip(680);
  }
  function menuItem(glyph, label, fn) {
    var g = el('span', { class: 'cy-g' });
    if (glyph && glyph.nodeType) g.append(glyph); else g.textContent = glyph || '\u25A0';
    var b = el('button', { class: 'cy-menu-item', type: 'button', role: 'menuitem' }, g, el('span', null, label));
    b.addEventListener('click', function () { toggleMenu(false); fn(); });
    return b;
  }
  function buildMenu() {
    var st = S.settings, sm = st.startMenu || {}, list = el('div', { class: 'cy-menu-list' });
    var logo = st.logos.menu || st.logos.start;
    S.menu.innerHTML = '';
    S.menu.append(el('div', { class: 'cy-menu-head' }, logo ? el('img', { src: resolve(logo), alt: '', class: 'cy-logo-light' }) : null,
      el('div', null, el('b', null, st.osName), st.tagline ? el('span', null, st.tagline) : null)), list);
    var glyphFor = { image: '\u25A3', video: '\u25B6\uFE0E', page: '\u25C8', text: '\u270E', folder: '\u25A4', audio: '\u266A', link: null, app: '\u25A0' };

    var entries = Array.isArray(sm.items) ? sm.items : S.tree.filter(isVisible).map(function (it) { return it.id; });
    entries.forEach(function (e) {
      if (typeof e === 'string') {
        var it = S.ids[e]; if (!it) { warn('startMenu item "' + e + '" not found'); return; }
        if (!isVisible(it)) return;
        list.append(menuItem(it.type === 'link' ? ui('globe') : glyphFor[it.type], it.name, function () { openItem(it); }));
      } else if (e && e.url) list.append(menuItem(ui('globe'), e.name || e.url, function () { openUrl(e.url, e.newTab); }));
    });

    var apps = appsInMenu();
    if (apps.length) {
      list.append(el('div', { class: 'cy-menu-sep' }), el('div', { class: 'cy-menu-label' }, 'Programs'));
      apps.forEach(function (app) { list.append(menuItem(app.glyph || '\u25A0', app.name, function () { openApp(app.id); })); });
    }
    if (sm.links && sm.links.length) {
      list.append(el('div', { class: 'cy-menu-sep' }));
      sm.links.forEach(function (l) { list.append(menuItem(ui('globe'), l.name || l.url, function () { openUrl(l.url, l.newTab); })); });
    }
    if (sm.run !== false || sm.shutdown !== false) list.append(el('div', { class: 'cy-menu-sep' }));
    if (sm.run !== false) list.append(menuItem(ui('run'), 'Run\u2026', runDialog));
    if (sm.shutdown !== false) list.append(menuItem(ui('power'), 'Shut Down\u2026', shutdown));
  }

  /* =====================================================================================
     BOOT + SHUTDOWN
     ===================================================================================== */
  function boot(done, force) {
    var b = S.settings.boot;
    var seen = b && (b.once === 'visitor' ? store.get('booted', false) : b.once === 'session' ? store.sget('booted', false) : false);
    if (!b || b.enabled === false || (seen && !force)) { done(); return; }
    var lines = el('div', { class: 'cy-boot-lines' }), bar = el('i');
    var logo = S.settings.logos.boot;
    var ov = el('div', { class: 'cy-boot', role: 'status' }, logo ? el('img', { src: resolve(logo), alt: '', class: 'cy-logo-light' }) : null,
      lines, el('div', { class: 'cy-boot-bar' }, bar), el('div', { class: 'cy-boot-skip' }, 'click anywhere to skip'));
    S.root.append(ov);
    var all = b.lines || [], i = 0, finished = false;
    var finish = function () {
      if (finished || !S) return; finished = true; clearInterval(iv);
      store.sset('booted', true); store.set('booted', true);
      bar.style.width = '100%'; ov.classList.add('cy-gone');
      CRYOS.audio.chord([523, 659, 784], 0.18);
      setTimeout(function () { ov.remove(); done(); }, 520);
    };
    var iv = setInterval(function () {
      if (!S) { clearInterval(iv); return; }
      if (i >= all.length) { clearInterval(iv); setTimeout(finish, 450); return; }
      lines.textContent += all[i] + '\n'; bar.style.width = Math.round((i + 1) / all.length * 100) + '%';
      if (all[i]) CRYOS.audio.blip(560); i++;
    }, b.lineDelay || 230);
    ov.addEventListener('pointerdown', function () { S.gestured = true; finish(); });
    S.cleanups.push(function () { clearInterval(iv); });
  }

  function shutdown() {
    if (!emit('exit', { url: S.settings.exitUrl || null })) return;   // host page can e.preventDefault() and route itself
    Array.from(S.wins.values()).forEach(function (w) { closeWin(w, true); });
    CRYOS.audio.chord([784, 659, 523], 0.22);
    var ov = el('div', { class: 'cy-off', role: 'status' }, 'CRY OS is shutting down\u2026');
    S.root.append(ov);
    setTimeout(function () {
      if (!S) return;
      if (S.settings.exitUrl) { location.href = S.settings.exitUrl; return; }
      ov.innerHTML = ''; ov.append(el('div', null, 'It\u2019s now safe to turn off', el('br'), 'your computer.'), el('small', null, 'click to restart'));
      ov.addEventListener('pointerdown', function () { ov.remove(); boot(function () { }, true); }, { once: true });
    }, 1400);
  }

  /* =====================================================================================
     APPS  (future tools — the slot the private CRY OS generators plug into)
     ===================================================================================== */
  CRYOS.registerApp = function (def) {
    if (!def || !def.id || typeof def.build !== 'function') { warn('registerApp needs { id, name, build(host, ctx) }', def); return; }
    CRYOS._apps[def.id] = Object.assign({ name: def.id, glyph: '\u25A0', w: 760, h: 520, singleton: true }, def);
    if (S && S.menu.classList.contains('cy-open')) buildMenu();
    if (S) renderDesktop();
  };
  /* drop-in for modules copied from the private CRY OS: CRYOS.register({id,name,glyph,w,h,build(host)}) */
  CRYOS.register = function (def) {
    CRYOS.registerApp({ id: def.id, name: def.name, glyph: def.glyph, w: def.w, h: def.h, build: function (host, ctx) { return def.build(host, ctx.win.el); } });
  };
  function appsInMenu() {
    var want = S.appsEnabled;
    var ids = want === '*' ? Object.keys(CRYOS._apps) : (Array.isArray(want) ? want : []);
    return ids.map(function (id) { return CRYOS._apps[id]; }).filter(function (a) { return a && a.menu !== false; });
  }
  var appCount = 0;
  function openApp(id, it) {
    var app = CRYOS._apps[id];
    if (!app) {
      openWindow({
        key: 'missing:' + id, title: 'CRY OS', w: 360, h: 170, dialog: true, build: function (body, win) {
          var ok = el('button', { class: 'cy-btn cy-go', type: 'button' }, 'OK'); ok.addEventListener('click', function () { win.close(); });
          body.append(el('div', { class: 'cy-dlg' }, el('div', { class: 'cy-dlg-row' }, el('div', { class: 'cy-dlg-ico' }, ui('warn')),
            el('p', null, 'The program \u201C' + id + '\u201D is not installed on this computer.')), el('div', { class: 'cy-dlg-btns' }, ok)));
          CRYOS.audio.error();
        }
      });
      return;
    }
    var wo = (it && it.window) || {};
    openWindow({
      key: app.singleton === false ? 'app:' + id + ':' + (++appCount) : 'app:' + id, item: it,
      title: (it && it.name) || app.name, glyph: app.glyph, w: wo.w || app.w, h: wo.h || app.h, max: wo.max,
      build: function (body, win) {
        body.classList.add('cy-flush'); body.style.background = '';
        var host = el('div', { class: 'cy-app' }); body.append(host);
        var ret = app.build(host, {
          win: win, item: it || null, settings: S.settings, resolve: resolve, toast: toast, audio: CRYOS.audio, el: el, ui: CRYOS.ui,
          store: { get: function (k, d) { return store.get('app.' + id + '.' + k, d); }, set: function (k, v) { store.set('app.' + id + '.' + k, v); } }
        });
        if (ret && typeof ret.destroy === 'function') win.onClose(ret.destroy);
      }
    });
    emit('open', { id: 'app:' + id, name: app.name, type: 'app' });
  }

  /* ---------- app kit: same helpers the private CRY OS modules use, minus export/print ---------- */
  CRYOS.ui = {
    scaffold: function (host) {
      var rail = el('div', { class: 'rail' }), stagearea = el('div', { class: 'stagearea' }), exportbar = el('div', { class: 'exportbar' });
      host.appendChild(el('div', { class: 'mod' }, rail, el('div', { class: 'stagewrap' }, stagearea, exportbar)));
      return { rail: rail, stagearea: stagearea, exportbar: exportbar, setStage: function (n) { stagearea.innerHTML = ''; stagearea.appendChild(n); } };
    },
    range: function (min, max, val, cb, step) {
      var r = el('input', { type: 'range', min: min, max: max, value: val, step: step || 1 });
      var out = el('span', { style: 'font-family:var(--font-mono);font-size:11px;margin-left:6px' }, val);
      r.oninput = function () { out.textContent = r.value; cb(+r.value); };
      return el('div', { class: 'row' }, r, out);
    },
    check: function (label, on, cb) {
      var c = el('input', { type: 'checkbox' }); c.checked = on; c.onchange = function () { cb(c.checked); };
      return el('label', { class: 'row', style: 'cursor:pointer' }, c, label);
    },
    button: function (label, onclick, go) { return el('button', { class: 'btn' + (go ? ' go' : ''), type: 'button', onclick: onclick }, label); }
  };
  CRYOS.util = {
    el: el, $: $, $$: $$, toast: toast, resolve: resolve, fmtTime: fmtTime,
    /* word/char builder used by the private Dialogue Generator's typewriter */
    buildChars: function (container, text) {
      container.innerHTML = ''; var spans = [], lines = text.split('\n');
      lines.forEach(function (line, li) {
        line.split(/(\s+)/).forEach(function (tok) {
          if (tok === '') return;
          if (/^\s+$/.test(tok)) { for (var ch of tok) { var s = el('span', { class: 'ch' }, ch); s.style.visibility = 'hidden'; container.appendChild(s); spans.push(s); } }
          else { var w = el('span', { class: 'word' }); for (var c of tok) { var s2 = el('span', { class: 'ch' }, c); s2.style.visibility = 'hidden'; w.appendChild(s2); spans.push(s2); } container.appendChild(w); }
        });
        if (li < lines.length - 1) container.appendChild(el('br'));
      });
      return spans;
    }
  };

  /* auto-mount: <script src="cryos.js" data-autostart> or <div data-cryos-mount> */
  function autostart() {
    var tag = document.querySelector('script[data-cryos-autostart]');
    var target = document.querySelector('[data-cryos-mount]');
    if (tag || target) CRYOS.mount(target || null, { basePath: (tag && tag.getAttribute('data-base-path')) || undefined });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', autostart); else setTimeout(autostart, 0);
})(window, document);
