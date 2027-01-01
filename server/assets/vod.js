/*
 * vod.js - the film page (vod.html): an Xtream account's films by
 * category, each a wall of posters, a page for each film, and its player; with ?kind=series its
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
  // The first page (vod.html): a poster's width with its gap, those across, the heights of its lines and of their view.
  var FILM_W = 180, ACROSS = 9, POSTERS_H = 322, YEARS_H = 112, MORE_H = 54, TITLE_H = 54, ROWS_VIEW = 822;
  var YEARS_ACROSS = 5, MORE_ACROSS = 5, FEW_ACROSS = 6;
  var COLUMNS = 10, LINES = 3, WALL_W = 176, WALL_H = 250;
  // Films in one of the server's pages (lib/iptv-vod-job).
  var PAGE = 60;
  // How long the focus rests on a film before its description is asked for, and how many are kept.
  var ABOUT_MS = 450, ABOUTS_KEPT = 60;
  var BEAT_MS = 5000, FRONT_WAIT_MS = 10000;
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
    nothing: t('home.series.nothing', 'No series by that name.'), searchAll: t('home.series.searchAll', 'Searches every category for a series’ name')
  } : {
    title: t('home.films.title', 'Films'), other: t('home.films.other', 'Other films'),
    noAccount: t('home.films.noAccount', 'Films come from an Xtream account. Add one on the dashboard’s IPTV tab first.'),
    off: t('home.films.off', 'The provider’s films have not been read yet.'), load: t('home.films.load', 'Load films'),
    loading: t('home.films.loading', 'Reading the provider’s films. This can take a few minutes the first time.'),
    nothing: t('home.films.nothing', 'No film by that name.'), searchAll: t('home.films.searchAll', 'Searches every category for a film’s name')
  };

  // at: the line in focus, or the search above them (onSearch), their height, and whether "Continue watching" is out of date (stale).
  var overview = null, rows = /** @type {any[]} */ ([]), at = /** @type {any} */ ({ row: 0, height: 0 }), view = '';
  // names: the categories' by playlist and id. wall: the category or the search open, if any.
  var names = {}, wall = /** @type {any} */ (null), menu = null, detail = null, play = null, series = null, following = null;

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

  // ---------------------------------------------------------------- the first page

  /*
   * The first page's lines, top to bottom (rows):
   *   - of posters: { title, pl, cat, items, more, loading, col }, read at once;
   *   - of categories: { areas: [category], col, kind: 'years' or 'more' }. A
   *     provider's categories told apart only by a year ("Ultra HD - 2026",
   *     "Ultra HD - 2025") share a line, the others follow as a small list.
   * A category: { title, count, pl, cat, items, asked, letters }. items is as
   * long as the category, with what was read of it in place: the wall asks for
   * the pages it shows (asked), wherever a letter leads.
   */
  function categoryRow(c) {
    return { title: areaName(c.name) || SAY.other, count: c.count, pl: c.pl, cat: c.id, items: new Array(c.count), asked: {}, waiting: 0, letters: c.letters || null };
  }
  var YEAR = /[\s\-–(\[]*\b((?:19|20)\d\d)\b[)\]]*\s*$/;
  // "Alle Filme (2026)" as "Alle Filme 2026", and without "- Collection"; some panels escape "&".
  function areaName(name) {
    var n = String(name || '').replace(/&amp;/g, '&').replace(/\s+-\s+collection\s*$/i, ''), m = YEAR.exec(n);
    return m && m.index > 0 ? n.slice(0, m.index) + ' ' + m[1] : n;
  }
  function familyOf(c) {
    var m = YEAR.exec(c.title);
    return m && m.index > 0 ? { name: c.title.slice(0, m.index), year: m[1] } : { name: c.title, year: '' };
  }
  function areaLines(areas) {
    var years = {}, families = [], rest = [];
    areas.forEach(function (c) { var f = familyOf(c), k = c.pl + '/' + f.name; if (f.year) years[k] = (years[k] || 0) + 1; });
    areas.forEach(function (c) {
      var f = familyOf(c), k = c.pl + '/' + f.name, line;
      c.label = c.title;
      if (!(years[k] > 1)) return rest.push(c);
      line = families.filter(function (x) { return x.key === k; })[0];
      if (!line) families.push(line = { key: k, title: f.name, cat: 'years', kind: 'years', areas: [], col: 0 });
      c.label = f.year || t('home.films.allYears', 'All years');
      line.areas.push(c);
    });
    // Without a line of years, a handful of categories are one line of tiles.
    if (!families.length && rest.length && rest.length <= FEW_ACROSS) return [{ key: 'few', title: '', cat: 'years', kind: 'years', few: true, areas: rest, col: 0 }];
    for (var i = 0; i < rest.length; i += MORE_ACROSS) {
      families.push({ key: 'more' + i, title: i ? '' : families.length ? t('home.films.moreCategories', 'More categories') : t('home.films.areas', 'Categories'),
        cat: 'more', kind: 'more', areas: rest.slice(i, i + MORE_ACROSS), col: 0 });
    }
    return families;
  }
  function areas() {
    var out = [];
    rows.forEach(function (r) { out = out.concat(r.areas || []); });
    return out;
  }
  // The name of the category a film is from, as its tile names it.
  function areaOf(f) { return names[f.pl + '/' + f.c] || ''; }

  function loadOverview(keep) {
    ask('', '&tiles=1', function (r) {
      if (!r || !r.ok) {
        if (!rows.length) message(t('home.films.noAnswer', 'Glasshouse does not answer.'), t('home.films.again', 'Try again'), function () { loadOverview(); });
        return;
      }
      // Back on the rows after a film: not under a wall, a film or the categories opened since, which it would close.
      if (keep && (view !== 'browse' || wall || menu)) { at.stale = true; return; }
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
    areas().forEach(function (r) { old[r.pl + '/' + r.cat] = r; });
    rows = [];
    names = {};
    if (overview.continuing && overview.continuing.length) {
      rows.push({ title: t('home.films.continue', 'Continue watching'), cat: 'continue', items: overview.continuing, more: false, col: 0 });
    }
    if (overview.favourites && overview.favourites.length) {
      rows.push({ title: t('home.films.favourites', 'Favourites'), cat: 'favourites', items: overview.favourites, more: false, col: 0 });
    }
    // The series the provider did not have before; those with new episodes are under "Recently added".
    (overview.first || []).forEach(function (pl) {
      rows.push(keep && old[pl + '/first'] || { title: t('home.series.first', 'New series'), pl: pl, cat: 'first', items: [], more: true, loading: false, col: 0 });
    });
    if (overview.episodes) {
      if (overview.episodes.length) rows.push({ title: t('home.series.episodes', 'New episodes of the favourites'), cat: 'episodes', items: overview.episodes, more: false, col: 0 });
    } else (overview.playlists || []).forEach(function (pl) {
      rows.push(keep && old[pl + '/new'] || { title: t('home.films.new', 'Recently added'), pl: pl, cat: 'new', items: [], more: true, loading: false, col: 0 });
    });
    var lines = /** @type {any[]} */ (areaLines(overview.categories.map(function (c) {
      var r = keep && old[c.pl + '/' + c.id];
      // Read anew since, its films stand elsewhere.
      if (!r || r.count !== c.count) r = categoryRow(c);
      names[c.pl + '/' + c.id] = r.title;
      return r;
    })));
    // One line of them leaves room for the newest below; more come last.
    if (lines.length === 1 && lines[0].few) {
      rows.splice(rows[0] && rows[0].cat === 'continue' ? 1 : 0, 0, lines[0]);
      // What is new before the favourites, which change less.
      rows = rows.filter(function (r) { return r.cat !== 'favourites'; }).concat(rows.filter(function (r) { return r.cat === 'favourites'; }));
    }
    else rows = rows.concat(lines);
    var top = 0;
    rows.forEach(function (r) {
      r.top = top;
      top += !r.areas ? POSTERS_H : r.few ? YEARS_H + 24 : r.kind === 'years' ? YEARS_H : MORE_H + (r.title ? TITLE_H : 0);
    });
    at.height = top;
    at.row = 0;
    at.onSearch = false;
    // The row in focus stays so, also where a row before it came or went.
    rows.forEach(function (/** @type {any} */ r, i) {
      if (!had || r.cat !== had.cat || r.pl !== had.pl || r.key !== had.key) return;
      at.row = i;
      r.col = Math.max(0, Math.min(had.col, (r.areas || r.items).length - 1));
    });
    wall = null;
    forgetDrawn();
    showBrowse();
  }

  function showBrowse() {
    show('browse');
    $('home').style.display = wall ? 'none' : '';
    $('wall').style.display = wall ? '' : 'none';
    $('query').style.display = wall && wall.search ? '' : 'none';
    $('hSort').style.display = wall && !wall.search ? '' : 'none';
    $('hints').style.display = wall && wall.search ? 'none' : '';
    if (wall) renderWall();
    else renderRows();
  }

  function readPage(r, page, then) {
    ask('/page', '&pl=' + encodeURIComponent(r.pl) + '&cat=' + encodeURIComponent(r.cat) + '&page=' + page, function (d) {
      then(d && d.ok && d.items || []);
      if (view === 'browse') { if (wall) renderWall(); else renderRows(); }
    });
  }
  // The newest, or the new series: one page.
  function need(r) {
    if (!r.more || r.loading) return;
    r.loading = true;
    readPage(r, 0, function (items) {
      r.loading = r.more = false;
      r.items = items;
    });
  }
  // A page of a category. One the server does not have leaves its places empty rather than being asked for again.
  function needPage(c, page) {
    if (c.asked[page] || page * PAGE >= c.count) return;
    c.asked[page] = true;
    c.waiting++;
    readPage(c, page, function (items) {
      c.waiting--;
      items.forEach(function (f, i) { if (page * PAGE + i < c.count) c.items[page * PAGE + i] = f; });
    });
  }
  // The first page not asked for yet, or -1.
  function unread(c) {
    for (var page = 0; page * PAGE < c.count; page++) if (!c.asked[page]) return page;
    return -1;
  }

  // An episode's number, "S2 E5" in English.
  function numberOf(ep) { return t('home.series.number', 'S{s} E{e}', { s: ep.s, e: ep.e }); }

  // from: the category it is from, named on the poster where films of several stand together.
  function filmTile(f, from) {
    var d = el('film');
    d.appendChild(el('name', f.n));
    // A poster gone from its server leaves the name under it.
    picture(d, f.p);
    if (from) d.appendChild(el('from', from));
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
  // What a drawn tile shows: it is drawn anew once this changes.
  function tileKey(j, f) {
    return j + '/' + f.pl + '/' + f.id + '/' + (f.pos || 0) + (f.seen ? 's' : '') + (f.ep ? 'e' + f.ep.id : '') + (f.fav ? 'f' : '');
  }
  // Draws into box what want holds ({ key: a function making the tile }) and takes out the rest; tiles that stay are not redrawn.
  function keepTiles(box, tiles, want) {
    Object.keys(want).forEach(function (k) { if (!tiles[k]) box.appendChild(tiles[k] = want[k]()); });
    Object.keys(tiles).forEach(function (k) {
      if (want[k]) return;
      box.removeChild(tiles[k]);
      delete tiles[k];
    });
  }

  var drawn = {};
  function renderRows() {
    var box = $('rows'), keep = {};
    var from = Math.min(rows[at.row] ? rows[at.row].top : 0, Math.max(0, at.height - ROWS_VIEW));
    rows.forEach(function (r, i) {
      if (r.top > from + ROWS_VIEW + 200 || r.top < from - POSTERS_H) return;
      var key = i + '/' + (r.pl || '') + '/' + r.cat, d = drawn[key];
      if (!d) {
        var node = el('row'), strip = el('strip');
        node.appendChild(el('h', r.title || ''));
        node.appendChild(strip);
        node.style.top = r.top + 'px';
        box.appendChild(node);
        d = drawn[key] = { node: node, strip: strip, tiles: {} };
      }
      keep[key] = true;
      d.node.className = 'row' + (r.areas ? ' ' + r.kind + (r.few ? ' few' : '') + (r.title ? '' : ' untitled') : '') + (i === at.row && !at.onSearch ? ' on' : '');
      if (r.areas) return drawAreas(d, r, i);
      if (!r.items.length) need(r);
      drawStrip(d, r, i);
    });
    Object.keys(drawn).forEach(function (k) {
      if (keep[k]) return;
      box.removeChild(drawn[k].node);
      delete drawn[k];
    });
    box.style.webkitTransform = box.style.transform = 'translateY(' + -from + 'px)';
    $('find').className = at.onSearch ? 'on' : '';
    renderHead();
  }
  function forgetDrawn() {
    Object.keys(drawn).forEach(function (k) { $('rows').removeChild(drawn[k].node); });
    drawn = {};
  }

  function drawStrip(d, r, i) {
    var on = i === at.row && !at.onSearch, left = Math.max(0, Math.min(r.col - 2, r.items.length - ACROSS)), want = {}, focus = '';
    r.items.slice(0, left + ACROSS + 3).forEach(function (f, j) {
      if (j < left - 2) return;
      var key = tileKey(j, f);
      if (on && j === r.col) focus = key;
      want[key] = function () {
        var tile = filmTile(f, areaOf(f));
        tile.style.left = j * FILM_W + 'px';
        point(tile, i, j, openFilm);
        return tile;
      };
    });
    keepTiles(d.strip, d.tiles, want);
    Object.keys(d.tiles).forEach(function (k) { d.tiles[k].className = 'film' + (k === focus ? ' on' : ''); });
    d.strip.style.webkitTransform = d.strip.style.transform = 'translateX(' + -left * FILM_W + 'px)';
  }

  function areaLeft(r, j) { return r.few ? j * 293 : r.kind === 'years' ? 220 + j * 306 : j * 350; }
  function acrossOf(r) { return r.few ? FEW_ACROSS : r.kind === 'years' ? YEARS_ACROSS : MORE_ACROSS; }
  function drawAreas(d, r, i) {
    // More years than the line holds: those around the focus.
    var left = r.kind === 'years' ? Math.max(0, Math.min(r.col - 2, r.areas.length - acrossOf(r))) : 0, want = {};
    r.areas.forEach(function (c, j) {
      if (j < left || j >= left + acrossOf(r)) return;
      // Two posters of each, once its films are read.
      if (r.kind === 'years') needPage(c, 0);
      want[j + '/' + left + '/' + (c.items[0] ? 1 : 0)] = function () {
        var a = el('area');
        if (r.kind === 'years') {
          c.items.slice(0, 2).forEach(function (f) { var p = el('peek'); picture(p, f.p); a.appendChild(p); });
          a.appendChild(el('veil'));
        }
        a.appendChild(el('label', c.label));
        a.appendChild(el('count', r.kind === 'years' ? countText(c.count) : String(c.count)));
        a.style.left = areaLeft(r, j - left) + 'px';
        point(a, i, j, openArea);
        return a;
      };
    });
    keepTiles(d.strip, d.tiles, want);
    Object.keys(d.tiles).forEach(function (k) { d.tiles[k].className = 'area' + (i === at.row && !at.onSearch && parseInt(k, 10) === r.col ? ' on' : ''); });
  }
  function countText(n) { return SERIES ? t('home.series.count', '{n} series', { n: n }) : t('home.films.count', '{n} films', { n: n }); }

  // The Magic Remote's pointer: over a tile focuses it, a click opens it.
  function point(tile, i, j, open) {
    tile.onclick = function () { if (menu) return; at.onSearch = false; at.row = i; rows[i].col = j; renderRows(); open(); };
    tile.onmousemove = function () {
      var r = rows[i];
      // Another row can scroll the page under the pointer, so only a click goes there.
      if (menu || i !== at.row || !r || r.col === j) return;
      r.col = j;
      renderRows();
    };
  }

  function focused() {
    if (wall) return wall.items[wall.at] || null;
    var r = rows[at.row];
    return r && r.items && !at.onSearch && r.items[r.col] || null;
  }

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
    var f = focused(), r = rows[at.row], area = !at.onSearch && r && r.areas && r.areas[r.col];
    $('title').textContent = f ? f.n : area ? area.title : SAY.title;
    $('sub').textContent = f ? factsOf(f) : area ? countText(area.count) : '';
  }

  function browseKey(k) {
    if (wall) return wallKey(k);
    var r = rows[at.row], list = r && (r.areas || r.items);
    if (k === KEY.back || k === KEY.esc) {
      if (at.row > 0 || at.onSearch) { at.row = 0; at.onSearch = false; return renderRows(); }
      return leave();
    }
    if (k === KEY.blue) return openSearch();
    if (k === KEY.green) return openMenu();
    if (k === KEY.yellow) return toggleFavourite(focused());
    if (at.onSearch) {
      if (k === KEY.ok) return openSearch();
      if (k === KEY.down) { at.onSearch = false; renderRows(); }
      return;
    }
    if (!r) return;
    if (k === KEY.left) {
      if (r.col > 0) r.col--;
      else return openMenu();
    } else if (k === KEY.right) { if (r.col < list.length - 1) r.col++; }
    else if (k === KEY.up) { if (at.row > 0) goToLine(at.row - 1); else at.onSearch = true; }
    else if (k === KEY.down) { if (at.row < rows.length - 1) goToLine(at.row + 1); }
    else if (k === KEY.chUp) goToLine(0);
    else if (k === KEY.chDown) goToLine(firstAreas());
    else if (k === KEY.ok || k === KEY.play) return r.areas ? openArea() : openFilm();
    else return;
    renderRows();
  }
  function firstAreas() {
    for (var i = 0; i < rows.length; i++) if (rows[i].areas) return i;
    return rows.length - 1;
  }
  // From one line of categories to another the focus goes to the one nearest above or below.
  function goToLine(i) {
    var was = rows[at.row], r = rows[i], best = 0;
    at.row = i;
    if (!was || was === r || !was.areas || !r.areas) return;
    r.areas.forEach(function (c, j) { if (Math.abs(areaLeft(r, j) - areaLeft(was, was.col)) < Math.abs(areaLeft(r, best) - areaLeft(was, was.col))) best = j; });
    r.col = best;
  }

  // Yellow: a favourite, or no longer one; the rows are read again for its own.
  function toggleFavourite(f) {
    if (!f) return;
    var on = !f.fav;
    function mark(v) {
      eachCopy(f, function (x) { x.fav = v; });
      if (view === 'browse') { if (wall) renderWall(); else renderRows(); }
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

  // ---------------------------------------------------------------- the wall

  /*
   * wall: one category's films, or a search's, as a wall of posters under the
   * film in focus: { row: the category, items, at, top: the first line in
   * view, sort, search, gen, tiles, onLetters: the letter bar has the focus }.
   * A category comes by name; for another order all of it is read and sorted here.
   */
  function openArea(c) {
    var r = rows[at.row];
    c = c || r && r.areas && r.areas[r.col];
    if (!c) return;
    // Its tile is in focus again on the way back, wherever the wall was opened from.
    rows.forEach(function (line, i) {
      var j = (line.areas || []).indexOf(c);
      if (j !== -1) { at.row = i; at.onSearch = false; line.col = j; }
    });
    openWall({ row: c, items: c.items, at: 0, top: 0, sort: 0 });
  }
  function openWall(w) {
    clearWall();
    wall = w;
    wall.tiles = {};
    showBrowse();
  }
  function clearWall() {
    clearTimeout(aboutTimer);
    $('wallTiles').textContent = '';
    wall = null;
  }
  function closeWall() {
    clearWall();
    showBrowse();
    refreshStale();
  }

  function sorts() {
    return [t('home.films.sortName', 'A to Z'), t('home.films.sortNew', 'newest first'), t('home.films.sortRating', 'best rated first'), t('home.films.sortYear', 'by year')];
  }
  // null: as the server has them.
  var SORT = [null,
    function (a, b) { return (b.a || 0) - (a.a || 0); },
    function (a, b) { return (b.r || 0) - (a.r || 0); },
    function (a, b) { return (b.y || 0) - (a.y || 0); }];
  function changeSort() {
    wall.sort = (wall.sort + 1) % SORT.length;
    sortWall(wall);
  }
  function sortWall(w) {
    var r = w.row;
    if (wall !== w) return;
    w.at = w.top = 0;
    w.onLetters = false;
    w.sorting = !!SORT[w.sort];
    w.items = w.sorting ? [] : r.items;
    renderWall();
  }
  // Reads on, two pages at a time, until the category can be sorted.
  function readOn(w) {
    var page;
    while (w.row.waiting < 2 && (page = unread(w.row)) !== -1) needPage(w.row, page);
    if (w.row.waiting) return;
    w.sorting = false;
    w.items = w.row.items.filter(Boolean).sort(SORT[w.sort]);
  }

  function renderWall() {
    var w = wall, want = {}, line = Math.floor(w.at / COLUMNS), typing = document.activeElement === $('query'), focus = '';
    if (w.sorting) readOn(w);
    if (line < w.top) w.top = line;
    if (line > w.top + LINES - 1) w.top = line - LINES + 1;
    var from = Math.max(0, w.top - 1) * COLUMNS, to = Math.min(w.items.length, (w.top + LINES + 1) * COLUMNS);
    if (w.row && !w.sort) {
      needPage(w.row, Math.floor(from / PAGE));
      needPage(w.row, Math.floor((to + COLUMNS) / PAGE));
    }
    for (var n = from; n < to; n++) place(n);
    function place(j) {
      var f = w.items[j], key = f ? tileKey(j, f) : j + '/empty';
      if (j === w.at && !typing && !w.onLetters) focus = key;
      want[key] = function () {
        var tile = f ? filmTile(f, w.search ? areaOf(f) : '') : el('film');
        tile.style.left = j % COLUMNS * WALL_W + 'px';
        tile.style.top = Math.floor(j / COLUMNS) * WALL_H + 'px';
        tile.onclick = function () { if (menu) return; w.at = j; w.onLetters = false; $('query').blur(); renderWall(); openFilm(); };
        tile.onmousemove = function () {
          if (menu || w.onLetters || w.at === j || document.activeElement === $('query')) return;
          w.at = j;
          renderWall();
        };
        return tile;
      };
    }
    var box = $('wallTiles');
    keepTiles(box, w.tiles, want);
    Object.keys(w.tiles).forEach(function (k) { w.tiles[k].className = 'film' + (k === focus ? ' on' : ''); });
    box.style.webkitTransform = box.style.transform = 'translateY(' + -w.top * WALL_H + 'px)';
    $('wall').className = w.search ? 'searching' : '';
    renderWallTitle();
    renderLetters();
    renderAbout();
  }

  /*
   * The letter bar right of a category by name: each letter's first film. In
   * focus (Right from the last column), Up and Down go from letter to letter
   * and the wall follows.
   */
  var LETTERS = '#abcdefghijklmnopqrstuvwxyz'.split('');
  function lettersOf(w) { return w.row && !w.sort && w.row.letters && w.row.count > COLUMNS * LINES ? w.row.letters : null; }
  // The letter the film in focus stands under.
  function letterAt(w, starts) {
    var found = -1;
    LETTERS.forEach(function (c, i) { if (starts[c] <= w.at) found = i; });
    return found;
  }
  function renderLetters() {
    var box = $('letters'), starts = lettersOf(wall), now = starts ? letterAt(wall, starts) : -1;
    box.textContent = '';
    box.className = wall.onLetters ? 'on' : '';
    if (!starts) return;
    LETTERS.forEach(function (c, i) {
      var d = el('letter' + (i === now ? ' at' : starts[c] === undefined ? ' none' : ''), c.toUpperCase());
      d.onclick = function () { if (!menu && starts[c] !== undefined) { goToFilm(starts[c]); renderWall(); } };
      box.appendChild(d);
    });
  }
  function goToFilm(i) {
    wall.at = i;
    wall.top = Math.max(0, Math.min(Math.floor(i / COLUMNS), Math.floor((wall.items.length - 1) / COLUMNS) - LINES + 1));
  }
  function letterKey(k) {
    var starts = lettersOf(wall), by = k === KEY.up ? -1 : 1, i = letterAt(wall, starts);
    if (k === KEY.up || k === KEY.down) {
      for (i += by; LETTERS[i] && starts[LETTERS[i]] === undefined;) i += by;
      if (LETTERS[i]) goToFilm(starts[LETTERS[i]]);
    } else if (k === KEY.left || k === KEY.ok || k === KEY.back || k === KEY.esc) wall.onLetters = false;
    else return false;
    renderWall();
    return true;
  }
  function renderWallTitle() {
    var w = wall, all = areas(), next = w.row && all[all.indexOf(w.row) + 1];
    $('wName').textContent = w.search ? w.note || '' : w.row.title;
    $('wCount').textContent = w.search ? '' : countText(w.row.count) + ', ' + (w.sorting ? t('home.films.sorting', 'sorting…') : sorts()[w.sort]);
    $('wNext').textContent = next ? t('home.films.nextCategory', 'CH−  {name}', { name: next.title }) : '';
  }

  /*
   * The film in focus, over the wall: what its tile knows at once, its
   * description from the list where the provider puts one there. The rest is
   * asked of the provider, once the focus has rested on it, as each film is a
   * request of its own. Not while a search is typed: the server drops the
   * older of two requests, so it would end the search.
   */
  var aboutTimer = null, abouts = {}, aboutKeys = [];
  function renderAbout() {
    var f = focused(), key = f && f.pl + '/' + f.id, info = key && abouts[key];
    clearTimeout(aboutTimer);
    $('wTitle').textContent = f ? f.n : '';
    $('wFacts').textContent = f ? factsOf(f, info) : '';
    $('wPlot').textContent = f ? info && info.plot || f.d || '' : '';
    var src = info && info.backdrop || '';
    if ($('wBack').src !== src) {
      $('wBack').src = src;
      $('wBack').textContent = '';
      picture($('wBack'), src);
    }
    if (!f || info || document.activeElement === $('query') || (SERIES && f.d)) return;
    aboutTimer = setTimeout(function () {
      if (view !== 'browse' || !wall || focused() !== f) return;
      ask(SERIES ? '/episodes' : '/info', '&pl=' + encodeURIComponent(f.pl) + '&id=' + encodeURIComponent(f.id), function (r) {
        if (!r || !r.ok) return;
        if (!abouts[key]) aboutKeys.push(key);
        abouts[key] = r.info || {};
        if (aboutKeys.length > ABOUTS_KEPT) delete abouts[aboutKeys.shift()];
        if (view === 'browse' && wall && focused() === f) renderAbout();
      });
    }, ABOUT_MS);
  }

  // Held, Up and Down move on by more lines at a time: a category can have hundreds.
  var held = { key: 0, at: 0, times: 0 };
  function heldLines(k) {
    var now = Date.now();
    held.times = held.key === k && now - held.at < 250 ? held.times + 1 : 0;
    held.key = k;
    held.at = now;
    return held.times > 25 ? 5 : held.times > 10 ? 2 : 1;
  }
  function wallKey(k) {
    var w = wall, last = w.items.length - 1, all, i;
    if (w.onLetters && letterKey(k)) return;
    if (k === KEY.back || k === KEY.esc) return closeWall();
    if (k === KEY.blue) return openSearch();
    if (k === KEY.yellow) return toggleFavourite(focused());
    if (!w.search) {
      if (k === KEY.green) return openMenu();
      if (k === KEY.red) return changeSort();
      if (k === KEY.chUp || k === KEY.chDown) {
        all = areas();
        i = all.indexOf(w.row) + (k === KEY.chDown ? 1 : -1);
        if (all[i]) openArea(all[i]);
        return;
      }
    }
    if (k === KEY.left) {
      if (w.at % COLUMNS) w.at--;
      else if (!w.search) return openMenu();
    } else if (k === KEY.right) {
      if (w.at % COLUMNS < COLUMNS - 1 && w.at < last) w.at++;
      else if (lettersOf(w)) w.onLetters = true;
    } else if (k === KEY.up) {
      if (w.at < COLUMNS) { if (w.search) { $('query').focus(); renderWall(); } return; }
      w.at = Math.max(w.at % COLUMNS, w.at - COLUMNS * heldLines(k));
    } else if (k === KEY.down) {
      // To the last line from the one above it, also where that is shorter.
      if (Math.floor(w.at / COLUMNS) < Math.floor(last / COLUMNS)) w.at = Math.min(last, w.at + COLUMNS * heldLines(k));
    } else if (k === KEY.ok || k === KEY.play) return openFilm();
    else return;
    renderWall();
  }

  // ---------------------------------------------------------------- categories

  function openMenu() {
    var all = areas();
    if (!all.length) return;
    var r = rows[at.row];
    menu = { at: Math.max(0, all.indexOf(wall ? wall.row : r.areas && r.areas[r.col])) };
    $('menu').className = 'show';
    renderMenu();
  }
  function closeMenu() { menu = null; $('menu').className = ''; }
  function renderMenu() {
    var box = $('menuList'), all = areas(), top = Math.max(0, Math.min(menu.at - 5, all.length - 12));
    box.textContent = '';
    all.slice(top, top + 12).forEach(function (r, n) {
      var d = el('mi' + (top + n === menu.at ? ' on' : ''), r.title);
      d.onclick = function () { pickArea(top + n); };
      box.appendChild(d);
    });
  }
  function pickArea(i) { var c = areas()[i]; closeMenu(); openArea(c); }
  function menuKey(k) {
    var last = areas().length - 1;
    if (k === KEY.up) menu.at = Math.max(0, menu.at - 1);
    else if (k === KEY.down) menu.at = Math.min(last, menu.at + 1);
    else if (k === KEY.chUp) menu.at = Math.max(0, menu.at - 10);
    else if (k === KEY.chDown) menu.at = Math.min(last, menu.at + 10);
    else if (k === KEY.ok) return pickArea(menu.at);
    else if (k === KEY.right || k === KEY.green || k === KEY.esc || k === KEY.back) return closeMenu();
    else return;
    renderMenu();
  }

  // ---------------------------------------------------------------- search

  // Over every category shown: each film found names the one it is from.
  var searchGen = 0, searchTimer = null;
  function openSearch() {
    if (!wall || !wall.search) {
      $('query').value = '';
      openWall({ search: true, gen: ++searchGen, items: [], at: 0, top: 0, sort: 0, note: SAY.searchAll });
    }
    $('query').focus();
    renderWall();
  }
  function runSearch() {
    var q = $('query').value.replace(/^\s+|\s+$/g, ''), w = wall, gen, films = [], total = 0, left;
    if (!w || !w.search || q.length < 2) return;
    clearTimeout(aboutTimer);
    gen = w.gen = ++searchGen;
    left = overview.playlists.slice();
    (function next() {
      var pl = left.shift();
      if (!pl) return done();
      ask('/search', '&pl=' + encodeURIComponent(pl) + '&q=' + encodeURIComponent(q), function (r) {
        if (wall !== w || w.gen !== gen) return;
        films = films.concat(r && r.ok && r.items || []);
        total += r && r.ok && r.total || 0;
        next();
      });
    })();
    function done() {
      w.items = films;
      w.at = w.top = 0;
      w.note = !films.length ? SAY.nothing : total > films.length ? t('home.films.firstOf', 'The first {n} of {total}', { n: films.length, total: total }) : countText(total);
      if (view === 'browse') renderWall();
    }
  }
  function queryKey(ev, k) {
    if (k === KEY.ok || k === KEY.down) {
      clearTimeout(searchTimer);
      if (k === KEY.ok) runSearch();
      $('query').blur();
      renderWall();
    } else if (k === KEY.back || k === KEY.esc) {
      $('query').blur();
      if (!wall.items.length) closeWall();
      else renderWall();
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
    if (!at.stale || wall) return;
    at.stale = false;
    loadOverview(true);
  }
  // The same film in every row it is drawn in.
  function eachCopy(f, fn) {
    fn(f);
    rows.concat(areas(), wall ? [wall] : []).forEach(function (r) {
      (r.items || []).forEach(function (x) { if (x !== f && x.id === f.id && x.pl === f.pl) fn(x); });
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
    if (view === 'browse' && wall && wall.search && document.activeElement === $('query')) return queryKey(ev, k);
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
  $('find').onclick = function () { if (!menu) openSearch(); };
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
  /** @type {any} */ (window).TVWebFilms = { state: function () { return { view: view, row: at.row, onSearch: !!at.onSearch, rows: rows, wall: wall, menu: menu, play: play, series: series, following: following }; } };
})();
