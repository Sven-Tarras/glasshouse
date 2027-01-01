/*
 * lib/iptv-films.js - an Xtream account's films and series as the pages ask
 * for them: switched on, their categories, search, favourites, details and
 * addresses. This fork's own, apart from lib/iptv.js so a new release merges
 * with few conflicts; lib/iptv.js runs the jobs that read the lists
 * (lib/iptv-vod-job) and hands over what this uses of it through init. The
 * settings, queue and pointers are asked for each time, as it replaces them.
 */
var path = require('path');
var vod = require('./iptv-vod');
var timeshift = require('./iptv-timeshift');

// The job types that read an account's films and series, each with its own pointer, state and switch.
var KINDS = ['vod', 'series'];

var config = null;
var cache = null;
var current = null;
var queue = null;
var running = null;
var plDir = null;
var playlist = null;
var saveConfig = null;
var enqueue = null;
var interactive = null;
var changed = null;
var makeRoomFor = null;
var stopped = null;
var str = null;

function init(opts) {
  config = opts.config;
  cache = opts.cache;
  current = opts.current;
  queue = opts.queue;
  running = opts.running;
  plDir = opts.plDir;
  playlist = opts.playlist;
  saveConfig = opts.saveConfig;
  enqueue = opts.enqueue;
  interactive = opts.interactive;
  changed = opts.changed;
  makeRoomFor = opts.makeRoomFor;
  stopped = opts.stopped;
  str = opts.str;
}

/*
 * Films and series (lib/iptv-vod): read from an Xtream account once the owner
 * asks for them, on the IPTV tab or on their page, then daily with the
 * playlist. kind: 'vod' (films) or 'series'.
 */
function isVod(type) { return KINDS.indexOf(type) !== -1; }
function vodOn(kind) { return !!(config()[kind] && config()[kind].on); }
function vodWanted(kind, p) { return vodOn(kind) && p.kind === 'xtream'; }
function vodChoices(kind, id) { return config()[kind] && config()[kind].hidden && config()[kind].hidden[id] || null; }
// Categories left out of "Recently added" alone: { id: true }.
function vodNotNew(kind, id) { return config()[kind] && config()[kind].notNew && config()[kind].notNew[id] || {}; }

/*
 * tiles: for the film page, with those to continue; else for the
 * dashboard, with the hidden categories too. state: off, none (no Xtream
 * account), loading, ready or failed (error, a code).
 */
function vodOverview(kind, tiles) {
  if (!isVod(kind)) kind = 'vod';
  var sources = config().playlists.filter(function (p) { return p.kind === 'xtream'; });
  var out = /** @type {any} */ ({ ok: true, on: vodOn(kind), state: !sources.length ? 'none' : !vodOn(kind) ? 'off' : 'loading', total: 0, at: null, categories: [] });
  if (out.state !== 'loading') return out;
  var failed = null, reading = false;
  sources.forEach(function (p) {
    var index = cache()[kind][p.id];
    if (index) {
      out.state = 'ready';
      out.total += index.total;
      out.at = Math.max(out.at || 0, index.at);
      index.cats.forEach(function (c) {
        var hidden = vod.isHidden(c, vodChoices(kind, p.id));
        if (tiles && hidden) return;
        var cat = /** @type {any} */ ({ pl: p.id, id: c.id, name: c.name, count: c.count });
        if (tiles && c.letters) cat.letters = c.letters;
        if (hidden) cat.hidden = true;
        if (!tiles && vodNotNew(kind, p.id)[c.id]) cat.notNew = true;
        out.categories.push(cat);
      });
    }
    if (p.state && p.state[kind] && p.state[kind].error) failed = p.state[kind].error.code;
    var bg = running.background;
    if ((bg && bg.job.type === kind && bg.job.pl === p.id) || queue().some(function (q) { return q.type === kind && q.pl === p.id; })) reading = true;
  });
  out.reading = reading;
  if (out.state === 'loading' && failed && !reading) { out.state = 'failed'; out.error = failed; }
  if (tiles) {
    out.playlists = sources.filter(function (p) { return !!cache()[kind][p.id]; }).map(function (p) { return p.id; });
    out.continuing = vod.continuing(kind, function (id) { return !!playlist(id); });
    out.favourites = vod.favouriteTiles(kind, function (id) { return !!playlist(id); });
    // With favourite series, only their new episodes are news: among thousands of series the rest hides them.
    if (kind === 'series' && out.favourites.length) out.episodes = vod.favouriteNews(kind, function (id) { return !!playlist(id); });
    // The accounts with a "New series" row: none before a list has been read that tells them, or with their categories hidden.
    if (kind === 'series') out.first = out.playlists.filter(function (id) { return (vodPage(kind, id, 'first', 0).items || []).length > 0; });
  } else out.favourites = vod.favouriteTiles(kind, function (id) { return !!playlist(id); }, true).map(vodRow);
  return out;
}

