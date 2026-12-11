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
 *                             macOS's per-app answer may be wrong and a blocked keystroke is just dropped.
 *                             Said at most once a minute per app; in between the result is marked `quiet`
 *   reason 'no-addon'         this copy of the app has no working add-on: nothing was pressed
 *   reason 'check-failed'     the add-on couldn't say what macOS allows: our fault, so never blamed on macOS
 *   reason 'cancelled' / 'error'
 * The text always goes on the clipboard first and stays there. Nothing ever retries by itself.
 *
 * Paste tiles and macro steps (not hands-free) use keyAccess() and pasteTile() below: the same add-on
 * checks, but they never prompt, never open anything themselves, ignore "Clipboard only" (that is the
 * hands-free choice), and FAIL CLOSED on an app the user didn't choose, so a macro can't half-run.
 */
const path = require('path');
const { parseCombo } = require('./mediaKeys');
// robotjs's media and keyboard-light keys: system events, not keystrokes for the app in front.
const isSystemKey = key => /^(audio_|lights_)/.test(String(key || ''));

const ADDON = path.join(__dirname, 'native', 'mac', 'keystrokes.node').replace('app.asar', 'app.asar.unpacked');
const SETTLE_MS = 30;          // clipboard write -> Cmd+V
const NOTICE_EVERY_MS = 60000;   // LucidType's noticeDue: the setup opens, and each app is named, at most once a minute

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
  const openSetup = o.openSetup || (() => {});                     // a blocked paste: 'ask' = macOS's own permission box, 'page' = its settings page

  let addon;   // undefined = not tried yet, null = unavailable
  function native() {
    if (addon !== undefined) return addon;
    addon = null;
    if (platform === 'darwin') {
      try { addon = load(); } catch (e) { log('keystroke add-on unavailable: ' + (e && e.message)); }
    }
    return addon;
  }
  function call(name, fallback, arg, args) {
    const n = native();
    if (!n) return fallback;
    try { return args ? n[name](...args) : arg === undefined ? n[name]() : n[name](arg); } catch (e) { log(name + ' failed: ' + (e && e.message)); return fallback; }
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

  const lastNotice = new Map();   // per app; '' = blocked altogether
  function noticeDue(key) {
    if (lastNotice.has(key) && now() - lastNotice.get(key) < NOTICE_EVERY_MS) return false;
    lastNotice.set(key, now());
    return true;
  }

  let asked = false;   // macOS's own box comes up by itself once per run, where macOS still has one (before 27.3)
  function blocked() {
    log('macOS has not allowed Bedrock Panel to paste (' + permission() + '); the text is on the clipboard');
    if (noticeDue('')) {
      const first = !asked;
      asked = true;
      try { openSetup(first && canPrompt() ? 'ask' : 'page'); } catch (e) { log('opening the pasting setup failed: ' + (e && e.message)); }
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
    const result = { ok: false, reason: 'not-listed', app: front.name };
    return noticeDue(front.name) ? result : { ...result, quiet: true };   // said a moment ago
  }

  // May keys go to the app in front right now? { ok, reason, app } with reason 'no-addon' | 'own-window' |
  // 'check-failed' | 'accessibility' | 'not-listed'. Checked per action, never prompts.
  function keyAccess() {
    if (!supported()) return { ok: false, reason: 'no-addon' };
    const front = frontmost();
    if (front.pid === selfPid) return { ok: false, reason: 'own-window' };
    const perm = permission();
    if (perm === 'error') return { ok: false, reason: 'check-failed' };
    if (perm !== 'granted' && perm !== 'chosen-apps') return { ok: false, reason: 'accessibility' };
    if (perm === 'chosen-apps' && !canControl(front.bundleId)) return { ok: false, reason: 'not-listed', app: front.name || front.bundleId };
    return { ok: true, app: front.name };
  }

  // A paste tile (or a macro's paste step): the text on the clipboard (it stays there), then Cmd+V from
  // the add-on only if keyAccess() allows it. Into one of our own windows, the window pastes it itself.
  async function pasteTile(text) {
    try { await clipboardWrite(text); }
    catch (e) { log('clipboard write failed: ' + (e && e.message)); return { ok: false, reason: 'error' }; }
    if (!supported()) return { ok: false, reason: 'no-addon' };
    await new Promise(r => setT(r, SETTLE_MS));
    const g = keyAccess();
    if (g.reason === 'own-window') return pasteIntoSelf() ? { ok: true } : { ok: false, reason: 'own-window' };
    if (!g.ok) return g;
    return call('pasteCmdV', false) ? { ok: true } : { ok: false, reason: 'error' };
  }

  // A macro's key combo ("command+shift+s"), parsed with the same aliases as every platform (mediaKeys'
  // parseCombo) and posted by the add-on like Cmd+V. Call keyAccess() first. Media/light keys are not
  // handled here (system events; they stay in robotjs). Anything the add-on doesn't know sends nothing.
  function keyCombo(combo) {
    const { mods, key } = parseCombo(combo);
    if (!key) return { ok: false, reason: 'unsupported' };
    if (!supported()) return { ok: false, reason: 'no-addon' };
    const r = call('keyCombo', 'failed', undefined, [key, mods.join(',')]);
    return r === 'ok' ? { ok: true } : { ok: false, reason: r === 'unknown-key' || r === 'unknown-modifier' ? 'unsupported' : 'error' };
  }

  return { supported, permission, canPrompt, canControl, request, frontmost, paste, keyAccess, pasteTile, keyCombo };
}

module.exports = { createMacPaste, ADDON, NOTICE_EVERY_MS, isSystemKey };
