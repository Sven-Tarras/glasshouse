/**
 * test/test-home-iptv-lineup.js - the full-screen player takes up a lineup
 * changed while it is open
 *
 * Strict ES5: runs on node 0.12.
 */
var assert = require('assert');
var fs = require('fs');
var path = require('path');

console.log('Running test-home-iptv-lineup.js ...');

var mod = fs.readFileSync(path.join(__dirname, '..', 'server', 'assets', 'home-iptv-ui.js'), 'utf8');

function el() {
  var e = { style: {}, className: '', innerHTML: '', textContent: '', clientHeight: 0 };
  e.classList = { add: function () {}, remove: function () {}, toggle: function () {}, contains: function () { return false; } };
  e.addEventListener = e.setAttribute = e.removeAttribute = function () {};
  e.getAttribute = e.querySelector = function () { return null; };
  e.querySelectorAll = function () { return []; };
  e.appendChild = function (c) { return c; };
  e.insertBefore = function () {};
  e.getBoundingClientRect = function () { return { left: 0, top: 0, width: 1, height: 1 }; };
  return e;
}

function ch(key, number) { return { id: 'p:' + key, pl: 'p', key: key, name: key.toUpperCase(), number: String(number), sid: 's', group: 'G' }; }

/*
 * Home with the module installed: server.lineup is what /api/iptv/lineup
 * answers, deps what the module gave its player, timers run by run().
 */
function home(keys) {
  var els = {}, timers = [], noop = function () {};
  var x = { played: [], reads: 0, toasts: [], held: null, hold: false };
  x.set = function (list, revision) {
    x.revision = revision;
    x.lineup = { ok: true, revision: revision, sections: [{ id: 's', name: 'S', kind: 'pick' }], favourites: [], lists: [],
      channels: list.map(function (k, i) { return ch(k, i + 1); }) };
  };
  x.set(keys, 1);
  var stream = { item: null, gen: 0, playing: false };
  var win = {
    TVWebHomeIptv: { create: function (deps) {
      x.deps = deps;
      return { state: stream, lease: noop, open: noop, releaseMse: noop, streamEvent: noop, release: noop, tracks: {},
        play: function (it, muted, onState) { stream.item = it; stream.onState = onState; x.played.push(it.key); },
        stop: function () { stream.item = null; } };
    }, bufferedAhead: function () { return 0; }, createCushionMemo: function () { return {}; } },
    localStorage: { getItem: function () { return null; }, setItem: noop, removeItem: noop }, addEventListener: noop,
    // What Home loads before the module: the name helpers, and the channel finder, not needed here.
    TVWebIptvNames: require('../server/assets/iptv-names.js'),
    TVWebIptvFinder: { install: function () {
      return { openFind: noop, close: noop, key: noop, click: noop, hover: noop, isTyping: noop };
    } }
  };
  var doc = { hidden: false, createElement: el, querySelectorAll: function () { return []; }, addEventListener: noop };
  var page = fs.readFileSync(path.join(__dirname, '..', 'server', 'assets', 'home.html'), 'utf8');
  var from = page.indexOf('  function iptvHost() {'), h = {};
  page.slice(from, page.indexOf('\n  }\n', from)).replace(/^ {4,6}([A-Za-z_$][\w$]*):/gm, function (m, n) { h[n] = noop; return m; });
  h.$ = function (id) { if (!els[id]) { els[id] = el(); els[id].parentNode = el(); } return els[id]; };
  h.KEY = { left: 37, up: 38, right: 39, down: 40, ok: 13, back: 461, chUp: 33, chDown: 34 };
  h.state = { col: {}, row: 0 };
  h.tilePreview = { gen: 0 };
  h.previewState = {};
  h.t = function (k, en) { return en; };
  h.esc = String;
  h.items = function () { return []; };
  h.toast = function (s) { x.toasts.push(s); };
  h.layout = function () { return { rows: [], off: [] }; };
  h.data = function () { return { iptv: [], iptvStatus: { lineup: 1, lineupRevision: x.catalogue || 1 } }; };
  h.rowOff = function () { return true; };
  h.postJson = noop;
  h.getJson = function (url, cb) {
    if (url !== '/api/iptv/lineup') return;
    x.reads++;
    var reply = JSON.parse(JSON.stringify(x.lineup));
    if (x.hold) x.held = function () { cb(reply); }; else cb(reply);
  };
  var run = new Function('window', 'document', 't', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Image', 'console',
    mod + '\nreturn window.TVWebHomeIptvUi;');
  x.api = run(win, doc, h.t, function (fn, ms) { timers.push({ fn: fn, ms: ms }); return timers.length; },
    function (id) { if (id) timers[id - 1].fn = null; }, noop, noop, function () {}, console).install(h);
  x.run = function (max) { timers.forEach(function (tm) { var fn = tm.fn; if (fn && tm.ms <= max) { tm.fn = null; fn(); } }); };
  x.api.loadLineup();
  x.open = function (key) { x.api.openPlayer(x.api.lineupItems().filter(function (c) { return c.key === key; })[0]); };
  x.key = function (name) { x.api.playerKey(h.KEY[name]); };
  x.lease = function () { x.deps.onLease({ ok: true, lineupRevision: x.revision }); };
  x.items = function () { return x.api.player.items.map(function (c) { return c.key; }); };
  x.on = function () { return x.api.player.items[x.api.player.idx].key; };
  x.fail = function () { stream.onState('failed', 'no-stream'); };
  x.message = function () { return els.pmsg.innerHTML; };
  x.stream = stream;
  return x;
}

