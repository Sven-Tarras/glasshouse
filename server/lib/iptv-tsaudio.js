/*
 * A channel's sound tracks, for the IPTV relay (lib/iptv relayStream): a
 * satellite tuner's, an HDHomeRun's, and any MPEG-TS channel of a playlist.
 *
 * An Enigma2 receiver streams a channel with every sound track it carries
 * (TVN 7 HD from 13°E: Polish in MPEG audio and the original in AC-3), but
 * the TV's own player plays the first one the PMT lists and offers no other
 * (webOS 11 listed one audio track for such a stream). This reads the
 * tracks from the channel's PMT and, once one is chosen by PID or language,
 * rewrites each PMT to list that one alone and drops the others' packets, so
 * the TV's player has no other to choose. Nothing chosen, the stream passes
 * as it came.
 *
 * The receiver passes the transponder's whole PAT (TVN 7 HD's lists 19
 * programs), so the channel's PMT is found by its program number, the
 * service ID in its reference. Its PMT can take more than one packet (TVN 7
 * HD's is 194 bytes, with 80 of CA and other program descriptors): PMT
 * packets are held until the section is whole, then passed on as they came,
 * or as the rewritten section in as many packets as it needs, counted on
 * from the receiver's continuity counter.
 *
 * Strict ES5 for Node 0.12 on webOS 4.
 */
'use strict';

var allocBuffer = require('./util').allocBuffer;

var PACKET = 188;
var SYNC = 0x47;
// A section is at most 1024 bytes; more held than that is not a PMT being built.
var MAX_SECTION = 1024;

// Stream types that are sound by themselves.
var AUDIO_TYPES = { 3: 'MPEG', 4: 'MPEG', 15: 'AAC', 17: 'AAC', 129: 'AC-3', 135: 'E-AC-3' };
// Stream types of video, for StreamInfo.
var VIDEO_TYPES = { 2: 'MPEG-2', 0x1b: 'H.264', 0x24: 'HEVC' };
// A private stream (type 6) is sound when it carries one of these descriptors.
var AUDIO_DESCRIPTORS = { 106: 'AC-3', 122: 'E-AC-3', 123: 'DTS', 124: 'AAC' };
// ISO 639 descriptor, with its audio type (3: a description for the visually impaired).
var LANGUAGE = 10;
var VISUAL_IMPAIRED = 3;
// Teletext descriptor: per page a language, a type (2: subtitles, 5: for the hard of hearing), magazine and page.
var TELETEXT = 0x56;
var TELETEXT_SUBTITLES = 2;
var TELETEXT_HARD_OF_HEARING = 5;
// Subtitling descriptor: per language a type (0x10 to 0x14: subtitles, 0x20 to 0x24: for the hard of hearing) and two pages (lib/iptv-dvbsub).
var DVB_SUBTITLES = 0x59;

var CRC_TABLE = (function () {
  var t = [], c, i, j;
  for (i = 0; i < 256; i++) {
    c = i << 24;
    for (j = 0; j < 8; j++) c = c & 0x80000000 ? (c << 1) ^ 0x04c11db7 : c << 1;
    t.push(c >>> 0);
  }
  return t;
})();

// The CRC-32 of MPEG-2 sections (not zlib's).
function crc32(buf, from, to) {
  var crc = 0xffffffff;
  for (var i = from; i < to; i++) crc = ((crc << 8) ^ CRC_TABLE[((crc >>> 24) ^ buf[i]) & 0xff]) >>> 0;
  return crc >>> 0;
}

/*
 * want: { pid } for a track by its PID, or { lang } for the first track in
 * that language (a description for the visually impaired only when nothing
 * else has it); with both, the language where the PID is gone. Any missing from the stream, it passes as it came.
 * program: the channel's program number (its service ID); without one, a PAT
 * with a single program names the PMT; -1, the first program a PAT lists.
 */
