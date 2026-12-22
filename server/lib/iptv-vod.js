/*
 * lib/iptv-vod.js - the films and series of an Xtream account, for the film
 * page
 *
 * lib/iptv runs the jobs that read them (lib/iptv-vod-job) and keeps their
 * files with the playlist's; this reads what they published, holds which
 * categories the owner hides, and how far each film (vod-progress.json) and
 * each series' episodes (series-progress.json) were watched.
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
var PROGRESS_FILE_MAX = 6 * 1024 * 1024;
// An episode's place once watched to its end.
var SEEN = -1;
// Hidden until the owner shows them: categories for adults.
var ADULT = /(^|[^a-z])(xxx|adults?|porno?|erotik|erotic|erwachsene|for adults|18\s*\+|\+\s*18)([^a-z]|$)/i;

var files = { vod: '', series: '' };
var nowMs = Date.now;
var loaded = {};

function init(opts) {
  files = { vod: opts.file, series: opts.seriesFile };
  if (opts.nowMs) nowMs = opts.nowMs;
  loaded = {};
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

function save(kind) {
  var all = watched(kind), keys = Object.keys(all), most = kind === 'series' ? SERIES_KEEP : PROGRESS_KEEP, file = files[kind];
  if (keys.length > most) {
    keys.sort(function (a, b) { return all[b].at - all[a].at; }).slice(most).forEach(function (k) { delete all[k]; });
  }
  try {
    fs.writeFileSync(file + '.tmp', JSON.stringify(kind === 'series' ? { series: all } : { films: all }), { encoding: 'utf8', mode: 384 });
    fs.renameSync(file + '.tmp', file);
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
 * but keeps its ticks.
 *
 * Kept as { ...tile, last: the episode to go on with, eps: { id: [pos, dur] } }.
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
  return { last: s && s.last || null, eps: s && s.eps || {} };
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

function dropPlaylist(pl) {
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
    if (kind === 'series') return p ? withEpisode(f, p) : f;
    if (p && p.pos) { f.pos = p.pos; f.dur = p.dur; }
    if (p && p.seen) f.seen = true;
    return f;
  });
}

// A page of a category, or of the newest ('new'), from a published directory.
function page(kind, dir, index, choices, notNew, pl, cat, n) {
  if (cat === 'new') {
    var hidden = {}, fresh = readJson(path.join(dir, 'new.json'));
    hiddenIds(index, choices).forEach(function (id) { hidden[id] = true; });
    return { ok: true, items: n > 0 ? [] : withPlaylist(kind, (fresh && fresh.items || []).filter(function (f) { return !hidden[f.c] && !notNew[f.c]; }).slice(0, NEW_SHOWN), pl) };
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
  dropPlaylist: dropPlaylist,
  isHidden: isHidden,
  hiddenIds: hiddenIds,
  withPlaylist: withPlaylist,
  page: page
};