(function () {
  var x = home(['a', 'b', 'c']);
  x.open('b');
  assert.deepEqual(x.items(), ['a', 'b', 'c']);
  x.lease();
  assert.strictEqual(x.reads, 1, 'the same revision reads nothing');
  var item = x.stream.item;
  x.set(['c', 'n', 'b'], 2);
  x.lineup.channels[2].name = 'Renamed';
  x.lease();
  assert.deepEqual(x.items(), ['c', 'n', 'b'], 'the new channels and order');
  assert.strictEqual(x.on(), 'b', 'the channel on screen stays');
  assert.strictEqual(x.api.player.items[2], item, 'and is the one the stream is tied to');
  assert.strictEqual(item.name + item.number, 'Renamed3');
  assert.deepEqual(x.played, ['b'], 'nothing is played again');
  assert.strictEqual(x.reads, 2, 'an older revision from the catalogue does not ask again and again');
  console.log('  ✓ a lineup changed while a channel plays is taken up, and the channel plays on');
})();

(function () {
  var x = home(['a', 'old', 'c']);
  x.open('old');
  x.set(['a', 'new', 'c'], 2);
  x.lease();
  x.fail();
  assert.deepEqual(x.items(), ['a', 'old', 'new', 'c'], 'one taken out keeps its place until it is left');
  assert.ok(/no longer in the lineup/.test(x.message()), x.message());
  x.key('chUp');
  assert.strictEqual(x.items().indexOf('old'), -1, 'and then goes');
  assert.notStrictEqual(x.on(), 'old');
  x.run(1000);
  assert.deepEqual(x.played, ['old', x.on()]);
  // The failure first and the lineup after it: the message follows.
  var y = home(['a', 'old']);
  y.open('old');
  y.fail();
  assert.ok(/isn.t playing/.test(y.message()));
  y.set(['a'], 2);
  y.lease();
  assert.ok(/no longer in the lineup/.test(y.message()));
  console.log('  ✓ a channel taken out of the lineup says so, and is gone once left');
})();

(function () {
  ['chUp', 'chDown'].forEach(function (dir) {
    var x = home(['a', 'old', 'c', 'd']);
    x.open('old');
    x.set(['a', 'new', 'c', 'd'], 2);
    x.lease();
    x.key(dir);
    assert.ok(x.on() === 'a' || x.on() === 'new', dir + ' goes to a neighbour, not ' + x.on());
    assert.deepEqual(x.items(), ['a', 'new', 'c', 'd']);
  });
  console.log('  ✓ channel up and down go on from where the removed channel was');
})();

