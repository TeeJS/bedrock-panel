'use strict';
/*
 * macNoActivate.js: keep a click on the hands-free recording bar from bringing Bedrock Panel to the
 * front on macOS, so the paste lands in the app the user was typing in.
 *
 * Electron's focusable:false keeps the bar from becoming the key window, but on macOS a click still
 * activates the whole app (measured, room #873). The fix is one AppKit call made in this process by
 * the native/mac/noactivate.m addon (built by build-mac-helpers.js into app/native/mac/noactivate.node).
 *
 * preventActivation(win) -> boolean. Call it once on the bar window before its first show. It is a
 * no-op that returns false off macOS, when the addon wasn't built, or when this macOS lacks the
 * method; each of those is logged once, and the bar still works (a click just activates the app).
 * Injectable for tests, like macSpeech.js.
 */
const path = require('path');

const ADDON = path.join(__dirname, 'native', 'mac', 'noactivate.node').replace('app.asar', 'app.asar.unpacked');

function createMacNoActivate(options) {
  const opts = options || {};
  const platform = opts.platform || process.platform;
  const log = opts.log || (m => console.log('[noactivate] ' + m));
  const load = opts.load || (() => require(ADDON));
  const logged = new Set();
  const once = (key, message) => { if (!logged.has(key)) { logged.add(key); log(message); } };
  let addon;   // undefined = not tried yet, null = unavailable

  function getAddon() {
    if (addon !== undefined) return addon;
    try { addon = load(); }
    catch (e) { addon = null; once('missing', 'addon unavailable (' + (e && e.message) + '); clicking the recording bar will bring the panel to the front'); }
    return addon;
  }

  function preventActivation(win) {
    if (platform !== 'darwin') return false;
    const a = getAddon();
    if (!a || typeof a.preventActivation !== 'function') return false;
    let status;
    try { status = a.preventActivation(win.getNativeWindowHandle()); }
    catch (e) { once('error', 'preventActivation failed: ' + (e && e.message)); return false; }
    if (status === 'ok') return true;
    if (status === 'no-method') once('no-method', 'this macOS has no _setPreventsActivation; clicking the recording bar will bring the panel to the front');
    else once('no-window', 'no NSWindow behind the handle (' + status + ')');
    return false;
  }

  return { preventActivation };
}

const shared = createMacNoActivate();

module.exports = { preventActivation: win => shared.preventActivation(win), createMacNoActivate, ADDON };
