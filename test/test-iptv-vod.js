/**
 * test/test-iptv-vod.js - an Xtream account's films and series: their names tidied, the
 * list read by a real worker from a local provider, its pages, search,
 * details and play link, hidden categories and where a film was left
 */

var assert = require('assert');
var fs = require('fs');
var os = require('os');
var path = require('path');
var http = require('http');
var urlLib = require('url');

console.log('Running test-iptv-vod.js ...');

var job = require('../server/lib/iptv-vod-job');

(function () {
  function tidy(raw) { var t = job.tidyTitle(raw); return [t.name, t.year, t.tags.join(' ')]; }
  assert.deepEqual(tidy('DE - Harbour Lights (1995) 4K'), ['Harbour Lights', 1995, '4K']);
  assert.deepEqual(tidy('|DE| Harbour Lights [2021] [FHD]'), ['Harbour Lights', 2021, 'FHD']);
  assert.deepEqual(tidy('DE: Quay: The Return - 2019'), ['Quay: The Return', 2019, '']);
  assert.deepEqual(tidy('4K-DE - Harbour Lights (HDR/HEVC)'), ['Harbour Lights', 0, 'HDR HEVC']);
  assert.deepEqual(tidy('SPIDER-MAN 2'), ['SPIDER-MAN 2', 0, ''], 'a dash without spaces is the title\'s');
  assert.deepEqual(tidy('1917'), ['1917', 0, ''], 'a year alone is a title');
  assert.deepEqual(tidy('2012 (2009)'), ['2012', 2009, '']);
  assert.strictEqual(job.posterUrl('https://image.tmdb.org/t/p/w600_and_h900_bestv2/a.jpg'), 'https://image.tmdb.org/t/p/w342/a.jpg');
  assert.strictEqual(job.posterUrl('javascript:alert(1)'), '');
  assert.strictEqual(job.posterUrl('http://img.test/a".jpg'), '');
  assert.strictEqual(job.filmOf({ stream_id: '../1', name: 'x' }), null, 'only a number is an id');
  assert.deepEqual(job.infoOf({ info: [] }), {}, 'a panel that knows nothing');
  assert.deepEqual(['DE - Harbour S01 E02 - The Quay', 'Harbour S01E02', 'Folge 3', 'The Pilot'].map(job.episodeName), ['The Quay', '', '', 'The Pilot']);
  var got = job.episodesOf({ info: { plot: 'P', cover: 'http://img.test/c.jpg' }, episodes: [[{ id: 1, episode_num: 1, season: 0 }], [{ id: '3', episode_num: '2' }, { id: '2', episode_num: '1', title: 'X S01E01 - Go', info: { duration: '00:41:00' } }, { id: 'x' }]] });
  assert.deepEqual(got, { info: { plot: 'P', poster: 'http://img.test/c.jpg' }, seasons: [
    { s: 1, episodes: [{ id: '2', e: 1, x: 'mp4', n: 'Go', secs: 2460 }, { id: '3', e: 2, x: 'mp4' }] }, { s: 0, episodes: [{ id: '1', e: 1, x: 'mp4' }] }] },
    'seasons in an array, episodes in order, the specials last');
  assert.deepEqual(job.episodesOf({ episodes: [] }).seasons, [], 'none yet');
  console.log('  ✓ names, posters and records are read');
})();

var CURL = ['/usr/bin/curl', '/usr/local/bin/curl', '/opt/homebrew/bin/curl'].filter(function (c) { return fs.existsSync(c); })[0];
if (!CURL) {
  console.log('  - skipped: no curl to download with');
  console.log('ALL test-iptv-vod.js assertions passed!\n');
  process.exit(0);
}

