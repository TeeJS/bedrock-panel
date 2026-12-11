'use strict';
/*
 * macPaste.js: pasting into other apps on macOS, exactly the way LucidType does it.
 *
 * Two halves, both injectable for tests:
 *  - the native add-on (native/mac/keystrokes.m): the permission, the app in front, Cmd+V itself
 *  - the rules: when to press Cmd+V, when to say why not, and when to open the pasting setup
 *
 * paste(text, isCurrent) -> Promise<{ ok, reason, app, clipboardOnly }>
 *   ok                        pasted, or (clipboardOnly) the user chose to press Cmd+V themselves
 *   reason 'accessibility'    macOS blocks us: nothing was pressed, and the setup opens by itself
 *   reason 'not-listed'       27.3+ "choose apps" and this app isn't chosen: Cmd+V was still tried, since
 *                             macOS's per-app answer may be wrong and a blocked keystroke is just dropped
 *   reason 'no-addon'         this copy of the app has no working add-on: nothing was pressed
 *   reason 'check-failed'     the add-on couldn't say what macOS allows: our fault, so never blamed on macOS
 *   reason 'cancelled' / 'error'
 * The text always goes on the clipboard first and stays there. Nothing ever retries by itself.
 */
const path = require('path');

const ADDON = path.join(__dirname, 'native', 'mac', 'keystrokes.node').replace('app.asar', 'app.asar.unpacked');
const SETTLE_MS = 30;          // clipboard write -> Cmd+V
const OPEN_EVERY_MS = 60000;   // a blocked paste opens the setup at most once a minute

function createMacPaste(options) {
  const o = options || {};
  const platform = o.platform || process.platform;
  const log = o.log || (m => console.log('[paste] ' + m));
  const load = o.load || (() => require(ADDON));
  const now = o.now || Date.now;
  const setT = o.setTimeout || setTimeout;
  const selfPid = o.selfPid || process.pid;
  // Wired by main once it exists:
  const clipboardWrite = o.clipboardWrite;                         // text -> Promise
  const clipboardOnly = o.clipboardOnly || (() => false);          // the user's Paste method
  const pasteIntoSelf = o.pasteIntoSelf || (() => false);          // one of our own windows is in front
  const openSetup = o.openSetup || (() => {});                     // 'blocked' -> take the user to the right page

  let addon;   // undefined = not tried yet, null = unavailable
  function native() {
    if (addon !== undefined) return addon;
    addon = null;
    if (platform === 'darwin') {
      try { addon = load(); } catch (e) { log('keystroke add-on unavailable: ' + (e && e.message)); }
    }
    return addon;
  }
  function call(name, fallback, arg) {
    const n = native();
    if (!n) return fallback;
    try { return arg === undefined ? n[name]() : n[name](arg); } catch (e) { log(name + ' failed: ' + (e && e.message)); return fallback; }
  }

  const supported = () => !!native();
  const permission = () => (supported() ? call('permission', 'error') : 'unavailable');
  const canPrompt = () => call('canPrompt', true);
  const canControl = bundle => call('canControl', false, String(bundle || ''));
  const request = () => { call('request'); };
  function frontmost() {
    const [pid, bundleId, name] = String(call('frontmost', '0\n\n')).split('\n');
    return { pid: Number(pid) || 0, bundleId: bundleId || '', name: name || '' };
  }

  let lastOpened = -Infinity;
  function blocked() {
    log('macOS has not allowed Bedrock Panel to paste (' + permission() + '); the text is on the clipboard');
    if (now() - lastOpened >= OPEN_EVERY_MS) {
      lastOpened = now();
      try { openSetup('blocked'); } catch (e) { log('opening the pasting setup failed: ' + (e && e.message)); }
    }
    return { ok: false, reason: 'accessibility' };
  }

  async function paste(text, isCurrent) {
    const cancelled = () => typeof isCurrent === 'function' && !isCurrent();
    try { await clipboardWrite(text); }
    catch (e) { log('clipboard write failed: ' + (e && e.message)); return { ok: false, reason: 'error' }; }
    if (cancelled()) return { ok: false, reason: 'cancelled' };
    if (clipboardOnly()) return { ok: true, clipboardOnly: true };   // needs no add-on and no permission
    if (!supported()) return { ok: false, reason: 'no-addon' };
    await new Promise(r => setT(r, SETTLE_MS));
    if (cancelled()) return { ok: false, reason: 'cancelled' };   // X can land in the gap
    const front = frontmost();
    // Our own window: no permission needed, and macOS 27.3 would drop our own Cmd+V there.
    if (front.pid === selfPid) return pasteIntoSelf() ? { ok: true } : { ok: false, reason: 'error' };
    const perm = permission();
    if (perm === 'error') return { ok: false, reason: 'check-failed' };
    if (perm !== 'granted' && perm !== 'chosen-apps') return blocked();
    const listed = perm === 'granted' || canControl(front.bundleId);
    if (!call('pasteCmdV', false)) return { ok: false, reason: 'error' };
    if (listed) return { ok: true };
    log('"' + front.name + '" (' + front.bundleId + ') is not among the apps chosen for Bedrock Panel; tried anyway');
    return { ok: false, reason: 'not-listed', app: front.name };
  }

  return { supported, permission, canPrompt, canControl, request, frontmost, paste };
}

module.exports = { createMacPaste, ADDON, OPEN_EVERY_MS };