function TsAudio(want, program) {
  this.want = want || {};
  this.program = program || 0;
  this.carry = null;
  this.pmtPid = -1;
  // The PMT being gathered: its packets as they came, and the section's bytes.
  this.held = [];
  this.section = null;
  this.cc = -1;
  // [{ pid, lang, codec, ad }] once a PMT was read; null until then.
  this.tracks = null;
  // Teletext subtitle pages: [{ pid, lang, magazine, page, hoh }], and DVB subtitles: [{ pid, lang, dvb, page, extra, hoh }].
  this.subs = [];
  // Every packet, for lib/iptv-teletext and lib/iptv-dvbsub; the channel's video PID, for the relay's clock.
  this.onPacket = null;
  // Which of them it needs, by PID and whether one starts a PES; without this, all.
  this.wants = null;
  // The bytes of those it did not, for StreamInfo's bitrate.
  this.skipped = 0;
  this.videoPid = -1;
  this.videoCodec = '';
  this.chosen = -1;
  this.drop = {};
  this.onTracks = null;
}

// Bytes from the tuner in; the bytes to pass on out (possibly empty).
TsAudio.prototype.feed = function (chunk) {
  var data = this.carry ? Buffer.concat([this.carry, chunk]) : chunk;
  this.carry = null;
  var out = [], i = alignment(data, 0), runFrom = -1;
  while (i >= 0 && i + PACKET <= data.length) {
    if (data[i] !== SYNC) {
      if (runFrom >= 0) { out.push(data.slice(runFrom, i)); runFrom = -1; }
      i = alignment(data, i + 1);
      continue;
    }
    // Most packets are picture and sound that go on as they came: passed over without a slice of their own.
    var pid = ((data[i + 1] & 0x1f) << 8) | data[i + 2];
    if (pid !== 0 && pid !== this.pmtPid && !this.drop[pid] && (!this.onPacket || (this.wants && !this.wants(pid, (data[i + 1] & 0x40) !== 0)))) {
      if (runFrom < 0) runFrom = i;
      this.skipped += PACKET;
      i += PACKET;
      continue;
    }
    var p = data.slice(i, i + PACKET);
    var sent = this.packet(p);
    if (sent === p) {
      if (runFrom < 0) runFrom = i;
    } else {
      // Unchanged packets go out as runs of the input; anything else ends the run.
      if (runFrom >= 0) { out.push(data.slice(runFrom, i)); runFrom = -1; }
      if (sent) out.push(sent);
    }
    i += PACKET;
  }
  if (runFrom >= 0) out.push(data.slice(runFrom, i));
  if (i >= 0 && i < data.length) this.carry = data.slice(i);
  if (!out.length) return allocBuffer(0);
  return out.length === 1 ? out[0] : Buffer.concat(out);
};

// The packet as it goes on: itself, null (dropped or held), or the bytes that replace it.
TsAudio.prototype.packet = function (p) {
  var pid = ((p[1] & 0x1f) << 8) | p[2], start = (p[1] & 0x40) !== 0;
  if (this.onPacket) this.onPacket(p, pid);
  if (this.drop[pid]) return null;
  var at = payloadAt(p);
  if (pid === this.pmtPid) return this.pmtPacket(p, at, start);
  if (pid === 0 && start && at >= 0) this.readPat(p, at);
  return p;
};

TsAudio.prototype.readPat = function (p, at) {
  var s = at + 1 + p[at];
  if (s + 8 > PACKET || p[s] !== 0) return;
  var end = Math.min(PACKET, s + 3 + (((p[s + 1] & 0x0f) << 8) | p[s + 2])) - 4;
  var found = -1, count = 0;
  for (var k = s + 8; k + 4 <= end; k += 4) {
    var number = (p[k] << 8) | p[k + 1];
    // Program 0 is the network's, not a channel.
    if (number === 0) continue;
    count++;
    var pmt = ((p[k + 2] & 0x1f) << 8) | p[k + 3];
    if (number === this.program || (this.program <= 0 && found < 0)) found = pmt;
  }
  // program -1: the first listed, as a provider's stream can list more than its channel's.
  if (found < 0 || (!this.program && count !== 1)) return;
  if (found !== this.pmtPid) {
    this.pmtPid = found;
    this.held = [];
    this.section = null;
  }
};

// A packet of the PMT's PID: held until its section is whole.
TsAudio.prototype.pmtPacket = function (p, at, start) {
  if (at < 0) return p;
  if (start) {
    // A section left unfinished goes on as it came.
    var unfinished = this.release();
    var s = at + 1 + p[at];
    if (s >= PACKET) return joinPackets(unfinished, p);
    this.held = [p];
    this.section = p.slice(s);
    return joinPackets(unfinished, this.whole());
  }
  if (!this.section) return p;
  this.held.push(p);
  this.section = Buffer.concat([this.section, p.slice(at)]);
  return this.whole();
};

