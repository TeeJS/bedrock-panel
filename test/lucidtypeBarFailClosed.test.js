'use strict';
// Fail-closed hands-free start (room #1534): when the recording bar can't open, nothing is
// recorded, the user is told, and a later press can still succeed. Fakes only: no Electron
// window, no capture window, no desktop.
const test = require('node:test');
const assert = require('node:assert');
const Module = require('module');
const { createHandsfree } = require('../app/lucidtypeHandsfree');

// ---- the controller, with a bar whose show() result each test picks ----

function rig(showImpl) {
  const calls = { starts: 0, shown: 0, hidden: 0, failed: 0, active: [], bar: [] };
  let cb = null;
  const capture = {
    busy: false,
    canStartSession() { return !this.busy; },
    startSession(c) { if (this.busy) return false; calls.starts++; cb = c; return true; },
    stopSession() { return Promise.resolve(); },
    cancelSession() { calls.cancelled = (calls.cancelled || 0) + 1; },
  };
  const bar = {
    impl: showImpl,
    show(s) { calls.shown++; calls.bar.push(s); return this.impl(s); },
    setState: s => calls.bar.push(s), setLevel() {}, hide: () => { calls.hidden++; },
  };
  const hf = createHandsfree({
    settings: () => ({ mode: 'raw', finish: 'cleanup', style: 'professional', customAvailable: false }),
    endpoints: () => ({ sttHost: 'h', sttPort: 1 }),
    capture, bar,
    transform: () => Promise.resolve(''),
    paste: () => Promise.resolve({ ok: true }),
    onActive: on => calls.active.push(on),
    onBarFailed: () => { calls.failed++; },
    onBusy: () => { calls.busy = (calls.busy || 0) + 1; },
    setTimeout: () => 0, clearTimeout: () => {},
  });
  const tick = () => new Promise(r => setImmediate(r));
  return { hf, calls, capture, bar, cb: () => cb, tick };
}

for (const [name, impl] of [
  ['show() returns false', () => false],
  ['show() throws', () => { throw new Error('no window'); }],
  ['show() resolves false (page failed to load)', () => Promise.resolve(false)],
  ['show() rejects', () => Promise.reject(new Error('gone'))],
]) {
  test('bar fails to open (' + name + '): no capture, user told, idle', async () => {
    const r = rig(impl);
    r.hf.toggle();
    await r.tick();
    assert.strictEqual(r.calls.starts, 0, 'capture must not start without a visible bar');
    assert.strictEqual(r.calls.failed, 1, 'the user is told once');
    assert.strictEqual(r.hf.isActive(), false);
    assert.deepStrictEqual(r.calls.active, [], 'the tray never shows recording');
  });
}

test('a later press after a failed bar opens it and records', async () => {
  const r = rig(() => false);
  r.hf.toggle();
  await r.tick();
  assert.strictEqual(r.calls.starts, 0);
  r.bar.impl = () => true;            // e.g. the window could be built this time
  r.hf.toggle();
  await r.tick();
  assert.strictEqual(r.calls.starts, 1);
  assert.strictEqual(r.hf.phase(), 'recording');
  assert.deepStrictEqual(r.calls.active, [true]);
  assert.strictEqual(r.calls.failed, 1, 'no second failure notice');
});

test('capture waits for a slow bar, then starts once it is showing', async () => {
  let open;
  const r = rig(() => new Promise(res => { open = res; }));
  r.hf.toggle();
  await r.tick();
  assert.strictEqual(r.calls.starts, 0, 'not before the bar is up');
  r.hf.toggle();                      // a press while opening is ignored, not queued
  open(true);
  await r.tick();
  assert.strictEqual(r.calls.starts, 1);
  assert.strictEqual(r.hf.phase(), 'recording');
});

test('X while the bar is opening: nothing starts when it finally opens', async () => {
  let open;
  const r = rig(() => new Promise(res => { open = res; }));
  r.hf.toggle();
  r.hf.cancel();
  open(true);
  await r.tick();
  assert.strictEqual(r.calls.starts, 0);
  assert.strictEqual(r.hf.isActive(), false);
  assert.strictEqual(r.calls.failed, 0, 'a cancel is not a failure');
});

test('busy capture is checked before the bar opens', () => {
  const r = rig(() => true);
  r.capture.busy = true;
  r.hf.toggle();
  assert.strictEqual(r.calls.shown, 0);
  assert.strictEqual(r.calls.failed, 0);
  assert.strictEqual(r.calls.busy, 1, 'the user is told the press did nothing');
});

// ---- the bar window host, with a fake BrowserWindow ----

