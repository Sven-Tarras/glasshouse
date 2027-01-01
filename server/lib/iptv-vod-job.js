/*
 * lib/iptv-vod-job.js - an Xtream account's films and series, read in the
 * IPTV worker
 *
 * Jobs of lib/iptv-worker, which hands them its downloads and files:
 *   - vod and series: the account's categories and its films or series,
 *     published as small files the server and the film page read a page at a
 *     time: index.json (the categories with their counts), new.json (those
 *     added last), and c/<category>-<page>.json, by name;
 *     all.jsonl is for the search. For series also first.json, those the provider did not
 *     have before, and known.json, when each id was first seen. favs.json has
 *     the owner's favourites as the list has them now.
 *   - vodsearch: films or series by name, over all.jsonl.
 *   - vodtile: one film or series by id, over all.jsonl.
 *   - vodinfo: one film's description, cast, length and formats.
 *   - seriesinfo: one series' description, seasons and episodes.
 *
 * A film: { id, n: name, c: category, x: file extension, y: year, r: rating
 * of 10, p: poster, t: quality marks, a: when added (s), d: the start of its
 * description }, each but the first four only where known. A series is the same
 * without x, its a when it last changed.
 *
 * Strict ES5: runs on node 0.12.
 */
var fs = require('fs');
var path = require('path');
var parse = require('./iptv-parse');

var MB = 1024 * 1024;
var PAGE = 60;
// Newest films kept over all categories: more than the page shows, as hidden categories are left out of them.
var NEW_KEEP = 400;
// More new ids than this share at once is a provider numbering its list anew, not new series.
var RENUMBERED_SHARE = 0.25;
// Of this version's index.json: an older list is read again (lib/iptv).
var VERSION = 4;
var CATEGORIES_MAX = 2000;
var SEARCH_MAX = 96;
// A description's characters, and bytes, in the lists, so that a page, a search's answer and the newest 400 stay within their limits.
var PLOT_MAX = 250;
var PLOT_BYTES = 300;
var INDEX_BYTES = 512 * 1024;
var PAGE_BYTES = 96 * 1024;
var NEW_BYTES = 384 * 1024;
var INFO_BYTES = 24 * 1024;
// A long-running series: its episodes' descriptions are left out where they would not fit.
var EPISODES_MAX = 3000;
var EPISODES_BYTES = 768 * 1024;

var TAG = '(?:4K|UHD|FHD|HD|SD|HDR10\\+?|HDR|DV|HEVC|H\\.?26[45]|2160p|1080p|720p|3D)';
var TAIL_TAGS = new RegExp('[\\s,|-]*[\\[(]?\\b(' + TAG + '(?:[\\s,/|+-]+' + TAG + ')*)[\\])]?\\s*$', 'i');
// What providers write before a title: "DE: ", "|DE| ", "[4K] ", "DE - ", "4K-DE - ". A dash needs its
// spaces, as "SPIDER-MAN" and "X-MEN" are titles.
var PREFIX = /^\s*(?:\|[^|]{1,10}\||\[[^\]]{1,10}\]|[A-Z0-9+]{2,5}(?:-[A-Z0-9]{2,5})?\s*[:|\u2022]|(?:4K-)?[A-Z]{2}\s+-\s)\s*/;

/*
 * A film's name as shown, with the year and quality marks taken out of it:
 * "DE - Heat (1995) 4K" is { name: 'Heat', year: 1995, tags: ['4K'] }.
 */