// The held packets, as they came; none held, null.
TsAudio.prototype.release = function () {
  var held = this.held;
  this.held = [];
  this.section = null;
  if (held.length) this.cc = held[held.length - 1][3] & 0x0f;
  return held.length ? Buffer.concat(held) : null;
};

// The PMT section once it is whole: passed on, or rewritten; null while it is not.
TsAudio.prototype.whole = function () {
  var sec = this.section;
  if (sec.length < 3) return null;
  var length = 3 + (((sec[1] & 0x0f) << 8) | sec[2]);
  if (sec[0] !== 2 || length > MAX_SECTION) return this.release();
  if (sec.length < length) return this.held.length * PACKET > MAX_SECTION + PACKET ? this.release() : null;
  var rewritten = this.readPmt(sec.slice(0, length));
  if (!rewritten) return this.release();
  var first = this.held[0];
  this.held = [];
  this.section = null;
  return this.packets(first, rewritten);
};

/*
 * The tracks a PMT section lists, learnt; the section with one sound track
 * when one is chosen and there is more than one, else null.
 */
TsAudio.prototype.readPmt = function (sec) {
  var end = sec.length;
  if (end < 16 || crc32(sec, 0, end - 4) !== sec.readUInt32BE(end - 4)) return null;
  var pcrPid = ((sec[8] & 0x1f) << 8) | sec[9];
  var first = 12 + (((sec[10] & 0x0f) << 8) | sec[11]);
  var entries = [], tracks = [], subs = [];
  for (var k = first; k + 5 <= end - 4;) {
    var type = sec[k], esPid = ((sec[k + 1] & 0x1f) << 8) | sec[k + 2];
    var next = k + 5 + (((sec[k + 3] & 0x0f) << 8) | sec[k + 4]);
    if (next > end - 4) return null;
    var codec = AUDIO_TYPES[type] || '', lang = '', ad = false;
    for (var d = k + 5; d + 2 <= next; d += 2 + sec[d + 1]) {
      if (type === 6 && AUDIO_DESCRIPTORS[sec[d]]) codec = AUDIO_DESCRIPTORS[sec[d]];
      if (sec[d] === LANGUAGE && sec[d + 1] >= 4 && d + 6 <= next) {
        lang = String.fromCharCode(sec[d + 2], sec[d + 3], sec[d + 4]).toLowerCase().replace(/[^a-z]/g, '');
        ad = sec[d + 5] === VISUAL_IMPAIRED;
      }
      if (type === 6 && sec[d] === DVB_SUBTITLES) {
        for (var b = d + 2; b + 8 <= d + 2 + sec[d + 1] && b + 8 <= next; b += 8) {
          var sort = sec[b + 3];
          if (sort < 0x10 || sort > 0x24 || (sort > 0x14 && sort < 0x20)) continue;
          subs.push({ pid: esPid, lang: String.fromCharCode(sec[b], sec[b + 1], sec[b + 2]).toLowerCase().replace(/[^a-z]/g, ''), dvb: true,
            page: (sec[b + 4] << 8) | sec[b + 5], extra: (sec[b + 6] << 8) | sec[b + 7], hoh: sort >= 0x20 });
        }
      }
      if (type === 6 && sec[d] === TELETEXT) {
        for (var t = d + 2; t + 5 <= d + 2 + sec[d + 1] && t + 5 <= next; t += 5) {
          var kind = sec[t + 3] >> 3;
          if (kind !== TELETEXT_SUBTITLES && kind !== TELETEXT_HARD_OF_HEARING) continue;
          subs.push({ pid: esPid, lang: String.fromCharCode(sec[t], sec[t + 1], sec[t + 2]).toLowerCase().replace(/[^a-z]/g, ''),
            magazine: (sec[t + 3] & 7) || 8, page: sec[t + 4], hoh: kind === TELETEXT_HARD_OF_HEARING });
        }
      }
    }
    if (this.videoPid < 0 && VIDEO_TYPES[type]) { this.videoPid = esPid; this.videoCodec = VIDEO_TYPES[type]; }
    entries.push({ from: k, to: next, pid: esPid, audio: !!codec });
    if (codec) tracks.push({ pid: esPid, lang: lang, codec: codec, ad: ad });
    k = next;
  }
  // For a radio station's own PMT (RadioMux): its PCR's PID and each track's entry as listed.
  this.pcrPid = pcrPid;
  var esOf = this.esOf = {};
  entries.forEach(function (e) { if (e.audio) esOf[e.pid] = sec.slice(e.from, e.to); });
  this.learn(tracks, subs);
  if (this.chosen < 0 || tracks.length < 2) return null;

  var parts = [sec.slice(0, first)], chosen = this.chosen, drop = {};
  entries.forEach(function (e) {
    if (e.audio && e.pid !== chosen) {
      // The PCR may ride on a sound track: its packets still go, unlisted.
      if (e.pid !== pcrPid) drop[e.pid] = true;
      return;
    }
    parts.push(sec.slice(e.from, e.to));
  });
  this.drop = drop;
  parts.push(allocBuffer(4));
  var out = Buffer.concat(parts), length = out.length - 3;
  out[1] = (sec[1] & 0xf0) | ((length >> 8) & 0x0f);
  out[2] = length & 0xff;
  out.writeUInt32BE(crc32(out, 0, out.length - 4), out.length - 4);
  return out;
};