/*
 * { kind, on }, or { kind, pl, id, hidden } for a category (id '*': every one
 * of the account's), or { kind, pl, id, notNew } to leave one out of
 * "Recently added" while its row stays.
 */
function setVod(body) {
  var kind = body && isVod(body.kind) ? body.kind : 'vod';
  var before = config()[kind], next = { on: vodOn(kind), hidden: {}, notNew: {} };
  ['hidden', 'notNew'].forEach(function (what) {
    Object.keys(before && before[what] || {}).forEach(function (pl) { if (playlist(pl)) next[what][pl] = before[what][pl]; });
  });
  var turnedOn = false;
  if (body && typeof body.on === 'boolean') {
    turnedOn = body.on;
    next.on = body.on;
  } else if (body && typeof body.hidden === 'boolean' && playlist(body.pl) && cache()[kind][body.pl]) {
    var ids = cache()[kind][body.pl].cats.map(function (c) { return c.id; });
    if (body.id !== '*') ids = ids.filter(function (id) { return id === String(body.id); });
    if (!ids.length) return { ok: false, error: 'category' };
    var choices = {}, had = next.hidden[body.pl] || {};
    Object.keys(had).forEach(function (id) { choices[id] = had[id]; });
    ids.forEach(function (id) { choices[id] = body.hidden; });
    next.hidden[body.pl] = choices;
  } else if (body && typeof body.notNew === 'boolean' && playlist(body.pl) && cache()[kind][body.pl]) {
    if (!cache()[kind][body.pl].cats.some(function (c) { return c.id === String(body.id); })) return { ok: false, error: 'category' };
    var left = {}, was = next.notNew[body.pl] || {};
    Object.keys(was).forEach(function (id) { left[id] = true; });
    if (body.notNew) left[String(body.id)] = true;
    else delete left[String(body.id)];
    next.notNew[body.pl] = left;
  } else return { ok: false, error: 'on' };
  config()[kind] = next;
  try { saveConfig(); } catch (e) { config()[kind] = before; return { ok: false, error: 'save' }; }
  if (turnedOn) {
    config().playlists.forEach(function (p) {
      if (vodWanted(kind, p) && !p.loginRefused) enqueue(kind, p.id, true);
    });
  }
  changed();
  return vodOverview(kind, false);
}

// As the dashboard lists it: without the poster, whose address names the provider's servers.
function vodRow(f) {
  var row = /** @type {any} */ ({ pl: f.pl, id: f.id, n: f.n, c: f.c });
  ['y', 'fav', 'gone'].forEach(function (k) { if (f[k]) row[k] = f[k]; });
  return row;
}

