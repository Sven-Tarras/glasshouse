/*
 * A channel's guide with its day in it twice (lib/iptv-worker tidy): one
 * programme at a time, as the grid draws them.
 *
 * Strict ES5: the test runs on node 0.12.
 */
var assert = require('assert');
var worker = require('../server/lib/iptv-worker');

var MIN = 60000, DAY = Date.UTC(2026, 11, 24);
function at(hm) { var p = hm.split(':'); return DAY + (+p[0] * 60 + +p[1]) * MIN; }
function guide(rows) {
  return rows.map(function (r) { return { start: at(r[0]), stop: r[1] ? at(r[1]) : null, title: r[2] }; });
}
function shown(rows, shift) {
  return worker._tidy(guide(rows), shift || 0).map(function (p) {
    return new Date(p.start).toISOString().slice(11, 16) + '-' + new Date(p.stop).toISOString().slice(11, 16) + ' ' + p.title;
  });
}

// Two schedules five minutes apart: the one begun is followed.
var twice = [['12:35', '13:00', 'b0'], ['12:40', '13:05', 'a0'], ['13:00', '13:25', 'b1'], ['13:05', '13:30', 'a1'], ['13:25', '13:45', 'b2'], ['13:30', '13:50', 'a2']];
assert.deepEqual(shown(twice), ['12:35-13:00 b0', '13:00-13:25 b1', '13:25-13:45 b2']);
assert.deepEqual(shown(twice.slice(1)), ['12:40-13:05 a0', '13:05-13:30 a1', '13:30-13:50 a2'], 'whichever comes first');

// A programme listed a little too long gives way to the next.
assert.deepEqual(shown([['10:00', '11:03', 'long'], ['11:00', '12:00', 'next']]), ['10:00-11:00 long', '11:00-12:00 next']);
// One inside another is left out.
assert.deepEqual(shown([['20:00', '23:00', 'film'], ['21:45', '22:00', 'news'], ['23:00', '23:30', 'late']]), ['20:00-23:00 film', '23:00-23:30 late']);
// Programmes end to end, with a gap or with no stop are as they were.
assert.deepEqual(shown([['08:00', '09:00', 'x'], ['09:00', '', 'y'], ['10:00', '10:30', 'z'], ['11:00', '12:00', 'w']]),
  ['08:00-09:00 x', '09:00-10:00 y', '10:00-10:30 z', '11:00-12:00 w']);
assert.deepEqual(shown(twice, 60 * MIN), ['13:35-14:00 b0', '14:00-14:25 b1', '14:25-14:45 b2'], 'with the hours moved');
console.log('ok - a doubled guide shows one programme at a time');