// A section in packets of the PMT's PID, counted on from the last one sent.
TsAudio.prototype.packets = function (first, sec) {
  var out = [], at = 0, pid = ((first[1] & 0x1f) << 8) | first[2];
  var cc = this.cc < 0 ? (first[3] & 0x0f) : (this.cc + 1) & 0x0f;
  while (at < sec.length || !out.length) {
    var p = allocBuffer(PACKET), w = 4;
    p.fill(0xff);
    p[0] = SYNC;
    p[1] = (out.length ? 0 : 0x40) | (pid >> 8);
    p[2] = pid & 0xff;
    p[3] = 0x10 | cc;
    if (!out.length) p[w++] = 0;
    var n = Math.min(PACKET - w, sec.length - at);
    sec.copy(p, w, at, at + n);
    at += n;
    out.push(p);
    this.cc = cc;
    cc = (cc + 1) & 0x0f;
  }
  return Buffer.concat(out);
};

// The tracks a PMT lists, and the one wanted among them.
TsAudio.prototype.learn = function (tracks, subs) {
  var want = this.want, chosen = -1, i;
  for (i = 0; want.pid && i < tracks.length; i++) if (tracks[i].pid === want.pid) chosen = tracks[i].pid;
  if (chosen < 0 && want.lang) {
    for (i = 0; i < tracks.length && chosen < 0; i++) if (tracks[i].lang === want.lang && !tracks[i].ad) chosen = tracks[i].pid;
    for (i = 0; i < tracks.length && chosen < 0; i++) if (tracks[i].lang === want.lang) chosen = tracks[i].pid;
  }
  subs = subs || [];
  var changed = chosen !== this.chosen || JSON.stringify(tracks) !== JSON.stringify(this.tracks) || JSON.stringify(subs) !== JSON.stringify(this.subs);
  this.chosen = chosen;
  if (chosen < 0) this.drop = {};
  this.tracks = tracks;
  this.subs = subs;
  if (changed && this.onTracks) this.onTracks(tracks, chosen, subs);
};

function joinPackets(a, b) {
  if (!a) return b;
  if (!b) return a;
  return Buffer.concat([a, b]);
}

// Where a packet's payload starts, or -1 with none.
function payloadAt(p) {
  var control = (p[3] >> 4) & 3;
  if (!(control & 1)) return -1;
  var at = 4;
  if (control & 2) at += 1 + p[4];
  return at < PACKET ? at : -1;
}

// The first offset from which two packets in a row start with the sync byte, or -1.
function alignment(data, from) {
  for (var i = from; i < data.length; i++) {
    if (data[i] !== SYNC) continue;
    if (i + PACKET >= data.length || data[i + PACKET] === SYNC) return i;
  }
  return -1;
}