function loadBar({ throwOnCreate } = {}) {
  const wins = [];
  class FakeWin {
    constructor() {
      if (throwOnCreate && throwOnCreate()) throw new Error('cannot create window');
      this.handlers = {}; this.winHandlers = {}; this.sent = []; this.visible = false; this.destroyed = false; wins.push(this);
      this.webContents = { on: (ev, fn) => { this.handlers[ev] = fn; }, send: (ch, v) => this.sent.push([ch, v]) };
    }
    on(ev, fn) { this.winHandlers[ev] = fn; }
    setAlwaysOnTop() {} setVisibleOnAllWorkspaces() {} loadURL() {}
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; }
    showInactive() { this.visible = true; } hide() { this.visible = false; }
    getSize() { return [300, 44]; } setSize() {} setPosition() {} setBounds() {} getBounds() { return { x: 0, y: 0, width: 300, height: 44 }; }
  }
  const disp = { workArea: { x: 0, y: 0, width: 1920, height: 1040 }, bounds: { x: 0, y: 0, width: 1920, height: 1080 } };
  const fake = { BrowserWindow: FakeWin, screen: { getPrimaryDisplay: () => disp, getDisplayMatching: () => disp, getCursorScreenPoint: () => ({ x: 0, y: 0 }) } };
  const orig = Module._load;
  Module._load = function (req, ...rest) { return req === 'electron' ? fake : orig.call(this, req, ...rest); };
  const p = require.resolve('../app/lucidtypeBarWindow');
  delete require.cache[p];
  let mod;
  try { mod = require(p); } finally { Module._load = orig; }
  const timers = [];
  const bar = mod.createBarWindow({ preload: 'p', url: 'u', getPos: () => null, savePos: () => {}, onAction: () => {}, noActivate: () => true,
    loadTimeoutMs: 1000, setTimeout: (fn, ms) => { timers.push({ fn, ms, live: true }); return timers.length; }, clearTimeout: id => { if (timers[id - 1]) timers[id - 1].live = false; } });
  return { bar, wins, timers, fireTimers: () => timers.filter(t => t.live).forEach(t => { t.live = false; t.fn(); }) };
}

test('bar host: window creation throws -> show() is false; a later show() builds one', async () => {
  let fail = true;
  const r = loadBar({ throwOnCreate: () => fail });
  assert.strictEqual(r.bar.show('recording'), false);
  fail = false;
  const p = r.bar.show('recording');
  r.wins[0].handlers['did-finish-load']();
  assert.strictEqual(await p, true);
  assert.strictEqual(r.bar.isOpen(), true);
});

test('bar host: page load fails -> show() resolves false and the window is discarded', async () => {
  const r = loadBar();
  const p = r.bar.show('recording');
  r.wins[0].handlers['did-fail-load']({}, -6, 'ERR_FILE_NOT_FOUND', 'u', true);
  assert.strictEqual(await p, false);
  assert.strictEqual(r.wins[0].destroyed, true);
  assert.strictEqual(r.bar.isOpen(), false);
  const p2 = r.bar.show('recording');           // the next attempt gets a fresh window
  assert.strictEqual(r.wins.length, 2);
  r.wins[1].handlers['did-finish-load']();
  assert.strictEqual(await p2, true);
});

test('bar host: page never loads -> show() resolves false after the time limit', async () => {
  const r = loadBar();
  const p = r.bar.show('recording');
  r.fireTimers();
  assert.strictEqual(await p, false);
  assert.strictEqual(r.wins[0].destroyed, true);
});

test('bar host: a late load event from a discarded window does not open the new one', async () => {
  const r = loadBar();
  const p = r.bar.show('recording');
  r.fireTimers();
  assert.strictEqual(await p, false);
  const p2 = r.bar.show('recording');
  r.wins[0].handlers['did-finish-load']();     // the old window finishing late
  assert.strictEqual(r.bar.isOpen(), false);
  r.wins[1].handlers['did-finish-load']();
  assert.strictEqual(await p2, true);
});

test('bar host: an aborted navigation (-3) is not a failure', async () => {
  const r = loadBar();
  const p = r.bar.show('recording');
  r.wins[0].handlers['did-fail-load']({}, -3, 'ERR_ABORTED', 'u', true);
  r.wins[0].handlers['did-finish-load']();
  assert.strictEqual(await p, true);
});

// ---- the notice: a notification, else a visible app dialog (room #1559) ----
const { createBarFailureNotice } = require('../app/lucidtypeBarNotice');

function noticeRig(notifyImpl, dialogOnly) {
  const calls = { notified: 0, dialogs: 0 };
  let closeDialog = null, failLater = null;
  const fire = createBarFailureNotice({
    notify: onFailed => { calls.notified++; failLater = onFailed; return notifyImpl(); },
    showDialog: () => { calls.dialogs++; return new Promise(res => { closeDialog = res; }); },
    dialogOnly,
  });
  return { fire, calls, close: async () => { closeDialog(); await new Promise(r => setImmediate(r)); }, failLater: r => failLater(r) };
}

test('notice: a notification that shows needs no dialog', () => {
  const r = noticeRig(() => true);
  r.fire();
  assert.strictEqual(r.calls.notified, 1);
  assert.strictEqual(r.calls.dialogs, 0);
});

test('notice: notifications unsupported -> a dialog', () => {
  const r = noticeRig(() => false);
  r.fire();
  assert.strictEqual(r.calls.dialogs, 1);
});

test('notice: building the notification throws -> a dialog', () => {
  const r = noticeRig(() => { throw new Error('no toast'); });
  r.fire();
  assert.strictEqual(r.calls.dialogs, 1);
});

test('notice: the OS reports the notification failed -> a dialog', () => {
  const r = noticeRig(() => true);
  r.fire();
  assert.strictEqual(r.calls.dialogs, 0);
  r.failLater('toast blocked');
  assert.strictEqual(r.calls.dialogs, 1);
});

test('notice: repeated failures while the dialog is up do not stack dialogs; after closing, a new one can show', async () => {
  const r = noticeRig(() => false);
  r.fire(); r.fire(); r.fire();
  assert.strictEqual(r.calls.dialogs, 1);
  await r.close();
  r.fire();
  assert.strictEqual(r.calls.dialogs, 2);
});

test('notice: on macOS the dialog is used directly, without a notification', async () => {
  const r = noticeRig(() => true, true);
  r.fire(); r.fire();
  assert.strictEqual(r.calls.notified, 0);
  assert.strictEqual(r.calls.dialogs, 1, 'one dialog at a time there too');
  await r.close();
  r.fire();
  assert.strictEqual(r.calls.dialogs, 2);
});