var FILMS = 130, refuse = false, more = [], asked = {};
var provider = http.createServer(function (req, res) {
  var q = urlLib.parse(req.url, true).query, action = q.action || '';
  asked[action] = (asked[action] || 0) + 1;
  if (q.username !== 'sven' || q.password !== 'pa ss') { res.writeHead(403); return res.end(); }
  function json(v) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(v)); }
  if (!action) return json({ user_info: { auth: 1, status: 'Active', max_connections: '2', allowed_output_formats: ['ts'] }, server_info: {} });
  if (action === 'get_live_categories') return json([{ category_id: '1', category_name: 'News' }]);
  if (action === 'get_live_streams') return json([{ stream_id: 5, name: 'Quay One', category_id: '1' }]);
  if (action === 'get_vod_categories') return json([{ category_id: '7', category_name: 'Drama' }, { category_id: '8', category_name: 'XXX' }, { category_id: '9', category_name: 'Empty' }]);
  if (action === 'get_vod_streams') {
    if (refuse) { res.writeHead(403); return res.end(); }
    var list = [];
    for (var i = 0; i < FILMS; i++) list.push({ stream_id: 100 + i, name: 'DE - Harbour ' + i + ' (2001)', category_id: '7', added: String(1000 + i), container_extension: 'mkv', stream_icon: 'http://img.test/' + i + '.jpg', rating: '7.25' });
    list[3].plot = new Array(200).join('\u00e4 ');
    list.push({ stream_id: 900, name: 'Late', category_id: '8', added: '999999', container_extension: 'mp4' });
    return json(list);
  }
  if (action === 'get_series_categories') return json([{ category_id: '7', category_name: 'Drama' }]);
  if (action === 'get_series') return json([{ series_id: 40, name: 'DE - Tides (2010)', category_id: '7', last_modified: '10', cover: 'http://img.test/s.jpg' }, { series_id: 41, name: 'Late Tides', category_id: '7', last_modified: '20' }].concat(more));
  if (action === 'get_series_info') return json({ info: { plot: 'Of tides.' }, episodes: { '1': [{ id: '501', episode_num: 1, title: 'Tides S01E01 - Ebb', container_extension: 'mkv', season: 1 }, { id: '502', episode_num: 2, container_extension: 'mkv', season: 1 }] } });
  if (action === 'get_vod_info') return json({ info: { plot: 'A harbour.', duration_secs: 5400, audio: { codec_name: 'eac3', channels: 6 }, video: { codec_name: 'hevc', width: 3840 } } });
  res.writeHead(404); res.end();
});

var stateDir = fs.mkdtempSync ? fs.mkdtempSync(path.join(os.tmpdir(), 'vod-test-')) : path.join(os.tmpdir(), 'vod-test-' + process.pid);
if (!fs.existsSync(stateDir)) fs.mkdirSync(stateDir);
function remove(p) {
  if (!fs.existsSync(p)) return;
  if (fs.lstatSync(p).isDirectory()) { fs.readdirSync(p).forEach(function (n) { remove(path.join(p, n)); }); fs.rmdirSync(p); } else fs.unlinkSync(p);
}
process.on('exit', function () { remove(stateDir); });

var iptv = require('../server/lib/iptv');
var waiting = null;
function when(test, cb) {
  waiting = { test: test, cb: cb };
  check();
}
function check() {
  if (!waiting || !waiting.test()) return;
  var cb = waiting.cb;
  waiting = null;
  setImmediate(cb);
}
var guard = setTimeout(function () { throw new Error('no answer: ' + JSON.stringify(iptv.vod('vod', false))); }, 30000);

provider.listen(0, '127.0.0.1', function () {
  iptv.init({ stateDir: stateDir, clients: function () { return [CURL]; }, onChange: check, catchupMs: 3600000 });
  iptv.start();
  assert.strictEqual(iptv.vod('vod', false).state, 'none', 'no account, no films');
  iptv.playlistsAction({ action: 'add', kind: 'xtream', server: 'http://127.0.0.1:' + provider.address().port, user: 'sven', pass: 'pa ss' }, function (r) {
    assert.ok(r.ok, JSON.stringify(r));
    var id = r.id;
    when(function () { return iptv.status().playlists[0].channels === 1 || !!iptv._state().current[id].snap; }, function () {
      assert.strictEqual(iptv.vod('vod', false).state, 'off');
      assert.ok(!asked.get_vod_streams, 'not read before the owner asks for them');
      iptv.setVod({ on: true });
      when(function () { return iptv.vod('vod', false).state === 'ready'; }, function () { read(id); });
    });
  });
});