/*
 * A radio station as a channel the TV's player takes: its sound with a black
 * picture. On webOS 11.2 the player refuses MPEG-TS with no video (error 4,
 * MEDIA_ERR_SRC_NOT_SUPPORTED), and plays MPEG audio layer II sent alone
 * without a sound (MP3 and AAC alone were heard), where layer II beside an
 * H.264 picture is. So: a PAT and PMT of its own (program 1, the chosen
 * track as the station's PMT lists it, its PCR where the station sends it,
 * and H.264 on BLACK_PID), every packet of the track and of its PCR as they
 * come, and one black frame (640x360, SPS, PPS and an IDR, 750 bytes made
 * with x264) 25 times a second along the track's PTS, sent up to BLACK_AHEAD
 * before the sound it goes with. At 2 frames a second the player took 6 s to
 * start, or did not in 12, and then stalled the sound waiting for pictures.
 */
var BLACK_FRAME = (function () {
  var b64 =
  'AAAAAWdCwB7cCgL/lwEQAAADABAAAAMDIPFi+AAAAAFozg8sgAAAAWWIhAS8mKAAOKMnJycnJycnJycnJycnJycnJycnJycn' +
  'JycnJycnJycnJycnJycnJydddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd' +
  'dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd' +
  'dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd' +
  'dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd' +
  'dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd' +
  'dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd' +
  'dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd' +
  'dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd' +
  'dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd' +
  'ddddddddddddddddddddddddddddddddddddddeA';
  return Buffer.from && Buffer.from !== Uint8Array.from ? Buffer.from(b64, 'base64') : new Buffer(b64, 'base64');
})();
var RADIO_PMT_PID = 0x1000, BLACK_PID = 0x1ff0, BLACK_EVERY = 3600, BLACK_AHEAD = 18000, TABLES_EVERY = 64;

var PTS_WRAP = 8589934592;

function RadioMux(sound) {
  this.sound = sound;
  this.pid = -1;
  this.tables = null;
  this.cc = { pat: 0, pmt: 0, video: 0 };
  this.sinceTables = TABLES_EVERY;
  // The PTS of the next black frame, -1 until the track's first.
  this.nextBlack = -1;
}

// Whole packets in (TsAudio's output); the station's packets out, or null before its PMT.
RadioMux.prototype.feed = function (ts) {
  var s = this.sound, i;
  if (this.pid < 0) {
    if (!s.tracks || !s.tracks.length || !s.esOf) return null;
    var t = null;
    for (i = 0; i < s.tracks.length && !t; i++) if (s.tracks[i].pid === s.chosen) t = s.tracks[i];
    for (i = 0; i < s.tracks.length && !t; i++) if (!s.tracks[i].ad) t = s.tracks[i];
    t = t || s.tracks[0];
    this.pid = t.pid;
    this.pcr = s.pcrPid;
    this.tables = radioTables(s.esOf[t.pid], this.pcr === t.pid || this.pcr === 0x1fff ? t.pid : this.pcr);
  }
  var out = [];
  for (var at = 0; at + PACKET <= ts.length; at += PACKET) {
    var p = ts.slice(at, at + PACKET), pid = ((p[1] & 0x1f) << 8) | p[2];
    if (pid !== this.pid && pid !== this.pcr) continue;
    if (this.sinceTables++ >= TABLES_EVERY) {
      this.sinceTables = 1;
      out.push(stamp(this.tables[0], this.cc.pat++), stamp(this.tables[1], this.cc.pmt++));
    }
    if (pid === this.pid && (p[1] & 0x40)) {
      var pts = pesPts(p);
      // A jump of over a second either way (a new start, a gap): the frames go on from this sound.
      if (pts >= 0 && (this.nextBlack < 0 || Math.abs(ptsAfter(this.nextBlack, pts)) > 90000)) this.nextBlack = pts;
      while (pts >= 0 && ptsAfter(this.nextBlack, pts) <= BLACK_AHEAD) {
        out = out.concat(this.black(this.nextBlack));
        this.nextBlack = (this.nextBlack + BLACK_EVERY) % PTS_WRAP;
      }
    }
    out.push(p);
  }
  return out.length ? Buffer.concat(out) : null;
};