function tidyTitle(raw) {
  var whole = String(raw || '').replace(/[\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '');
  var name = whole.replace(PREFIX, ''), tags = [], year = 0, m;
  function takeTags() {
    while ((m = TAIL_TAGS.exec(name)) && m.index > 0) {
      m[1].split(/[\s,\/|+-]+/).reverse().forEach(function (tag) {
        var up = tag.toUpperCase().replace(/^(\d+)P$/, '$1p').replace('UHD', '4K').replace('2160p', '4K').replace('1080p', 'FHD');
        if (up && tags.indexOf(up) === -1) tags.unshift(up);
      });
      name = name.slice(0, m.index);
    }
  }
  takeTags();
  if ((m = /\s*(?:[\[(]((?:19|20)\d\d)[\])]|\s-\s((?:19|20)\d\d))\s*$/.exec(name)) && m.index > 0) {
    year = +(m[1] || m[2]);
    name = name.slice(0, m.index);
    takeTags();
  }
  name = name.replace(/^[\s|:-]+|[\s|:-]+$/g, '');
  return { name: parse.clip(name || whole, 120), year: year, tags: tags };
}

// What a category is put in order by: without accents, and "Rocky 2" before "Rocky 10".
function nameKey(name) {
  return parse.fold(name).replace(/^[\s#'"(\[.\u2018-\u201e\u2026\u00ab\u00bb\u00a1\u00bf-]+(?=.)/, '').replace(/\d+/g, function (n) { return n.length < 6 ? ('00000' + n).slice(-6) : n; });
}

// A poster's address, an http(s) one alone; The Movie Database's in the size a tile needs.
function posterUrl(v, wide) {
  var u = typeof v === 'string' ? v.replace(/^\s+|\s+$/g, '') : '';
  if (!/^https?:\/\/[^\s"'<>\\]+$/i.test(u) || u.length > 400) return '';
  return u.replace(/^(https?:\/\/image\.tmdb\.org\/t\/p\/)[^\/]+\//i, '$1' + (wide ? 'w1280' : 'w342') + '/');
}

function categoryId(v) {
  var s = v === undefined || v === null ? '' : String(v);
  return /^[0-9A-Za-z_]{1,20}$/.test(s) ? s : '0';
}

function extension(v) {
  var s = String(v || '').toLowerCase();
  return /^[a-z0-9]{2,5}$/.test(s) ? s : 'mp4';
}

// One record of get_vod_streams as a film, or null.
function filmOf(s) {
  var film = itemOf(s, 'stream_id');
  if (film) film.x = extension(s.container_extension);
  return film;
}

// One record of get_series as a series, or null.
function seriesOf(s) { return itemOf(s, 'series_id'); }

function itemOf(s, idField) {
  if (!s || typeof s !== 'object' || !/^\d{1,12}$/.test(String(s[idField]))) return null;
  var t = tidyTitle(s.name || s.title);
  if (!t.name) return null;
  var film = /** @type {any} */ ({ id: String(s[idField]), n: t.name, c: categoryId(s.category_id) });
  var year = t.year || parseInt(s.year || String(s.releaseDate || s.release_date || '').slice(0, 4), 10);
  if (year > 1880 && year < 2100) film.y = year;
  var rating = parseFloat(s.rating);
  if (rating > 0 && rating <= 10) film.r = Math.round(rating * 10) / 10;
  var poster = posterUrl(s.stream_icon || s.cover);
  if (poster) film.p = poster;
  if (t.tags.length) film.t = t.tags;
  var plot = text(s.plot, PLOT_MAX);
  while (Buffer.byteLength(plot, 'utf8') > PLOT_BYTES) plot = plot.slice(0, plot.length - 10);
  if (plot) film.d = plot;
  return film;
}

function isArray(v) { return Object.prototype.toString.call(v) === '[object Array]'; }

/*
 * tools, from lib/iptv-worker: job() (the job running), api(source, action,
 * extra) (a player_api link), getJson, download, writeLimited, Writer,
 * eachLine, mkdirs, say and fail.
 */
module.exports = function (tools) {
  var FILMS = { categories: 'get_vod_categories', list: 'get_vod_streams', added: 'added', of: filmOf };
  // A series counts as new again once an episode is added.
  var SERIES = { categories: 'get_series_categories', list: 'get_series', added: 'last_modified', of: seriesOf, first: true };

  function listJob(what, cb) {
    var job = tools.job(), tmp = job.tmp, src = job.source;
    tools.getJson(tools.api(src, what.categories), 8 * MB, function (err, cats) {
      if (err) return cb(err);
      var names = {}, order = [];
      (isArray(cats) ? cats : []).forEach(function (c) {
        if (!c || c.category_id === undefined || order.length >= CATEGORIES_MAX) return;
        var id = categoryId(c.category_id);
        if (names.hasOwnProperty(id)) return;
        names[id] = parse.clip(String(c.category_name || ''), 80);
        order.push(id);
      });
      // Each category's films in a file of its own first, so that sorting one holds only that one in memory.
      tools.mkdirs(path.join(tmp, 'c'));
      tools.mkdirs(path.join(tmp, 'raw'));
      var held = {}, heldBytes = 0, counts = {}, newest = [], total = 0, favs = {}, favourites = [];
      var ids = what.first ? [] : null;
      (job.favs || []).forEach(function (id) { favs[id] = true; });
      function flush() {
        Object.keys(held).forEach(function (id) { fs.appendFileSync(path.join(tmp, 'raw', id), held[id]); });
        held = {};
        heldBytes = 0;
      }
      function trimNewest(keep) {
        newest.sort(function (a, b) { return b.added - a.added; });
        newest = newest.slice(0, keep);
      }
      var reader = new parse.JsonArrayReader(function (s) {
        var film = what.of(s);
        if (!film) return;
        if (!names.hasOwnProperty(film.c)) {
          if (order.length >= CATEGORIES_MAX) return;
          names[film.c] = '';
          order.push(film.c);
        }
        var added = parseInt(s[what.added], 10) || 0;
        if (added) film.a = added;
        if (favs[film.id]) favourites.push(film);
        if (ids) ids.push({ id: film.id, film: film });
        var text = JSON.stringify(film), line = nameKey(film.n) + '\t' + text + '\n';
        held[film.c] = (held[film.c] || '') + line;
        heldBytes += line.length;
        counts[film.c] = (counts[film.c] || 0) + 1;
        if (heldBytes > MB) flush();
        newest.push({ added: added, film: film });
        if (newest.length > NEW_KEEP * 4) trimNewest(NEW_KEEP);
        if (++total % 20000 === 0) tools.say({ progress: { entries: total } });
      });
      tools.download(tools.api(src, what.list), { maxBytes: 300 * MB, timeoutS: 600 }, reader, function (err2) {
        if (err2) return cb(err2);
        if (reader.notArray() !== null) return cb(tools.fail('format', { detail: what.list }));
        flush();
        var all = new tools.Writer(path.join(tmp, 'all.jsonl')), listed = [];
        order.forEach(function (id) {
          if (!counts[id]) return;
          var rows = [], raw = path.join(tmp, 'raw', id);
          tools.eachLine(raw, function (l) {
            var tab = l.indexOf('\t');
            if (tab > 0) rows.push({ key: l.slice(0, tab), at: rows.length, text: l.slice(tab + 1) });
          });
          fs.unlinkSync(raw);
          rows.sort(function (a, b) { return a.key < b.key ? -1 : a.key > b.key ? 1 : a.at - b.at; });
          // Where each letter begins, for the page's letter bar; "#" is what stands before A.
          var letters = {};
          rows.forEach(function (r, i) {
            var c = r.key.charAt(0);
            if (c >= 'a' && c <= 'z') { if (!letters.hasOwnProperty(c)) letters[c] = i; } else if (i === 0) letters['#'] = 0;
          });
          for (var page = 0; page * PAGE < rows.length; page++) {
            tools.writeLimited(path.join(tmp, 'c', id + '-' + page + '.json'),
              '{"items":[' + rows.slice(page * PAGE, (page + 1) * PAGE).map(function (r) { return r.text; }).join(',') + ']}', PAGE_BYTES);
          }
          rows.forEach(function (r) { all.line(r.text); });
          listed.push({ id: id, name: names[id], count: rows.length, letters: letters });
        });
        all.close();
        fs.rmdirSync(path.join(tmp, 'raw'));
        trimNewest(NEW_KEEP);
        tools.writeLimited(path.join(tmp, 'new.json'), JSON.stringify({ items: newest.map(function (e) { return e.film; }) }), NEW_BYTES);
        tools.writeLimited(path.join(tmp, 'favs.json'), JSON.stringify({ asked: job.favs || [], items: favourites }), NEW_BYTES);
        if (ids) publishFirst(ids);
        tools.writeLimited(path.join(tmp, 'index.json'), JSON.stringify({ v: VERSION, at: Date.now(), total: total, page: PAGE, cats: listed }), INDEX_BYTES);
        cb(null, { films: total, categories: listed.length });
      });
    });
  }

  /*
   * The series new to the provider. It gives a series only the time of its
   * last change, so each read notes the ids it had not seen before, against
   * the last read's. Those of the first read have no time: they follow the
   * others, the highest id first, as panels number series as they add them.
   */
  function publishFirst(ids) {
    var job = tools.job(), known = null, now = Math.floor(Date.now() / 1000), fresh = [];
    if (job.prev) {
      try { known = JSON.parse(fs.readFileSync(path.join(job.prev, 'known.json'), 'utf8')); } catch (e) {}
      if (!known) {
        known = {};
        if (!tools.eachLine(path.join(job.prev, 'all.jsonl'), function (l) { var m = /^\{"id":"(\d+)"/.exec(l); if (m) known[m[1]] = 0; })) known = null;
      }
    }
    if (known) fresh = ids.filter(function (e) { return !known.hasOwnProperty(e.id); });
    var renumbered = !known || fresh.length > ids.length * RENUMBERED_SHARE, next = known || {};
    ids.forEach(function (e) { if (!next.hasOwnProperty(e.id)) next[e.id] = renumbered ? 0 : now; });
    ids.sort(function (a, b) { return next[b.id] - next[a.id] || b.id - a.id; });
    tools.writeLimited(path.join(job.tmp, 'known.json'), JSON.stringify(next), 8 * MB);
    tools.writeLimited(path.join(job.tmp, 'first.json'), JSON.stringify({ items: ids.slice(0, NEW_KEEP).map(function (e) { return e.film; }) }), NEW_BYTES);
  }

  function tileJob(cb) {
    var job = tools.job(), found = null;
    var ok = tools.eachLine(path.join(job.snap, 'all.jsonl'), function (l) {
      if (found || l.indexOf('{"id":"' + job.id + '"') !== 0) return;
      try { found = JSON.parse(l); } catch (e) {}
    });
    if (!ok || !found) return cb(tools.fail('no-snapshot'));
    tools.writeLimited(job.out, JSON.stringify(found), INFO_BYTES);
    cb(null, {});
  }

  function searchJob(cb) {
    var job = tools.job(), hidden = {}, found = [], total = 0;
    var words = parse.fold(job.q).split(/\s+/).filter(Boolean).slice(0, 6);
    (job.hidden || []).forEach(function (id) { hidden[id] = true; });
    var ok = words.length && tools.eachLine(path.join(job.snap, 'all.jsonl'), function (l) {
      var film;
      try { film = JSON.parse(l); } catch (e) { return; }
      if (hidden[film.c] || (job.cat && film.c !== job.cat)) return;
      var name = parse.fold(film.n);
      if (words.some(function (w) { return name.indexOf(w) === -1; })) return;
      total++;
      // The name itself, then one that starts so, then one with a word that does.
      var score = name === words.join(' ') ? 0 : name.indexOf(words.join(' ')) === 0 ? 1 : (' ' + name).indexOf(' ' + words[0]) !== -1 ? 2 : 3;
      found.push({ score: score, at: total, film: film });
      if (found.length > SEARCH_MAX * 8) found = best();
    });
    function best() { return found.sort(function (a, b) { return a.score - b.score || a.at - b.at; }).slice(0, SEARCH_MAX); }
    if (!ok) return cb(tools.fail('no-snapshot'));
    tools.writeLimited(job.out, JSON.stringify({ total: total, items: best().map(function (f) { return f.film; }) }), PAGE_BYTES);
    cb(null, { total: total });
  }

  function infoJob(cb) {
    var job = tools.job();
    tools.getJson(tools.api(job.source, 'get_vod_info', '&vod_id=' + encodeURIComponent(job.id)), 2 * MB, function (err, doc) {
      if (err) return cb(err);
      tools.writeLimited(job.out, JSON.stringify(infoOf(doc)), INFO_BYTES);
      cb(null, {});
    });
  }

  function seriesInfoJob(cb) {
    var job = tools.job();
    tools.getJson(tools.api(job.source, 'get_series_info', '&series_id=' + encodeURIComponent(job.id)), 8 * MB, function (err, doc) {
      if (err) return cb(err);
      var out = episodesOf(doc), json = JSON.stringify(out);
      if (Buffer.byteLength(json, 'utf8') > EPISODES_BYTES) {
        out.seasons.forEach(function (s) { s.episodes.forEach(function (e) { delete e.plot; delete e.p; }); });
        json = JSON.stringify(out);
      }
      tools.writeLimited(job.out, json, EPISODES_BYTES);
      cb(null, {});
    });
  }

  return {
    vod: function (cb) { listJob(FILMS, cb); },
    series: function (cb) { listJob(SERIES, cb); },
    vodsearch: searchJob, vodtile: tileJob, vodinfo: infoJob, seriesinfo: seriesInfoJob
  };
};

function text(v, max) { return typeof v === 'string' || typeof v === 'number' ? parse.clip(String(v).replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, ''), max) : ''; }

/* get_vod_info's answer as the film page shows it, with only what the panel knows. */
function infoOf(doc) {
  var i = doc && doc.info && !isArray(doc.info) ? doc.info : {}, out = /** @type {any} */ ({});
  function put(k, v) { if (v) out[k] = v; }
  put('plot', text(i.plot || i.description, 1500));
  put('cast', text(i.cast || i.actors, 300));
  put('director', text(i.director, 120));
  put('genre', text(i.genre, 120));
  put('country', text(i.country, 80));
  put('year', parseInt(String(i.releasedate || i.release_date || i.year || '').slice(0, 4), 10) || 0);
  put('seconds', secondsOf(i));
  put('rating', parseFloat(i.rating) > 0 && parseFloat(i.rating) <= 10 ? Math.round(parseFloat(i.rating) * 10) / 10 : 0);
  put('backdrop', posterUrl(isArray(i.backdrop_path) ? i.backdrop_path[0] : i.backdrop_path, true));
  put('poster', posterUrl(i.movie_image || i.cover_big || i.cover));
  var v = i.video && !isArray(i.video) ? i.video : {}, a = i.audio && !isArray(i.audio) ? i.audio : {};
  put('width', parseInt(v.width, 10) || 0);
  put('height', parseInt(v.height, 10) || 0);
  put('video', text(v.codec_name, 20).toLowerCase());
  put('hdr', /smpte2084|arib-std-b67/.test(String(v.color_transfer)));
  put('audio', text(a.codec_name, 20).toLowerCase());
  put('audioProfile', text(a.profile, 40));
  put('channels', parseInt(a.channels, 10) || 0);
  return out;
}

function secondsOf(i) {
  var secs = parseInt(i.duration_secs, 10) || 0, hms = /^(\d+):(\d\d):(\d\d)$/.exec(String(i.duration || ''));
  return secs > 0 ? secs : hms ? +hms[1] * 3600 + +hms[2] * 60 + +hms[3] : 0;
}

/*
 * An episode's own name, without the series and its number, which providers
 * write before it: "DE - Harbour S01 E02 - The Quay" is "The Quay", and
 * "Harbour S01E02" has none.
 */
function episodeName(raw) {
  var whole = tidyTitle(raw).name;
  var m = /\bS\d{1,3}\s*[.x-]?\s*E\d{1,4}\b|\b\d{1,2}x\d{1,4}\b/i.exec(whole);
  var name = (m ? whole.slice(m.index + m[0].length) : whole).replace(/^[\s|:.\u2013-]+|[\s|:\u2013-]+$/g, '');
  return /^(?:folge|episode|ep\.?|e)?\s*\d*$/i.test(name) ? '' : name;
}

/*
 * get_series_info's answer: { info, seasons: [{ s, episodes: [{ id, e: number,
 * x: extension, n: name, plot, secs, p: picture, a: when added }] }] }, in order, with the
 * specials (season 0) last. Panels give the episodes by season, as an object
 * or, where the seasons count from 0, an array.
 */
function episodesOf(doc) {
  var given = doc && doc.episodes && typeof doc.episodes === 'object' ? doc.episodes : {}, seasons = {}, total = 0;
  Object.keys(given).forEach(function (key) {
    (isArray(given[key]) ? given[key] : []).forEach(function (raw, at) {
      if (!raw || !/^\d{1,12}$/.test(String(raw.id)) || total >= EPISODES_MAX) return;
      var s = parseInt(raw.season, 10);
      if (!(s >= 0)) s = parseInt(key, 10) || 0;
      var i = raw.info && !isArray(raw.info) ? raw.info : {};
      var ep = /** @type {any} */ ({ id: String(raw.id), e: parseInt(raw.episode_num, 10) || at + 1, x: extension(raw.container_extension) });
      var name = episodeName(raw.title), plot = text(i.plot, 400), picture = posterUrl(i.movie_image || i.cover_big), secs = secondsOf(i);
      if (name) ep.n = name;
      if (plot) ep.plot = plot;
      if (picture) ep.p = picture;
      if (secs) ep.secs = secs;
      if (parseInt(raw.added, 10) > 0) ep.a = parseInt(raw.added, 10);
      (seasons[s] = seasons[s] || []).push(ep);
      total++;
    });
  });
  var info = infoOf({ info: doc && doc.info });
  ['video', 'audio', 'seconds', 'width', 'height'].forEach(function (k) { delete info[k]; });
  return { info: info, seasons: Object.keys(seasons).map(Number)
    .sort(function (a, b) { return (a || 1e6) - (b || 1e6); })
    .map(function (s) { return { s: s, episodes: seasons[s].sort(function (a, b) { return a.e - b.e; }) }; }) };
}

module.exports.tidyTitle = tidyTitle;
module.exports.posterUrl = posterUrl;
module.exports.filmOf = filmOf;
module.exports.seriesOf = seriesOf;
module.exports.infoOf = infoOf;
module.exports.episodeName = episodeName;
module.exports.episodesOf = episodesOf;
module.exports.PAGE = PAGE;
module.exports.VERSION = VERSION;
