/*
 * lib/iptv-vod.js - the films and series of an Xtream account, for the film
 * page
 *
 * lib/iptv runs the jobs that read them (lib/iptv-vod-job) and keeps their
 * files with the playlist's; this reads what they published, holds which
 * categories the owner hides, and how far each film (vod-progress.json) and
 * each series' episodes (series-progress.json) were watched, and the
 * owner's favourites (vod-favourites.json).
 *
 * Strict ES5: runs on node 0.12.
 */
var fs = require('fs');
var path = require('path');

var PROGRESS_KEEP = 200;
var CONTINUE_MAX = 30;
var NEW_SHOWN = 60;
// Under this a film was only looked into; within the last part of it, the credits, it was watched to its end.
var STARTED_S = 60;
var ENDED_SHARE = 0.95;
var FILE_MAX = 512 * 1024;
var SERIES_KEEP = 100;
var EPISODES_KEEP = 1500;
var FAVOURITES_MAX = 300;
// A favourite changed this lately leads "Recently added".
var NEWS_S = 14 * 86400;
var PROGRESS_FILE_MAX = 6 * 1024 * 1024;
// An episode's place once watched to its end.
var SEEN = -1;
// Hidden until the owner shows them: categories for adults.
var ADULT = /(^|[^a-z])(xxx|adults?|porno?|erotik|erotic|erwachsene|for adults|18\s*\+|\+\s*18)([^a-z]|$)/i;

var files = { vod: '', series: '', favourites: '' };
var nowMs = Date.now;
var loaded = {};
var favs = null;

function init(opts) {
  files = { vod: opts.file, series: opts.seriesFile, favourites: opts.favouritesFile };
  if (opts.nowMs) nowMs = opts.nowMs;
  loaded = {};
  favs = null;
}