// The black frame as a video PES at pts, in packets of BLACK_PID, the last filled out with stuffing.
RadioMux.prototype.black = function (pts) {
  var head = [0, 0, 1, 0xe0, 0, 0, 0x80, 0x80, 5,
    0x21 | ((pts / 536870912) & 0x0e), (pts >> 22) & 0xff, ((pts >> 14) & 0xfe) | 1, (pts >> 7) & 0xff, ((pts << 1) & 0xfe) | 1];
  var pes = Buffer.concat([bytes(head), BLACK_FRAME]), packets = [];
  for (var at = 0; at < pes.length;) {
    var room = Math.min(184, pes.length - at), p = allocBuffer(PACKET), fill = 184 - room;
    p[0] = 0x47;
    p[1] = (at === 0 ? 0x40 : 0) | (BLACK_PID >> 8);
    p[2] = BLACK_PID & 0xff;
    p[3] = (fill ? 0x30 : 0x10) | (this.cc.video++ & 15);
    var data = 4;
    if (fill) {
      // An adaptation field of stuffing: its length, then flags and 0xff up to the payload.
      p[4] = fill - 1;
      if (fill > 1) p[5] = 0;
      for (var k = 6; k < 4 + fill; k++) p[k] = 0xff;
      data = 4 + fill;
    }
    pes.copy(p, data, at, at + room);
    packets.push(p);
    at += room;
  }
  return packets;
};

// A PAT naming program 1 on RADIO_PMT_PID, and its PMT: H.264 on BLACK_PID and the station's own entry for its track.
function radioTables(entry, pcrPid) {
  var pat = section(0, [0x00, 0, 0, 0, 1, 0xc1, 0, 0, 0, 1, 0xe0 | (RADIO_PMT_PID >> 8), RADIO_PMT_PID & 0xff]);
  var pmtBody = [0x02, 0, 0, 0, 1, 0xc1, 0, 0, 0xe0 | (pcrPid >> 8), pcrPid & 0xff, 0xf0, 0,
    0x1b, 0xe0 | (BLACK_PID >> 8), BLACK_PID & 0xff, 0xf0, 0].concat(Array.prototype.slice.call(entry));
  return [pat, section(RADIO_PMT_PID, pmtBody)];
}

// A section in one packet of pid, with its length and CRC filled in.
function section(pid, body) {
  var p = allocBuffer(PACKET);
  p.fill(0xff);
  p[0] = 0x47;
  p[1] = 0x40 | (pid >> 8);
  p[2] = pid & 0xff;
  p[3] = 0x10;
  p[4] = 0;
  var b = body.slice(), length = b.length - 3 + 4;
  b[1] = 0xb0 | (length >> 8);
  b[2] = length & 0xff;
  for (var i = 0; i < b.length; i++) p[5 + i] = b[i];
  var crc = crc32(p, 5, 5 + b.length);
  p.writeUInt32BE(crc >>> 0, 5 + b.length);
  return p;
}

function stamp(packet, cc) {
  var p = allocBuffer(PACKET);
  packet.copy(p);
  p[3] = (p[3] & 0xf0) | (cc & 15);
  return p;
}

function bytes(list) {
  var b = allocBuffer(list.length);
  for (var i = 0; i < list.length; i++) b[i] = list[i];
  return b;
}

// How far PTS a is after b, across the 33-bit wrap: negative where it is before.
function ptsAfter(a, b) {
  var d = (a - b + PTS_WRAP) % PTS_WRAP;
  return d > PTS_WRAP / 2 ? d - PTS_WRAP : d;
}

// A packet's PES PTS, where it starts one with a PTS; else -1.
function pesPts(p) {
  var at = payloadAt(p);
  if (at < 0 || at + 14 > PACKET || p[at] !== 0 || p[at + 1] !== 0 || p[at + 2] !== 1 || !(p[at + 7] & 0x80)) return -1;
  return ((p[at + 9] & 0x0e) * 536870912) + (p[at + 10] << 22) + ((p[at + 11] & 0xfe) << 14) + (p[at + 12] << 7) + (p[at + 13] >> 1);
}

/*
 * What the relay tells Home's band of a stream it passes (lib/iptv
 * relayTracks): its bitrate, the video's frame rate from its PES time stamps
 * (the DTS where there is one, as B-frames put the PTS out of order), and
 * each sound track's channels from the first frame header read. sound: the
 * stream's TsAudio, for its video PID, codec and sound tracks.
 */