function read(id) {
  var all = iptv.vod('vod', false), tv = iptv.vod('vod', true);
  assert.strictEqual(all.total, FILMS + 1);
  assert.deepEqual(all.categories.map(function (c) { return [c.name, c.count, !!c.hidden]; }), [['Drama', 130, false], ['XXX', 1, true]], 'an empty category is left out, one for adults hidden');
  assert.deepEqual(tv.categories.map(function (c) { return [c.id, c.letters]; }), [['7', { h: 0 }]], 'the film page has only those shown, with where their letters begin');
  var first = iptv.vodPage('vod', id, '7', 0), last = iptv.vodPage('vod', id, '7', 2), newest = iptv.vodPage('vod', id, 'new', 0);
  assert.strictEqual(first.items.length, 60);
  assert.deepEqual(newest.items[0], { id: '229', n: 'Harbour 129', c: '7', x: 'mkv', y: 2001, r: 7.3, p: 'http://img.test/129.jpg', a: 1129, pl: id }, 'the newest first');
  assert.deepEqual([first.items[0].n, first.items[2].n, first.items[10].n, last.items[9].n], ['Harbour 0', 'Harbour 2', 'Harbour 10', 'Harbour 129'], 'a category by name, its numbers in order');
  assert.ok(/^\u00e4 \u00e4/.test(first.items[3].d) && Buffer.byteLength(first.items[3].d, 'utf8') <= 300, 'the start of the description');
  assert.strictEqual(last.items.length, 10);
  assert.strictEqual(iptv.vodPage('vod', id, '7', 3).ok, false);
  assert.strictEqual(iptv.vodPage('vod', id, '../../config', 0).ok, false, 'a category is no path');
  assert.strictEqual(iptv.vodPage('vod', id, 'new', 0).items[0].n, 'Harbour 129', 'a hidden category\'s film is not among the new ones');
  assert.ok(iptv.setVod({ pl: id, id: '8', hidden: false }).ok);
  assert.strictEqual(iptv.vodPage('vod', id, 'new', 0).items[0].n, 'Late', 'shown again, it is');
  assert.ok(iptv.setVod({ pl: id, id: '8', hidden: true }).ok);
  assert.ok(iptv.setVod({ pl: id, id: '7', notNew: true }).ok);
  assert.strictEqual(iptv.vodPage('vod', id, 'new', 0).items.length, 0, 'left out of the new ones');
  assert.strictEqual(iptv.vodPage('vod', id, '7', 0).items.length, 60, 'its own row stays');
  assert.ok(iptv.setVod({ pl: id, id: '7', notNew: false }).ok);
  console.log('  ✓ films are read by category and by name, with the hidden left out');

  assert.strictEqual(iptv.vodPlay('vod', id, '1/../2', 'mkv'), null);
  assert.strictEqual(iptv.vodPlay('vod', id, '229', 'm/k'), null);
  var closed = 0;
  iptv._accountRelays()[id] = [{ chan: 'x5', stop: function () { closed++; } }];
  assert.strictEqual(iptv.vodPlay('vod', id, '229', 'mkv').url, 'http://127.0.0.1:' + provider.address().port + '/movie/sven/pa%20ss/229.mkv');
  assert.strictEqual(closed, 1, 'a channel relayed from the account gives way');
  delete iptv._accountRelays()[id];
  console.log('  ✓ a film\'s link is the account\'s, and its channels give way to it');

  var film = newest.items[0];
  assert.strictEqual(iptv.setVodProgress({ pl: id, film: film, pos: 20, dur: 5400 }).kept, false, 'only looked into');
  assert.ok(iptv.setVodProgress({ pl: id, film: film, pos: 600, dur: 5400 }).kept);
  assert.strictEqual(iptv.vodPlay('vod', id, '229', 'mkv').pos, 600);
  assert.strictEqual(iptv.vod('vod', true).continuing[0].n, 'Harbour 129');
  assert.strictEqual(iptv.vodPage('vod', id, '7', 2).items[9].pos, 600);
  iptv.setVodProgress({ pl: id, film: film, pos: 5300, dur: 5400 });
  assert.strictEqual(iptv.vod('vod', true).continuing.length, 0, 'watched to its credits');
  assert.strictEqual(iptv.vodPage('vod', id, '7', 2).items[9].seen, true);
  iptv.setVodProgress({ pl: id, film: film, forget: true });
  assert.strictEqual(iptv.vodPage('vod', id, '7', 2).items[9].seen, undefined);
  assert.strictEqual(iptv.setVodProgress({ pl: '../x', film: film, pos: 600 }).ok, false);
  console.log('  ✓ where a film was left is kept until it is finished');

  iptv.vodSearch('vod', id, 'harbour 12', false, '', function (r) {
    assert.deepEqual([r.ok, r.total, r.items[0].n], [true, 12, 'Harbour 12'], 'the name itself first: ' + JSON.stringify(r).slice(0, 200));
    iptv.vodInfo(id, '229', function (i) {
      assert.deepEqual(i, { ok: true, info: { plot: 'A harbour.', seconds: 5400, width: 3840, video: 'hevc', audio: 'eac3', channels: 6 } });
      console.log('  ✓ films are found by name, and described');
      refuse = true;
      iptv.setVod({ on: true });
      when(function () { var p = iptv._state().config.playlists[0]; return p.state.vod && p.state.vod.error; }, function () {
        assert.strictEqual(iptv.vod('vod', false).state, 'ready', 'the last list stays');
        assert.ok(!iptv._state().config.playlists[0].loginRefused, 'films refused leave the account\'s channels alone');
        assert.strictEqual(iptv.setVod({ on: false }).state, 'off');
        assert.strictEqual(iptv.vodPage('vod', id, '7', 0).ok, false);
        console.log('  ✓ a refusal of the films keeps the last list, and the channels');
        iptv.setVod({ kind: 'series', on: true });
        when(function () { return iptv.vod('series', false).state === 'ready'; }, function () { series(id); });
      });
    });
  });
}