// { kind, pl, id, on }: a film or series put with the favourites, or taken off.
function setVodFavourite(body, cb) {
  var kind = body && body.kind, id = String(body && body.id);
  if (!body || !vodDir(kind, body.pl) || !/^\d{1,12}$/.test(id) || typeof body.on !== 'boolean') return cb({ ok: false, error: 'film' });
  if (!body.on) return done(vod.setFavourite(kind, body.pl, id, null));
  interactive('vodtile', body.pl, { kind: kind, id: id }, function (err, tile) {
    if (err) return cb({ ok: false, error: err.code });
    done(vod.setFavourite(kind, body.pl, id, tile));
  });
  function done(r) {
    if (r.ok) changed();
    cb(r);
  }
}

function vodDir(kind, id) { var cur = current()[id]; return isVod(kind) && playlist(id) && cur && cur[kind] && vodOn(kind) ? path.join(plDir(id), cur[kind]) : null; }

function vodPage(kind, id, cat, n, rows) {
  var d = vodDir(kind, id);
  if (!d) return { ok: false, error: 'no-films' };
  var r = vod.page(kind, d, cache()[kind][id], vodChoices(kind, id), vodNotNew(kind, id), id, cat, n);
  if (r.ok && rows) r.items = r.items.map(vodRow);
  return r;
}

// rows: for the dashboard, over every category, hidden ones too; cat: over that one alone.
function vodSearch(kind, id, q, rows, cat, cb) {
  if (!vodDir(kind, id)) return cb({ ok: false, error: 'no-films' });
  q = str(q, 80);
  if (!q) return cb({ ok: true, total: 0, items: [] });
  interactive('vodsearch', id, { kind: kind, q: q, cat: cat, hidden: rows ? [] : vod.hiddenIds(cache()[kind][id], vodChoices(kind, id)) }, function (err, doc) {
    if (err) return cb({ ok: false, error: err.code });
    var items = vod.withPlaylist(kind, doc.items, id);
    cb({ ok: true, total: doc.total, items: rows ? items.map(vodRow) : items });
  });
}

function vodInfo(id, film, cb) {
  if (!vodDir('vod', id) || !/^\d{1,12}$/.test(film)) return cb({ ok: false, error: 'no-films' });
  interactive('vodinfo', id, { id: film }, function (err, doc) {
    if (err) return cb({ ok: false, error: err.code });
    cb({ ok: true, info: doc });
  });
}

// A series: { info, seasons, last, eps }, with how far each episode was watched.
function seriesInfo(id, series, cb) {
  if (!vodDir('series', id) || !/^\d{1,12}$/.test(series)) return cb({ ok: false, error: 'no-films' });
  interactive('seriesinfo', id, { id: series }, function (err, doc) {
    if (err) return cb({ ok: false, error: err.code });
    var at = vod.seriesProgress(id, series);
    cb({ ok: true, info: doc.info, seasons: doc.seasons, last: at.last, eps: at.eps, done: at.done });
  });
}

/*
 * A film's or an episode's address, for the TV's own player, which reads the file itself and
 * seeks in it. It may open a connection beside the one it reads from as it
 * seeks, so every channel relayed from the account is closed first.
 */
function vodPlay(kind, id, film, ext) {
  var p = playlist(id);
  if (!p || !isVod(kind) || !vodWanted(kind, p) || !/^\d{1,12}$/.test(film) || !/^[a-z0-9]{2,5}$/.test(ext)) return null;
  stopped();
  timeshift.release(id + ':vod');
  makeRoomFor(id, 'vod', 1);
  var at = kind === 'vod' && vod.progressOf(id, film);
  return { url: p.server + (kind === 'series' ? '/series/' : '/movie/') + encodeURIComponent(p.user) + '/' + encodeURIComponent(p.pass) + '/' + film + '.' + ext, pos: at && at.pos || 0 };
}

module.exports = {
  KINDS: KINDS,
  init: init,
  isVod: isVod,
  vodWanted: vodWanted,
  vodOverview: vodOverview,
  setVod: setVod,
  setVodFavourite: setVodFavourite,
  vodPage: vodPage,
  vodSearch: vodSearch,
  vodInfo: vodInfo,
  seriesInfo: seriesInfo,
  vodPlay: vodPlay
};
