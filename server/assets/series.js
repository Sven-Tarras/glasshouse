/*
 * series.js - the series page (series.html), which keeps the rows the film page
 * (vod.js) had before its walls; vod.html sends ?kind=series here. As it was: an Xtream account's films in rows of
 * posters, a page for each film, and its player; with ?kind=series its
 * series, each with its seasons and episodes. Opened in the Glasshouse IPTV
 * app by /api/iptv/vod/open; lib/iptv-vod serves them a page at a time, so
 * only what is near the focus is ever asked for or drawn.
 *
 * Films play in the TV's own <video>, which reads MKV and MP4 itself, Dolby
 * and (where the TV has it) DTS sound included, and seeks in the file.
 *
 * Strict ES5: the TV's own browser runs it.
 */
(function () {
  var KEY = { left: 37, up: 38, right: 39, down: 40, ok: 13, back: 461, esc: 27, red: 403, green: 404, yellow: 405, blue: 406,
    chUp: 33, chDown: 34, play: 415, pause: 19, stop: 413, forward: 417, rewind: 412 };
  var ROW_H = 430, FILM_W = 244, ACROSS = 7;
  var SEARCH_COLUMNS = 7;
  var BEAT_MS = 5000, FRONT_WAIT_MS = 10000;
  // Rows a channel key moves past, among a provider's hundred categories.
  var ROW_JUMP = 5;
  var OSD_MS = 4000, SAVE_MS = 30000, START_MS = 30000;
  // A press of Left or Right; held, the steps grow.
  var SEEK_STEPS = [10, 10, 30, 30, 60, 60, 120, 300], SEEK_SETTLE_MS = 700, SEEK_AGAIN_MS = 900;
  var LANG_KEY = 'gh-films-sound';
  // Episodes in view, those a channel key moves past, and how long the end of one waits for the next.
  var EPISODES = 6, EPISODE_JUMP = 10, NEXT_S = 10;
  var SERIES = /[?&]kind=series(&|$)/.test(location.search);
  var KIND = SERIES ? 'series' : 'vod';
  // What the page says of films, and of series.
  var SAY = SERIES ? {
    title: t('home.series.title', 'Series'), other: t('home.series.other', 'Other series'),
    noAccount: t('home.series.noAccount', 'Series come from an Xtream account. Add one on the dashboard’s IPTV tab first.'),
    off: t('home.series.off', 'The provider’s series have not been read yet.'), load: t('home.series.load', 'Load series'),
    loading: t('home.series.loading', 'Reading the provider’s series. This can take a few minutes the first time.'),
    nothing: t('home.series.nothing', 'No series by that name.')
  } : {
    title: t('home.films.title', 'Films'), other: t('home.films.other', 'Other films'),
    noAccount: t('home.films.noAccount', 'Films come from an Xtream account. Add one on the dashboard’s IPTV tab first.'),
    off: t('home.films.off', 'The provider’s films have not been read yet.'), load: t('home.films.load', 'Load films'),
    loading: t('home.films.loading', 'Reading the provider’s films. This can take a few minutes the first time.'),
    nothing: t('home.films.nothing', 'No film by that name.')
  };

  // at: the row in focus, the one to return to from a search (browse), and whether "Continue watching" is out of date (stale).
  var overview = null, rows = [], at = /** @type {any} */ ({ row: 0 }), view = '';
  var search = null, menu = null, detail = null, play = null, series = null, following = null;

  function $(id) { return /** @type {any} */ (document.getElementById(id)); }
  function el(cls, text) {
    var e = document.createElement('div');
    e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  function request(method, url, body, cb) {
    var x = new XMLHttpRequest(), done = false;
    function end(r) { if (!done) { done = true; cb(r); } }
    x.open(method, url, true);
    x.timeout = 45000;
    x.onload = function () { var r = null; try { r = JSON.parse(x.responseText); } catch (e) {} end(r); };
    x.onerror = x.ontimeout = function () { end(null); };
    if (body) x.setRequestHeader('Content-Type', 'application/json');
    x.send(body ? JSON.stringify(body) : null);
  }
  function get(url, cb) { request('GET', url, null, cb); }
  function ask(what, query, cb) { get('/api/iptv/vod' + what + '?kind=' + KIND + query, cb); }
  function post(url, body, cb) { request('POST', url, body, cb || function () {}); }

  function fit() {
    var s = Math.min(window.innerWidth / 1920, window.innerHeight / 1080);
    $('stage').style.webkitTransform = $('stage').style.transform = 'scale(' + s + ')';
  }

  function show(name) {
    view = name;
    ['browse', 'detail', 'series', 'player', 'message'].forEach(function (id) {
      var on = id === name;
      $(id).className = 'layer' + (on ? ' show' : '');
    });
    $('backing').style.display = name === 'detail' || name === 'series' ? 'block' : 'none';
  }

  function message(text, button, action) {
    $('mText').textContent = text;
    $('mButton').textContent = button || '';
    $('mButton').className = 'btn on' + (button ? ' show' : '');
    $('mButton').onclick = action || null;
    show('message');
  }

  // ---------------------------------------------------------------- rows

  /*
   * A row: { title, count, pl, cat, items, pages, more, loading, col }. A
   * category's films come a page at a time as the focus nears the end.
   */
  function categoryRow(c) {
    return { title: c.name || SAY.other, count: c.count, pl: c.pl, cat: c.id, items: [], pages: 0, more: true, loading: false, col: 0 };
  }

  function loadOverview(keep) {
    ask('', '&tiles=1', function (r) {
      if (!r || !r.ok) {
        if (!rows.length) message(t('home.films.noAnswer', 'Glasshouse does not answer.'), t('home.films.again', 'Try again'), function () { loadOverview(); });
        return;
      }
      // Back on the rows after a film: not under a search, a film or the categories opened since, which it would close.
      if (keep && (view !== 'browse' || search || menu)) { at.stale = true; return; }
      if (keep && r.state !== 'ready') return;
      overview = r;
      if (r.state === 'none') return message(SAY.noAccount);
      if (r.state === 'off') return message(SAY.off, SAY.load, turnOn);
      if (r.state === 'loading') {
        message(SAY.loading);
        return setTimeout(function () { if (view === 'message') loadOverview(); }, 3000);
      }
      if (r.state === 'failed') return message(SERIES ? t('home.series.failed', 'The provider’s series could not be read ({code}).', { code: r.error || '' }) :
        t('home.films.failed', 'The provider’s films could not be read ({code}).', { code: r.error || '' }), t('home.films.again', 'Try again'), turnOn);
      buildRows(keep);
    });
  }
  function turnOn() {
    message(SAY.loading);
    post('/api/iptv/vod', { kind: KIND, on: true }, function () { setTimeout(loadOverview, 1500); });
  }

  function buildRows(keep) {
    var old = {}, had = keep && rows[at.row] ? rows[at.row] : null;
    rows.forEach(function (r) { old[r.pl + '/' + r.cat] = r; });
    rows = [];
    if (overview.continuing && overview.continuing.length) {
      rows.push({ title: t('home.films.continue', 'Continue watching'), cat: 'continue', items: overview.continuing, more: false, col: 0 });
    }
    if (overview.favourites && overview.favourites.length) {
      rows.push({ title: t('home.films.favourites', 'Favourites'), cat: 'favourites', items: overview.favourites, more: false, col: 0 });
    }
    // The series the provider did not have before; those with new episodes are under "Recently added".
    (overview.first || []).forEach(function (pl) {
      rows.push(keep && old[pl + '/first'] || { title: t('home.series.first', 'New series'), pl: pl, cat: 'first', items: [], pages: 0, more: true, loading: false, col: 0 });
    });
    if (overview.episodes) {
      if (overview.episodes.length) rows.push({ title: t('home.series.episodes', 'New episodes of the favourites'), cat: 'episodes', items: overview.episodes, more: false, col: 0 });
    } else (overview.playlists || []).forEach(function (pl) {
      rows.push(keep && old[pl + '/new'] || { title: t('home.films.new', 'Recently added'), pl: pl, cat: 'new', items: [], pages: 0, more: true, loading: false, col: 0 });
    });
    overview.categories.forEach(function (c) { rows.push(keep && old[c.pl + '/' + c.id] || categoryRow(c)); });
    at.row = 0;
    // The row in focus stays so, also where a row before it came or went.
    rows.forEach(function (/** @type {any} */ r, i) {
      if (!had || r.cat !== had.cat || r.pl !== had.pl) return;
      at.row = i;
      r.col = Math.max(0, Math.min(had.col, r.items.length - 1));
    });
    search = null;
    showBrowse();
  }

  function showBrowse() {
    show('browse');
    $('query').style.display = search ? '' : 'none';
    $('head').style.display = search ? 'none' : '';
    $('hints').style.display = search ? 'none' : '';
    renderRows();
  }

  function list() { return search ? search.rows : rows; }

  function need(r) {
    if (!r || !r.more || r.loading) return;
    r.loading = true;
    ask('/page', '&pl=' + encodeURIComponent(r.pl) + '&cat=' + encodeURIComponent(r.cat) + '&page=' + r.pages, function (d) {
      r.loading = false;
      r.pages++;
      var items = d && d.ok && d.items || [];
      if (!items.length || r.cat === 'new' || r.cat === 'first') r.more = false;
      r.items = r.items.concat(items);
      if (r.count && r.items.length >= r.count) r.more = false;
      if (view === 'browse') renderRows();
    });
  }

  // An episode's number, "S2 E5" in English.
  function numberOf(ep) { return t('home.series.number', 'S{s} E{e}', { s: ep.s, e: ep.e }); }

  function filmTile(f, on) {
    var d = el('film' + (on ? ' on' : ''));
    d.appendChild(el('name', f.n));
    if (f.p) {
      var img = document.createElement('img');
      // A poster gone from its server leaves the name under it.
      img.onerror = function () { if (img.parentNode) img.parentNode.removeChild(img); };
      img.src = f.p;
      d.appendChild(img);
    }
    if (f.fav) d.appendChild(el('fav', '★'));
    if (f.ep) d.appendChild(el('ep', numberOf(f.ep)));
    if (f.pos && f.dur) {
      var bar = el('bar'), done = document.createElement('b');
      done.style.width = Math.min(100, Math.round(f.pos / f.dur * 100)) + '%';
      bar.appendChild(done);
      d.appendChild(bar);
    } else if (f.seen) d.appendChild(el('seen', '✓'));
    return d;
  }

  // The tiles drawn, by film and place, so that a move redraws none that stay.
  var drawn = {};
  function renderRows() {
    var all = list(), box = $('rows'), keep = {}, first = at.row;
    if (!all.length) at.row = 0;
    for (var i = Math.max(0, first - 1); i < Math.min(all.length, first + 3); i++) {
      var r = all[i], key = (search ? 's' + search.gen : 'r') + i + '/' + (r.pl || '') + '/' + r.cat, d = drawn[key];
      if (!d) {
        var node = el('row'), h = document.createElement('h2'), strip = el('strip');
        h.textContent = r.title || '';
        if (r.count) { var b = document.createElement('b'); b.textContent = String(r.count); h.appendChild(b); }
        node.appendChild(h);
        node.appendChild(strip);
        node.style.top = i * ROW_H + 'px';
        box.appendChild(node);
        d = drawn[key] = { node: node, strip: strip, films: {} };
      }
      keep[key] = true;
      if (!r.items.length) need(r);
      drawStrip(d, r, i);
    }
    Object.keys(drawn).forEach(function (k) {
      if (keep[k]) return;
      box.removeChild(drawn[k].node);
      delete drawn[k];
    });
    var shift = 'translateY(' + -at.row * ROW_H + 'px)';
    box.style.webkitTransform = box.style.transform = shift;
    renderHead();
  }
  function forgetDrawn() {
    Object.keys(drawn).forEach(function (k) { $('rows').removeChild(drawn[k].node); });
    drawn = {};
  }

  function drawStrip(d, r, i) {
    var on = i === at.row, left = Math.max(0, Math.min(r.col - 2, r.items.length - ACROSS)), keep = {};
    d.node.className = 'row' + (on ? ' on' : '');
    for (var j = Math.max(0, left - 2); j < Math.min(r.items.length, left + ACROSS + 3); j++) {
      var f = r.items[j], key = j + '/' + f.id + '/' + (f.pos || 0) + (f.seen ? 's' : '') + (f.ep ? 'e' + f.ep.id : '') + (f.fav ? 'f' : ''), tile = d.films[key];
      if (!tile) {
        tile = d.films[key] = filmTile(f, false);
        tile.style.left = j * FILM_W + 'px';
        point(tile, i, j);
        d.strip.appendChild(tile);
      }
      tile.className = 'film' + (on && j === r.col ? ' on' : '');
      keep[key] = true;
    }
    Object.keys(d.films).forEach(function (k) {
      if (keep[k]) return;
      d.strip.removeChild(d.films[k]);
      delete d.films[k];
    });
    d.strip.style.webkitTransform = d.strip.style.transform = 'translateX(' + -left * FILM_W + 'px)';
    if (r.items.length && r.col > r.items.length - ACROSS * 2) need(r);
  }

  // The Magic Remote's pointer: over a film focuses it, a click opens it.
  function point(tile, i, j) {
    tile.onclick = function () { if (menu) return; at.row = i; list()[i].col = j; renderRows(); openFilm(); };
    tile.onmousemove = function () {
      var r = list()[i];
      // Another row scrolls the page under the pointer, so only a click goes there.
      if (menu || i !== at.row || !r || r.col === j) return;
      r.col = j;
      renderRows();
    };
  }

  function focused() { var r = list()[at.row]; return r && r.items[r.col] || null; }

  function factsOf(f, info) {
    var out = [];
    info = info || {};
    if (f.y || info.year) out.push(String(f.y || info.year));
    if (info.seconds) out.push(t('home.films.minutes', '{n} min', { n: Math.round(info.seconds / 60) }));
    if (info.genre) out.push(info.genre);
    if (f.r || info.rating) out.push('★ ' + (f.r || info.rating));
    return out.concat(formatsOf(f, info)).join('  ·  ');
  }
  var SOUND = { ac3: 'Dolby Digital', eac3: 'Dolby Digital Plus', truehd: 'TrueHD', dts: 'DTS', aac: 'AAC', flac: 'FLAC', opus: 'Opus', mp3: 'MP3' };
  function formatsOf(f, info) {
    var out = [];
    if (info.width) out.push(info.width >= 3000 ? '4K' : info.width >= 1800 ? 'Full HD' : info.width >= 1200 ? 'HD' : 'SD');
    else (f.t || []).forEach(function (x) { out.push(x === 'FHD' ? 'Full HD' : x); });
    if (info.hdr) out.push('HDR');
    if (info.audio) {
      out.push((info.audio === 'dts' && /^DTS/.test(info.audioProfile || '') ? info.audioProfile : SOUND[info.audio] || info.audio.toUpperCase()) +
        (info.channels === 6 ? ' 5.1' : info.channels === 8 ? ' 7.1' : ''));
    }
    return out;
  }

  function renderHead() {
    var f = focused();
    $('title').textContent = f ? f.n : SAY.title;
    $('sub').textContent = f ? factsOf(f) : '';
  }

  function browseKey(k) {
    var all = list(), r = all[at.row];
    if (k === KEY.back || k === KEY.esc) {
      if (search) {
        search = null;
        at.row = at.browse || 0;
        forgetDrawn();
        showBrowse();
        return refreshStale();
      }
      if (at.row > 0) { at.row = 0; return renderRows(); }
      return leave();
    }
    if (k === KEY.blue) return openSearch();
    if (k === KEY.green && !search) return openMenu();
    if (k === KEY.yellow) return toggleFavourite(focused());
    if (!r) return;
    if (k === KEY.left) {
      if (r.col > 0) r.col--;
      else if (!search) return openMenu();
    } else if (k === KEY.right) { if (r.col < r.items.length - 1) r.col++; }
    else if (k === KEY.up) {
      if (at.row > 0) at.row--;
      else if (search) return $('query').focus();
      keepColumn(r);
    } else if (k === KEY.down) { if (at.row < all.length - 1) at.row++; keepColumn(r); }
    else if (k === KEY.chUp) at.row = Math.max(0, at.row - ROW_JUMP);
    else if (k === KEY.chDown) at.row = Math.min(all.length - 1, at.row + ROW_JUMP);
    else if (k === KEY.ok || k === KEY.play) return openFilm();
    else return;
    renderRows();
  }
  // Yellow: a favourite, or no longer one; the rows are read again for its own.
  function toggleFavourite(f) {
    if (!f) return;
    var on = !f.fav;
    function mark(v) {
      eachCopy(f, function (x) { x.fav = v; });
      if (view === 'browse') renderRows();
      else if (view === 'series' && series) renderSeries();
      else if (view === 'detail' && detail) showDetail(true);
    }
    mark(on);
    post('/api/iptv/vod/favourite', { kind: KIND, pl: f.pl, id: f.id, on: on }, function (r) {
      if (!r || !r.ok) return mark(!on);
      at.stale = true;
      if (view === 'browse') refreshStale();
    });
  }
  // Search results are one grid: the column stays from row to row.
  function keepColumn(before) {
    var r = list()[at.row];
    if (search && r) r.col = Math.min(before.col, r.items.length - 1);
  }

  // ---------------------------------------------------------------- categories

  function openMenu() {
    if (!rows.length) return;
    menu = { at: at.row };
    $('menu').className = 'show';
    renderMenu();
  }
  function closeMenu() { menu = null; $('menu').className = ''; }
  function renderMenu() {
    var box = $('menuList'), top = Math.max(0, Math.min(menu.at - 5, rows.length - 12));
    box.textContent = '';
    rows.slice(top, top + 12).forEach(function (r, n) {
      var d = el('mi' + (top + n === menu.at ? ' on' : ''), r.title);
      d.onclick = function () { pickRow(top + n); };
      box.appendChild(d);
    });
  }
  function pickRow(i) { at.row = i; closeMenu(); renderRows(); }
  function menuKey(k) {
    if (k === KEY.up) menu.at = Math.max(0, menu.at - 1);
    else if (k === KEY.down) menu.at = Math.min(rows.length - 1, menu.at + 1);
    else if (k === KEY.chUp) menu.at = Math.max(0, menu.at - 10);
    else if (k === KEY.chDown) menu.at = Math.min(rows.length - 1, menu.at + 10);
    else if (k === KEY.ok) return pickRow(menu.at);
    else if (k === KEY.right || k === KEY.green || k === KEY.esc || k === KEY.back) return closeMenu();
    else return;
    renderMenu();
  }

  // ---------------------------------------------------------------- search

  var searchGen = 0, searchTimer = null;
  function openSearch() {
    var q = $('query');
    if (!search) {
      at.browse = at.row;
      search = { gen: ++searchGen, rows: [] };
      at.row = 0;
      q.value = '';
      forgetDrawn();
      showBrowse();
    }
    q.focus();
  }
  function runSearch() {
    var q = $('query').value.replace(/^\s+|\s+$/g, ''), gen, films = [], left;
    if (!search || q.length < 2) return;
    gen = search.gen = ++searchGen;
    left = overview.playlists.slice();
    (function next() {
      var pl = left.shift();
      if (!pl) return done();
      ask('/search', '&pl=' + encodeURIComponent(pl) + '&q=' + encodeURIComponent(q), function (r) {
        if (!search || search.gen !== gen) return;
        films = films.concat(r && r.ok && r.items || []);
        next();
      });
    })();
    function done() {
      search.rows = [];
      for (var i = 0; i < films.length; i += SEARCH_COLUMNS) {
        search.rows.push({ title: i ? '' : t('home.films.found', 'Results'), cat: 'q' + i, items: films.slice(i, i + SEARCH_COLUMNS), more: false, col: 0 });
      }
      if (!films.length) search.rows.push({ title: SAY.nothing, cat: 'q', items: [], more: false, col: 0 });
      at.row = 0;
      if (view === 'browse') { forgetDrawn(); renderRows(); }
    }
  }
  function queryKey(ev, k) {
    if (k === KEY.ok || k === KEY.down) {
      clearTimeout(searchTimer);
      if (k === KEY.ok) runSearch();
      $('query').blur();
    } else if (k === KEY.back || k === KEY.esc) {
      $('query').blur();
      if (!search.rows.length) browseKey(KEY.back);
    } else return;
    ev.preventDefault();
  }

  // ---------------------------------------------------------------- a film

  function openFilm(f) {
    f = f || focused();
    if (!f) return;
    if (SERIES) return openSeries(f);
    detail = { film: f, info: null, button: 0, buttons: [] };
    var mine = detail;
    $('dTitle').textContent = f.n;
    $('dPlot').textContent = $('dCast').textContent = '';
    backdrop('');
    $('dPoster').textContent = '';
    picture($('dPoster'), f.p);
    showDetail();
    ask('/info', '&pl=' + encodeURIComponent(f.pl) + '&id=' + encodeURIComponent(f.id), function (r) {
      if (detail !== mine || !r || !r.ok) return;
      var i = mine.info = r.info;
      $('dFacts').textContent = factsOf(f, i);
      $('dPlot').textContent = i.plot || '';
      $('dCast').textContent = [i.director ? t('home.films.director', 'Director: {name}', { name: i.director }) : '',
        i.cast ? t('home.films.cast', 'Cast: {names}', { names: i.cast }) : ''].filter(Boolean).join('\n');
      backdrop(i.backdrop);
      if (!f.p) picture($('dPoster'), i.poster);
    });
  }
  function backdrop(src) { $('back').style.backgroundImage = src ? 'url("' + src + '")' : 'none'; }
  function picture(box, src) {
    if (!src) return;
    var img = document.createElement('img');
    img.onerror = function () { if (img.parentNode) img.parentNode.removeChild(img); };
    img.src = src;
    box.appendChild(img);
  }
  function favouriteText(f) { return f.fav ? t('home.films.unfavourite', '★  Favourite') : t('home.films.favourite', '☆  Favourite'); }
  // keep: the button in focus stays.
  function showDetail(keep) {
    if (SERIES) return series ? showSeries() : showBrowse();
    var f = detail.film;
    $('dFacts').textContent = factsOf(f, detail.info);
    detail.buttons = f.pos ? [
      { text: t('home.films.resume', 'Continue from {time}', { time: clock(f.pos) }), run: function () { openPlayer(f, f.pos); } },
      { text: t('home.films.restart', 'From the start'), run: function () { openPlayer(f, 0); } },
      { text: t('home.films.forget', 'Take off Continue watching'), run: forget }
    ] : [{ text: t('home.films.play', 'Play'), run: function () { openPlayer(f, 0); } }];
    detail.buttons.push({ text: favouriteText(f), run: function () { toggleFavourite(f); } });
    detail.button = keep ? Math.min(detail.button, detail.buttons.length - 1) : 0;
    renderButtons();
    show('detail');
  }
  function forget() {
    var f = detail.film;
    post('/api/iptv/vod/progress', { pl: f.pl, film: f, forget: true });
    eachCopy(f, function (x) { x.pos = 0; x.seen = false; });
    at.stale = true;
    showDetail();
  }
  function renderButtons() {
    var box = $('dButtons');
    box.textContent = '';
    detail.buttons.forEach(function (b, i) {
      var d = el('btn' + (i === detail.button ? ' on' : ''), b.text);
      d.onclick = b.run;
      box.appendChild(d);
    });
  }
  function detailKey(k) {
    if (k === KEY.left) detail.button = Math.max(0, detail.button - 1);
    else if (k === KEY.right) detail.button = Math.min(detail.buttons.length - 1, detail.button + 1);
    else if (k === KEY.ok || k === KEY.play) return detail.buttons[detail.button].run();
    else if (k === KEY.yellow) return toggleFavourite(detail.film);
    else if (k === KEY.back || k === KEY.esc) {
      detail = null;
      showBrowse();
      return refreshStale();
    } else return;
    renderButtons();
  }
  // A film watched or taken off: "Continue watching" as it is now.
  function refreshStale() {
    if (!at.stale || search) return;
    at.stale = false;
    loadOverview(true);
  }
  // The same film in every row it is drawn in.
  function eachCopy(f, fn) {
    fn(f);
    rows.concat(search ? search.rows : []).forEach(function (r) {
      r.items.forEach(function (x) { if (x !== f && x.id === f.id && x.pl === f.pl) fn(x); });
    });
  }

  // ---------------------------------------------------------------- a series

  /*
   * series: { tile, seasons, eps: { id: [pos, dur] }, last: the episode to go
   * on with, season: index, col: episode index }. A place of -1 is an episode
   * watched to its end.
   */
  function openSeries(f) {
    var mine = series = /** @type {any} */ ({ tile: f, seasons: [], eps: {}, last: null, season: 0, at: 0, info: null });
    $('sTitle').textContent = f.n;
    $('sPlot').textContent = $('ePlot').textContent = $('eName').textContent = '';
    $('sPoster').textContent = $('ePicture').textContent = '';
    backdrop('');
    picture($('sPoster'), f.p);
    seriesNote(t('home.films.buffering', 'Loading…'));
    showSeries();
    ask('/episodes', '&pl=' + encodeURIComponent(f.pl) + '&id=' + encodeURIComponent(f.id), function (r) {
      if (series !== mine) return;
      if (!r || !r.ok) return seriesNote(t('home.series.noEpisodes', 'The provider did not give this series’ episodes. Press Back and try again.'));
      mine.info = r.info;
      mine.seasons = r.seasons;
      mine.eps = r.eps;
      mine.last = r.last;
      $('sPlot').textContent = r.info.plot || '';
      backdrop(r.info.backdrop);
      if (!f.p) picture($('sPoster'), r.info.poster);
      seriesNote(r.seasons.length ? '' : t('home.series.none', 'This series has no episodes yet.'));
      if (mine.last) goToEpisode(mine.last.id);
      // Watched before that was noted, or added to the list since: no news any more.
      latestEpisodes().forEach(function (l) {
        var seen = r.eps[l.ep.id];
        if (!r.done && seen && seen[0] < 0) sendEpisode({ id: l.ep.id, s: l.s, e: l.ep.e }, { seen: true, dur: seen[1] });
      });
      renderSeries();
    });
  }
  function seriesNote(text) { $('sNote').textContent = text; }
  function showSeries() {
    renderSeries();
    show('series');
  }
  function episodes() { return series.seasons[series.season] ? series.seasons[series.season].episodes : []; }
  function goToEpisode(id) {
    series.seasons.forEach(function (season, i) {
      season.episodes.forEach(function (ep, j) { if (ep.id === id) { series.season = i; series.at = j; } });
    });
  }
  // The episode after (by: 1) or before (-1) one, over the seasons; the specials, listed last, do not follow the last season.
  function besideEpisode(id, by) {
    var all = [], found = -1;
    series.seasons.forEach(function (season) {
      season.episodes.forEach(function (ep) {
        if (ep.id === id) found = all.length;
        all.push({ s: season.s, ep: ep });
      });
    });
    var other = found === -1 ? null : all[found + by];
    return other && !!other.s === !!all[found].s ? other : null;
  }
  // What counts as the series' latest episode: the last of its last season, and the one the provider added last.
  function latestEpisodes() {
    var last = null, added = null;
    series.seasons.forEach(function (season) {
      season.episodes.forEach(function (ep) {
        if (season.s) last = { s: season.s, ep: ep };
        if (ep.a && (!added || ep.a >= added.ep.a)) added = { s: season.s, ep: ep };
      });
    });
    return [last, added].filter(Boolean);
  }
  function renderSeries() {
    var box = $('seasons'), list = $('episodes'), eps = episodes(), top = Math.max(0, Math.min(series.at - 2, eps.length - EPISODES));
    $('sFacts').textContent = factsOf(series.tile, series.info);
    $('sFav').textContent = favouriteText(series.tile);
    box.textContent = list.textContent = '';
    // The seasons around the one in focus: a long series has more than the line holds.
    var first = Math.max(0, Math.min(series.season - 3, series.seasons.length - 7));
    series.seasons.slice(first, first + 7).forEach(function (season, n) {
      var d = el('season' + (first + n === series.season ? ' on' : ''), season.s ? t('home.series.season', 'Season {n}', { n: season.s }) : t('home.series.specials', 'Specials'));
      d.onclick = function () { pickSeason(first + n); };
      box.appendChild(d);
    });
    eps.slice(top, top + EPISODES).forEach(function (ep, n) {
      var at = series.eps[ep.id], d = el('episode' + (top + n === series.at ? ' on' : ''));
      d.appendChild(el('num', String(ep.e)));
      d.appendChild(el('ename', ep.n || t('home.series.episode', 'Episode {n}', { n: ep.e })));
      d.appendChild(el('len', (at && at[0] < 0 ? '✓  ' : '') + (ep.secs ? t('home.films.minutes', '{n} min', { n: Math.max(1, Math.round(ep.secs / 60)) }) : '')));
      if (at && at[0] > 0 && at[1]) {
        var bar = el('ebar'), done = document.createElement('b');
        done.style.width = Math.min(100, Math.round(at[0] / at[1] * 100)) + '%';
        bar.appendChild(done);
        d.appendChild(bar);
      }
      d.onclick = function () { series.at = top + n; renderSeries(); openEpisode(); };
      list.appendChild(d);
    });
    var ep = eps[series.at], place = ep && series.eps[ep.id];
    $('eName').textContent = ep ? (ep.n || t('home.series.episode', 'Episode {n}', { n: ep.e })) : '';
    $('ePlot').textContent = ep && ep.plot || '';
    $('eHint').textContent = ep && place && place[0] > 0 ? t('home.films.resume', 'Continue from {time}', { time: clock(place[0]) }) : '';
    $('sHints').style.display = ep ? '' : 'none';
    $('sForget').style.display = series.last ? '' : 'none';
    var src = ep && ep.p || '';
    if ($('ePicture').src !== src) {
      $('ePicture').src = src;
      $('ePicture').textContent = '';
      picture($('ePicture'), src);
    }
  }
  // A season opens on the episode to go on with, else on its first not watched.
  function pickSeason(i) {
    series.season = Math.max(0, Math.min(series.seasons.length - 1, i));
    series.at = 0;
    var eps = episodes(), last = -1, fresh = -1;
    eps.forEach(function (ep, j) {
      if (series.last && ep.id === series.last.id) last = j;
      if (fresh === -1 && !(series.eps[ep.id] && series.eps[ep.id][0] < 0)) fresh = j;
    });
    series.at = last !== -1 ? last : Math.max(0, fresh);
    renderSeries();
  }
  function openEpisode(restart) {
    var ep = episodes()[series.at], at = ep && series.eps[ep.id];
    if (ep) playEpisode(series.seasons[series.season].s, ep, !restart && at && at[0] > 0 ? at[0] : 0);
  }
  function playEpisode(s, ep, pos) {
    var f = series.tile;
    openPlayer({ id: ep.id, pl: f.pl, x: ep.x, n: f.n + '  ·  ' + numberOf({ s: s, e: ep.e }) + (ep.n ? '  ·  ' + ep.n : ''), dur: 0, episode: { id: ep.id, s: s, e: ep.e } }, pos);
  }
  // Tells the server of an episode, and keeps the page in step with what it makes of it.
  function sendEpisode(episode, body) {
    var f = series.tile, next = besideEpisode(episode.id, 1), going = series.last && series.last.id === episode.id;
    var after = next && { id: next.ep.id, s: next.s, e: next.ep.e };
    body.pl = f.pl;
    body.series = { id: f.id, n: f.n, c: f.c, y: f.y, r: f.r, p: f.p };
    body.episode = episode;
    if (after) body.next = after;
    body.newest = latestEpisodes().some(function (l) { return l.ep.id === episode.id; });
    post('/api/iptv/vod/progress', body);
    var marking = typeof body.seen === 'boolean', over = marking ? body.seen : body.dur > 0 && body.pos >= body.dur * 0.95;
    if (over && body.newest) dropNews(f);
    if (over) series.eps[episode.id] = [-1, body.dur || 0];
    else if (marking || body.pos < 60) delete series.eps[episode.id];
    else series.eps[episode.id] = [Math.floor(body.pos), body.dur];
    if (!marking && body.pos < 60 && !going) return;
    if (!marking || going) series.last = !over ? episode : after;
    at.stale = true;
  }
  // Its latest episode watched, a series goes from the rows of new episodes.
  function dropNews(f) {
    rows.forEach(function (r) {
      if (r.cat !== 'new' && r.cat !== 'episodes') return;
      r.items = r.items.filter(function (x) { return x.id !== f.id || x.pl !== f.pl; });
      r.col = Math.max(0, Math.min(r.col, r.items.length - 1));
    });
  }
  function seriesKey(k) {
    var eps = episodes(), ep = eps[series.at];
    if (k === KEY.back || k === KEY.esc) {
      series = null;
      showBrowse();
      return refreshStale();
    }
    if (k === KEY.yellow) return toggleFavourite(series.tile);
    if (!ep) return;
    if (k === KEY.up) series.at = Math.max(0, series.at - 1);
    else if (k === KEY.down) series.at = Math.min(eps.length - 1, series.at + 1);
    else if (k === KEY.chUp) series.at = Math.max(0, series.at - EPISODE_JUMP);
    else if (k === KEY.chDown) series.at = Math.min(eps.length - 1, series.at + EPISODE_JUMP);
    else if (k === KEY.left) { if (series.season > 0) pickSeason(series.season - 1); return; }
    else if (k === KEY.right) { if (series.season < series.seasons.length - 1) pickSeason(series.season + 1); return; }
    else if (k === KEY.ok || k === KEY.play) return openEpisode();
    else if (k === KEY.blue) return openEpisode(true);
    else if (k === KEY.red && series.last) {
      post('/api/iptv/vod/progress', { pl: series.tile.pl, series: { id: series.tile.id }, forget: true });
      series.last = null;
      eachCopy(series.tile, function (x) { x.ep = null; x.pos = 0; });
      at.stale = true;
    }
    else if (k === KEY.green) {
      var had = series.eps[ep.id];
      sendEpisode({ id: ep.id, s: series.seasons[series.season].s, e: ep.e }, { seen: !(had && had[0] < 0), dur: had && had[1] || ep.secs || 0 });
    } else return;
    renderSeries();
  }

  // ---------------------------------------------------------------- the next episode

  // At an episode's end: the next plays by itself unless Back is pressed.
  function follow(ended) {
    var next = besideEpisode(ended.id, 1);
    if (!next) return showDetail();
    goToEpisode(next.ep.id);
    following = { next: next, left: NEXT_S, timer: setInterval(function () {
      if (--following.left <= 0) return playFollowing();
      sayFollowing();
    }, 1000) };
    show('player');
    sayFollowing();
  }
  function sayFollowing() {
    var n = following.next;
    note(t('home.series.next', 'Next: {episode}\nPlays in {n} s. OK plays it now, Back stops here.', {
      episode: numberOf({ s: n.s, e: n.ep.e }) + (n.ep.n ? '  ·  ' + n.ep.n : ''), n: following.left }));
  }
  function stopFollowing() {
    if (following) clearInterval(following.timer);
    following = null;
    note('');
  }
  function playFollowing() {
    var next = following.next;
    stopFollowing();
    playEpisode(next.s, next.ep, 0);
  }
  // CH+ and CH-: on to the next or the one before, wherever this one is.
  function changeEpisode(by) {
    var was = play && play.film.episode, other = was && besideEpisode(was.id, by);
    if (!other) return poke();
    closePlayer();
    goToEpisode(other.ep.id);
    var at = series.eps[other.ep.id];
    playEpisode(other.s, other.ep, at && at[0] > 0 ? at[0] : 0);
  }

  // ---------------------------------------------------------------- player

  function clock(s) {
    s = Math.max(0, Math.floor(s || 0));
    var h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, sec = s % 60;
    return (h ? h + ':' + (m < 10 ? '0' : '') : '') + m + ':' + (sec < 10 ? '0' : '') + sec;
  }

  function note(text) {
    $('note').textContent = text || '';
    $('note').className = text ? 'show' : '';
  }

  function lease(on) {
    post('/api/iptv/lease', { on: on, full: on && !!play && !$('video').paused, open: on });
  }

  function openPlayer(f, pos) {
    closePlayer();
    seriesNote('');
    var v = $('video'), mine = play = { film: f, pos: pos, dur: f.dur || 0, started: false, seekTo: null, seekStep: 0, seekAt: 0, sounds: null,
      timers: [], osdTimer: null, seekTimer: null, startTimer: null, ended: false };
    $('oTitle').textContent = f.n;
    $('oHint').style.display = f.episode ? '' : 'none';
    show('player');
    note(t('home.films.starting', 'Starting…'));
    renderOsd();
    ask('/play', '&pl=' + encodeURIComponent(f.pl) + '&id=' + encodeURIComponent(f.id) + '&ext=' + encodeURIComponent(f.x || 'mp4'), function (r) {
      if (play !== mine) return;
      if (!r || !r.ok) return failed(0);
      v.onloadedmetadata = function () {
        if (play !== mine) return;
        if (v.duration > 0 && isFinite(v.duration)) mine.dur = v.duration;
        // Where it was left, a little earlier.
        if (mine.pos > 0) try { v.currentTime = Math.max(0, mine.pos - 5); } catch (e) {}
      };
      v.onplaying = function () {
        if (play !== mine) return;
        clearTimeout(mine.startTimer);
        note('');
        if (!mine.started) { mine.started = true; lease(true); keepSound(); }
        poke();
      };
      v.onwaiting = function () { if (play === mine && mine.started) note(t('home.films.buffering', 'Loading…')); };
      v.onseeked = v.oncanplay = function () { if (play === mine && mine.started) { note(''); renderOsd(); } };
      v.ontimeupdate = function () {
        if (play !== mine || !mine.started || mine.seekTo !== null) return;
        mine.pos = v.currentTime;
        if (v.duration > 0 && isFinite(v.duration)) mine.dur = v.duration;
        renderOsd();
      };
      v.onended = function () {
        if (play !== mine) return;
        mine.ended = true;
        // A file that never gave its length has been watched to its end all the same.
        if (!mine.dur) mine.dur = v.duration > 0 && isFinite(v.duration) ? v.duration : Math.max(60, mine.pos);
        closePlayer();
        if (f.episode) follow(f.episode);
        else showDetail();
      };
      v.onerror = function () { if (play === mine) failed(v.error ? v.error.code : 0); };
      v.src = r.url;
      v.load();
      var p = v.play();
      if (p && p.then) p.then(null, function () {});
      mine.startTimer = setTimeout(function () { if (play === mine && !mine.started) failed(0); }, START_MS);
      mine.timers.push(setInterval(saveProgress, SAVE_MS), setInterval(function () { lease(true); }, 60000));
    });
  }

  // code: the <video>'s, 4 for a file or a format it cannot play.
  function failed(code) {
    var f = play.film;
    console.log('films: ' + f.x + ' did not play, code ' + code);
    var had = play.started;
    closePlayer();
    showDetail();
    $(SERIES ? 'sNote' : 'dFacts').textContent = had ? SERIES ? t('home.series.lost', 'The episode stopped. The provider may have ended the connection.') : t('home.films.lost', 'The film stopped. The provider may have ended the connection.') :
      SERIES ? t('home.series.noPlay', 'The TV could not play this episode ({ext}, code {code}).', { ext: String(f.x || '').toUpperCase(), code: code }) :
      t('home.films.noPlay', 'The TV could not play this film ({ext}, code {code}).', { ext: String(f.x || '').toUpperCase(), code: code });
  }

  function saveProgress() {
    if (!play || !play.started) return;
    var f = play.film, pos = play.ended ? play.dur : play.pos, dur = play.dur;
    if (f.episode) return sendEpisode(f.episode, { pos: pos, dur: dur || 0 });
    post('/api/iptv/vod/progress', { pl: f.pl, film: f, pos: pos, dur: dur || 0 });
    var over = dur > 0 && pos >= dur * 0.95;
    eachCopy(f, function (x) {
      x.dur = dur;
      x.pos = over || pos < 60 ? 0 : Math.floor(pos);
      if (over) x.seen = true;
    });
    at.stale = true;
  }

  function closePlayer() {
    if (!play) return;
    var v = $('video'), was = play;
    saveProgress();
    play = null;
    was.timers.forEach(clearInterval);
    clearTimeout(was.osdTimer);
    clearTimeout(was.seekTimer);
    clearTimeout(was.startTimer);
    v.onloadedmetadata = v.onplaying = v.onwaiting = v.onseeked = v.oncanplay = v.ontimeupdate = v.onended = v.onerror = null;
    try { v.pause(); } catch (e) {}
    // Emptied and loaded, it lets go of the provider's connection.
    v.removeAttribute('src');
    try { v.load(); } catch (e) {}
    $('sounds').className = '';
    $('osd').className = '';
    note('');
    lease(false);
  }

  function renderOsd() {
    if (!play) return;
    var pos = play.seekTo !== null ? play.seekTo : play.pos;
    $('oDone').style.width = (play.dur ? Math.min(100, pos / play.dur * 100) : 0) + '%';
    $('oNow').textContent = (play.started && $('video').paused ? '❚❚  ' : '') + clock(pos);
    $('oEnd').textContent = play.dur ? clock(play.dur) : '';
  }
  function poke() {
    if (!play) return;
    renderOsd();
    $('osd').className = 'show';
    clearTimeout(play.osdTimer);
    play.osdTimer = setTimeout(function () {
      if (play && !$('video').paused && play.seekTo === null) $('osd').className = '';
    }, OSD_MS);
  }

  function pause(on) {
    var v = $('video');
    if (!play || !play.started) return;
    if (on === undefined) on = !v.paused;
    if (on) { v.pause(); saveProgress(); }
    else { var p = v.play(); if (p && p.then) p.then(null, function () {}); }
    lease(true);
    poke();
  }

  // Presses add up, and the player seeks once they stop: each seek is a new request to the provider.
  function seek(dir) {
    if (!play || !play.started) return;
    var now = Date.now(), mine = play;
    play.seekStep = now - play.seekAt < SEEK_AGAIN_MS ? Math.min(play.seekStep + 1, SEEK_STEPS.length * 3 - 1) : 0;
    play.seekAt = now;
    var step = SEEK_STEPS[Math.floor(play.seekStep / 3)] * dir;
    play.seekTo = Math.max(0, (play.seekTo !== null ? play.seekTo : play.pos) + step);
    if (play.dur) play.seekTo = Math.min(play.seekTo, Math.max(0, play.dur - 10));
    poke();
    clearTimeout(play.seekTimer);
    play.seekTimer = setTimeout(function () {
      if (play !== mine) return;
      mine.pos = mine.seekTo;
      mine.seekTo = null;
      try { $('video').currentTime = mine.pos; } catch (e) {}
      poke();
    }, SEEK_SETTLE_MS);
  }

  // The film's sound tracks, as the TV's player lists them.
  function tracks() {
    var a = $('video').audioTracks, out = [];
    for (var i = 0; a && i < a.length; i++) out.push(a[i]);
    return out;
  }
  function langName(code) {
    var c = String(code || '').toLowerCase();
    var known = { ger: 'Deutsch', deu: 'Deutsch', de: 'Deutsch', eng: 'English', en: 'English', fre: 'Français', fra: 'Français', fr: 'Français',
      spa: 'Español', es: 'Español', ita: 'Italiano', it: 'Italiano', dut: 'Nederlands', nld: 'Nederlands', nl: 'Nederlands', tur: 'Türkçe', tr: 'Türkçe' };
    return known[c] || (c && c !== 'und' ? c.toUpperCase() : '');
  }
  function chooseTrack(list, i) {
    // The new one on first: with none enabled a TV's player went silent.
    list[i].enabled = true;
    list.forEach(function (x, j) { if (j !== i) x.enabled = false; });
  }
  // The language chosen last, where this film has it.
  function keepSound() {
    var want = '', l = tracks();
    try { want = window.localStorage.getItem(LANG_KEY) || ''; } catch (e) {}
    if (!want || l.length < 2 || l.some(function (x) { return x.enabled && x.language === want; })) return;
    for (var i = 0; i < l.length; i++) if (l[i].language === want) return chooseTrack(l, i);
  }
  function openSounds() {
    var l = tracks(), on = 0;
    if (!play || !play.started) return;
    l.forEach(function (x, i) { if (x.enabled) on = i; });
    play.sounds = { list: l, at: on, on: on };
    renderSounds();
  }
  function renderSounds() {
    var box = $('sounds'), s = play.sounds;
    box.textContent = '';
    if (s.list.length < 2) box.appendChild(el('mi', t('home.films.onlySound', 'There is one sound track.')));
    else s.list.forEach(function (x, i) {
      var d = el('mi' + (i === s.at ? ' on' : ''), (i === s.on ? '✓  ' : '') + (langName(x.language) || t('home.films.track', 'Track {n}', { n: i + 1 })) + (x.label ? '  ·  ' + x.label : ''));
      d.onclick = function () { s.at = i; pickSound(); };
      box.appendChild(d);
    });
    box.className = 'show';
  }
  function closeSounds() { play.sounds = null; $('sounds').className = ''; }
  function pickSound() {
    var s = play.sounds;
    if (s.list.length > 1) {
      chooseTrack(s.list, s.at);
      try { window.localStorage.setItem(LANG_KEY, s.list[s.at].language || ''); } catch (e) {}
    }
    closeSounds();
  }

  function playerKey(k) {
    if (following) {
      if (k === KEY.ok || k === KEY.play || k === KEY.chUp) playFollowing();
      else if (k === KEY.back || k === KEY.esc || k === KEY.stop) { stopFollowing(); showDetail(); }
      return;
    }
    if (play && play.sounds) {
      var s = play.sounds;
      if (k === KEY.up) s.at = Math.max(0, s.at - 1);
      else if (k === KEY.down) s.at = Math.min(Math.max(0, s.list.length - 1), s.at + 1);
      else if (k === KEY.ok) return pickSound();
      else if (k === KEY.back || k === KEY.green || k === KEY.esc) return closeSounds();
      else return;
      return renderSounds();
    }
    if (k === KEY.back || k === KEY.esc || k === KEY.stop) { closePlayer(); return showDetail(); }
    if (k === KEY.ok) pause();
    else if (k === KEY.play) pause(false);
    else if (k === KEY.pause) pause(true);
    else if (k === KEY.left || k === KEY.rewind) seek(-1);
    else if (k === KEY.right || k === KEY.forward) seek(1);
    else if (k === KEY.green) openSounds();
    else if (k === KEY.chUp) changeEpisode(1);
    else if (k === KEY.chDown) changeEpisode(-1);
    else if (k === KEY.up || k === KEY.down) poke();
  }

  // ---------------------------------------------------------------- the page

  function stopPlaying() {
    if (!play && !following) return;
    stopFollowing();
    closePlayer();
    showDetail();
  }

  function leave() {
    stopPlaying();
    window.close();
  }

  document.addEventListener('keydown', function (ev) {
    var k = ev.keyCode;
    if (view === 'browse' && search && document.activeElement === $('query')) return queryKey(ev, k);
    if (menu) menuKey(k);
    else if (view === 'browse') browseKey(k);
    else if (view === 'detail') detailKey(k);
    else if (view === 'series') seriesKey(k);
    else if (view === 'player') playerKey(k);
    else if (view === 'message') {
      if (k === KEY.back || k === KEY.esc) leave();
      else if (k === KEY.ok && $('mButton').onclick) $('mButton').onclick();
    }
    ev.preventDefault();
  });
  $('query').addEventListener('input', function () {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(runSearch, 600);
  });
  $('video').addEventListener('click', function () { if (following) playFollowing(); else pause(); });
  document.addEventListener('mousemove', function () { if (view === 'player') poke(); });

  // The app opened again: for the films, which are here, or for its channels.
  document.addEventListener('webOSRelaunch', function (ev) {
    var p = /** @type {any} */ ((/** @type {any} */ (ev)).detail || {}), sys = /** @type {any} */ (window).webOSSystem || /** @type {any} */ (window).PalmSystem;
    try { if (!p.glasshouse) p = JSON.parse(sys.launchParams || '{}') || {}; } catch (e) {}
    try { if (sys && sys.activate) sys.activate(); } catch (e) {}
    if (p.glasshouse === 'films') return;
    closePlayer();
    var where = '/assets/home.html?mode=iptv&t=' + Date.now();
    if (p.glasshouse === 'guide') where += '&guide=1';
    if (p.glasshouse === 'play') where += '&pl=' + encodeURIComponent(String(p.pl || '')) + '&key=' + encodeURIComponent(String(p.key || ''));
    location.replace(where);
  });

  /*
   * As the channels do in this app (home.html): the page closes once another
   * app has come in front of it, giving back its memory and the connection.
   * Not under the screen saver, and not before it has been in front itself.
   */
  var seenFront = false, opened = Date.now();
  function beat() {
    post('/api/home/beat', { iptvApp: true, iptv: view === 'player', focused: document.hasFocus(), visible: document.visibilityState || '' }, function (r) {
      setTimeout(beat, BEAT_MS);
      if (!r || !r.ok) return;
      /** @type {any} */ (window).TVWebPointer.set(!!r.pointerOff);
      if (r.front) seenFront = true;
      if (r.covered && !r.saver && (seenFront || Date.now() - opened > FRONT_WAIT_MS)) leave();
    });
  }
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) stopPlaying();
  });
  /*
   * Opened again with this page still up: the app comes forward only when it
   * asks (appinfo.json), and may be asked for the other kind, or the channels.
   */
  document.addEventListener('webOSRelaunch', function () {
    var p = {}, sys = /** @type {any} */ (window).webOSSystem || /** @type {any} */ (window).PalmSystem;
    try { p = JSON.parse(/** @type {any} */ (window).PalmSystem.launchParams || '{}') || {}; } catch (e) {}
    try { if (sys && sys.activate) sys.activate(); } catch (e) {}
    opened = Date.now();
    seenFront = false;
    var want = p.glasshouse === 'films' ? 'vod' : p.glasshouse;
    if (want === KIND) return;
    closePlayer();
    location.replace(want === 'vod' || want === 'series' ? '/assets/vod.html?kind=' + p.glasshouse + '&t=' + Date.now() :
      '/assets/home.html?mode=iptv&t=' + Date.now() + (want === 'guide' ? '&guide=1' : ''));
  });
  window.addEventListener('pagehide', closePlayer);
  window.addEventListener('resize', fit);

  fit();
  // As it was on the last page, until the first heartbeat says.
  if (/** @type {any} */ (window).TVWebPointer.kept()) /** @type {any} */ (window).TVWebPointer.set(true);
  beat();
  loadOverview();
  /** @type {any} */ (window).TVWebFilms = { state: function () { return { view: view, row: at.row, rows: list(), search: !!search, menu: menu, play: play, series: series, following: following }; } };
})();