function series(id) {
  var items = iptv.vodPage('series', id, '7', 0).items;
  assert.deepEqual(items, [{ id: '41', n: 'Late Tides', c: '7', a: 20, pl: id }, { id: '40', n: 'Tides', c: '7', y: 2010, p: 'http://img.test/s.jpg', a: 10, pl: id }]);
  assert.strictEqual(iptv.vod('vod', false).state, 'off', 'the films have a switch of their own');
  assert.strictEqual(iptv.vodPlay('series', id, '501', 'mkv').url, 'http://127.0.0.1:' + provider.address().port + '/series/sven/pa%20ss/501.mkv');
  assert.strictEqual(iptv.vodPlay('other', id, '501', 'mkv'), null);
  var one = { id: '501', s: 1, e: 1 }, two = { id: '502', s: 1, e: 2 };
  function at(body) { body.pl = id; body.series = items[1]; return iptv.setVodProgress(body); }
  function going() { return iptv.vod('series', true).continuing.map(function (f) { return [f.id, f.ep.id, f.pos || 0]; }); }
  assert.strictEqual(at({ episode: one, next: two, pos: 10, dur: 2400 }).kept, false, 'only looked into');
  at({ episode: one, next: two, pos: 600, dur: 2400 });
  assert.deepEqual(going(), [['40', '501', 600]]);
  at({ episode: one, next: two, pos: 2390, dur: 2400 });
  assert.deepEqual(going(), [['40', '502', 0]], 'the next episode is up');
  iptv.seriesInfo(id, '40', function (r) {
    assert.deepEqual(r, { ok: true, info: { plot: 'Of tides.' }, seasons: [{ s: 1, episodes: [{ id: '501', e: 1, x: 'mkv', n: 'Ebb' }, { id: '502', e: 2, x: 'mkv' }] }], last: two, eps: { 501: [-1, 2400] }, done: 0 });
    at({ episode: two, pos: 2390, dur: 2400 });
    assert.deepEqual(going(), [], 'watched to the last episode');
    at({ episode: one, next: two, seen: false });
    assert.deepEqual(iptv.vod('series', true).continuing, [], 'a mark taken off starts nothing');
    assert.strictEqual(at({ episode: { id: '../1', s: 1, e: 1 }, pos: 600 }).ok, false);
    console.log('  ✓ series are read, and go on with the next episode');
    favourites(id);
  });
}

