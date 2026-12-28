/*
 * What this fork adds to Glasshouse Home's IPTV (home-iptv-ui.js): copies of
 * a channel as one entry, what the relay read of the stream, the provider's
 * notice clip, the guide over a channel playing on, and the recent channels.
 * Kept apart so a new release merges with few conflicts: home-iptv-ui.js only
 * calls it. create(ui) is handed what it uses of that module, once all of it
 * is defined. Strict ES5, as every page the TV's own browser shows.
 */
(function () {
  function create(ui) {
    var $ = ui.$;
    var GUIDE_KEEP_MS = ui.GUIDE_KEEP_MS;
    var clearGuideDom = ui.clearGuideDom;
    var closePlayer = ui.closePlayer;
    var getJson = ui.getJson;
    var guide = ui.guide;
    var guideAll = ui.guideAll;
    var guideRowsShown = ui.guideRowsShown;
    var guideSetGroup = ui.guideSetGroup;
    var inPlayer = ui.inPlayer;
    var indexIn = ui.indexIn;
    var lineupItems = ui.lineupItems;
    var navTick = ui.navTick;
    var openGuide = ui.openGuide;
    var openList = ui.openList;
    var openPick = ui.openPick;
    var openPlayer = ui.openPlayer;
    var playable = ui.playable;
    var player = ui.player;
    var playerChannel = ui.playerChannel;
    var previousChannel = ui.previousChannel;
    var recentItems = ui.recentItems;
    var render = ui.render;
    var renderBand = ui.renderBand;
    var renderGuide = ui.renderGuide;
    var renderPmsg = ui.renderPmsg;
    var sectionOf = ui.sectionOf;
    var showBand = ui.showBand;
    var stageClass = ui.stageClass;
    var stopLongTitles = ui.stopLongTitles;
    var stopTvStream = ui.stopTvStream;
    var tagText = ui.tagText;
    var tilePreview = ui.tilePreview;
    var toast = ui.toast;
    var togglePlayerGuide = ui.togglePlayerGuide;
    var tsCanSeek = ui.tsCanSeek;
    var tsRecording = ui.tsRecording;
    var tvStream = ui.tvStream;
    var zapTo = ui.zapTo;

    /*
     * What the relay read of the stream playing (lib/iptv-tsaudio StreamInfo):
     * its video codec, frame rate, bitrate and each sound track's channels,
     * asked for again at most every RELAY_INFO_MS while the band is drawn.
     */
    var RELAY_INFO_MS = 3000;
    var relayInfo = { item: null, at: 0, data: null };
    function readRelayInfo() {
      var it = tvStream.item;
      if (!it || player.catchup || !(tvStream.serverTracks || tvStream.nativeRelay)) return null;
      if (relayInfo.item !== it) relayInfo = { item: it, at: 0, data: null };
      if (Date.now() - relayInfo.at >= RELAY_INFO_MS) {
        relayInfo.at = Date.now();
        var asked = relayInfo;
        getJson('/api/iptv/tracks?pl=' + encodeURIComponent(it.pl) + '&key=' + encodeURIComponent(it.key), function (r) {
          if (asked !== relayInfo || !r || !r.ok || !r.info) return;
          var had = !!asked.data;
          asked.data = r;
          if (!had && player.open && /\bband\b/.test($('player').className)) renderBand();
        });
      }
      return relayInfo.data;
    }
    // The sound track playing: the one chosen, else the one the TV's player has on where it lists the same tracks, else the first.
    function relaySound(r, v) {
      var audio = r.audio || [], i;
      for (i = 0; i < audio.length; i++) if (audio[i].pid === r.chosen) return audio[i];
      var listed = v.audioTracks;
      if (listed && listed.length === audio.length) for (i = 0; i < listed.length; i++) if (listed[i].enabled) return audio[i];
      for (i = 0; i < audio.length; i++) if (!audio[i].ad) return audio[i];
      return audio[0] || null;
    }
    function relayDetails(v) {
      var r = readRelayInfo(), out = [];
      if (!r) return out;
      var info = r.info;
      if (info.video) out.push(info.video);
      if (info.fps) out.push(t('home.tv.fps', '{n} fps', { n: String(info.fps) }));
      var a = relaySound(r, v);
      if (a && a.codec) out.push(a.codec + (info.layouts && info.layouts[a.pid] ? ' ' + info.layouts[a.pid] : ''));
      if (info.kbps) out.push(t('home.tv.mbps', '{n} Mbit/s', { n: (info.kbps / 1000).toFixed(1) }));
      return out;
    }

    /*
     * Copies of one channel, the same name told apart by the quality marks
     * the provider put in it (HD, FHD, 4K, HEVC), in any section: one entry
     * in the channel list, the guide, the numbers counted and channel up and
     * down, in each section and list a copy is in (inSection, inList), where
     * the first copy stands. The copy is the one chosen with Yellow (kept on the TV), else the
     * best picture. One that will not play gives way to the next best for
     * VARIANT_SKIP_MS (variantFailed). indexIn finds a channel by any copy's
     * id, so the last channel, the recent ones and the owner's lists still
     * reach it whichever copy they name.
     */
    var VARIANT_KEY = 'gh-iptv-variant', VARIANT_SKIP_MS = 30 * 60000;
    var variantPick = {}, variantSkip = {}, variantVer = 0;
    var variants = { from: null, ver: -1, out: [], byKey: {}, keyOf: {}, sectionsOf: {} };
    try {
      var keptPick = JSON.parse(window.localStorage.getItem(VARIANT_KEY) || '{}');
      if (keptPick && typeof keptPick === 'object') variantPick = keptPick;
    } catch (e) {}
    function qualityRank(it) {
      var tags = ' ' + (it.tags || []).join(' ').toUpperCase() + ' ';
      var rank = /[ ](4K|UHD|8K|2160P)[ ]/.test(tags) ? 4 : / (FHD|1080P) /.test(tags) ? 3 : / 720P /.test(tags) ? 2 : / HD /.test(tags) ? 2.5 : / SD /.test(tags) ? 0 : 1;
      // At one size the provider's own copy first, then satellite, then cable.
      rank += / SAT /.test(tags) ? 0.1 : / KABEL /.test(tags) ? 0 : 0.2;
      // Web copies come after every other copy, whatever size they claim: they are often encoded again at a
      // lower bitrate. Copies for phones or with a low bitrate come last.
      return / (MOBIL|LOWBIT) /.test(tags) ? rank - 20 : / WEB /.test(tags) ? rank - 10 : rank;
    }
    function variantSkipped(id) { return !!variantSkip[id] && Date.now() - variantSkip[id] < VARIANT_SKIP_MS; }
    // One name however a provider spells it: "Crime+Investigation" and "Crime & Investigation", "Nick. Jr." and
    // "Nick Jr.", "ANIXE HD Serie" and "Anixe Serie", "Motorvision+ TV" and "Motorvision TV", "Warner TV Serien"
    // and "Warner TV Serie". Only a plus before "TV" is dropped: "RTL+" and "RTL", "Sport1+" and "Sport1" are
    // different channels, and so are "Sky Sport UHD #2" and "Sky Sport 2".
    // A channel showing a programme guide ("*** DYN Programm Guide ***") is never a copy: each shows what its own
    // section carries. The words are lib/iptv-worker's (SEPARATOR_CHANNEL). For the same reason a numbered event
    // channel ("DYN Event 1"), and every channel of the groups EVENT_GROUP names, is a copy only within its group:
    // "DYN" and "DYN (Backup)", "DAZN Event" and "DAZN Event Backup" carry different matches under one name.
    var GUIDE_CHANNEL = /(^|[^a-z0-9\u00e4\u00f6\u00fc])(guide|program|epg|\u00fcbersicht|uebersicht|schedule)/i;
    var EVENT_CHANNEL = /(^|[^a-z0-9])events?\s*#?\s*\d/i;
    var EVENT_GROUP = /(^|[^a-z0-9])(dyn(?![a-z0-9])|dazn(?![a-z0-9]).*(event|backup))/i;
    // "RTL UHD" is a channel of its own, on air only for the odd programme, not a sharper copy of RTL. "4K" is a copy's quality.
    var UHD_CHANNEL = /(^|[^a-z0-9])uhd(?![a-z0-9])/i;
    function isUhd(it) { return UHD_CHANNEL.test((it.name || '') + ' ' + (it.tags || []).join(' ')); }
    function variantKeyOf(it) {
      if (GUIDE_CHANNEL.test(it.name || '')) return 'guide ' + it.id;
      var ownGroup = EVENT_CHANNEL.test(it.name || '') || EVENT_GROUP.test(it.group || '');
      var section = ownGroup ? 'event ' + (it.group || '') + ' ' : '';
      if (isUhd(it)) section += 'uhd ';
      return section + String(it.name || '').toLowerCase()
        .replace(/(\S)\+(?=\s+tv\b)/g, '$1')
        .replace(/\bserien\b/g, 'serie')
        .replace(/\s*(\+|&|\band\b|\bund\b)\s*/g, '&')
        .replace(/(^|[^a-z0-9\u00e0-\u00ff])(hd|fhd|uhd|sd|4k)(?=$|[^a-z0-9\u00e0-\u00ff])/g, '$1')
        .replace(/[^a-z0-9\u00e0-\u00ff&#]+/g, '');
    }
    function chosenCopy(key, copies) {
      var best = null;
      copies.forEach(function (c) { if (c.id === variantPick[key] && !variantSkipped(c.id)) best = c; });
      if (best) return best;
      copies.forEach(function (c) { if (!variantSkipped(c.id) && (!best || qualityRank(c) > qualityRank(best))) best = c; });
      return best || copies[0];
    }
    function collapsedLineup() {
      var all = ui.channels();
      if (variants.from === all && variants.ver === variantVer) return variants.out;
      var byKey = {}, order = [], keyOf = {}, out = [], sectionsOf = {};
      all.filter(playable).forEach(function (it) {
        var k = variantKeyOf(it);
        // Its mark went to its tags with the others' (tidyItem): back in the name, which tells it from RTL's.
        if (isUhd(it) && !UHD_CHANNEL.test(it.name)) it.name += ' UHD';
        if (!byKey[k]) { byKey[k] = []; order.push(k); sectionsOf[k] = []; }
        byKey[k].push(it);
        keyOf[it.id] = k;
        if (sectionsOf[k].indexOf(sectionOf(it)) === -1) sectionsOf[k].push(sectionOf(it));
      });
      order.forEach(function (k) { out.push(byKey[k].length < 2 ? byKey[k][0] : chosenCopy(k, byKey[k])); });
      variants = { from: all, ver: variantVer, out: out, byKey: byKey, keyOf: keyOf, sectionsOf: sectionsOf };
      return out;
    }
    // The copies of a channel, the best picture first, where it has more than one.
    function copiesOf(it) {
      var k = it && variants.keyOf[it.id], copies = k ? variants.byKey[k] : null;
      return copies && copies.length > 1 ? copies.slice().sort(function (a, b) { return qualityRank(b) - qualityRank(a); }) : null;
    }
    // The sections any copy of a channel is in.
    function sectionsOf(it) { var k = variants.keyOf[it.id]; return k && variants.sectionsOf[k] ? variants.sectionsOf[k] : [sectionOf(it)]; }
    function inSection(items, key) { return items.filter(function (it) { return sectionsOf(it).indexOf(key) !== -1; }); }
    // On Home's row: any copy.
    function onHome(it) {
      var copies = copiesOf(it);
      return copies ? copies.some(function (c) { return !!c.fav; }) : !!it.fav;
    }
    function copyLabel(it) { return tagText(it.tags) || t('home.tv.copyPlain', 'Standard'); }
    // Yellow: this copy from now on.
    function chooseCopy(it) {
      var k = variants.keyOf[it.id];
      if (!k) return;
      variantPick[k] = it.id;
      delete variantSkip[it.id];
      try { window.localStorage.setItem(VARIANT_KEY, JSON.stringify(variantPick)); } catch (e) {}
      variantVer++;
      player.items = lineupItems().filter(inPlayer);
      zapTo(Math.max(0, indexIn(player.items, it.id)), true);
    }
    // A copy that would not play, or plays the provider's notice clip: the next best, while there is one not tried.
    function variantFailed(it, clip) {
      var copies = copiesOf(it);
      if (!copies) return false;
      variantSkip[it.id] = Date.now();
      var left = copies.filter(function (c) { return !variantSkipped(c.id); });
      variantVer++;
      if (!left.length) {
        // Every copy tried: OK starts again from the one chosen.
        copies.forEach(function (c) { delete variantSkip[c.id]; });
        return false;
      }
      player.items = lineupItems().filter(inPlayer);
      var at = indexIn(player.items, it.id);
      if (at === -1) return false;
      var names = { from: copyLabel(it), to: copyLabel(player.items[at]) };
      toast(it.name, clip ? t('home.tv.clipNext', 'The provider shows a notice in {from}: trying {to}', names) :
        t('home.tv.copyNext', 'Not playing in {from}: trying {to}', names));
      zapTo(at, true);
      return true;
    }
    /*
     * A provider that loses a channel may send a short clip with a notice on
     * it, again and again, which plays like the channel. The relay tells a
     * looping stream (lib/iptv-tsaudio StreamInfo): asked while the player
     * plays one it reads.
     */
    var CLIP_CHECK_MS = 5000, clipTimer = null;
    function watchForClip() {
      clearInterval(clipTimer);
      clipTimer = setInterval(function () {
        var it = tvStream.item;
        if (!player.open || player.catchup || !it) { clearInterval(clipTimer); clipTimer = null; return; }
        var r = readRelayInfo();
        if (r && r.info && r.info.loop && relayInfo.item === it) clipFound(it);
      }, CLIP_CHECK_MS);
    }
    function clipFound(it) {
      clearInterval(clipTimer);
      clipTimer = null;
      stopTvStream();
      if (variantFailed(it, true)) return;
      player.failed = true;
      renderPmsg(t('home.tv.clip', 'The provider shows a notice instead of {name}', { name: it.name }), t('home.tv.tryAgainPlain', 'OK tries again.'));
      showBand(true);
    }

    /*
     * The wheel over a channel playing: the guide, as Left opens it. Two
     * notches within WHEEL_PAIR_MS, as a press of the wheel can slip one, and
     * the rest of that turn (WHEEL_REST_MS) does not move the guide's rows.
     * False: the notch is the list's or the guide's own. A turn where Left
     * seeks or asks does nothing, so that none changes the channel.
     */
    var WHEEL_PAIR_MS = 600, WHEEL_REST_MS = 500;
    var wheelNotchAt = 0, wheelOpenedAt = 0;
    function wheelOpensGuide() {
      var now = Date.now();
      if (guide.open) return now - wheelOpenedAt < WHEEL_REST_MS;
      if (!player.open || player.list) return false;
      if (player.askLive || player.failed || player.catchup || !tvStream.playing || tvStream.paused || tsCanSeek()) return true;
      if (now - wheelNotchAt > WHEEL_PAIR_MS) { wheelNotchAt = now; return true; }
      wheelNotchAt = 0;
      wheelOpenedAt = now;
      guideFromPlayer();
      return true;
    }

    /*
     * Left: the guide, with the channel playing on in its preview. The archive,
     * a paused picture and one not playing have the channel list instead.
     */
    function guideFromPlayer() {
      var it = playerChannel();
      navTick();
      // Radio has no picture for the preview: it plays on behind the guide, as with the Guide key.
      if (it && (it.radio || tvStream.radio) && !player.catchup) return togglePlayerGuide();
      if (!it || player.catchup || !tvStream.playing || tvStream.paused || tsRecording() || document.hidden || !guideAll().length) return openList();
      var back = player.fromGuide, scope = player.scope;
      guide.pin = it;
      guide.pinning = true;
      closePlayer(false, true);
      guide.pinning = false;
      if (!tilePreview.target) { guide.pin = null; return render(); }
      openGuide(it.id, Date.now() - guide.loadedAt < GUIDE_KEEP_MS, false, false, it);
      guide.pinBack = back;
      // On the tab of the group the channel was picked in, else its section's.
      var tab = guide.groups.indexOf(scope || '');
      if (tab <= 0) { var secs = sectionsOf(it); for (var i = 0; i < secs.length && tab <= 0; i++) tab = guide.groups.indexOf(secs[i]); }
      if (tab > 0) {
        guideSetGroup(tab);
        guide.row = Math.max(0, indexIn(guide.list, it.id));
        guide.top = Math.max(0, guide.row - Math.floor(guideRowsShown() / 2));
        renderGuide();
      }
    }

    // Back, or OK on the channel playing on in the preview: full screen again, from the preview's stream.
    function guideToPinned() {
      var it = guide.pin, back = guide.pinBack, scope = player.scope;
      guide.pinBack = null;
      // Kept pinned until the player has the stream: Home's preview would let it go once the guide closes.
      guide.pinning = true;
      guide.open = false; stopLongTitles();
      clearGuideDom();
      stageClass();
      var at = indexIn(lineupItems(), it.id);
      openPlayer(at === -1 ? it : lineupItems()[at], null, scope);
      guide.pinning = false;
      guide.pin = null;
      player.fromGuide = back;
    }

    // The recent channels in the channel list's place; with one or none, Red goes back as a previous-channel key.
    function recentChannels() {
      if (recentItems().length < 2) return previousChannel();
      navTick();
      openPick('recent');
    }

    // A list's channels from those shown (byId, items), in its order: one naming a copy shown under another, or two copies, has the channel once.
    function listed(ids, byId, items) {
      var byKey = {}, seen = {};
      items.forEach(function (it) { if (variants.keyOf[it.id]) byKey[variants.keyOf[it.id]] = it; });
      return ids.map(function (id) { return byId[id] || byKey[variants.keyOf[id]]; }).filter(function (it) {
        if (!it || seen[it.id]) return false;
        seen[it.id] = true;
        return true;
      });
    }
    // Where another copy of the channel is in list, or -1.
    function copyIndex(list, id) {
      var k = variants.keyOf[id];
      if (k) for (var i = 0; i < list.length; i++) if (variants.keyOf[list[i].id] === k) return i;
      return -1;
    }

    return {
      chooseCopy: chooseCopy,
      collapsedLineup: collapsedLineup,
      copiesOf: copiesOf,
      copyIndex: copyIndex,
      copyLabel: copyLabel,
      guideFromPlayer: guideFromPlayer,
      guideToPinned: guideToPinned,
      inSection: inSection,
      listed: listed,
      onHome: onHome,
      recentChannels: recentChannels,
      relayDetails: relayDetails,
      sectionsOf: sectionsOf,
      variantFailed: variantFailed,
      watchForClip: watchForClip,
      wheelOpensGuide: wheelOpensGuide
    };
  }

  /** @type {any} */ (window).TVWebIptvExtras = { create: create };
})();
