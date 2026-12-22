/*
 * lib/iptv-vod-job.js - an Xtream account's films, read in the IPTV worker
 *
 * Three jobs of lib/iptv-worker, which hands them its downloads and files:
 *   - vod: the account's film categories and films, published as small files
 *     the server and the film page read a page at a time: index.json (the
 *     categories with their counts), new.json (the films added last), and
 *     c/<category>-<page>.json, newest first; all.jsonl is for the search.
 *   - vodsearch: films by name, over all.jsonl.
 *   - vodinfo: one film's description, cast, length and formats.
 *
 * A film: { id, n: name, c: category, x: file extension, y: year, r: rating
 * of 10, p: poster, t: quality marks }, each but the first four only where known.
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
var CATEGORIES_MAX = 2000;
var SEARCH_MAX = 96;
var INDEX_BYTES = 512 * 1024;
var PAGE_BYTES = 96 * 1024;
var NEW_BYTES = 384 * 1024;
var INFO_BYTES = 24 * 1024;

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
  if (!s || typeof s !== 'object' || !/^\d{1,12}$/.test(String(s.stream_id))) return null;
  var t = tidyTitle(s.name || s.title);
  if (!t.name) return null;
  var film = /** @type {any} */ ({ id: String(s.stream_id), n: t.name, c: categoryId(s.category_id), x: extension(s.container_extension) });
  var year = t.year || parseInt(s.year || String(s.releaseDate || s.release_date || '').slice(0, 4), 10);
  if (year > 1880 && year < 2100) film.y = year;
  var rating = parseFloat(s.rating);
  if (rating > 0 && rating <= 10) film.r = Math.round(rating * 10) / 10;
  var poster = posterUrl(s.stream_icon || s.cover);
  if (poster) film.p = poster;
  if (t.tags.length) film.t = t.tags;
  return film;
}

function isArray(v) { return Object.prototype.toString.call(v) === '[object Array]'; }

/*
 * tools, from lib/iptv-worker: job() (the job running), api(source, action,
 * extra) (a player_api link), getJson, download, writeLimited, Writer,
 * eachLine, mkdirs, say and fail.
 */
module.exports = function (tools) {
  function vodJob(cb) {
    var job = tools.job(), tmp = job.tmp, src = job.source;
    tools.getJson(tools.api(src, 'get_vod_categories'), 8 * MB, function (err, cats) {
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
      var held = {}, heldBytes = 0, counts = {}, newest = [], total = 0;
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
        var film = filmOf(s);
        if (!film) return;
        if (!names.hasOwnProperty(film.c)) {
          if (order.length >= CATEGORIES_MAX) return;
          names[film.c] = '';
          order.push(film.c);
        }
        var added = parseInt(s.added, 10) || 0, text = JSON.stringify(film), line = added + '\t' + text + '\n';
        held[film.c] = (held[film.c] || '') + line;
        heldBytes += line.length;
        counts[film.c] = (counts[film.c] || 0) + 1;
        if (heldBytes > MB) flush();
        newest.push({ added: added, film: film });
        if (newest.length > NEW_KEEP * 4) trimNewest(NEW_KEEP);
        if (++total % 20000 === 0) tools.say({ progress: { entries: total } });
      });
      tools.download(tools.api(src, 'get_vod_streams'), { maxBytes: 300 * MB, timeoutS: 600 }, reader, function (err2) {
        if (err2) return cb(err2);
        if (reader.notArray() !== null) return cb(tools.fail('format', { detail: 'films' }));
        flush();
        var all = new tools.Writer(path.join(tmp, 'all.jsonl')), listed = [];
        order.forEach(function (id) {
          if (!counts[id]) return;
          var rows = [], raw = path.join(tmp, 'raw', id);
          tools.eachLine(raw, function (l) {
            var tab = l.indexOf('\t');
            if (tab > 0) rows.push({ added: +l.slice(0, tab), at: rows.length, text: l.slice(tab + 1) });
          });
          fs.unlinkSync(raw);
          rows.sort(function (a, b) { return b.added - a.added || a.at - b.at; });
          for (var page = 0; page * PAGE < rows.length; page++) {
            tools.writeLimited(path.join(tmp, 'c', id + '-' + page + '.json'),
              '{"items":[' + rows.slice(page * PAGE, (page + 1) * PAGE).map(function (r) { return r.text; }).join(',') + ']}', PAGE_BYTES);
          }
          rows.forEach(function (r) { all.line(r.text); });
          listed.push({ id: id, name: names[id], count: rows.length });
        });
        all.close();
        fs.rmdirSync(path.join(tmp, 'raw'));
        trimNewest(NEW_KEEP);
        tools.writeLimited(path.join(tmp, 'new.json'), JSON.stringify({ items: newest.map(function (e) { return e.film; }) }), NEW_BYTES);
        tools.writeLimited(path.join(tmp, 'index.json'), JSON.stringify({ at: Date.now(), total: total, page: PAGE, cats: listed }), INDEX_BYTES);
        cb(null, { films: total, categories: listed.length });
      });
    });
  }

  function searchJob(cb) {
    var job = tools.job(), hidden = {}, found = [], total = 0;
    var words = parse.fold(job.q).split(/\s+/).filter(Boolean).slice(0, 6);
    (job.hidden || []).forEach(function (id) { hidden[id] = true; });
    var ok = words.length && tools.eachLine(path.join(job.snap, 'all.jsonl'), function (l) {
      var film;
      try { film = JSON.parse(l); } catch (e) { return; }
      if (hidden[film.c]) return;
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

  return { vod: vodJob, vodsearch: searchJob, vodinfo: infoJob };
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
  var secs = parseInt(i.duration_secs, 10) || 0, hms = /^(\d+):(\d\d):(\d\d)$/.exec(String(i.duration || ''));
  put('seconds', secs > 0 ? secs : hms ? +hms[1] * 3600 + +hms[2] * 60 + +hms[3] : 0);
  put('rating', parseFloat(i.rating) > 0 && parseFloat(i.rating) <= 10 ? Math.round(parseFloat(i.rating) * 10) / 10 : 0);
  put('backdrop', posterUrl(isArray(i.backdrop_path) ? i.backdrop_path[0] : i.backdrop_path, true));
  put('poster', posterUrl(i.movie_image || i.cover_big));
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

module.exports.tidyTitle = tidyTitle;
module.exports.posterUrl = posterUrl;
module.exports.filmOf = filmOf;
module.exports.infoOf = infoOf;
module.exports.PAGE = PAGE;
