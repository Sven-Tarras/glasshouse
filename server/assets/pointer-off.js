/*
 * pointer-off.js - the Magic Remote's pointer off (the Home tab's switch) on a
 * custom launcher and the film and series pages, as Glasshouse Home has it.
 * Loaded by home-kit.js and vod.js once it is off.
 *
 * TVWebPointer.set(true) hides the cursor, keeps the page from hearing the
 * remote move and makes a click the OK key, wherever the cursor is. A click
 * within OK_CLICK_MS of an OK key is that same press.
 *
 * Strict ES5: the TV's own browser runs it.
 */
(function () {
  var OK_CLICK_MS = 400, OK = 13;
  var tv = /** @type {any} */ (window), off = false, okAt = 0, sending = false;

  function cursor() {
    var sys = tv.PalmSystem || tv.webOSSystem;
    try { if (sys && sys.setCursor) sys.setCursor(off ? 'blank' : 'default', 0, 0); } catch (e) {}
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
    if (ev.type !== 'click' || ev.button || Date.now() - okAt < OK_CLICK_MS) return;
    sending = true;
    try { press('keydown'); press('keyup'); } finally { sending = false; }
  }
  ['mousemove', 'mouseover', 'mouseout', 'mouseenter', 'mouseleave', 'mousedown', 'mouseup', 'click'].forEach(function (name) {
    window.addEventListener(name, swallow, true);
  });
  window.addEventListener('keydown', function (ev) { if (ev.keyCode === OK && !sending) okAt = Date.now(); }, true);
  // Turning the remote brings the cursor back, and so does the page coming to the front.
  document.addEventListener('cursorStateChange', function (/** @type {any} */ ev) { if (off && ev.detail && ev.detail.visibility) cursor(); });
  document.addEventListener('visibilitychange', function () { if (off && !document.hidden) cursor(); });

  tv.TVWebPointer = {
    set: function (hide) {
      if (off === !!hide) return;
      off = !!hide;
      cursor();
    }
  };
})();