(function () {
  var x = home(['a', 'b', 'c']);
  x.open('a');
  x.key('left');
  assert.ok(x.api.player.list, 'the channel list is open');
  x.set(['a', 'c'], 2);
  x.lease();
  assert.deepEqual(x.items(), ['a', 'b', 'c'], 'an open list is not changed under the viewer');
  x.key('down');
  x.key('ok');
  assert.deepEqual(x.items(), ['a', 'c'], 'closed, it is');
  assert.strictEqual(x.on(), 'a', 'a channel picked that is gone changes nothing');
  assert.strictEqual(x.toasts.length, 1);
  console.log('  ✓ an open channel list takes the new lineup once closed');
})();

(function () {
  var x = home(['a', 'b']);
  x.open('a');
  x.set(['a', 'c'], 2);
  x.hold = true;
  x.lease();
  var first = x.held;
  x.set(['a', 'd'], 3);
  x.lease();
  assert.strictEqual(x.reads, 2, 'one read at a time');
  x.hold = false;
  first();
  assert.deepEqual(x.items(), ['a', 'd'], 'a change during the read is read after it');
  assert.strictEqual(x.reads, 3);
  x.lease();
  assert.strictEqual(x.reads, 3);
  console.log('  ✓ a change heard of during a read is not lost');
})();

(function () {
  var x = home(['a']);
  x.set(['a', 'zdf-hd', 'zdf-fhd', 'c'], 2);
  x.lineup.channels[1].name = 'ZDF HD';
  x.lineup.channels[2].name = 'ZDF FHD';
  x.api.loadLineup(2);
  assert.deepEqual(x.api.lineupItems().map(function (c) { return c.key; }), ['a', 'zdf-fhd', 'c'], 'two copies of a channel are one entry, the better picture');
  x.open('a');
  x.key('chUp');
  x.run(1000);
  assert.strictEqual(x.on(), 'zdf-fhd', 'channel up reaches it once');
  x.fail();
  assert.strictEqual(x.on(), 'zdf-hd', 'a copy that will not play gives way to the next');
  x.run(1000);
  assert.deepEqual(x.played, ['a', 'zdf-fhd', 'zdf-hd']);
  assert.strictEqual(x.api.lineupItems().length, 3, 'still one entry');
  // A copy in another section: one entry still.
  x.set(['a', 'zdf-hd', 'zdf-fhd'], 3);
  x.lineup.channels[1].name = 'ZDF HD';
  x.lineup.channels[2].name = 'ZDF FHD';
  x.lineup.channels[2].sid = 't';
  x.lineup.sections.push({ id: 't', name: 'T', kind: 'group' });
  x.api.loadLineup(3);
  assert.deepEqual(x.api.lineupItems().map(function (c) { return c.key; }), ['a', 'zdf-hd'], 'across sections too, where the first copy stands');
  console.log('  ✓ copies of a channel in other qualities are one entry, and one that fails gives way to the next');
})();

(function () {
  var x = home(['a']);
  var channels = [['*** DYN Programm Guide ***', 'DYN'], ['*** DYN Programm Guide ***', 'DYN (Backup)'], ['DE: DYN Event 1 HD', 'DYN'],
    ['DE: DYN Event 1 FHD', 'DYN'], ['DE: DYN Event 1 HD', 'DYN (Backup)'], ['Eurosport 1 HD', 'Sport'], ['Eurosport 1 FHD', 'Sport (Backup)'],
    ['DYN Sport Mix HD', 'DYN'], ['DYN Sport Mix HD', 'DYN (Backup)'], ['DAZN Extra HD', 'DAZN Event'], ['DAZN Extra HD', 'DAZN Event Backup'],
    ['DAZN 1 HD', 'DAZN'], ['DAZN 1 FHD', 'Sport']];
  x.set(channels.map(function (c, i) { return 'g' + i; }), 2);
  channels.forEach(function (c, i) { x.lineup.channels[i].name = c[0]; x.lineup.channels[i].group = c[1]; });
  x.api.loadLineup(2);
  assert.deepEqual(x.api.lineupItems().map(function (c) { return c.id; }), ['p:g0', 'p:g1', 'p:g3', 'p:g4', 'p:g6', 'p:g7', 'p:g8', 'p:g9', 'p:g10', 'p:g12'],
    'each guide its own entry, an event or a channel of an event group one per group, other channels one across groups');
  console.log('  \u2713 programme guides are never copies, and event channels only within their group');
})();