function readJson(f, max) {
  try {
    if (fs.statSync(f).size > (max || FILE_MAX)) return null;
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch (e) { return null; }
}

// What was watched of a kind ('vod' or 'series'), by playlist and id.
function watched(kind) {
  if (loaded[kind]) return loaded[kind];
  var d = readJson(files[kind], PROGRESS_FILE_MAX), held = d && d[kind === 'series' ? 'series' : 'films'];
  loaded[kind] = held && typeof held === 'object' ? held : {};
  return loaded[kind];
}
function films() { return watched('vod'); }

function write(file, doc) {
  fs.writeFileSync(file + '.tmp', JSON.stringify(doc), { encoding: 'utf8', mode: 384 });
  fs.renameSync(file + '.tmp', file);
}

function save(kind) {
  var all = watched(kind), keys = Object.keys(all), most = kind === 'series' ? SERIES_KEEP : PROGRESS_KEEP, file = files[kind];
  if (keys.length > most) {
    keys.sort(function (a, b) { return all[b].at - all[a].at; }).slice(most).forEach(function (k) { delete all[k]; });
  }
  try {
    write(file, kind === 'series' ? { series: all } : { films: all });
    return true;
  } catch (e) {
    console.error('iptv: could not save where a film was left: ' + (e.code || e.message));
    return false;
  }
}

function clean(v, max) { return typeof v === 'string' ? v.replace(/[\u0000-\u001f]/g, '').slice(0, max) : ''; }

/*
 * Where a film was left: { pl, film, pos, dur } in seconds. Kept with what a
 * tile shows, so "Continue watching" outlasts a refresh of the list. forget
 * takes it off again.
 */
function setProgress(body) {
  if (body && body.series) return setEpisode(body);
  var f = body && body.film, pos = Math.floor(+(body && body.pos)), dur = Math.floor(+(body && body.dur) || 0);
  if (!body || !/^p[0-9a-f]{6,12}$/.test(String(body.pl)) || !f || !/^\d{1,12}$/.test(String(f.id))) return { ok: false, error: 'film' };
  var at = body.pl + ':' + f.id, all = films();
  if (body.forget === true) {
    delete all[at];
    return save('vod') ? { ok: true } : { ok: false, error: 'save' };
  }
  if (!(pos >= 0) || pos > 864000 || !(dur >= 0) || dur > 864000) return { ok: false, error: 'pos' };
  var ended = dur > 0 && pos >= dur * ENDED_SHARE;
  if (pos < STARTED_S && !all[at]) return { ok: true, kept: false };
  var kept = /** @type {any} */ ({ id: String(f.id), pl: body.pl, n: clean(f.n, 120), c: clean(f.c, 20), x: /^[a-z0-9]{2,5}$/.test(String(f.x)) ? f.x : 'mp4',
    pos: ended ? 0 : pos, dur: dur, at: nowMs() });
  if (ended) kept.seen = true;
  keepTile(kept, f);
  all[at] = kept;
  return save('vod') ? { ok: true, kept: true } : { ok: false, error: 'save' };
}

function keepTile(kept, f) {
  if (+f.y > 1880 && +f.y < 2100) kept.y = +f.y;
  if (+f.r > 0 && +f.r <= 10) kept.r = +f.r;
  if (/^https?:\/\/[^\s"'<>\\]{1,400}$/i.test(String(f.p))) kept.p = f.p;
}

/*
 * Where a series' episode was left: { pl, series, episode: { id, s: season,
 * e: number }, pos, dur, next: the episode after it, if any }. An episode
 * finished puts the next one up to be continued. seen (true or false) marks
 * one without playing it, and forget takes the series off "Continue watching"
 * but keeps its ticks. newest: it is the series' latest episode, so that once
 * watched the series is no news until it changes again (caughtUp).
 *
 * Kept as { ...tile, last: the episode to go on with, eps: { id: [pos, dur] },
 * done: when its latest episode was watched (s) }.
 */
function setEpisode(body) {
  var f = body.series, all = watched('series'), pos = Math.floor(+body.pos), dur = Math.floor(+body.dur || 0);
  if (!/^p[0-9a-f]{6,12}$/.test(String(body.pl)) || !f || !/^\d{1,12}$/.test(String(f.id))) return { ok: false, error: 'series' };
  var at = body.pl + ':' + f.id, had = all[at];
  function done() { return save('series') ? { ok: true, kept: true } : { ok: false, error: 'save' }; }
  if (body.forget === true) {
    if (!had) return { ok: true };
    delete had.last;
    return done();
  }
  var ep = episodeOf(body.episode), next = episodeOf(body.next), marking = typeof body.seen === 'boolean';
  if (!ep) return { ok: false, error: 'episode' };
  if (!(dur >= 0) || dur > 864000 || (!marking && (!(pos >= 0) || pos > 864000))) return { ok: false, error: 'pos' };
  var ended = marking ? body.seen : dur > 0 && pos >= dur * ENDED_SHARE;
  var going = had && had.last && had.last.id === ep.id;
  // Only looked into: neither its own place nor the series' is changed, unless it is the one to go on with.
  if (!marking && pos < STARTED_S && !(had && had.eps[ep.id]) && !going) return { ok: true, kept: false };
  var kept = /** @type {any} */ ({ id: String(f.id), pl: body.pl, n: clean(f.n, 120), c: clean(f.c, 20), at: nowMs(), eps: had && had.eps || {} });
  keepTile(kept, f);
  if (had && had.last) kept.last = had.last;
  if (had && had.done) kept.done = had.done;
  if (body.newest === true && ended) kept.done = Math.floor(nowMs() / 1000);
  else if (body.newest === true && marking) delete kept.done;
  if (ended) kept.eps[ep.id] = [SEEN, dur];
  else if (marking || pos < STARTED_S) delete kept.eps[ep.id];
  else kept.eps[ep.id] = [pos, dur];
  if (!marking || going) {
    if (!ended) kept.last = ep;
    else if (next) kept.last = next;
    else delete kept.last;
  }
  var ids = Object.keys(kept.eps);
  if (ids.length > EPISODES_KEEP) ids.slice(0, ids.length - EPISODES_KEEP).forEach(function (id) { delete kept.eps[id]; });
  all[at] = kept;
  return done();
}
function episodeOf(e) {
  if (!e || !/^\d{1,12}$/.test(String(e.id)) || !(+e.s >= 0 && +e.s < 10000) || !(+e.e >= 0 && +e.e < 100000)) return null;
  return { id: String(e.id), s: Math.floor(+e.s), e: Math.floor(+e.e) };
}

// What is known of one series: { last, eps }, for its page.
function seriesProgress(pl, id) {
  var s = watched('series')[pl + ':' + id];
  return { last: s && s.last || null, eps: s && s.eps || {}, done: s && s.done || 0 };
}

// A series' tile with the episode to go on with, and how far it was.
function withEpisode(tile, kept) {
  var ep = kept.last && kept.eps[kept.last.id];
  if (!kept.last) return tile;
  tile.ep = kept.last;
  if (ep && ep[0] > 0) { tile.pos = ep[0]; tile.dur = ep[1]; }
  return tile;
}

function progressOf(pl, id) { return films()[pl + ':' + id] || null; }

// Films, or series, begun and not finished, the last watched first.
function continuing(kind, hasPlaylist) {
  var all = watched(kind);
  return Object.keys(all).map(function (k) { return all[k]; })
    .filter(function (f) { return (kind === 'series' ? !!f.last : f.pos >= STARTED_S) && hasPlaylist(f.pl); })
    .sort(function (a, b) { return b.at - a.at; }).slice(0, CONTINUE_MAX)
    .map(function (f) {
      if (kind !== 'series') return f;
      var tile = /** @type {any} */ ({ id: f.id, pl: f.pl, n: f.n, c: f.c });
      ['y', 'r', 'p'].forEach(function (k) { if (f[k]) tile[k] = f[k]; });
      return withEpisode(tile, f);
    });
}

/*
 * Favourites, { vod: { 'pl:id': tile }, series: ... }. Kept with the tile, so
 * they are drawn without looking them up; each read of the list brings them
 * up to date (refreshFavourites), and marks gone what the provider dropped.
 */
function favourites() {
  if (favs) return favs;
  var d = readJson(files.favourites, PROGRESS_FILE_MAX) || {};
  favs = { vod: d.vod && typeof d.vod === 'object' ? d.vod : {}, series: d.series && typeof d.series === 'object' ? d.series : {} };
  return favs;
}
function saveFavourites() {
  try { write(files.favourites, favourites()); return true; } catch (e) {
    console.error('iptv: could not save the favourites: ' + (e.code || e.message));
    return false;
  }
}
function isFavourite(kind, pl, id) { return favourites()[kind].hasOwnProperty(pl + ':' + id); }
// tile: the film or series to keep, or null to take it off.
function setFavourite(kind, pl, id, tile) {
  var all = favourites()[kind], at = pl + ':' + id, had = all[at];
  if (tile && !had && Object.keys(all).length >= FAVOURITES_MAX) return { ok: false, error: 'full' };
  if (tile) { tile.pl = pl; all[at] = tile; } else delete all[at];
  if (saveFavourites()) return { ok: true, on: !!tile };
  if (had) all[at] = had; else delete all[at];
  return { ok: false, error: 'save' };
}
function favouriteIds(kind, pl) {
  var all = favourites()[kind];
  return Object.keys(all).filter(function (k) { return all[k].pl === pl; }).map(function (k) { return all[k].id; });
}
function refreshFavourites(kind, pl, dir) {
  var d = readJson(path.join(dir, 'favs.json')), all = favourites()[kind], now = {}, asked = {}, changed = false;
  if (!d) return;
  (d.items || []).forEach(function (f) { now[f.id] = f; });
  // One chosen while the list was read was not looked for.
  (d.asked || []).forEach(function (id) { asked[id] = true; });
  Object.keys(all).forEach(function (k) {
    var f = all[k], next = now[f.id];
    if (f.pl !== pl || !asked[f.id]) return;
    changed = true;
    if (next) { next.pl = pl; all[k] = next; } else f.gone = true;
  });
  if (changed) saveFavourites();
}
// As tiles, the last changed first; gone: with those the provider no longer has.
function favouriteTiles(kind, hasPlaylist, gone) {
  var all = favourites()[kind];
  return Object.keys(all).map(function (k) { return all[k]; })
    .filter(function (f) { return hasPlaylist(f.pl) && (gone || !f.gone); })
    .sort(function (a, b) { return (b.a || 0) - (a.a || 0) || (a.n < b.n ? -1 : 1); })
    .map(function (f) { return withPlaylist(kind, [copyOf(f)], f.pl)[0]; });
}
// Whether the latest episode was watched since the series last changed.
function caughtUp(pl, f) {
  var s = watched('series')[pl + ':' + f.id];
  return !!(s && s.done && s.done >= (f.a || 0));
}
// The favourites changed lately, a series by a new episode.
function favouriteNews(kind, hasPlaylist) {
  return favouriteTiles(kind, hasPlaylist).filter(function (f) { return f.a > nowMs() / 1000 - NEWS_S && !(kind === 'series' && caughtUp(f.pl, f)); });
}
function copyOf(f) { var out = {}; Object.keys(f).forEach(function (k) { out[k] = f[k]; }); return out; }

function dropPlaylist(pl) {
  var held = favourites(), dropped = false;
  ['vod', 'series'].forEach(function (kind) {
    Object.keys(held[kind]).forEach(function (k) { if (held[kind][k].pl === pl) { delete held[kind][k]; dropped = true; } });
  });
  if (dropped) saveFavourites();
  ['vod', 'series'].forEach(function (kind) {
    var all = watched(kind), before = Object.keys(all).length;
    Object.keys(all).forEach(function (k) { if (all[k].pl === pl) delete all[k]; });
    if (Object.keys(all).length !== before) save(kind);
  });
}

// Whether a category is hidden: as the owner set it (choices: { id: true or false }), else those for adults.
function isHidden(cat, choices) {
  if (choices && typeof choices[cat.id] === 'boolean') return choices[cat.id];
  return ADULT.test(cat.name);
}
function hiddenIds(index, choices) {
  return (index && index.cats || []).filter(function (c) { return isHidden(c, choices); }).map(function (c) { return c.id; });
}

function withPlaylist(kind, items, pl) {
  return (items || []).map(function (f) {
    var p = watched(kind)[pl + ':' + f.id];
    f.pl = pl;
    if (isFavourite(kind, pl, f.id)) f.fav = true;
    if (kind === 'series') return p ? withEpisode(f, p) : f;
    if (p && p.pos) { f.pos = p.pos; f.dur = p.dur; }
    if (p && p.seen) f.seen = true;
    return f;
  });
}

/*
 * A page of a category, or of the newest ('new') or the series new to the
 * provider ('first'), from a published directory. A favourite is among the
 * newest whatever its category's choice, and one changed lately leads them.
 */
function page(kind, dir, index, choices, notNew, pl, cat, n) {
  if (cat === 'new' || cat === 'first') {
    if (n > 0) return { ok: true, items: [] };
    var hidden = {}, fresh = readJson(path.join(dir, cat + '.json')), news = [], has = {};
    hiddenIds(index, choices).forEach(function (id) { hidden[id] = true; });
    if (cat === 'new') {
      news = favouriteNews(kind, function (p) { return p === pl; });
      news.forEach(function (f) { has[f.id] = true; });
    }
    var others = (fresh && fresh.items || []).filter(function (f) {
      if (kind === 'series' && cat === 'new' && caughtUp(pl, f)) return false;
      return !has[f.id] && ((!hidden[f.c] && !notNew[f.c]) || (cat === 'new' && isFavourite(kind, pl, f.id)));
    });
    return { ok: true, items: news.concat(withPlaylist(kind, others, pl)).slice(0, NEW_SHOWN) };
  }
  if (!/^[0-9A-Za-z_]{1,20}$/.test(cat) || !(n >= 0) || n > 100000) return { ok: false, error: 'category' };
  var d = readJson(path.join(dir, 'c', cat + '-' + Math.floor(n) + '.json'));
  return d ? { ok: true, items: withPlaylist(kind, d.items, pl) } : { ok: false, error: 'no-page' };
}

module.exports = {
  init: init,
  setProgress: setProgress,
  seriesProgress: seriesProgress,
  progressOf: progressOf,
  continuing: continuing,
  setFavourite: setFavourite,
  favouriteIds: favouriteIds,
  favouriteTiles: favouriteTiles,
  favouriteNews: favouriteNews,
  refreshFavourites: refreshFavourites,
  dropPlaylist: dropPlaylist,
  isHidden: isHidden,
  hiddenIds: hiddenIds,
  withPlaylist: withPlaylist,
  page: page
};