var INFO_WINDOW_MS = 4000;
var FRAME_DELTAS = 16;
// Channels by AC-3's acmod: 1+1, 1/0, 2/0, 3/0, 2/1, 3/1, 2/2, 3/2.
var ACMOD_CHANNELS = [2, 1, 2, 3, 3, 4, 4, 5];
// By AAC's channel configuration: none, mono, stereo, 3.0, 4.0, 5.0, 5.1, 7.1.
var AAC_LAYOUTS = ['', '1.0', '2.0', '3.0', '4.0', '5.0', '5.1', '7.1'];
/*
 * A provider that loses a channel can send a short clip with a notice on it,
 * repeated for as long as the channel is gone. A looping clip sends the same
 * frames again, byte for byte, where a broadcast's frames all differ: each
 * video PES is known by its size and a sample from deep in its picture data
 * (its second packet, past the slice headers that repeat), and a stream whose
 * frames of the last LOOP_JUDGED were nearly all seen before, within the last
 * LOOP_KEPT, is looping. Frames of one packet (a still scene's skipped
 * frames, identical in any broadcast) are not counted.
 */
var LOOP_KEPT = 1500;
var LOOP_JUDGED = 250;
var LOOP_SHARE = 0.9;
var LOOP_SAMPLE = 32;
function StreamInfo(sound) {
  this.sound = sound;
  this.pes = null;
  this.seenCount = {};
  this.kept = [];
  this.repeats = [];
  this.repeated = 0;
  this.loop = false;
  this.bytes = 0;
  this.skippedAt = 0;
  this.count = 0;
  this.windowFrom = 0;
  this.kbps = 0;
  this.lastStamp = -1;
  this.deltas = [];
  this.layouts = {};
}

StreamInfo.prototype.packet = function (p, pid) {
  this.bytes += PACKET;
  // The clock read every 256 packets, not each: thousands a second reach a TV's Node.
  if ((++this.count & 255) === 0) {
    var now = Date.now();
    if (!this.windowFrom) { this.windowFrom = now; this.bytes = 0; this.skippedAt = this.sound.skipped; }
    else if (now - this.windowFrom >= INFO_WINDOW_MS) {
      this.kbps = Math.round((this.bytes + this.sound.skipped - this.skippedAt) * 8 / (now - this.windowFrom));
      this.skippedAt = this.sound.skipped;
      this.windowFrom = now;
      this.bytes = 0;
    }
  }
  if (pid === this.sound.videoPid) {
    this.framePacket(p);
    if (p[1] & 0x40) this.videoStamp(p);
    return;
  }
  if (!(p[1] & 0x40)) return;
  if (this.layouts[pid] === undefined && this.isSound(pid)) this.readLayout(p, pid);
};

// Whether it reads a packet that starts a PES (TsAudio.wants): a sound track's until its channels are known, and every one of a stream without video, for the bitrate.
StreamInfo.prototype.wants = function (pid) {
  return this.sound.videoPid < 0 || (this.layouts[pid] === undefined && this.isSound(pid));
};

StreamInfo.prototype.isSound = function (pid) {
  var tracks = this.sound.tracks || [];
  for (var i = 0; i < tracks.length; i++) if (tracks[i].pid === pid) return true;
  return false;
};

StreamInfo.prototype.videoStamp = function (p) {
  var at = payloadAt(p);
  if (at < 0 || at + 19 > PACKET || p[at] !== 0 || p[at + 1] !== 0 || p[at + 2] !== 1) return;
  var flags = p[at + 7] & 0xc0, from = flags === 0xc0 ? at + 14 : flags === 0x80 ? at + 9 : -1;
  if (from < 0) return;
  var stamp = ((p[from] & 0x0e) * 536870912) + (p[from + 1] << 22) + ((p[from + 2] & 0xfe) << 14) + (p[from + 3] << 7) + (p[from + 4] >> 1);
  if (this.lastStamp >= 0) {
    var d = ptsAfter(stamp, this.lastStamp);
    // A frame is 1/120 to 1/10 s; anything else is a jump in the stream.
    if (d >= 750 && d <= 9000) {
      this.deltas.push(d);
      if (this.deltas.length > FRAME_DELTAS) this.deltas.shift();
    }
  }
  this.lastStamp = stamp;
};

