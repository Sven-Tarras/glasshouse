/*
 * lib/iptv-vod.js - the films of an Xtream account, for the film page
 *
 * lib/iptv runs the job that reads them (lib/iptv-vod-job) and keeps its
 * files with the playlist's; this reads what it published, holds which
 * categories the owner hides, and how far each film was watched
 * (vod-progress.json).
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
// Hidden until the owner shows them: categories for adults.
var ADULT = /(^|[^a-z])(xxx|adults?|porno?|erotik|erotic|erwachsene|for adults|18\s*\+|\+\s*18)([^a-z]|$)/i;

var file = '';
var nowMs = Date.now;
var progress = null;

function init(opts) {
  file = opts.file;
  if (opts.nowMs) nowMs = opts.nowMs;
  progress = null;
}

function readJson(f) {
  try {
    if (fs.statSync(f).size > FILE_MAX) return null;
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch (e) { return null; }
}

function films() {
  if (progress) return progress;
  var d = readJson(file);
  progress = d && d.films && typeof d.films === 'object' ? d.films : {};
  return progress;
}

function save() {
  var all = films(), keys = Object.keys(all);
  if (keys.length > PROGRESS_KEEP) {
    keys.sort(function (a, b) { return all[b].at - all[a].at; }).slice(PROGRESS_KEEP).forEach(function (k) { delete all[k]; });
  }
  try {
    fs.writeFileSync(file + '.tmp', JSON.stringify({ films: all }), { encoding: 'utf8', mode: 384 });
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
  var f = body && body.film, pos = Math.floor(+(body && body.pos)), dur = Math.floor(+(body && body.dur) || 0);
  if (!body || !/^p[0-9a-f]{6,12}$/.test(String(body.pl)) || !f || !/^\d{1,12}$/.test(String(f.id))) return { ok: false, error: 'film' };
  var at = body.pl + ':' + f.id, all = films();
  if (body.forget === true) {
    delete all[at];
    return save() ? { ok: true } : { ok: false, error: 'save' };
  }
  if (!(pos >= 0) || pos > 864000 || !(dur >= 0) || dur > 864000) return { ok: false, error: 'pos' };
  var ended = dur > 0 && pos >= dur * ENDED_SHARE;
  if (pos < STARTED_S && !all[at]) return { ok: true, kept: false };
  var kept = /** @type {any} */ ({ id: String(f.id), pl: body.pl, n: clean(f.n, 120), c: clean(f.c, 20), x: /^[a-z0-9]{2,5}$/.test(String(f.x)) ? f.x : 'mp4',
    pos: ended ? 0 : pos, dur: dur, at: nowMs() });
  if (ended) kept.seen = true;
  if (+f.y > 1880 && +f.y < 2100) kept.y = +f.y;
  if (+f.r > 0 && +f.r <= 10) kept.r = +f.r;
  if (/^https?:\/\/[^\s"'<>\\]{1,400}$/i.test(String(f.p))) kept.p = f.p;
  all[at] = kept;
  return save() ? { ok: true, kept: true } : { ok: false, error: 'save' };
}

function progressOf(pl, id) { return films()[pl + ':' + id] || null; }

// Films begun and not finished, the last watched first.
function continuing(hasPlaylist) {
  var all = films();
  return Object.keys(all).map(function (k) { return all[k]; })
    .filter(function (f) { return f.pos >= STARTED_S && hasPlaylist(f.pl); })
    .sort(function (a, b) { return b.at - a.at; }).slice(0, CONTINUE_MAX);
}

function dropPlaylist(pl) {
  var all = films(), before = Object.keys(all).length;
  Object.keys(all).forEach(function (k) { if (all[k].pl === pl) delete all[k]; });
  if (Object.keys(all).length !== before) save();
}

// Whether a category is hidden: as the owner set it (choices: { id: true or false }), else those for adults.
function isHidden(cat, choices) {
  if (choices && typeof choices[cat.id] === 'boolean') return choices[cat.id];
  return ADULT.test(cat.name);
}
function hiddenIds(index, choices) {
  return (index && index.cats || []).filter(function (c) { return isHidden(c, choices); }).map(function (c) { return c.id; });
}

function withPlaylist(items, pl) {
  return (items || []).map(function (f) {
    var p = progressOf(pl, f.id);
    f.pl = pl;
    if (p && p.pos) { f.pos = p.pos; f.dur = p.dur; }
    if (p && p.seen) f.seen = true;
    return f;
  });
}

// A page of a category, or of the newest films ('new'), from a published directory.
function page(dir, index, choices, pl, cat, n) {
  if (cat === 'new') {
    var hidden = {}, fresh = readJson(path.join(dir, 'new.json'));
    hiddenIds(index, choices).forEach(function (id) { hidden[id] = true; });
    return { ok: true, items: n > 0 ? [] : withPlaylist((fresh && fresh.items || []).filter(function (f) { return !hidden[f.c]; }).slice(0, NEW_SHOWN), pl) };
  }
  if (!/^[0-9A-Za-z_]{1,20}$/.test(cat) || !(n >= 0) || n > 100000) return { ok: false, error: 'category' };
  var d = readJson(path.join(dir, 'c', cat + '-' + Math.floor(n) + '.json'));
  return d ? { ok: true, items: withPlaylist(d.items, pl) } : { ok: false, error: 'no-page' };
}

module.exports = {
  init: init,
  setProgress: setProgress,
  progressOf: progressOf,
  continuing: continuing,
  dropPlaylist: dropPlaylist,
  isHidden: isHidden,
  hiddenIds: hiddenIds,
  withPlaylist: withPlaylist,
  page: page
};
