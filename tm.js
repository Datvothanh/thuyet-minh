// Thuyết minh AI: bản không cần tiện ích (nút dấu trang). Sinh bởi tools/build-web.mjs, đừng sửa tay.
(function () {
var TMW = { site: "https://datvothanh.github.io/thuyet-minh/" };

// ==== web/src/shim.js ====
// Part of tm.js (tools/build-web.mjs): the small `chrome` that content.js sees when it runs inside a Netflix page
// without an extension. Attaches to the bundle-local TMW object, never to the page's window.chrome.
//   TMW.createShim({site, background, location, storage}) -> {chrome, observe(fn)}
//   chrome.runtime.sendMessage(msg, cb) -> background.handleMessage(msg, {tab: {id: 1}, url: location.href}, cb)
//   chrome.runtime.getURL(f) -> site + f; chrome.runtime.lastError is always undefined.
//   chrome.storage.local get/set + chrome.storage.onChanged: kept in localStorage key 'thuyetminh-web'
//   (only enabled and duckLevel). Callbacks and onChanged run asynchronously, like Chrome's.
//   observe(fn): fn({phase: 'send' | 'response', seq, msg, res}) for every message (the overlay's status);
//   'response' is delivered one task after the sender's callback, once the sender has acted on the answer.
(function (W) {
  'use strict';
  var KEY = 'thuyetminh-web';
  var VALID = {
    enabled: function (v) { return typeof v === 'boolean'; },
    duckLevel: function (v) { return typeof v === 'number' && isFinite(v) && v >= 0 && v <= 1; },
  };

  // window.localStorage itself may throw (storage blocked): then settings only live in memory.
  W.localStorage = function (win) {
    try { return win.localStorage || null; } catch (e) { return null; }
  };

  W.createShim = function (o) {
    var bg = o.background;
    var site = String(o.site || '');
    var loc = o.location;
    var ls = o.storage || null;
    var later = o.defer || function (f) { setTimeout(f, 0); };
    var listeners = [];
    var observers = [];
    var seq = 0;

    function clean(v) {
      var out = {};
      if (!v || typeof v !== 'object') return out;
      Object.keys(VALID).forEach(function (k) { if (VALID[k](v[k])) out[k] = v[k]; });
      return out;
    }
    var mem = (function () {
      try { return clean(JSON.parse((ls && ls.getItem(KEY)) || '{}')); } catch (e) { return {}; }
    })();
    function save() {
      try { if (ls) ls.setItem(KEY, JSON.stringify(mem)); } catch (e) { /* memory only */ }
    }

    function get(keys, cb) {
      var out = {};
      if (keys === null || keys === undefined) {
        Object.keys(mem).forEach(function (k) { out[k] = mem[k]; });
      } else if (typeof keys === 'string' || Array.isArray(keys)) {
        [].concat(keys).forEach(function (k) { if (Object.prototype.hasOwnProperty.call(mem, k)) out[k] = mem[k]; });
      } else if (typeof keys === 'object') {
        Object.keys(keys).forEach(function (k) { out[k] = Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : keys[k]; });
      }
      if (typeof cb === 'function') later(function () { cb(out); });
    }

    function set(items, cb) {
      var v = clean(items);
      var changes = {};
      var any = false;
      Object.keys(v).forEach(function (k) {
        if (mem[k] === v[k]) return;
        changes[k] = { oldValue: mem[k], newValue: v[k] };
        mem[k] = v[k];
        any = true;
      });
      if (any) save();
      var now = listeners.slice(); // like Chrome: a listener added after set() does not get this change
      later(function () {
        if (any) now.forEach(function (fn) { try { fn(changes, 'local'); } catch (e) { /* listener only */ } });
        if (typeof cb === 'function') cb();
      });
    }

    function notify(ev) {
      observers.forEach(function (fn) { try { fn(ev); } catch (e) { /* observer only */ } });
    }

    function sendMessage(msg, cb) {
      var n = ++seq;
      var answered = false;
      var sender = { tab: { id: 1 }, url: String((loc && loc.href) || '') };
      function respond(res) {
        if (answered) return;
        answered = true;
        // Observers hear the answer only after the sender has acted on it: cb runs in one task, the sender's
        // continuation (promise jobs) drains before the next task, then observers run. Otherwise the overlay could
        // offer the file picker while content.js still counts the start as running (contentRestart -> 'running').
        later(function () {
          if (typeof cb === 'function') cb(res);
          later(function () { notify({ phase: 'response', seq: n, msg: msg, res: res }); });
        });
      }
      notify({ phase: 'send', seq: n, msg: msg });
      var keep = false;
      try { keep = bg.handleMessage(msg, sender, respond); } catch (e) { keep = false; }
      if (keep !== true && !answered) respond(undefined); // no answer: Chrome calls back with undefined
    }

    var chrome = {
      runtime: {
        id: undefined,
        lastError: undefined,
        getURL: function (f) { return site + String(f || '').replace(/^\/+/, ''); },
        sendMessage: sendMessage,
      },
      storage: {
        local: { get: get, set: set },
        onChanged: {
          addListener: function (fn) { if (typeof fn === 'function') listeners.push(fn); },
          removeListener: function (fn) { listeners = listeners.filter(function (f) { return f !== fn; }); },
        },
      },
    };

    return { chrome: chrome, observe: function (fn) { observers.push(fn); } };
  };
})(TMW);


// ==== web/src/overlay.js ====
// Part of tm.js: the small panel in the top-right corner of the Netflix page (closed Shadow DOM, `all: initial`, so
// no style leaks in or out) and the one-line notice shown on other pages.
//   TMW.createOverlay({win, site, duckLevel, onClose, onDuck, onFile}) -> {setState, setDuck, expand, remove, host}
//   state: {kind: 'loading' | 'playing' | 'nopack' | 'nomovie', title?, note?}
//   TMW.notice(win, text) -> host element (removes itself after 8 s or on its close button).
(function (W) {
  'use strict';
  var FONT = 'TM Be Vietnam Pro';
  var MINI_MS = 4000;
  var CSS =
    ':host{all:initial;position:fixed;top:16px;right:16px;z-index:2147483647;display:block}' +
    '*{box-sizing:border-box}' +
    '.box{width:280px;padding:12px 16px 16px;border-radius:8px;background:#181818;color:#fff;' +
    'font:400 14px/1.5 "' + FONT + '",system-ui,"Segoe UI",Roboto,sans-serif;font-variant-numeric:tabular-nums;' +
    'box-shadow:rgba(0,0,0,.5) 0 8px 24px;transition:opacity 200ms cubic-bezier(.23,1,.32,1)}' +
    '.head{display:flex;align-items:center;gap:8px}' +
    '.name{flex:1;font-weight:700;font-size:14px;margin:0}' +
    '.mark{width:8px;height:8px;border-radius:50%;background:#fff;flex:none}' +
    '.box[data-kind="loading"] .mark,.box[data-kind="nomovie"] .mark{background:transparent;box-shadow:inset 0 0 0 1px #b3b3b3}' +
    'button{font:inherit;color:inherit;cursor:pointer}' +
    '.close{border:0;background:transparent;color:#b3b3b3;font-weight:700;font-size:12px;padding:2px 6px;border-radius:4px}' +
    '.close:focus-visible,.pick:focus-visible,input:focus-visible{outline:2px solid #fff;outline-offset:2px}' +
    '.status{margin:8px 0 0;font-size:14px;color:#fff;overflow-wrap:anywhere}' +
    '.note{margin:4px 0 0;font-size:12px;color:#b3b3b3}' +
    '.note.is-error{color:#f3727f}' +
    '.level{display:grid;grid-template-columns:1fr auto;gap:4px 8px;margin-top:12px;font-size:12px;color:#b3b3b3}' +
    '.level output{color:#fff;font-weight:700}' +
    '.level input{grid-column:1/3;width:100%;margin:0;accent-color:#fff}' +
    '.pick{margin-top:12px;width:100%;padding:8px 12px;border:0;border-radius:4px;background:#fff;color:#000;font-weight:700}' +
    '.is-hidden{display:none!important}' +
    '.box.is-mini{width:auto;padding:6px 10px;opacity:.55;box-shadow:none;background:rgba(24,24,24,.8)}' +
    '.box.is-mini .status,.box.is-mini .note,.box.is-mini .level,.box.is-mini .pick,.box.is-mini .close{display:none!important}' +
    '@media (hover:hover) and (pointer:fine){.close:hover{color:#fff;background:#252525}}' +
    '@media (prefers-reduced-motion:reduce){.box{transition:none}}';

  var fontsAdded = false;
  function addFonts(win, site) {
    if (fontsAdded) return;
    fontsAdded = true;
    try {
      var doc = win.document;
      if (typeof win.FontFace !== 'function' || !doc.fonts || typeof doc.fonts.add !== 'function') return;
      [['BeVietnamPro-Regular.ttf', '400'], ['BeVietnamPro-Bold.ttf', '700']].forEach(function (f) {
        var face = new win.FontFace(FONT, 'url("' + site + 'fonts/' + f[0] + '")', { weight: f[1] });
        doc.fonts.add(face);
        face.load().catch(function () { /* system font then */ });
      });
    } catch (e) { /* fonts are cosmetic */ }
  }

  function el(doc, tag, cls, text) {
    var e = doc.createElement(tag);
    if (cls) e.setAttribute('class', cls);
    if (text) e.textContent = text;
    return e;
  }

  function hostFor(doc) { return doc.fullscreenElement || doc.body || doc.documentElement; }

  function textOf(state) {
    switch (state.kind) {
      case 'playing': return 'Đang thuyết minh ' + (state.title || 'phim này');
      case 'nopack': return 'Phim này chưa có thuyết minh';
      case 'nomovie': return 'Mở một phim để nghe thuyết minh';
      default: return 'Đang tải…';
    }
  }

  W.createOverlay = function (o) {
    var win = o.win;
    var doc = win.document;
    addFonts(win, o.site);
    var host = doc.createElement('thuyetminh-web');
    var root = host.attachShadow({ mode: 'closed' });
    var style = doc.createElement('style');
    style.textContent = CSS;
    root.appendChild(style);

    var box = el(doc, 'div', 'box');
    box.setAttribute('role', 'region');
    box.setAttribute('aria-label', 'Thuyết minh AI');
    var head = el(doc, 'div', 'head');
    head.appendChild(el(doc, 'span', 'mark'));
    head.appendChild(el(doc, 'p', 'name', 'Thuyết minh AI'));
    var close = el(doc, 'button', 'close', 'Tắt');
    close.setAttribute('type', 'button');
    close.setAttribute('aria-label', 'Tắt thuyết minh và trả lại âm lượng phim');
    head.appendChild(close);
    box.appendChild(head);
    var status = el(doc, 'p', 'status');
    status.setAttribute('aria-live', 'polite');
    box.appendChild(status);
    var note = el(doc, 'p', 'note is-hidden');
    box.appendChild(note);

    var level = el(doc, 'label', 'level');
    level.appendChild(el(doc, 'span', '', 'Tiếng phim khi đọc'));
    var out = el(doc, 'output', '');
    level.appendChild(out);
    var range = doc.createElement('input');
    range.setAttribute('type', 'range');
    range.setAttribute('min', '0');
    range.setAttribute('max', '60');
    range.setAttribute('step', '5');
    level.appendChild(range);
    box.appendChild(level);

    var pick = el(doc, 'button', 'pick is-hidden', 'Chọn file .tmpack');
    pick.setAttribute('type', 'button');
    box.appendChild(pick);
    var file = doc.createElement('input');
    file.setAttribute('type', 'file');
    file.setAttribute('accept', '.tmpack');
    file.setAttribute('class', 'is-hidden');
    box.appendChild(file);
    root.appendChild(box);

    var state = { kind: 'loading' };
    var miniTimer = 0;
    var hovering = false;

    function setDuck(v) {
      var pct = Math.round(Math.max(0, Math.min(0.6, typeof v === 'number' ? v : 0.25)) * 100);
      range.value = String(pct);
      out.textContent = pct + '%';
    }
    function scheduleMini() {
      if (miniTimer) clearTimeout(miniTimer);
      miniTimer = 0;
      if (state.kind !== 'playing' || hovering) return;
      miniTimer = setTimeout(function () { miniTimer = 0; box.classList.add('is-mini'); }, MINI_MS);
    }
    function expand() {
      box.classList.remove('is-mini');
      scheduleMini();
    }
    function setState(s) {
      state = s || { kind: 'loading' };
      box.setAttribute('data-kind', state.kind);
      status.textContent = textOf(state);
      note.textContent = state.note || '';
      note.classList.toggle('is-hidden', !state.note);
      note.classList.toggle('is-error', !!state.error);
      pick.classList.toggle('is-hidden', state.kind !== 'nopack');
      expand();
    }

    close.addEventListener('click', function () { if (o.onClose) o.onClose(); });
    range.addEventListener('input', function () {
      var pct = Number(range.value);
      out.textContent = pct + '%';
      if (o.onDuck && isFinite(pct)) o.onDuck(pct / 100);
    });
    pick.addEventListener('click', function () { file.click(); });
    file.addEventListener('change', function () {
      var f = file.files && file.files[0];
      file.value = '';
      if (f && o.onFile) o.onFile(f);
    });
    box.addEventListener('pointerenter', function () { hovering = true; expand(); });
    box.addEventListener('pointerleave', function () { hovering = false; scheduleMini(); });
    box.addEventListener('focusin', function () { hovering = true; expand(); });
    box.addEventListener('focusout', function () { hovering = false; scheduleMini(); });
    function place() { var h = hostFor(doc); if (h && host.parentNode !== h) h.appendChild(host); }
    doc.addEventListener('fullscreenchange', place);

    setDuck(o.duckLevel);
    setState(state);
    place();

    return {
      host: host,
      setState: setState,
      state: function () { return state; },
      setDuck: setDuck,
      expand: expand,
      remove: function () {
        if (miniTimer) clearTimeout(miniTimer);
        miniTimer = 0;
        doc.removeEventListener('fullscreenchange', place);
        if (host.parentNode) host.parentNode.removeChild(host);
      },
      // for tests: the closed shadow root's parts
      parts: { box: box, status: status, note: note, range: range, pick: pick, file: file, close: close },
    };
  };

  W.notice = function (win, text) {
    var doc = win.document;
    addFonts(win, W.site);
    var old = doc.querySelector('thuyetminh-web-notice');
    if (old && old.parentNode) old.parentNode.removeChild(old);
    var host = doc.createElement('thuyetminh-web-notice');
    var root = host.attachShadow({ mode: 'closed' });
    var style = doc.createElement('style');
    style.textContent = CSS;
    root.appendChild(style);
    var box = el(doc, 'div', 'box');
    box.setAttribute('role', 'status');
    var head = el(doc, 'div', 'head');
    head.appendChild(el(doc, 'span', 'mark'));
    head.appendChild(el(doc, 'p', 'name', 'Thuyết minh AI'));
    var close = el(doc, 'button', 'close', 'Đóng');
    close.setAttribute('type', 'button');
    head.appendChild(close);
    box.appendChild(head);
    box.appendChild(el(doc, 'p', 'status', text));
    root.appendChild(box);
    function remove() { if (host.parentNode) host.parentNode.removeChild(host); }
    close.addEventListener('click', remove);
    setTimeout(remove, 8000);
    var h = hostFor(doc);
    if (h) h.appendChild(host);
    return host;
  };
})(TMW);


// ==== web/src/boot.js ====
// Part of tm.js: decides whether this load may start the player. Runs before any engine file.
//   'again'      tm.js was already loaded in this page: show that player instead of starting a second one.
//   'other-site' not www.netflix.com: only a notice.
//   'conflict'   the extension "Thuyết minh AI" or the app "Nghe" already runs here (their page hook set TM.netflix,
//                or a content script set TM.contentStarted): only a notice, never two players on one movie.
//   'run'        start.
(function (W) {
  'use strict';
  W.boot = function (win) {
    if (win.__tmWeb) {
      try { win.__tmWeb.show(); } catch (e) { /* old copy */ }
      return 'again';
    }
    var host = String((win.location && win.location.hostname) || '').toLowerCase();
    if (host !== 'www.netflix.com') {
      W.notice(win, 'Mở một phim trên Netflix rồi bấm lại nút');
      return 'other-site';
    }
    var tm = win.TM;
    if (tm && (tm.contentStarted || tm.netflix)) {
      W.notice(win, 'Trình duyệt này đã cài tiện ích Thuyết minh AI: tiện ích đang lo phần thuyết minh, không cần bấm nút này.');
      return 'conflict';
    }
    return 'run';
  };
})(TMW);

if (TMW.boot(window) !== 'run') return;

// ==== extension/src/page-hook.js ====
// Runs in the page's MAIN world on netflix.com (document_start).
// Part 1: pure helpers (also used by node tests) -> globalThis.TM.netflix.
// Part 2: the hook itself, active only when a real `window` exists.
// Subtitle URLs never leave this file: they are only fetched here.
(function (g) {
  'use strict';
  var MAX_DEPTH = 16;
  var MAX_NODES = 300000;

  function isEntry(o) {
    if (!o || typeof o !== 'object') return false;
    try {
      if (typeof o.trackId !== 'string' || !o.profile) return false;
      return entryUrls(o).length > 0;
    } catch (e) { /* hostile getter */ }
    return false;
  }

  // Non-empty string urls of an entry, in order (null/odd items skipped).
  function entryUrls(o) {
    var out = [];
    try {
      var urls = o && o.urls;
      if (!Array.isArray(urls)) return out;
      for (var i = 0; i < urls.length; i++) {
        var u = safeGet(urls[i] || {}, 'url');
        if (typeof u === 'string' && u) out.push(u);
      }
    } catch (e) { /* hostile getter */ }
    return out;
  }

  // Try each url in turn; falls back on network error or non-OK. Never fetches a non-string.
  async function fetchEntryText(entry, fetchFn) {
    var urls = entryUrls(entry);
    var lastErr = new Error('no-url');
    for (var i = 0; i < urls.length; i++) {
      try {
        var res = await fetchFn(urls[i]);
        if (!res || !res.ok) { lastErr = new Error('fetch ' + (res && res.status)); continue; }
        return await res.text();
      } catch (e) { lastErr = e; }
    }
    throw lastErr;
  }

  function safeGet(o, k) {
    try { return o[k]; } catch (e) { return undefined; }
  }

  // Breadth-first, depth-limited walk over own property names (incl. non-enumerable).
  // Calls visit(node) for every object; returns when visit returns true.
  function walk(root, visit) {
    if (!root || (typeof root !== 'object' && typeof root !== 'function')) return;
    var seen = new WeakSet();
    seen.add(root);
    var queue = [root];
    var depths = [0];
    var count = 0;
    for (var head = 0; head < queue.length; head++) {
      var node = queue[head];
      var depth = depths[head];
      queue[head] = undefined;
      if (++count > MAX_NODES) return;
      if (visit(node) === true) return;
      if (depth >= MAX_DEPTH) continue;
      var names;
      try { names = Object.getOwnPropertyNames(node); } catch (e) { continue; }
      for (var i = 0; i < names.length; i++) {
        if (queue.length >= MAX_NODES) break; // queue holds every node enqueued so far (visited + pending)
        var v = safeGet(node, names[i]);
        if (v && (typeof v === 'object' || typeof v === 'function') && !seen.has(v)) {
          seen.add(v);
          queue.push(v);
          depths.push(depth + 1);
        }
      }
    }
  }

  // All {trackId, urls:[{url}], profile} entries found in arrays reachable from root.
  function findEntries(root) {
    var out = [];
    walk(root, function (node) {
      if (!Array.isArray(node)) return false;
      for (var i = 0; i < node.length; i++) {
        var e = safeGet(node, i);
        if (isEntry(e)) out.push(e);
      }
      return false;
    });
    return out;
  }

  function findEntry(root, trackId) {
    var found = null;
    walk(root, function (node) {
      if (!Array.isArray(node)) return false;
      for (var i = 0; i < node.length; i++) {
        var e = safeGet(node, i);
        if (isEntry(e) && e.trackId === trackId) { found = e; return true; }
      }
      return false;
    });
    return found;
  }

  function lang(t) { return String((t && t.bcp47) || '').toLowerCase(); }

  function pickVietnamese(list) {
    if (!Array.isArray(list)) return null;
    for (var i = 0; i < list.length; i++) {
      var t = list[i];
      if (!t || t.isNoneTrack || t.isForcedNarrative) continue;
      if (t.trackType === 'PRIMARY' && /^vi(-|$)/.test(lang(t))) return t;
    }
    return null;
  }

  // Pure decision: which tracks to grab, or why not.
  // 'tracks-not-ready' (transient): list missing/empty. 'no-vi' (terminal): list present, no vi primary.
  function decideTracks(list) {
    if (!Array.isArray(list) || !list.length) return { error: 'tracks-not-ready' };
    var vi = pickVietnamese(list);
    if (!vi) return { error: 'no-vi' };
    return { vi: vi };
  }

  function pickSession(ids) {
    if (!ids || !ids.length) return null;
    for (var i = ids.length - 1; i >= 0; i--) {
      if (String(ids[i]).indexOf('watch') !== -1) return ids[i];
    }
    return ids[ids.length - 1];
  }

  g.TM = g.TM || {};
  g.TM.netflix = {
    MAX_DEPTH: MAX_DEPTH, walk: walk, findEntries: findEntries, findEntry: findEntry,
    entryUrls: entryUrls, fetchEntryText: fetchEntryText, decideTracks: decideTracks,
    pickVietnamese: pickVietnamese, pickSession: pickSession,
  };

  if (typeof window === 'undefined' || typeof window.postMessage !== 'function' || !window.addEventListener) return;
  var N = g.TM.netflix;

  // ---- hook ----
  var nonce = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
  function post(msg) {
    msg.nonce = nonce;
    window.postMessage(msg, window.location.origin);
  }
  function hello() { window.postMessage({ type: 'tm:hello', nonce: nonce }, window.location.origin); }

  function getPlayer() {
    try {
      var api = window.netflix.appContext.state.playerApp.getAPI().videoPlayer;
      var sid = pickSession(api.getAllPlayerSessionIds());
      if (sid == null) return null;
      return api.getVideoPlayerBySessionId(sid) || null;
    } catch (e) { return null; }
  }

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function searchRoot(p) {
    try {
      var ms = window.netflix.player.MediaSession;
      if (ms && ms.lastPlayingPlayer) return ms;
    } catch (e) { /* ignore */ }
    return p;
  }

  async function grabTrack(p, track) {
    p.setTimedTextTrack(track);
    var deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      await sleep(250);
      var entry = findEntry(searchRoot(p), track.trackId);
      if (entry) {
        return await fetchEntryText(entry, function (u) { return fetch(u); });
      }
    }
    throw new Error('timeout');
  }

  var grabbing = false;
  async function grabSubs() {
    var p = getPlayer();
    if (!p) throw new Error('no-player');
    var list = null;
    try { list = p.getTimedTextTrackList(); } catch (e) { list = null; }
    var dec = decideTracks(list);
    if (dec.error) throw new Error(dec.error);
    var vi = dec.vi;
    var original = p.getTimedTextTrack();
    var subs = {};
    try {
      subs.vi = await grabTrack(p, vi);
    } finally {
      try { if (original) p.setTimedTextTrack(original); } catch (e) { /* ignore */ }
    }
    return { subs: subs, movieId: String(p.getMovieId()) };
  }

  window.addEventListener('message', async function (ev) {
    if (ev.source !== window) return;
    var d = ev.data;
    if (!d || typeof d.type !== 'string' || d.type.indexOf('tm:') !== 0) return;
    if (d.type === 'tm:ready') { hello(); lastMovie = undefined; return; }
    if (d.nonce !== nonce) return;
    var p;
    if (d.type === 'tm:setVolume') {
      p = getPlayer();
      if (p && typeof d.volume === 'number') { try { p.setVolume(Math.max(0, Math.min(1, d.volume))); } catch (e) { /* ignore */ } }
    } else if (d.type === 'tm:getVolume') {
      p = getPlayer();
      var v = null;
      try { v = p ? p.getVolume() : null; } catch (e) { /* ignore */ }
      post({ type: 'tm:volume', volume: v });
    } else if (d.type === 'tm:getSubs') {
      if (grabbing) { post({ type: 'tm:subs', requestId: d.requestId, ok: false, error: 'busy' }); return; }
      grabbing = true;
      try {
        var r = await grabSubs();
        post({ type: 'tm:subs', requestId: d.requestId, ok: true, movieId: r.movieId, subs: r.subs });
      } catch (e) {
        post({ type: 'tm:subs', requestId: d.requestId, ok: false, error: String((e && e.message) || e) });
      } finally {
        grabbing = false;
      }
    }
  });

  var lastMovie;
  setInterval(function () {
    var p = getPlayer();
    var id = null;
    try { id = p ? String(p.getMovieId()) : null; } catch (e) { id = null; }
    if (id !== lastMovie) {
      lastMovie = id;
      post({ type: 'tm:movie', movieId: id });
    }
  }, 1000);

  hello();
})(globalThis);


// ==== extension/src/scheduler.js ====
// Pure scheduler: decides when to start/stop cue audio. No DOM, no audio.
// Classic script: attaches to globalThis.TM.scheduler.
(function (g) {
  'use strict';
  var START_WINDOW = 0.4; // seconds after cue.start in which a cue may still start
  var SEEK_JUMP = 1.5; // seconds of unexplained jump that counts as a seek
  var RAMP_MS = 150;
  var HOLD_S = 0.3; // keep ducking when the next ready cue starts this soon (video seconds)
  var EPS = 1e-9;

  function create(options) {
    var opts = options || {};
    var duckLevel = typeof opts.duckLevel === 'number' ? opts.duckLevel : 0.25;
    var maxLag = typeof opts.maxLag === 'number' && opts.maxLag >= 0 ? opts.maxLag : 1.0;
    var played = new Set();
    var queue = []; // cues whose start arrived while earlier audio still played: {id, start, audioDuration}
    var doneId = null; // cue whose expected end passed; a host still reporting it as playing is ignored
    var cur = null; // audio started by this scheduler: {id, endT} (endT in video seconds, null = unknown)
    var last = null; // {t, now, paused, rate}

    function tick(input) {
      var cues = input.cues || [];
      var t = input.currentTime;
      var now = typeof input.now === 'number' ? input.now : null;
      var paused = !!input.paused;
      var rate = input.playbackRate > 0 ? input.playbackRate : 1;
      var level = typeof input.duckLevel === 'number' ? input.duckLevel : duckLevel;
      var playing = input.playingId == null ? null : input.playingId;
      var lagMax = typeof input.maxLag === 'number' && input.maxLag >= 0 ? input.maxLag : maxLag;
      var actions = [];

      var seeked = false;
      if (last) {
        var expected = last.t;
        if (!last.paused && now !== null && last.now !== null) {
          expected += ((now - last.now) / 1000) * last.rate;
        }
        seeked = Math.abs(t - expected) > SEEK_JUMP;
      }
      if (seeked) played.clear();

      if (playing !== null && (paused || seeked)) {
        actions.push({ type: 'stop', reason: paused ? 'pause' : 'seek' });
        playing = null;
      }

      if (paused || seeked) { queue.length = 0; cur = null; doneId = null; }

      // Has the audio we think is playing already ended? (host report or expected end)
      if (playing === null || playing !== doneId) doneId = null;
      if (playing === null) cur = null;
      else if (playing === doneId) { playing = null; cur = null; }
      else if (input.ended != null && input.ended === playing) { doneId = playing; playing = null; cur = null; }
      else if (cur && cur.id === playing && cur.endT !== null && t >= cur.endT - EPS) { doneId = playing; playing = null; cur = null; }
      else if (cur && cur.id !== playing) cur = null;

      var started = false;
      if (!paused) {
        var cands = [];
        for (var i = 0; i < cues.length; i++) {
          var c = cues[i];
          if (c.ready && !played.has(c.id) && t >= c.start && t < c.start + START_WINDOW) cands.push(c);
        }
        if (cands.length) {
          var pick = cands[0];
          for (var j = 0; j < cands.length; j++) {
            played.add(cands[j].id);
            if (cands[j].start >= pick.start) pick = cands[j];
          }
          queue.push({ id: pick.id, start: pick.start, audioDuration: pick.audioDuration });
        }
        if (queue.length) {
          var go = null;
          if (playing === null) {
            while (queue.length > 1 && t - queue[0].start > lagMax + EPS) queue.shift();
            go = queue.shift();
          } else {
            var stale = false;
            for (var k = 0; k < queue.length; k++) if (t - queue[k].start > lagMax + EPS) stale = true;
            var predicted = !!cur && cur.endT !== null && cur.endT - queue[0].start > lagMax + EPS;
            if (stale || predicted) {
              go = queue[queue.length - 1];
              queue.length = 0;
              actions.push({ type: 'stop', reason: 'next-cue' });
            }
          }
          if (go) {
            actions.push({ type: 'start', cueId: go.id, offset: 0, rate: rate });
            playing = go.id;
            doneId = null;
            cur = { id: go.id, endT: typeof go.audioDuration === 'number' ? t + go.audioDuration : null };
            started = true;
          }
        }
      }

      if (!started && playing !== null && last && last.rate !== rate) {
        actions.push({ type: 'setRate', rate: rate });
      }

      // Nothing playing, but a ready cue starts within HOLD_S (video seconds): keep the duck down between back-to-back cues.
      var hold = false;
      if (!paused && playing === null && !queue.length) {
        for (var h = 0; h < cues.length; h++) {
          var n = cues[h];
          if (n.ready && !n.skipped && !played.has(n.id) && n.start > t && n.start - t <= HOLD_S + EPS) { hold = true; break; }
        }
      }
      last = { t: t, now: now, paused: paused, rate: rate };
      return { actions: actions, duck: { target: playing !== null || queue.length || hold ? level : 1.0, rampMs: RAMP_MS, hold: hold } };
    }

    function reset() {
      played.clear();
      queue.length = 0;
      cur = null;
      doneId = null;
      last = null;
    }

    return { tick: tick, reset: reset, setDuckLevel: function (v) { duckLevel = v; } };
  }

  g.TM = g.TM || {};
  g.TM.scheduler = { create: create, START_WINDOW: START_WINDOW, SEEK_JUMP: SEEK_JUMP, RAMP_MS: RAMP_MS };
})(globalThis);


// ==== extension/src/ducker.js ====
// Isolated-world helper: ducks/restores the page's original audio volume through the page-hook channel.
// deps.send(msg) posts a 'tm:*' message to page-hook. Feed 'tm:volume' replies to onVolume().
(function (g) {
  'use strict';
  function createDucker(deps) {
    var send = deps.send;
    var setIv = deps.setInterval || function (f, ms) { return g.setInterval(f, ms); };
    var clearIv = deps.clearInterval || function (id) { g.clearInterval(id); };
    var userVolume = null;
    var ducked = false;
    var volumeAsk = false;
    var duckTarget = 1;
    var rampTimer = 0;
    var shownVolume = null;
    var askRampMs = 0;

    // onEnd runs once the target volume has been fully reached (immediately when there is no ramp).
    function rampTo(vol, ms, onEnd) {
      if (rampTimer) clearIv(rampTimer);
      rampTimer = 0;
      if (!ms || shownVolume === null) {
        send({ type: 'tm:setVolume', volume: vol });
        shownVolume = vol;
        if (onEnd) onEnd();
        return;
      }
      var from = shownVolume, steps = 5, i = 0;
      rampTimer = setIv(function () {
        i++;
        shownVolume = i >= steps ? vol : from + (vol - from) * (i / steps);
        send({ type: 'tm:setVolume', volume: shownVolume });
        if (i >= steps) {
          clearIv(rampTimer);
          rampTimer = 0;
          if (onEnd) onEnd();
        }
      }, ms / steps);
    }

    function setDuck(target, rampMs) {
      duckTarget = target;
      if (target < 1) {
        if (ducked) { rampTo(userVolume * target, rampMs); return; }
        if (volumeAsk) return;
        volumeAsk = true;
        askRampMs = rampMs;
        send({ type: 'tm:getVolume' });
      } else if (ducked) {
        // stay ducked (userVolume valid) until the ramp back up has fully completed
        rampTo(userVolume, rampMs, function () { if (duckTarget >= 1) ducked = false; });
      }
    }

    function onVolume(vol) {
      if (!volumeAsk) return;
      volumeAsk = false;
      if (typeof vol !== 'number' || duckTarget >= 1) return;
      userVolume = vol; // remembered only when not already ducked
      ducked = true;
      shownVolume = vol;
      rampTo(userVolume * duckTarget, askRampMs);
    }

    // Single restore path (teardown, pagehide): immediately put the user's volume back.
    function restore() {
      duckTarget = 1;
      volumeAsk = false;
      if (rampTimer) { clearIv(rampTimer); rampTimer = 0; }
      if (ducked) {
        ducked = false;
        send({ type: 'tm:setVolume', volume: userVolume });
        shownVolume = userVolume;
      }
    }

    return { setDuck: setDuck, onVolume: onVolume, restore: restore };
  }

  g.TM = g.TM || {};
  g.TM.createDucker = createDucker;
})(globalThis);


// ==== extension/src/sites.js ====
// Per-site adapters (Netflix, YouTube, generic web page). Pure: no chrome APIs, so node tests can load it.
// forLocation(loc) -> {source, movieId(loc), title(documentTitle), video(doc), isAd(doc), maxLag} or null.
(function (g) {
  'use strict';
  var YT_ID = /^[A-Za-z0-9_-]{11}$/;
  var YT_HOSTS = ['youtube.com', 'www.youtube.com', 'm.youtube.com'];

  var netflix = {
    source: 'netflix',
    movieId: function (loc) {
      var m = /^\/watch\/(\d+)/.exec((loc && loc.pathname) || '');
      return m ? m[1] : null;
    },
    title: function (t) { return String(t || '').replace(/\s*-\s*Netflix\s*$/i, ''); },
    video: function (doc) { return doc.querySelector('video'); },
    isAd: function () { return false; },
    maxLag: 1.0,
  };

  // Same rule as TM.youtube.videoIdFromLocation in yt-hook.js (that file runs in the MAIN world).
  function ytMovieId(loc) {
    var path = (loc && loc.pathname) || '';
    var m;
    if (path === '/watch') {
      m = /(?:^|[?&])v=([^&#]*)/.exec((loc && loc.search) || '');
      return m && YT_ID.test(m[1]) ? m[1] : null;
    }
    m = /^\/(?:shorts|live)\/([A-Za-z0-9_-]{11})(?:[\/?#]|$)/.exec(path);
    return m ? m[1] : null;
  }

  var youtube = {
    source: 'youtube',
    movieId: ytMovieId,
    title: function (t) { return String(t || '').replace(/^\(\d+\)\s*/, '').replace(/\s*-\s*YouTube\s*$/i, ''); },
    video: function (doc) { return doc.querySelector('#movie_player video'); },
    isAd: function (doc) { return !!doc.querySelector('#movie_player.ad-showing'); },
    maxLag: 2.5, // continuous narration: let cues queue longer before the scheduler cuts
  };

  // ---- generic web pages (injected on demand by the popup) ----
  // Two FNV-1a 32-bit hashes with different seeds -> 16 hex chars.
  function fnv(str, seed) {
    var h = seed >>> 0;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return ('00000000' + h.toString(16)).slice(-8);
  }

  function pickVideo(doc) {
    var list = doc && typeof doc.querySelectorAll === 'function' ? doc.querySelectorAll('video') : [];
    var best = null;
    var bestTier = 0;
    var bestArea = -1;
    for (var i = 0; i < list.length; i++) {
      var v = list[i];
      var r = typeof v.getBoundingClientRect === 'function' ? v.getBoundingClientRect() : { width: 0, height: 0 };
      var area = (r.width || 0) * (r.height || 0);
      var playing = !v.paused && !v.ended;
      var tier = (playing && area > 0) ? 3 : area > 0 ? 2 : playing ? 1 : 0;
      if (tier > bestTier || (tier === bestTier && tier > 0 && area > bestArea)) { best = v; bestTier = tier; bestArea = area; }
    }
    return best;
  }

  function createWeb() {
    var chosen = null;
    var adapter = {
      source: 'web',
      title: function (t) { return String(t || ''); },
      video: function (doc) {
        if (chosen && chosen.isConnected !== false) return chosen;
        chosen = pickVideo(doc);
        return chosen;
      },
      reselect: function () { chosen = null; },
      movieId: function (loc, doc) {
        var v = doc ? adapter.video(doc) : null;
        if (!v) return null;
        var origin = (loc && loc.origin) || ('https://' + String((loc && loc.hostname) || ''));
        var key = origin + '\n' + ((loc && loc.pathname) || '') + '\n' + (v.currentSrc || v.src || '');
        return fnv(key, 2166136261) + fnv(key, 0x9747b28c);
      },
      isAd: function () { return false; },
      maxLag: 2.5,
    };
    return adapter;
  }

  function forLocation(loc) {
    var host = String((loc && loc.hostname) || '').toLowerCase();
    if (host === 'www.netflix.com') return netflix;
    if (YT_HOSTS.indexOf(host) !== -1) return youtube;
    return host ? createWeb() : null;
  }

  g.TM = g.TM || {};
  g.TM.sites = { forLocation: forLocation };
})(globalThis);


// ==== player/src/pack.js ====
// Reader for .tmpack files (docs/PACK.md). Classic script: runs in the service worker (importScripts), the popup
// (<script>) and node tests. TM.pack.parse(input) takes an ArrayBuffer / typed array / Blob and resolves to
// {header, dataStart, size, blob}; the audio of a cue is at byte dataStart + cue.off, cue.len long.
// Any broken rule rejects the whole pack with a PackError (code + Vietnamese message).
(function (g) {
  'use strict';
  var MAGIC = 'TMPACK1\n';
  var MAX_FILE = 300 * 1024 * 1024;
  var MAX_HEADER = 16 * 1024 * 1024;
  var MAX_CUES = 20000;
  var ID_RE = /^[A-Za-z0-9_.-]{1,64}$/;
  var MOVIE_RE = /^[0-9]{1,20}$/;
  var CHECK_BATCH = 400;

  function PackError(code, message) {
    var e = new Error(message);
    e.name = 'PackError';
    e.code = code;
    Object.setPrototypeOf(e, PackError.prototype);
    return e;
  }
  PackError.prototype = Object.create(Error.prototype);
  PackError.prototype.constructor = PackError;
  PackError.prototype.name = 'PackError';

  function bad(code, message) { throw new PackError(code, message); }

  function isBlobLike(x) {
    return !!x && typeof x === 'object' && typeof x.size === 'number' && typeof x.slice === 'function';
  }

  function toBlob(input) {
    if (isBlobLike(input)) return input;
    if (input instanceof ArrayBuffer || ArrayBuffer.isView(input)) return new Blob([input]);
    return bad('bad-input', 'Không đọc được file này.');
  }

  function readBytes(blob, from, to) {
    return blob.slice(from, to).arrayBuffer().then(function (b) { return new Uint8Array(b); });
  }

  function isNum(v) { return typeof v === 'number' && isFinite(v) && v >= 0; }
  function isInt(v) { return typeof v === 'number' && isFinite(v) && Math.floor(v) === v && v >= 0 && v <= Number.MAX_SAFE_INTEGER; }

  function checkHeader(h) {
    if (!h || typeof h !== 'object' || Array.isArray(h)) bad('bad-header', 'Phần đầu của gói thuyết minh bị hỏng.');
    if (h.format !== 1) bad('bad-format', 'Gói thuyết minh có định dạng không được hỗ trợ.');
    if (h.source !== 'netflix') bad('bad-source', 'Gói thuyết minh không phải của Netflix.');
    if (typeof h.movieId !== 'string' || !MOVIE_RE.test(h.movieId)) bad('bad-movie-id', 'Mã phim trong gói không hợp lệ.');
    if (typeof h.title !== 'string' || h.title.length < 1 || h.title.length > 200) bad('bad-title', 'Tên phim trong gói không hợp lệ.');
    if (h.lang !== 'vi') bad('bad-lang', 'Gói thuyết minh không phải tiếng Việt.');
    if (h.audio !== undefined) {
      var a = h.audio;
      if (!a || typeof a !== 'object' || Array.isArray(a) || (a.codec !== undefined && a.codec !== 'opus') ||
          (a.container !== undefined && a.container !== 'ogg')) bad('bad-audio', 'Gói thuyết minh dùng loại âm thanh không được hỗ trợ.');
    }
    if (!Array.isArray(h.cues)) bad('bad-cues', 'Danh sách câu trong gói bị hỏng.');
    if (h.cues.length > MAX_CUES) bad('too-many-cues', 'Gói thuyết minh có quá nhiều câu.');
  }

  function checkCues(cues, audioSize) {
    var seen = Object.create(null);
    var prevStart = -1;
    var ranges = [];
    for (var i = 0; i < cues.length; i++) {
      var c = cues[i];
      var fail = function (why) { return bad('bad-cue', 'Câu thứ ' + (i + 1) + ' trong gói không hợp lệ (' + why + ').'); };
      if (!c || typeof c !== 'object' || Array.isArray(c)) fail('không phải đối tượng');
      if (typeof c.id !== 'string' || !ID_RE.test(c.id)) fail('mã câu');
      if (seen[c.id]) fail('trùng mã');
      seen[c.id] = true;
      if (!isNum(c.start) || !isNum(c.end) || !isNum(c.audioDuration)) fail('thời gian');
      if (c.end < c.start) fail('kết thúc trước khi bắt đầu');
      if (c.start < prevStart) fail('không theo thứ tự thời gian');
      prevStart = c.start;
      if (typeof c.text !== 'string') fail('lời thoại');
      if (c.src !== undefined && typeof c.src !== 'string') fail('lời gốc');
      if (!isInt(c.off) || !isInt(c.len) || c.len < 1) fail('vị trí âm thanh');
      if (c.off + c.len > audioSize) fail('âm thanh vượt quá file');
      ranges.push(c);
    }
    ranges = ranges.slice().sort(function (a, b) { return a.off - b.off; });
    for (var k = 1; k < ranges.length; k++) {
      if (ranges[k - 1].off + ranges[k - 1].len > ranges[k].off) bad('bad-cue', 'Âm thanh của hai câu trong gói chồng lên nhau.');
    }
  }

  // Every cue's audio must be a standalone Ogg stream ("OggS").
  async function checkOgg(blob, dataStart, cues) {
    for (var i = 0; i < cues.length; i += CHECK_BATCH) {
      var part = cues.slice(i, i + CHECK_BATCH);
      var heads = await Promise.all(part.map(function (c) { return readBytes(blob, dataStart + c.off, dataStart + c.off + 4); }));
      for (var k = 0; k < heads.length; k++) {
        var h = heads[k];
        if (h.length < 4 || h[0] !== 0x4f || h[1] !== 0x67 || h[2] !== 0x67 || h[3] !== 0x53) {
          bad('bad-audio', 'Âm thanh của câu "' + part[k].id + '" không phải file Ogg.');
        }
      }
    }
  }

  async function parse(input) {
    var blob = toBlob(input);
    var size = blob.size;
    if (size > MAX_FILE) bad('too-big', 'File lớn hơn 300 MiB, không phải gói thuyết minh hợp lệ.');
    if (size < 12) bad('bad-magic', 'Đây không phải file thuyết minh (.tmpack).');
    var head = await readBytes(blob, 0, 12);
    for (var i = 0; i < 8; i++) {
      if (head[i] !== MAGIC.charCodeAt(i)) bad('bad-magic', 'Đây không phải file thuyết minh (.tmpack).');
    }
    var hLen = new DataView(head.buffer, head.byteOffset, 12).getUint32(8, true);
    if (hLen > MAX_HEADER) bad('header-too-big', 'Phần đầu của gói thuyết minh quá lớn.');
    if (hLen < 2 || 12 + hLen > size) bad('bad-header-length', 'Độ dài phần đầu của gói không khớp với file (file bị cắt?).');
    var hb = await readBytes(blob, 12, 12 + hLen);
    if (hb[0] === 0xef && hb[1] === 0xbb && hb[2] === 0xbf) bad('bad-header', 'Phần đầu của gói thuyết minh bị hỏng.');
    var header;
    try {
      header = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(hb));
    } catch (e) {
      bad('bad-header', 'Phần đầu của gói thuyết minh bị hỏng.');
    }
    checkHeader(header);
    var dataStart = 12 + hLen;
    checkCues(header.cues, size - dataStart);
    await checkOgg(blob, dataStart, header.cues);
    return { header: header, dataStart: dataStart, size: size, blob: blob };
  }

  g.TM = g.TM || {};
  g.TM.pack = { parse: parse, PackError: PackError, LIMITS: { file: MAX_FILE, header: MAX_HEADER, cues: MAX_CUES } };
})(globalThis);


// ==== player/src/store.js ====
// Pack storage in IndexedDB (service worker and popup share the origin, so both can use it).
// TM.createStore(backend): backend = {get(key), put(key, value), delete(key), getAll()} (all promise based).
// TM.idbBackend(indexedDB) is the real one, TM.memoryBackend() the one for tests.
// A record keeps the whole pack as one Blob plus its parsed header; the key is '<source>:<movieId>'.
(function (g) {
  'use strict';
  var DB_NAME = 'thuyetminh-player';
  var STORE = 'packs';

  function keyOf(source, movieId) { return source + ':' + movieId; }

  function memoryBackend() {
    var map = new Map();
    return {
      get: function (k) { return Promise.resolve(map.get(k) || null); },
      put: function (k, v) { map.set(k, v); return Promise.resolve(); },
      delete: function (k) { map.delete(k); return Promise.resolve(); },
      getAll: function () { return Promise.resolve(Array.from(map.values())); },
    };
  }

  function idbBackend(idb) {
    var dbPromise = null;
    function open() {
      if (!dbPromise) {
        dbPromise = new Promise(function (resolve, reject) {
          var r = idb.open(DB_NAME, 1);
          r.onupgradeneeded = function () {
            var db = r.result;
            if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'key' });
          };
          r.onsuccess = function () { resolve(r.result); };
          r.onerror = function () { reject(r.error); };
        });
        dbPromise.catch(function () { dbPromise = null; });
      }
      return dbPromise;
    }
    function run(mode, fn) {
      return open().then(function (db) {
        return new Promise(function (resolve, reject) {
          var r = fn(db.transaction(STORE, mode).objectStore(STORE));
          r.onsuccess = function () { resolve(r.result); };
          r.onerror = function () { reject(r.error); };
        });
      });
    }
    return {
      get: function (k) { return run('readonly', function (s) { return s.get(k); }).then(function (v) { return v || null; }); },
      put: function (k, v) { return run('readwrite', function (s) { return s.put(v); }).then(function () {}); },
      delete: function (k) { return run('readwrite', function (s) { return s.delete(k); }).then(function () {}); },
      getAll: function () { return run('readonly', function (s) { return s.getAll(); }); },
    };
  }

  function summary(rec) {
    return { key: rec.key, source: rec.source, movieId: rec.movieId, title: rec.title, voice: rec.voice || null,
      cues: rec.cues, size: rec.size, createdAt: rec.createdAt || null, savedAt: rec.savedAt };
  }

  function createStore(backend) {
    return {
      keyOf: keyOf,
      // pack: the result of TM.pack.parse()
      put: function (pack) {
        var h = pack.header;
        var rec = { key: keyOf(h.source, h.movieId), source: h.source, movieId: h.movieId, title: h.title, voice: h.voice || null,
          cues: h.cues.length, size: pack.size, createdAt: h.createdAt || null, savedAt: Date.now(),
          dataStart: pack.dataStart, header: h, blob: pack.blob };
        return backend.put(rec.key, rec).then(function () { return summary(rec); });
      },
      get: function (source, movieId) { return backend.get(keyOf(source, movieId)); },
      remove: function (key) { return backend.delete(key); },
      list: function () {
        return backend.getAll().then(function (all) {
          return all.map(summary).sort(function (a, b) {
            return String(a.title).localeCompare(String(b.title), 'vi') || (a.key < b.key ? -1 : 1);
          });
        });
      },
      // The bytes of one cue's audio (an Ogg Opus file).
      audio: function (rec, cue) {
        var from = rec.dataStart + cue.off;
        return rec.blob.slice(from, from + cue.len).arrayBuffer();
      },
    };
  }

  g.TM = g.TM || {};
  g.TM.createStore = createStore;
  g.TM.memoryBackend = memoryBackend;
  g.TM.idbBackend = idbBackend;
  // The shared store of the extension (lazy: no IndexedDB access at load time).
  var shared = null;
  g.TM.sharedStore = function () {
    if (!shared) shared = createStore(idbBackend(g.indexedDB));
    return shared;
  };
})(globalThis);


// ==== player/src/background.js ====
(function (chrome, importScripts) {
// Service worker of "Thuyết minh AI · Nghe". Answers the same tm:* messages as the main extension's background.js
// (content.js is shared), but from packs in IndexedDB instead of a server. The only network it uses is the public
// site of packs (SITE, e.g. https://datvothanh.github.io/thuyet-minh/): GET SITE+'catalog.json' and
// GET SITE+entry.path ('packs/netflix-<movieId>.tmpack'), plain fetch, no headers, no credentials (the site sends CORS *).
//
// API: TM.createBackground(deps) -> { handleMessage, jobs, dropTab, onTabUpdated }. It also works OUTSIDE an extension
// (the bookmarklet bundle in web/ runs it inside the Netflix page):
//   deps.site         base URL of the site, must be https and end with '/' (default: TM.site from config.js).
//   deps.fetch        fetch function (the page's own fetch in a bundle).
//   deps.store        pack store (TM.createStore(backend); an in-memory backend is fine).
//   deps.crypto       WebCrypto (default globalThis.crypto).
//   deps.chrome       optional, may be null/undefined: without chrome.storage.session the "no pack" marker is kept in
//                     memory, and without chrome.runtime popup-only messages (tm:tabState, tm:catalog, tm:download)
//                     are accepted only when deps.trustSender(sender) returns true.
//   deps.trustSender  optional function(sender) -> boolean, used only when there is no chrome.runtime.
// tm:start needs sender.tab.id; tm:tabState takes the tab id in the message.
if (typeof importScripts === 'function') {
  try { importScripts('config.js', 'pack.js', 'store.js'); } catch (e) { /* tests load the files themselves */ }
}
(function (g) {
  'use strict';
  var POPUP_ONLY = ['tm:tabState', 'tm:catalog', 'tm:download'];
  var SITE_RE = /^https:\/\/[^\s?#]+\/$/;
  var MOVIE_RE = /^[0-9]{1,20}$/;
  var SHA_RE = /^[0-9a-f]{64}$/i;
  var MAX_PACK = 300 * 1024 * 1024;
  var MAX_AUDIO_IDS = 20;

  function toBase64(buf) {
    var bytes = new Uint8Array(buf);
    var bin = '';
    for (var i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(bin);
  }

  function fail(code) { var e = new Error(code); e.code = code; return e; }
  function codeOf(e) { return e && typeof e.code === 'string' ? e.code : 'error'; }

  function hex(buf) {
    var b = new Uint8Array(buf);
    var s = '';
    for (var i = 0; i < b.length; i++) s += (b[i] < 16 ? '0' : '') + b[i].toString(16);
    return s;
  }

  function createBackground(deps) {
    var doFetch = deps.fetch;
    var chromeApi = deps.chrome;
    var store = deps.store;
    var cryptoApi = deps.crypto || g.crypto;
    var site = deps.site !== undefined ? deps.site : (g.TM && g.TM.site) || '';
    var trustSender = typeof deps.trustSender === 'function' ? deps.trustSender : null;
    var extOrigin = chromeApi && chromeApi.runtime && typeof chromeApi.runtime.getURL === 'function' ? chromeApi.runtime.getURL('') : null;
    var jobs = new Map();    // tabId -> job
    // tabId -> movieId the tab asked for and we had nothing for. Kept in chrome.storage.session: an MV3 service
    // worker is evicted when idle and a tab without a pack runs no poll loop, so memory alone would forget it.
    var sessionArea = chromeApi && chromeApi.storage && chromeApi.storage.session ? chromeApi.storage.session : null;
    var noPackMem = new Map();
    function npKey(tabId) { return 'nopack:' + tabId; }
    function npGet(tabId) {
      if (!sessionArea) return Promise.resolve(noPackMem.has(tabId) ? noPackMem.get(tabId) : null);
      return new Promise(function (resolve) {
        sessionArea.get(npKey(tabId), function (v) { resolve(v && typeof v[npKey(tabId)] === 'string' ? v[npKey(tabId)] : null); });
      });
    }
    function npSet(tabId, movieId) {
      if (!sessionArea) { noPackMem.set(tabId, movieId); return Promise.resolve(); }
      var o = {};
      o[npKey(tabId)] = movieId;
      return new Promise(function (resolve) { sessionArea.set(o, function () { resolve(); }); });
    }
    function npDel(tabId) {
      if (!sessionArea) { noPackMem.delete(tabId); return Promise.resolve(); }
      return new Promise(function (resolve) { sessionArea.remove(npKey(tabId), function () { resolve(); }); });
    }
    var downloading = new Map(); // movieId -> promise

    // ---------- site ----------
    function siteFetch(path) {
      if (typeof site !== 'string' || !SITE_RE.test(site)) return Promise.reject(fail('bad-site'));
      return Promise.resolve().then(function () {
        return doFetch(site + path);
      }).then(function (r) {
        if (r.ok) return r;
        throw fail(r.status === 404 ? 'not-found' : 'http');
      }, function () { throw fail('offline'); });
    }

    function fetchCatalog() {
      return siteFetch('catalog.json').then(function (r) {
        return r.json();
      }).then(function (c) {
        if (!c || typeof c !== 'object' || !c.packs || typeof c.packs !== 'object') throw fail('bad-catalog');
        return { catalog: c };
      }, function (e) {
        throw e && typeof e.code === 'string' ? e : fail('bad-catalog');
      });
    }

    function sha256(buf) {
      return cryptoApi.subtle.digest('SHA-256', buf).then(hex);
    }

    function downloadFrom(movieId) {
      return fetchCatalog().then(function (res) {
        var entry = res.catalog.packs['netflix:' + movieId];
        if (!entry || typeof entry !== 'object') throw fail('not-in-catalog');
        var path = 'packs/netflix-' + movieId + '.tmpack';
        var given = typeof entry.path === 'string' ? entry.path : typeof entry.asset === 'string' ? 'packs/' + entry.asset : '';
        if (given !== path || typeof entry.size !== 'number' || !(entry.size > 0) || entry.size > MAX_PACK ||
            typeof entry.sha256 !== 'string' || !SHA_RE.test(entry.sha256)) throw fail('bad-catalog');
        return siteFetch(path).then(function (r) { return r.arrayBuffer(); }).then(function (buf) {
          if (buf.byteLength !== entry.size) throw fail('bad-download');
          return sha256(buf).then(function (h) {
            if (h !== entry.sha256.toLowerCase()) throw fail('bad-download');
            return g.TM.pack.parse(buf);
          }).then(function (pack) {
            if (pack.header.source !== 'netflix' || pack.header.movieId !== movieId) throw fail('bad-download');
            return store.put(pack);
          });
        });
      });
    }

    function download(movieId) {
      var p = downloading.get(movieId);
      if (!p) {
        p = downloadFrom(movieId);
        downloading.set(movieId, p);
        var clear = function () { downloading.delete(movieId); };
        p.then(clear, clear);
      }
      return p;
    }

    // ---------- jobs ----------
    function makeJob(rec) {
      var cues = rec.header.cues.map(function (c) {
        var o = { id: c.id, start: c.start, end: c.end, text: c.text };
        if (typeof c.src === 'string') o.src = c.src;
        o.ready = true;
        o.audioDuration = c.audioDuration;
        return o;
      });
      var byId = new Map();
      rec.header.cues.forEach(function (c) { byId.set(c.id, c); });
      return { jobId: 'netflix-' + rec.header.movieId + '-vi', movieId: rec.header.movieId, title: rec.header.title, rec: rec,
        cues: cues, byId: byId, version: 1, t: null };
    }

    function started(j) {
      return { ok: true, jobId: j.jobId, status: 'done', phase: null, total: j.cues.length, done: j.cues.length, skipped: 0 };
    }

    function start(tabId, msg) {
      var id = msg.movieId === undefined || msg.movieId === null ? '' : String(msg.movieId);
      if (msg.source !== 'netflix' || !MOVIE_RE.test(id)) return Promise.resolve({ ok: false, error: 'bad-source' });
      return store.get('netflix', id).then(function (rec) {
        if (rec) return rec;
        return download(id).then(function () { return store.get('netflix', id); }, function () { return null; });
      }).then(function (rec) {
        if (!rec) {
          jobs.delete(tabId);
          return npSet(tabId, id).then(function () { return { ok: false, error: 'no-pack' }; });
        }
        var j = makeJob(rec);
        jobs.set(tabId, j);
        return npDel(tabId).then(function () { return started(j); });
      }, function () { return { ok: false, error: 'no-pack' }; });
    }

    function getAudio(j, ids) {
      var audio = {};
      return Promise.all(ids.map(function (id) {
        var cue = typeof id === 'string' ? j.byId.get(id) : null;
        if (!cue) return null;
        return store.audio(j.rec, cue).then(function (buf) { if (buf && buf.byteLength) audio[id] = toBase64(buf); }, function () { /* skip */ });
      })).then(function () { return { ok: true, audio: audio }; });
    }

    function jobSummary(j) {
      return { ok: true, hasPack: true, jobId: j.jobId, movieId: j.movieId, title: j.title, status: 'done', phase: null,
        total: j.cues.length, done: j.cues.length, skipped: 0, offline: false, message: null };
    }

    function listCatalog() {
      return Promise.all([fetchCatalog(), store.list()]).then(function (res) {
        var have = {};
        res[1].forEach(function (s) { have[s.key] = true; });
        var packs = [];
        var all = res[0].catalog.packs;
        Object.keys(all).forEach(function (key) {
          var e = all[key];
          if (!e || e.source !== 'netflix' || typeof e.movieId !== 'string' || !MOVIE_RE.test(e.movieId)) return;
          packs.push({ source: 'netflix', movieId: e.movieId, title: String(e.title || e.movieId), cues: typeof e.cues === 'number' ? e.cues : 0,
            size: typeof e.size === 'number' ? e.size : 0, voice: e.voice || null, updatedAt: e.updatedAt || null, installed: !!have[key] });
        });
        packs.sort(function (a, b) { return a.title.localeCompare(b.title, 'vi'); });
        return { ok: true, packs: packs };
      }).catch(function (e) {
        var code = codeOf(e);
        return code === 'offline' ? { ok: false, offline: true, error: 'offline' } : { ok: false, error: code };
      });
    }

    function downloadMsg(movieId) {
      var id = typeof movieId === 'string' ? movieId : '';
      if (!MOVIE_RE.test(id)) return Promise.resolve({ ok: false, error: 'bad-movie' });
      return download(id).then(function (s) {
        return { ok: true, key: s.key, movieId: s.movieId, title: s.title, cues: s.cues, size: s.size };
      }, function (e) {
        var code = codeOf(e);
        return code === 'offline' ? { ok: false, offline: true, error: 'offline' } : { ok: false, error: code };
      });
    }

    function fromExtensionPage(sender) {
      if (!extOrigin && trustSender) return !!trustSender(sender);
      if (!sender || !sender.tab) return true;
      return !!extOrigin && typeof sender.url === 'string' && sender.url.indexOf(extOrigin) === 0;
    }

    function dropTab(tabId) { jobs.delete(tabId); return npDel(tabId); }

    // A full page load (reload, URL bar, link to another site) leaves the movie without content.js saying so.
    function onTabUpdated(tabId, changeInfo) {
      return changeInfo && changeInfo.status === 'loading' ? dropTab(tabId) : Promise.resolve();
    }

    function handleMessage(msg, sender, sendResponse) {
      if (!msg || typeof msg.type !== 'string' || msg.type.indexOf('tm:') !== 0) return false;
      var tabId = sender && sender.tab ? sender.tab.id : null;
      var j = tabId !== null ? jobs.get(tabId) : null;
      var p;
      if (POPUP_ONLY.indexOf(msg.type) !== -1 && !fromExtensionPage(sender)) {
        sendResponse({ ok: false, error: 'popup-only' });
        return false;
      }
      switch (msg.type) {
        case 'tm:start':
          if (tabId === null) return false;
          p = start(tabId, msg);
          break;
        case 'tm:stop':
          p = (tabId !== null ? dropTab(tabId) : Promise.resolve()).then(function () { return { ok: true }; });
          break;
        case 'tm:position':
          if (!j) { p = Promise.resolve({ ok: false, nojob: true }); break; }
          if (typeof msg.t === 'number') j.t = msg.t;
          p = Promise.resolve({ ok: true });
          break;
        case 'tm:getState':
          if (!j) { p = Promise.resolve({ ok: false, nojob: true }); break; }
          if (msg.version === j.version) { p = Promise.resolve({ ok: true, unchanged: true, version: j.version }); break; }
          p = Promise.resolve({ ok: true, version: j.version, jobId: j.jobId, status: 'done', phase: null, total: j.cues.length,
            done: j.cues.length, skipped: 0, offline: false, message: null, cues: j.cues });
          break;
        case 'tm:getAudio':
          if (!j) { p = Promise.resolve({ ok: false, nojob: true }); break; }
          p = getAudio(j, Array.isArray(msg.cueIds) ? msg.cueIds.slice(0, MAX_AUDIO_IDS) : []);
          break;
        case 'tm:tabState':
          j = typeof msg.tabId === 'number' ? jobs.get(msg.tabId) : null;
          if (j) p = Promise.resolve(jobSummary(j));
          else if (typeof msg.tabId !== 'number') p = Promise.resolve({ ok: false, nojob: true });
          else p = npGet(msg.tabId).then(function (id) { return id ? { ok: false, nopack: true, movieId: id } : { ok: false, nojob: true }; });
          break;
        case 'tm:catalog':
          p = listCatalog();
          break;
        case 'tm:download':
          p = downloadMsg(msg.movieId);
          break;
        default:
          return false;
      }
      p.then(sendResponse);
      return true;
    }

    return { handleMessage: handleMessage, jobs: jobs, dropTab: dropTab, onTabUpdated: onTabUpdated };
  }

  g.TM = g.TM || {};
  g.TM.createBackground = createBackground;

  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage && g.TM.sharedStore) {
    var bg = createBackground({ chrome: chrome, fetch: g.fetch ? g.fetch.bind(g) : undefined, store: g.TM.sharedStore() });
    chrome.runtime.onMessage.addListener(bg.handleMessage);
    if (chrome.tabs && chrome.tabs.onRemoved) chrome.tabs.onRemoved.addListener(bg.dropTab);
    if (chrome.tabs && chrome.tabs.onUpdated) chrome.tabs.onUpdated.addListener(bg.onTabUpdated);
    g.TM.background = bg;
  }
})(globalThis);

})(undefined, undefined);

// ==== player/src/player-mode.js ====
// Loaded before content.js: puts content.js in player mode (no subtitle step, packs come from the extension store).
(function (g) {
  'use strict';
  g.TM = g.TM || {};
  g.TM.playerMode = true;
})(globalThis);


var tmStore = globalThis.TM.createStore(globalThis.TM.memoryBackend());
var tmBackground = globalThis.TM.createBackground({ site: TMW.site, fetch: window.fetch.bind(window), store: tmStore, chrome: null,
  trustSender: function () { return false; } });
var tmShim = TMW.createShim({ site: TMW.site, background: tmBackground, location: window.location, storage: TMW.localStorage(window) });
tmShim.chrome.storage.local.set({ enabled: true });

// ==== extension/src/content.js ====
(function (chrome) {
// Isolated-world content script: orchestrates subtitles -> background -> audio playback.
// Needs src/scheduler.js, src/ducker.js and src/sites.js loaded first. Talks to the page hook (page-hook.js / yt-hook.js)
// only through window.postMessage ('tm:*').
(function () {
  'use strict';
  var TM = globalThis.TM || {};
  var adapter = TM.sites.forLocation(location);
  if (!adapter) return;
  // Injected on demand (web pages): a second injection must not start a second orchestrator.
  // A second injection (popup clicked again) starts nothing: the popup then calls TM.contentRestart() exactly once
  // and reports its result.
  if (TM.contentStarted) return;
  TM.contentStarted = true;
  var IS_WEB = adapter.source === 'web';
  // "Thuyết minh AI · Nghe" (player/): packs are played from the extension's own store, so there is no subtitle step
  // and no server; player/src/player-mode.js sets TM.playerMode before this file loads.
  var PLAYER = TM.playerMode === true;
  var DEFAULT_DUCK = 0.25;
  var LRU_MAX = 40;
  var PREFETCH_S = 60;
  var STATE_MS = 3000;
  var POSITION_MS = 5000; // to background; background forwards to the server every 10 s
  var MAX_SUB_TRIES = 6;
  // The YouTube hook may wait out ads (up to 15 s + 60 s of ad credit) and its fetch back-offs before it answers.
  var SUBS_TIMEOUT_MS = 120000;
  var MAX_NOT_READY = 3; // captions-not-ready retries, 5 s apart
  var MAX_BUSY = 12;     // 'busy' (Netflix / web hook still on an earlier grab, up to ~30 s): retries 5 s apart

  var enabled = true;
  var duckLevel = DEFAULT_DUCK;
  var nonce = null;
  var scheduler = TM.scheduler.create({ duckLevel: duckLevel, maxLag: adapter.maxLag });

  var movieId = null;
  var generation = 0;
  var jobActive = false;
  var terminal = false; // acquisition ended without a job (no captions, error, no video...)
  var boundVideo = null; // the <video> that carries our timeupdate listener
  var lastSubs = null;
  var asrUrl = null; // set when the video has no captions: the server listens to the page's audio instead
  var jobPhase = null;
  var cues = [];
  var jobStatus = null;
  var total = 0;
  var done = 0;
  var skipped = 0;
  var offline = false;
  var jobMessage = null; // the server's error text while status is error
  var stateVersion = 0;
  var audioCtx = null;
  var cache = new Map(); // cueId -> AudioBuffer (insertion order = LRU order)
  var pending = new Set();
  var audioEpoch = new Map(); // cueId -> times its audio was regenerated; a fetch started under an older epoch is dropped
  var current = null; // {id, source}
  var endedId = null; // cue whose audio just finished; fed to the scheduler once
  var timers = [];
  var rafId = 0;
  var requestSeq = 0;
  var subWaiters = new Map();
  var statusText = '';
  var LISTENING = 'đang nghe và dịch video…';

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function video() { return adapter.video(document); }
  function pageMovie() { return adapter.movieId(location, document); }
  function cleanTitle() { return adapter.title(document.title || ''); }

  // ---------- page-hook channel ----------
  function toPage(msg) {
    if (!nonce) return;
    msg.nonce = nonce;
    window.postMessage(msg, window.location.origin);
  }

  window.addEventListener('message', function (ev) {
    if (ev.source !== window) return;
    var d = ev.data;
    if (!d || typeof d.type !== 'string' || d.type.indexOf('tm:') !== 0) return;
    if (d.type === 'tm:hello') {
      if (!nonce && typeof d.nonce === 'string') nonce = d.nonce; // first message wins
      return;
    }
    if (!nonce || d.nonce !== nonce) return;
    if (d.type === 'tm:movie') {
      onMovie(d.movieId);
    } else if (d.type === 'tm:subs') {
      var w = subWaiters.get(d.requestId);
      if (w) { subWaiters.delete(d.requestId); w(d); }
    } else if (d.type === 'tm:volume') {
      ducker.onVolume(d.volume);
    }
  });
  window.postMessage({ type: 'tm:ready' }, window.location.origin);

  function requestSubs() {
    return new Promise(function (resolve) {
      var id = ++requestSeq;
      var t = setTimeout(function () { subWaiters.delete(id); resolve({ ok: false, error: 'timeout' }); }, SUBS_TIMEOUT_MS);
      subWaiters.set(id, function (d) { clearTimeout(t); resolve(d); });
      var req = { type: 'tm:getSubs', requestId: id };
      if (IS_WEB) { // the hook (MAIN world) must read captions from the same <video> this script chose
        var v = video();
        req.videoIndex = v ? Array.prototype.indexOf.call(document.querySelectorAll('video'), v) : -1;
      }
      toPage(req);
    });
  }

  // ---------- status pill ----------
  // On a YouTube watch page the "Lời thoại" panel shows the status; the pill only stays for fullscreen there.
  var pill = null;
  function setStatus(text) {
    statusText = text;
    syncPanel();
    showPill();
  }
  function showPill() {
    if (!statusText) { if (pill) pill.style.display = 'none'; return; }
    if (!pill) {
      pill = document.createElement('div');
      pill.style.cssText = 'position:fixed;left:12px;bottom:12px;z-index:2147483647;padding:3px 9px;' +
        'border-radius:10px;background:rgba(0,0,0,.55);color:#fff;font:11px system-ui,sans-serif;' +
        'opacity:.7;pointer-events:none;';
    }
    var host = document.fullscreenElement || document.body;
    if (pill.parentNode !== host) host.appendChild(pill);
    pill.textContent = 'Thuyết minh: ' + statusText;
    pill.style.display = panelMounted() && !document.fullscreenElement ? 'none' : '';
  }
  document.addEventListener('fullscreenchange', showPill);

  // ---------- transcript panel (YouTube watch pages; src/panel.js is only loaded there) ----------
  // The panel is cosmetic: none of its errors may reach the narration (frame loop, polling, status).
  var panel = null;
  if (adapter.source === 'youtube' && typeof TM.createPanel === 'function') {
    try {
      panel = TM.createPanel({
        document: document, window: window, storage: chrome.storage.local, video: video,
        isAd: function () { return adapter.isAd(document); },
        pageMovieId: pageMovie,
        onMountChange: showPill,
        fontUrl: function (file) { return chrome.runtime.getURL(file); },
        now: function () { return performance.now(); },
      });
    } catch (e) { panel = null; }
  }
  function panelMounted() {
    try { return !!panel && typeof panel.isMounted === 'function' && panel.isMounted(); } catch (e) { return false; }
  }
  function syncPanel() {
    if (!panel) return;
    try {
      panel.update({ enabled: enabled, movieId: movieId, jobActive: jobActive, terminal: terminal, statusText: statusText,
        status: jobStatus, phase: jobPhase, total: total, done: done, skipped: skipped, offline: offline, message: jobMessage,
        cues: cues });
    } catch (e) { /* the panel only */ }
  }
  function tickPanel() {
    if (!panel) return;
    try { panel.tick(); } catch (e) { /* the panel only */ }
  }

  function refreshPill() {
    if (!enabled || !jobActive) return;
    if (offline) { setStatus('máy chủ ngoại tuyến'); return; }
    if (jobStatus === 'error') { setStatus('lỗi tạo giọng'); return; }
    if (asrUrl && (jobPhase === 'transcribing' || !total)) { setStatus(LISTENING); return; }
    if (!total) { setStatus('đang tải…'); return; }
    if (jobStatus === 'done') { setStatus('sẵn sàng'); return; }
    var pct = Math.floor(((done + skipped) / total) * 100);
    setStatus(pct >= 100 ? 'sẵn sàng' : pct + '% sẵn sàng');
  }

  // ---------- messaging with background ----------
  function bg(msg) {
    return new Promise(function (resolve) {
      try {
        chrome.runtime.sendMessage(msg, function (r) {
          if (chrome.runtime.lastError) { resolve(undefined); return; }
          resolve(r);
        });
      } catch (e) { resolve(undefined); }
    });
  }

  // ---------- lifecycle ----------
  function teardown() {
    timers.forEach(clearInterval);
    timers = [];
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    if (boundVideo) boundVideo.removeEventListener('timeupdate', onFrame);
    boundVideo = null;
    stopCurrent();
    restoreVolume();
    scheduler.reset();
    // player mode also stops after a no-pack start: the background keeps a no-pack marker per tab until then
    if (jobActive || PLAYER) bg({ type: 'tm:stop' });
    jobActive = false;
    terminal = false;
    lastSubs = null;
    asrUrl = null;
    jobPhase = null;
    cues = [];
    cache.clear();
    pending.clear();
    audioEpoch.clear();
    jobStatus = null; total = 0; done = 0; skipped = 0; offline = false; jobMessage = null; stateVersion = 0;
    setStatus('');
  }

  function onMovie(id) {
    if (IS_WEB) { // the hook only signals "something changed"; the id is derived from the page
      var prev = movieId; // teardown() unbinds from boundVideo, so reselecting first cannot misdirect it
      if (adapter.reselect) adapter.reselect();
      id = pageMovie();
      if (!id) {
        if (enabled) { movieId = null; generation++; teardown(); terminal = true; setStatus('không thấy video đang phát'); }
        return;
      }
      if (id === prev) return;
    } else if (id === movieId) return;
    movieId = id;
    generation++;
    teardown();
    if (id && enabled && pageMovie()) begin(id, generation);
  }

  // Popup clicked again: after a terminal state, start over; while acquiring or playing, leave it alone.
  function restart() {
    if (!enabled) return 'disabled';
    if (jobActive || !terminal) return 'running';
    if (IS_WEB && adapter.reselect) adapter.reselect();
    var id = pageMovie();
    if (!id) { setStatus('không thấy video đang phát'); return 'no-video'; }
    movieId = null;
    onMovie(id);
    return 'restarted';
  }
  TM.contentRestart = restart;

  async function begin(id, gen) {
    terminal = false;
    // The id and the page URL are paired now: a SPA navigation while we wait must not give the old id the new URL.
    var url = String(location.href || '');
    var started = await acquireAndStart(id, gen, url);
    if (gen === generation && !started) { terminal = true; syncPanel(); }
  }

  async function acquireAndStart(id, gen, pageUrl) {
    if (PLAYER) {
      setStatus('đang tìm bản thuyết minh…');
      if (await startJob(id, null, gen)) { runLoops(gen); return true; }
      return false;
    }
    setStatus('đang tải phụ đề…');
    var res = null;
    var notReady = 0, busy = 0;
    var wait = 1500;
    for (var i = 0; i < MAX_SUB_TRIES; i++) {
      await sleep(wait);
      wait = 3000;
      if (gen !== generation) return false;
      res = await requestSubs();
      if (gen !== generation) return false;
      if (res.ok) break;
      if (res.error === 'no-vi') { setStatus('không có phụ đề tiếng Việt'); return false; }
      if (res.error === 'no-captions') {
        // No captions at all: let the server download and transcribe the page's audio (yt-dlp + Whisper).
        if (!/^https?:\/\//i.test(pageUrl)) { setStatus('video không có phụ đề'); return false; }
        lastSubs = null;
        asrUrl = pageUrl;
        setStatus(LISTENING);
        if (await startJob(id, null, gen)) { runLoops(gen); return true; }
        return false;
      }
      if (res.error === 'busy') {   // page-hook / web-hook answer one grab at a time; yt-hook supersedes instead
        if (++busy > MAX_BUSY) { setStatus('không lấy được phụ đề'); return false; }
        wait = 5000;
        i--;
        continue;
      }
      if (res.error === 'captions-not-ready') {
        // Tracks exist but have no pot yet (or the player response could not be read): never ASR, ask again 5 s later.
        if (++notReady > MAX_NOT_READY) { setStatus('phụ đề chưa sẵn sàng, thử lại sau'); return false; }
        wait = 5000;
        i--; // does not use up one of the ordinary tries
        continue;
      }
      // the hook already retried with back-off: another outer round would only hammer YouTube
      if (res.error === 'rate-limited') { setStatus('YouTube đang giới hạn, thử lại sau'); return false; }
      if (res.error === 'empty-captions') { setStatus('phụ đề trống'); return false; }
    }
    if (!res || !res.ok) { setStatus('không lấy được phụ đề'); return false; }
    lastSubs = res.subs;
    if (await startJob(id, res.movieId, gen)) { runLoops(gen); return true; }
    return false;
  }

  function startMsg(id) {
    var m = { type: 'tm:start', source: adapter.source, movieId: id, title: cleanTitle() };
    if (lastSubs) m.subs = lastSubs; else if (asrUrl) m.pageUrl = asrUrl;
    var v = video(); // where the viewer is now: the server translates/synthesizes that part first
    if (v && !adapter.isAd(document) && isFinite(v.currentTime) && v.currentTime >= 0) m.t = v.currentTime;   // an ad's clock is not the video's
    return m;
  }

  async function startJob(id, realId, gen) {
    var r = await bg(startMsg(realId || id));
    if (gen !== generation) { bg({ type: 'tm:stop' }); return false; }
    if (PLAYER && r && !r.ok && r.error === 'no-pack') { // nothing to retry: the pack is not in the store or the repo
      setStatus('chưa có bản thuyết minh cho phim này');
      return false;
    }
    if (!r || !r.ok) {
      var off = !r || !!r.offline;
      setStatus(off ? 'máy chủ ngoại tuyến' : 'lỗi máy chủ');
      if (off) setTimeout(async function () {
        if (gen === generation && enabled && !jobActive && await startJob(id, realId, gen)) runLoops(gen);
      }, 10000);
      return false;
    }
    jobActive = true;
    offline = false;
    total = r.total || 0;
    done = r.done || 0;
    skipped = r.skipped || 0;
    jobStatus = r.status;
    jobPhase = r.phase || null;
    refreshPill();
    return true;
  }

  function runLoops(gen) {
    timers.push(setInterval(function () { pollState(gen); }, STATE_MS));
    timers.push(setInterval(function () { reportPosition(gen); }, POSITION_MS));
    timers.push(setInterval(function () { prefetch(gen); }, 1000));
    var v = video();
    if (v) { v.addEventListener('timeupdate', onFrame); boundVideo = v; }
    rafId = requestAnimationFrame(frame);
    pollState(gen);
  }

  async function pollState(gen) {
    var r = await bg({ type: 'tm:getState', version: stateVersion });
    if (gen !== generation) return;
    if (!r) { offline = true; stateVersion = 0; refreshPill(); return; }
    if (r.nojob) { // service worker restarted: re-register the job
      var s = PLAYER || lastSubs || asrUrl ? await bg(startMsg(movieId)) : null;
      stateVersion = 0; // new background job has its own version counter: always take its full state
      if (!s || !s.ok) { offline = true; refreshPill(); }
      return;
    }
    if (r.unchanged) return;
    stateVersion = r.version;
    if (r.cues) evictRegenerated(cues, r.cues);
    cues = r.cues || cues;
    jobStatus = r.status; jobPhase = r.phase || null; total = r.total; done = r.done; skipped = r.skipped || 0; offline = !!r.offline;
    jobMessage = r.message || null;
    refreshPill();
    syncPanel(); // the cues may change without a new status text
  }

  // A cue's audio was regenerated (voice change: ready went false, or a new audioDuration/voice): drop the decoded
  // buffer so prefetch fetches the new file, and stop it if it is the one playing.
  function evictRegenerated(before, after) {
    var old = new Map();
    for (var i = 0; i < before.length; i++) old.set(before[i].id, before[i]);
    for (var k = 0; k < after.length; k++) {
      var n = after[k], o = old.get(n.id);
      if (!o || !(o.ready || cache.has(n.id) || pending.has(n.id) || (current && current.id === n.id))) continue;
      if (!n.ready || o.audioDuration !== n.audioDuration || (o.voice || null) !== (n.voice || null)) {
        audioEpoch.set(n.id, (audioEpoch.get(n.id) || 0) + 1); // a getAudio in flight now carries the old voice
        cache.delete(n.id);
        if (current && current.id === n.id) stopCurrent();
      }
    }
  }

  function reportPosition(gen) {
    var v = video();
    if (v && gen === generation && !adapter.isAd(document)) bg({ type: 'tm:position', t: v.currentTime });
  }

  // ---------- audio ----------
  function actx() {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    return audioCtx;
  }

  function b64ToArrayBuffer(b64) {
    var bin = atob(b64);
    var u = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return u.buffer;
  }

  function remember(id, buf) {
    cache.delete(id);
    cache.set(id, buf);
    for (var key of cache.keys()) {
      if (cache.size <= LRU_MAX) break;
      if (current && current.id === key) continue;
      cache.delete(key);
    }
  }

  async function prefetch(gen) {
    var v = video();
    if (!v || !jobActive || offline || adapter.isAd(document)) return;
    var t = v.currentTime;
    var want = [];
    for (var i = 0; i < cues.length && want.length < 8; i++) {
      var c = cues[i];
      if (c.ready && !c.skipped && c.start >= t - 0.4 && c.start <= t + PREFETCH_S && !cache.has(c.id) && !pending.has(c.id)) want.push(c.id);
    }
    if (!want.length) return;
    var epochs = want.map(function (id) { pending.add(id); return audioEpoch.get(id) || 0; });
    var r = await bg({ type: 'tm:getAudio', cueIds: want });
    for (var k = 0; k < want.length; k++) {
      var id = want[k];
      try {
        if (gen === generation && r && r.audio && r.audio[id] && (audioEpoch.get(id) || 0) === epochs[k]) {
          var buf = await actx().decodeAudioData(b64ToArrayBuffer(r.audio[id]));
          if (gen === generation && (audioEpoch.get(id) || 0) === epochs[k]) remember(id, buf); // not regenerated while decoding
        }
      } catch (e) { /* undecodable: stays uncached, retried later */ }
      pending.delete(id);
    }
  }

  // Opt-in debug channel for the e2e harness (e2e/run.mjs): active only when the page sets
  // document.documentElement.dataset.tmDebug = '1'. Logs cue ids and times only, never URLs.
  function debugLog(line) {
    try {
      var el = document.documentElement;
      if (el && el.dataset && el.dataset.tmDebug === '1') console.debug(line);
    } catch (e) { /* ignore */ }
  }

  function stopCurrent() {
    if (!current) return;
    var c = current;
    current = null;
    debugLog('tm:stop ' + c.id);
    try { c.source.onended = null; c.source.stop(); } catch (e) { /* already stopped */ }
  }

  function startCue(id, rate) {
    var buf = cache.get(id);
    if (!buf) return;
    stopCurrent();
    var a = actx();
    if (a.state === 'suspended') a.resume();
    var src = a.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rate;
    src.connect(a.destination);
    var entry = { id: id, source: src };
    src.onended = function () {
      if (current !== entry) return;
      current = null;
      endedId = id;
      onFrame(); // let the scheduler start a waiting cue right away
    };
    current = entry;
    src.start(0);
    var v = video();
    var cueStart = null;
    for (var i = 0; i < cues.length; i++) if (cues[i].id === id) { cueStart = cues[i].start; break; }
    debugLog('tm:play ' + id + ' video=' + (v ? v.currentTime : 'null') + ' cueStart=' + cueStart);
  }

  // ---------- ducking (original audio volume via page-hook) ----------
  var lastTarget = 1;
  var ducker = TM.createDucker({ send: toPage });
  function setDuck(target, rampMs) { ducker.setDuck(target, rampMs); }
  // Single restore path: used by teardown and pagehide.
  function restoreVolume() { lastTarget = 1; ducker.restore(); }
  window.addEventListener('pagehide', restoreVolume);

  // ---------- frame loop ----------
  function frame() {
    rafId = requestAnimationFrame(frame); // first: nothing below may stop the loop
    onFrame();
    tickPanel();
  }

  function onFrame() {
    var v = video();
    if (!v || !jobActive || !enabled) return;
    var list = [];
    for (var i = 0; i < cues.length; i++) {
      var c = cues[i];
      list.push({ id: c.id, start: c.start, end: c.end, ready: !!c.ready && !c.skipped && cache.has(c.id), audioDuration: c.audioDuration });
    }
    var r = scheduler.tick({
      cues: list, currentTime: v.currentTime, paused: v.paused || v.ended || adapter.isAd(document),
      playbackRate: v.playbackRate, playingId: current ? current.id : null,
      now: performance.now(), duckLevel: duckLevel, ended: endedId,
    });
    endedId = null;
    for (var j = 0; j < r.actions.length; j++) {
      var a = r.actions[j];
      if (a.type === 'stop') stopCurrent();
      else if (a.type === 'start') startCue(a.cueId, a.rate);
      else if (a.type === 'setRate' && current) current.source.playbackRate.value = a.rate;
    }
    // scheduler's duck reflects its own view; audio that ended on its own releases the duck too
    var target = current || r.duck.hold ? r.duck.target : 1;
    if (target !== lastTarget) {
      lastTarget = target;
      setDuck(target, r.duck.rampMs);
    }
  }

  // ---------- settings ----------
  function applySettings(v) {
    if (typeof v.duckLevel === 'number') { duckLevel = v.duckLevel; scheduler.setDuckLevel(duckLevel); }
    if (typeof v.enabled === 'boolean' && v.enabled !== enabled) {
      enabled = v.enabled;
      if (!enabled) { teardown(); movieId = null; syncPanel(); }
      else if (pageMovie()) onMovie(pageMovie());
    }
  }

  chrome.storage.local.get({ enabled: true, duckLevel: DEFAULT_DUCK }, function (v) {
    applySettings({ enabled: v.enabled !== false, duckLevel: typeof v.duckLevel === 'number' ? v.duckLevel : DEFAULT_DUCK });
  });
  chrome.storage.onChanged.addListener(function (ch, area) {
    if (area !== 'local') return;
    var v = {};
    if (ch.enabled) v.enabled = ch.enabled.newValue !== false;
    if (ch.duckLevel && typeof ch.duckLevel.newValue === 'number') v.duckLevel = ch.duckLevel.newValue;
    applySettings(v);
  });
})();

})(tmShim.chrome);

// ==== web/src/main.js ====
// Part of tm.js, runs after content.js: the overlay, its status and window.__tmWeb (used by the bookmarklet).
//   TMW.start({win, TM, shim, background, store})
// Status comes from the messages content.js sends through the shim (tm:start answered ok / no-pack, tm:stop).
// Off = storage enabled:false (content.js tears down and gives the movie its volume back through ducker.restore())
// and the overlay is removed. On again = a tm:movie null through the page hook's channel (so content.js forgets the
// movie it last saw), then enabled:true (content.js starts on the movie of the page).
(function (W) {
  'use strict';
  var TAB = 1;

  W.start = function (o) {
    var win = o.win;
    var TM = o.TM;
    var storage = o.shim.chrome.storage.local;
    var store = o.store;
    var bg = o.background;
    var adapter = TM.sites.forLocation(win.location);
    var on = true;
    var overlay = null;
    var duck = 0.25;
    var nonce = null;
    var startSeq = 0;
    var state = null;

    function pageMovie() { return adapter ? adapter.movieId(win.location) : null; }
    function idle() { return { kind: pageMovie() ? 'loading' : 'nomovie' }; }
    function setState(s) {
      state = s;
      if (overlay) overlay.setState(s);
    }

    o.shim.observe(function (ev) {
      var t = ev.msg && ev.msg.type;
      if (t === 'tm:start') {
        if (ev.phase === 'send') { startSeq = ev.seq; setState({ kind: 'loading' }); return; }
        if (ev.seq !== startSeq) return;
        var r = ev.res;
        if (r && r.ok) {
          var j = bg.jobs.get(TAB);
          setState({ kind: 'playing', title: j ? j.title : '' });
        } else if (r && r.error === 'no-pack') {
          setState({ kind: 'nopack' });
        } else {
          setState(idle());
        }
      } else if (t === 'tm:stop' && ev.phase === 'response' && ev.seq > startSeq) {
        setState(idle());
      }
    });

    function onFile(file) {
      setState({ kind: 'nopack', note: 'Đang đọc file…' });
      Promise.resolve().then(function () { return TM.pack.parse(file); }).then(function (pack) {
        return store.put(pack);
      }).then(function (s) {
        var id = pageMovie();
        if (id && s.movieId !== id) {
          setState({ kind: 'nopack', note: 'Đã nạp "' + s.title + '", nhưng đây là gói của phim khác.', error: true });
          return;
        }
        restartFor(s, 0);
      }).catch(function (e) {
        setState({ kind: 'nopack', note: (e && e.name === 'PackError' && e.message) || 'Không đọc được file này.', error: true });
      });
    }

    // 'running' while the overlay still says no pack: content.js has not yet closed its no-pack start; ask again.
    function restartFor(s, tries) {
      var r = typeof TM.contentRestart === 'function' ? TM.contentRestart() : 'no-video';
      if (r === 'restarted') return;
      if (r === 'running' && state && state.kind === 'nopack' && tries < 20) {
        win.setTimeout(function () { restartFor(s, tries + 1); }, 100);
        return;
      }
      if (r !== 'running') setState({ kind: 'nopack', note: 'Đã nạp "' + s.title + '". Mở phim này để nghe.' });
    }

    function mount() {
      if (overlay) return;
      overlay = W.createOverlay({
        win: win, site: W.site, duckLevel: duck, onFile: onFile,
        onClose: turnOff,
        onDuck: function (v) { duck = v; storage.set({ duckLevel: v }); },
      });
      overlay.setState(state || idle());
    }

    function turnOff() {
      if (!on) return;
      on = false;
      if (overlay) { overlay.remove(); overlay = null; }
      storage.set({ enabled: false });
    }

    var token = 'tm-web-' + Math.random().toString(36).slice(2);
    function turnOn() {
      if (on) { if (overlay) overlay.expand(); return; }
      on = true;
      state = idle();
      mount();
      if (nonce) win.postMessage({ type: 'tm:movie', movieId: null, nonce: nonce, webRestart: token }, win.location.origin);
      else storage.set({ enabled: true });
    }

    // Registered after content.js: for the same message, content.js has already handled it.
    win.addEventListener('message', function (ev) {
      if (ev.source !== win) return;
      var d = ev.data;
      if (!d || typeof d.type !== 'string') return;
      if (d.type === 'tm:hello') { if (!nonce && typeof d.nonce === 'string') nonce = d.nonce; return; }
      if (d.type === 'tm:movie' && d.webRestart === token && d.nonce === nonce && on) storage.set({ enabled: true });
    });

    storage.get({ duckLevel: duck }, function (v) {
      if (typeof v.duckLevel === 'number') duck = v.duckLevel;
      if (overlay) overlay.setDuck(duck);
    });

    mount();
    var api = {
      toggle: function () { if (on) turnOff(); else turnOn(); },
      show: turnOn,
      off: turnOff,
      isOn: function () { return on; },
      _overlay: function () { return overlay; },
    };
    win.__tmWeb = api;
    return api;
  };
})(TMW);

TMW.start({ win: window, TM: globalThis.TM, shim: tmShim, background: tmBackground, store: tmStore });
})();
