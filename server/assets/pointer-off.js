/*
 * pointer-off.js - the Magic Remote's pointer off (the Home tab's switch) on a
 * custom launcher and the film and series pages, as Glasshouse Home has it.
 * Loaded by home-kit.js and vod.js once it is off.
 *
 * TVWebPointer.set(true) hides the cursor, keeps the page from hearing the
 * remote move and makes a click the OK key, wherever the cursor is. A click
 * within OK_CLICK_MS of an OK key is that same press.
 *
 * One setCursor('blank') does not last: the browser puts its own cursor back
 * where the CSS cursor under it changes (a launcher's cursor:pointer tiles),
 * and asked before the page is in front it is lost. So the page has one CSS
 * cursor, none, and blank is asked for again as the page comes forward, on
 * every set (each heartbeat) and while the remote moves, at most every
 * AGAIN_MS.
 *
 * Strict ES5: the TV's own browser runs it.
 */
(function () {
  var OK_CLICK_MS = 400, OK = 13, AGAIN_MS = 200, FRONT_MS = [0, 300, 1000, 2500];
  // Kept for the next page, which hides the cursor before its first heartbeat (home-kit.js, vod.js).
  var KEPT = 'gh-pointer-off';
  var tv = /** @type {any} */ (window), off = false, okAt = 0, sending = false, style = null, askedAt = 0, again = null;

  function cursor() {
    var sys = tv.PalmSystem || tv.webOSSystem;
    try { if (sys && sys.setCursor) sys.setCursor(off ? 'blank' : 'default', 0, 0); } catch (e) {}
  }
  function blank() {
    if (!off || again) return;
    var wait = askedAt + AGAIN_MS - Date.now();
    // Asked again once the wait is over: the last move counts, not the first.
    if (wait > 0 && wait <= AGAIN_MS) { again = setTimeout(function () { again = null; blank(); }, wait); return; }
    askedAt = Date.now();
    cursor();
  }
  function inFront() { if (off && !document.hidden) FRONT_MS.forEach(function (ms) { setTimeout(blank, ms); }); }
  function look() {
    if (!style) {
      style = document.createElement('style');
      style.textContent = '*{cursor:none !important}';
    }
    if (off) document.head.appendChild(style);
    else if (style.parentNode) style.parentNode.removeChild(style);
  }
  function press(type) {
    var ev = document.createEvent('Event');
    ev.initEvent(type, true, true);
    /** @type {any} */ (ev).keyCode = OK;
    (document.activeElement || document.body).dispatchEvent(ev);
  }
  function swallow(/** @type {any} */ ev) {
    // A click a script makes, as Enter on a button does, is no pointer's.
    if (!off || ev.isTrusted === false) return;
    ev.stopPropagation();
    ev.preventDefault();
    blank();
    if (ev.type !== 'click' || ev.button || Date.now() - okAt < OK_CLICK_MS) return;
    sending = true;
    try { press('keydown'); press('keyup'); } finally { sending = false; }
  }
  ['mousemove', 'mouseover', 'mouseout', 'mouseenter', 'mouseleave', 'mousedown', 'mouseup', 'click'].forEach(function (name) {
    window.addEventListener(name, swallow, true);
  });
  window.addEventListener('keydown', function (ev) { if (ev.keyCode === OK && !sending) okAt = Date.now(); }, true);
  // Turning the remote brings the cursor back, and so does the page coming to the front.
  document.addEventListener('cursorStateChange', function (/** @type {any} */ ev) { if (ev.detail && ev.detail.visibility) blank(); });
  document.addEventListener('visibilitychange', inFront);
  document.addEventListener('webOSRelaunch', inFront);
  window.addEventListener('focus', inFront);
  window.addEventListener('pageshow', inFront);

  tv.TVWebPointer = {
    set: function (hide) {
      if (off === !!hide) return blank();
      off = !!hide;
      try { if (off) localStorage.setItem(KEPT, '1'); else localStorage.removeItem(KEPT); } catch (e) {}
      look();
      if (off) return inFront();
      cursor();
    },
    kept: function () { try { return localStorage.getItem(KEPT) === '1'; } catch (e) { return false; } }
  };
})();