// A video packet towards the frame it is part of: its size, and the sample from its second packet.
StreamInfo.prototype.framePacket = function (p) {
  var at = payloadAt(p);
  if (at < 0) return;
  if (p[1] & 0x40) {
    if (this.pes) this.frameDone(this.pes);
    this.pes = { size: 0, packets: 0, sample: 0 };
  }
  var pes = this.pes;
  if (!pes) return;
  pes.size += PACKET - at;
  if (++pes.packets === 2) {
    var from = Math.max(at, PACKET - LOOP_SAMPLE), sample = 0;
    for (var i = from; i < PACKET; i++) sample = ((sample * 31) + p[i]) % 2147483647;
    pes.sample = sample;
  }
};

StreamInfo.prototype.frameDone = function (pes) {
  if (pes.packets < 2) return;
  var sig = pes.size + ':' + pes.sample;
  var seen = this.seenCount[sig] > 0 ? 1 : 0;
  this.seenCount[sig] = (this.seenCount[sig] || 0) + 1;
  this.kept.push(sig);
  if (this.kept.length > LOOP_KEPT) {
    var gone = this.kept.shift();
    if (--this.seenCount[gone] <= 0) delete this.seenCount[gone];
  }
  this.repeats.push(seen);
  this.repeated += seen;
  if (this.repeats.length > LOOP_JUDGED) this.repeated -= this.repeats.shift();
  this.loop = this.repeats.length >= LOOP_JUDGED && this.repeated >= LOOP_JUDGED * LOOP_SHARE;
};

// The channels of the sound frame that starts this PES packet's payload, where it is one this knows.
StreamInfo.prototype.readLayout = function (p, pid) {
  var at = payloadAt(p);
  if (at < 0 || at + 9 > PACKET || p[at] !== 0 || p[at + 1] !== 0 || p[at + 2] !== 1) return;
  var es = at + 9 + p[at + 8];
  if (es + 8 > PACKET) return;
  var layout = '';
  if (p[es] === 0x0b && p[es + 1] === 0x77) {
    var bsid = p[es + 5] >> 3, acmod, lfe;
    if (bsid === 16) {
      acmod = (p[es + 4] >> 1) & 7;
      lfe = p[es + 4] & 1;
    } else if (bsid <= 10) {
      // After acmod, the mix levels it has decide where lfeon is.
      acmod = p[es + 6] >> 5;
      var bit = 3;
      if ((acmod & 1) && acmod !== 1) bit += 2;
      if (acmod & 4) bit += 2;
      if (acmod === 2) bit += 2;
      lfe = (p[es + 6 + (bit >> 3)] >> (7 - (bit & 7))) & 1;
    } else return;
    layout = ACMOD_CHANNELS[acmod] + '.' + lfe;
  } else if (p[es] === 0xff && (p[es + 1] & 0xf6) === 0xf0) {
    layout = AAC_LAYOUTS[((p[es + 2] & 1) << 2) | (p[es + 3] >> 6)] || '';
  } else if (p[es] === 0xff && (p[es + 1] & 0xe0) === 0xe0) {
    layout = (p[es + 3] >> 6) === 3 ? '1.0' : '2.0';
  } else return;
  this.layouts[pid] = layout;
};

// { video, fps, kbps, layouts: { pid: '5.1' } } as read so far.
StreamInfo.prototype.summary = function () {
  var fps = 0;
  if (this.deltas.length >= 4) {
    var sorted = this.deltas.slice().sort(function (a, b) { return a - b; });
    fps = Math.round(9000000 / sorted[sorted.length >> 1]) / 100;
  }
  return { video: this.sound.videoCodec || '', fps: fps, kbps: this.kbps, layouts: this.layouts, loop: this.loop };
};

// Seven null packets (PID 0x1fff), a datagram's worth, which a player drops.
var NULLS = (function () {
  var p = allocBuffer(PACKET * 7);
  p.fill(0xff);
  for (var at = 0; at < p.length; at += PACKET) {
    p[at] = 0x47;
    p[at + 1] = 0x1f;
    p[at + 2] = 0xff;
    p[at + 3] = 0x10;
  }
  return p;
})();

module.exports = {
  TsAudio: TsAudio,
  StreamInfo: StreamInfo,
  RadioMux: RadioMux,
  NULLS: NULLS,
  BLACK_PID: BLACK_PID,
  crc32: crc32,
  pesPts: pesPts
};
