// The public page (index.html): explains a direct click on the bookmarklet, and lists the movies of catalog.json.
(function () {
  'use strict';
  var MOVIE_RE = /^[0-9]{1,20}$/;

  var bm = document.querySelector('[data-bookmarklet]');
  var hint = document.querySelector('[data-bm-hint]');
  if (bm && hint) {
    // Clicked here it would only run on this page: the button belongs on the bookmarks bar.
    bm.addEventListener('click', function (e) {
      e.preventDefault();
      hint.textContent = 'Đừng bấm ở đây: giữ chuột trên nút và kéo nó lên thanh dấu trang (Ctrl+Shift+B nếu thanh đang ẩn), ' +
        'rồi bấm nút trên thanh khi đang xem phim trên Netflix.';
      hint.classList.add('is-shown');
    });
  }

  var list = document.querySelector('[data-movies]');
  var state = document.querySelector('[data-movies-state]');
  var count = document.querySelector('[data-movies-count]');
  if (!list || !state) return;

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    return e;
  }

  function num(n) {
    try { return n.toLocaleString('vi-VN'); } catch (e) { return String(n); }
  }

  function render(catalog) {
    var all = catalog && catalog.packs && typeof catalog.packs === 'object' ? catalog.packs : {};
    var packs = [];
    Object.keys(all).forEach(function (k) {
      var p = all[k];
      if (!p || p.source !== 'netflix' || typeof p.movieId !== 'string' || !MOVIE_RE.test(p.movieId)) return;
      packs.push({ id: p.movieId, title: String(p.title || p.movieId), cues: typeof p.cues === 'number' ? p.cues : 0,
        voice: typeof p.voice === 'string' ? p.voice : '' });
    });
    packs.sort(function (a, b) { return a.title.localeCompare(b.title, 'vi'); });
    list.textContent = '';
    if (!packs.length) {
      state.textContent = 'Chưa có phim nào. Quay lại sau nhé.';
      return;
    }
    state.textContent = '';
    state.hidden = true;
    if (count) count.textContent = packs.length + ' phim';
    packs.forEach(function (p) {
      var li = el('li', 'movie');
      var poster = el('span', 'movie__poster');
      poster.setAttribute('aria-hidden', 'true');
      poster.textContent = p.title.trim().charAt(0).toUpperCase();
      li.appendChild(poster);
      var body = el('div', 'movie__body');
      body.appendChild(el('h3', 'movie__title', p.title));
      var meta = [];
      if (p.cues) meta.push(num(p.cues) + ' câu');
      if (p.voice) meta.push('giọng ' + p.voice);
      body.appendChild(el('p', 'movie__meta', meta.join(' · ')));
      li.appendChild(body);
      var a = el('a', 'movie__watch', 'Xem trên Netflix');
      a.href = 'https://www.netflix.com/watch/' + p.id;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      li.appendChild(a);
      list.appendChild(li);
    });
  }

  fetch('catalog.json', { cache: 'no-cache' }).then(function (r) {
    if (!r.ok) throw new Error('http ' + r.status);
    return r.json();
  }).then(render).catch(function () {
    state.textContent = 'Chưa tải được danh sách phim. Kiểm tra mạng rồi tải lại trang.';
    state.classList.add('is-error');
  });
})();