(function () {
  var x = home(['a']);
  var spelt = ['Crime+Investigation HD', 'Crime & Investigation (Sat)', 'Nick Jr.', 'Nick. Jr. HD', 'ANIXE HD Serie HD', 'Anixe Serie HD',
    'Motorvision TV (Sat)', 'Motorvision+ TV HD', 'RTL', 'RTL+', 'Sport1', 'Sport1+', 'Warner TV Serie HD', 'Warner TV Serien',
    'ZDF Neo HD', 'ZDFneo HD', 'RTL up HD', 'RTLup HD (Web 1080p)', 'Sky Sport 1', 'Sky Sport 10', 'Sky Sport UHD #1'];
  x.set(spelt.map(function (n, i) { return 'c' + i; }), 2);
  spelt.forEach(function (n, i) { x.lineup.channels[i].name = n; });
  x.api.loadLineup(2);
  assert.strictEqual(x.api.lineupItems().length, 14, 'seven channels spelt two ways are one entry each, RTL+, Sport1+, Sky Sport 10 and UHD #1 stay apart');
  console.log('  ✓ a channel spelt two ways by the provider is one entry');
})();

(function () {
  var x = home(['a']);
  var spelt = ['Sky Sport 2 HD (Web 1080p)', 'Sky Sport 2 (Mobil)', 'Sky Sport 2 HD (Kabel)', 'Sky Sport 2 HD (720p)', 'Sky Sport 2 HD (Sat)',
    'Sky Sport 2 HD', 'Sky Sport 2 FHD (Sat)', 'Sky Sport 2 (Web 720p)'];
  x.set(['a', 'web1080', 'mobil', 'kabel', '720', 'sat', 'hd', 'fhd', 'web720'], 2);
  spelt.forEach(function (n, i) { x.lineup.channels[i + 1].name = n; });
  x.api.loadLineup(2);
  assert.deepEqual(x.api.lineupItems().map(function (c) { return c.key; }), ['a', 'fhd'], 'the best copy that is not on the web');
  x.open('fhd');
  x.run(1000);
  ['hd', 'sat', 'kabel', '720', 'web1080', 'web720', 'mobil'].forEach(function (next) {
    x.fail();
    assert.strictEqual(x.on(), next, 'then ' + next);
    x.run(1000);
  });
  console.log('  ✓ copies on the web come after the others, copies for phones last');
})();

(function () {
  // Marks in brackets are marks too: the three copies one channel.
  var names = require('../server/assets/iptv-names.js');
  var seen = ['DE: Sky Cinema Blockbuster HD', 'DE: Sky Cinema Blockbuster HD (HEVC)', 'DE: Sky Cinema Blockbuster HD (720p)'].map(names.tidyName);
  assert.deepEqual(seen.map(function (n) { return n.name; }), ['Sky Cinema Blockbuster', 'Sky Cinema Blockbuster', 'Sky Cinema Blockbuster']);
  assert.deepEqual(seen.map(function (n) { return names.tagText(n.tags); }), ['HD', 'HEVC HD', '720p HD']);
  assert.strictEqual(names.tidyName('Pro7 (Austria)').name, 'Pro7 (Austria)', 'other words in brackets stay');
  // How it is received counts as a mark in brackets: Sat, Kabel, Web with its size, Mobil, Low bit.
  var ways = ['13th Street HD (Sat)', '13th Street HD (Web 1080)', 'RTL (Low bit)', 'X (Mobile)'].map(names.tidyName);
  assert.deepEqual(ways.map(function (n) { return n.name + '|' + names.tagText(n.tags); }),
    ['13th Street|Sat HD', '13th Street|Web 1080p HD', 'RTL|Low bit', 'X|Mobil']);
  assert.strictEqual(names.tidyName('Y (Test)').name, 'Y (Test)');
  console.log('  ✓ quality marks in brackets are read as marks');
})();

console.log('ALL test-home-iptv-lineup.js assertions passed!\n');