function favourites(id) {
  function ids(cat) { return iptv.vodPage('series', id, cat, 0).items.map(function (f) { return f.id; }); }
  assert.deepEqual(ids('first'), ['41', '40'], 'the highest ids until more are seen');
  assert.deepEqual(iptv.vod('series', true).first, [id]);
  assert.strictEqual(iptv.vod('series', true).episodes, undefined, 'without favourites, every series is news');
  assert.deepEqual(iptv.vodPage('series', id, '7', 0, true).items[1], { pl: id, id: '40', n: 'Tides', c: '7', y: 2010 }, 'no poster for the dashboard');
  iptv.vodSearch('series', id, 'tides', true, '7', function (all) {
    assert.strictEqual(all.total, 2);
    iptv.vodSearch('series', id, 'tides', true, '8', function (none) {
      assert.deepEqual([none.ok, none.total], [true, 0], 'a search within a category stays in it');
      starred();
    });
  });
  function starred() { iptv.setVodFavourite({ kind: 'series', pl: id, id: '40', on: true }, function (r) {
    assert.deepEqual(r, { ok: true, on: true });
    assert.deepEqual(iptv.vod('series', true).episodes, [], 'a favourite without a new episode is no news');
    assert.strictEqual(iptv.vod('series', true).favourites[0].p, 'http://img.test/s.jpg');
    assert.strictEqual(iptv.vod('series', false).favourites[0].p, undefined);
    assert.ok(iptv.setVod({ kind: 'series', pl: id, id: '7', hidden: true }).ok);
    assert.deepEqual(ids('new'), ['40'], 'a favourite stays among the new ones with its category hidden');
    assert.deepEqual(iptv.vod('series', true).first, [], 'no empty row of new series');
    assert.ok(iptv.setVod({ kind: 'series', pl: id, id: '7', hidden: false }).ok);
    // The provider adds a series with a low id among many it had, and a favourite gets an episode.
    var now = Math.floor(Date.now() / 1000);
    for (var i = 0; i < 6; i++) more.push({ series_id: 50 + i, name: 'Old ' + i, category_id: '7', last_modified: '5' });
    read2(function () {
      assert.deepEqual(ids('first').slice(0, 3), ['55', '54', '53'], 'most of the list new at once is no news');
      more.push({ series_id: 9, name: 'Brand New', category_id: '7', last_modified: '6' });
      more.push({ series_id: 60, name: 'Lagoon', category_id: '7', last_modified: String(now + 5) });
      iptv.setVodFavourite({ kind: 'series', pl: id, id: '41', on: true }, function () {
        more.push({ series_id: 41, name: 'Later Tides', category_id: '7', last_modified: String(now) });
        read2(function () {
          assert.deepEqual(ids('first').slice(0, 3), ['60', '9', '55'], 'those not seen before lead, whatever their id');
          assert.deepEqual(iptv.vod('series', true).episodes.map(function (f) { return f.id; }), ['41'], 'only the favourites\' new episodes');
          var ebb = { id: '700', s: 1, e: 1 }, later = { id: '41', n: 'Later Tides', c: '7' };
          iptv.setVodProgress({ pl: id, series: later, episode: { id: '699', s: 1, e: 0 }, next: ebb, seen: true });
          assert.strictEqual(iptv.vod('series', true).episodes.length, 1, 'an older episode watched changes nothing');
          iptv.setVodProgress({ pl: id, series: later, episode: ebb, pos: 2300, dur: 2400, newest: true });
          assert.deepEqual([iptv.vod('series', true).episodes.length, ids('new').indexOf('41')], [0, -1], 'its latest episode watched past 95 %, a series is no news');
          iptv.setVodProgress({ pl: id, series: later, episode: ebb, seen: false, newest: true });
          assert.strictEqual(iptv.vod('series', true).episodes.length, 1, 'and is again with the mark taken off');
          assert.deepEqual(ids('new').slice(0, 2), ['41', '60'], 'a favourite changed lately leads the new ones');
          iptv.setVodFavourite({ kind: 'series', pl: id, id: '40', on: false }, function () {
            assert.deepEqual(iptv.vod('series', true).favourites.map(function (f) { return f.n; }), ['Later Tides'], 'a favourite follows the list');
            console.log('  ✓ favourites are kept, and series new to the provider told apart');
            olderList(id);
          });
        });
      });
    });
  });
  }
  function read2(cb) {
    var at = iptv._state().current[id].series;
    iptv.setVod({ kind: 'series', on: true });
    when(function () { return iptv._state().current[id].series !== at; }, cb);
  }
}

// A list an older version published, without what the pages now show, is read again at the start.
function olderList(id) {
  var was = iptv._state().current[id].series, index = path.join(stateDir, 'iptv', id, was, 'index.json');
  if (!fs.existsSync(index)) index = path.join(stateDir, id, was, 'index.json');
  var doc = JSON.parse(fs.readFileSync(index, 'utf8'));
  delete doc.v;
  fs.writeFileSync(index, JSON.stringify(doc));
  iptv.stop();
  iptv.init({ stateDir: stateDir, clients: function () { return [CURL]; }, onChange: check, catchupMs: 0 });
  iptv.start();
  assert.deepEqual(iptv.vod('series', true).favourites.map(function (f) { return f.id; }), ['41'], 'favourites outlast a restart');
  when(function () { return iptv._state().current[id].series !== was; }, function () {
    console.log('  ✓ a list from an older version is read again');
    finish();
  });
}

function finish() {
  setImmediate(function () {
    clearTimeout(guard);
    iptv.stop();
    provider.close();
    console.log('ALL test-iptv-vod.js assertions passed!\n');
    process.exit(0);
  });
}
