'use strict';
// Linux typing access (room #1583): Settings → Hardware shows the virtual keyboard's REAL state (apart from
// the udev rule being installed), offers the authenticated repair only where the package installed it, and
// the recording bar's "typing is blocked" message carries a button to that section. Nothing replays the
// paste that failed. Fakes only: no pkexec, no uinput, no Electron, no desktop.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { EventEmitter } = require('events');
const { createTypingAccess } = require('../app/linuxTypingAccess');
const { createDeviceFix, HELPER, PKEXEC } = require('../app/linuxDeviceFix');
const { createHandsfree } = require('../app/lucidtypeHandsfree');
const M = require('../app/lucidtypeModes');

function fakeInput(state) {
  const s = Object.assign({ ready: false, failed: null, calls: [] }, state);
  return {
    s,
    isReady: () => s.ready, failure: () => s.failed, available: () => !s.failed,
    reset() { s.calls.push('reset'); s.failed = null; s.ready = false; },
    warmUp() { s.calls.push('warmUp'); if (s.onWarm) s.onWarm(s); },
  };
}
const allExist = () => true;

// ---- status: rule installed is NOT readiness; readiness comes from the real keyboard ----

test('status: ready / blocked (with the reason) / starting come from the keyboard itself', () => {
  const fix = { running: () => false, run: () => Promise.resolve() };
  assert.strictEqual(createTypingAccess({ input: fakeInput({ ready: true }), fix, exists: allExist }).status().keyboard, 'ready');
  const b = createTypingAccess({ input: fakeInput({ failed: 'permission denied on /dev/uinput' }), fix, exists: allExist }).status();
  assert.deepStrictEqual(b, { keyboard: 'blocked', failure: 'permission denied on /dev/uinput', fixAvailable: true, fixRunning: false });
  assert.strictEqual(createTypingAccess({ input: fakeInput(), fix, exists: allExist }).status().keyboard, 'starting');
});

test('status: the fix is offered only when BOTH the installed helper and pkexec exist', () => {
  const fix = { running: () => false };
  const seen = [];
  const only = present => p => { seen.push(p); return present.includes(p); };
  assert.strictEqual(createTypingAccess({ input: fakeInput({ failed: 'x' }), fix, exists: only([PKEXEC]) }).status().fixAvailable, false);
  assert.strictEqual(createTypingAccess({ input: fakeInput({ failed: 'x' }), fix, exists: only([HELPER]) }).status().fixAvailable, false);
  assert.strictEqual(createTypingAccess({ input: fakeInput({ failed: 'x' }), fix, exists: only([HELPER, PKEXEC]) }).status().fixAvailable, true);
  assert.ok(seen.includes(HELPER) && seen.includes(PKEXEC));
});

test('run: refused without starting anything when unsupported, or when typing already works', async () => {
  let runs = 0;
  const fix = { running: () => false, run: () => { runs++; return Promise.resolve({ ok: true }); } };
  const un = await createTypingAccess({ input: fakeInput({ failed: 'x' }), fix, exists: () => false }).run();
  assert.deepStrictEqual([un.ok, un.status], [false, 'unavailable']);
  const ok = await createTypingAccess({ input: fakeInput({ ready: true }), fix, exists: allExist }).run();
  assert.deepStrictEqual([ok.ok, ok.status], [true, 'fixed']);
  assert.strictEqual(runs, 0);
});

test('recheck: resets and restarts the keyboard only when it is blocked and no fix is running', () => {
  const blocked = fakeInput({ failed: 'x' });
  assert.deepStrictEqual(createTypingAccess({ input: blocked, fix: { running: () => false }, exists: allExist }).recheck(), { started: true });
  assert.deepStrictEqual(blocked.s.calls, ['reset', 'warmUp']);
  const busy = fakeInput({ failed: 'x' });
  assert.strictEqual(createTypingAccess({ input: busy, fix: { running: () => true }, exists: allExist }).recheck().status, 'busy');
  const ready = fakeInput({ ready: true });
  assert.strictEqual(createTypingAccess({ input: ready, fix: { running: () => false }, exists: allExist }).recheck().status, 'ready');
  const starting = fakeInput();
  assert.deepStrictEqual(createTypingAccess({ input: starting, fix: { running: () => false }, exists: allExist }).recheck(), { started: false, status: 'checking' });
  assert.deepStrictEqual(busy.s.calls.concat(ready.s.calls, starting.s.calls), []);
});

test('recheck: repeated clicks while the keyboard starts cannot keep it from becoming ready', () => {
  // A helper that becomes ready after 3 status looks unless restarted (a restart starts the count again).
  const input = fakeInput({ failed: 'permission denied' });
  let looks = 0;
  input.warmUp = () => { input.s.calls.push('warmUp'); looks = 0; };
  input.isReady = () => { if (!input.s.failed && ++looks >= 3) input.s.ready = true; return input.s.ready; };
  const ta = createTypingAccess({ input, fix: { running: () => false }, exists: allExist });
  assert.deepStrictEqual(ta.recheck(), { started: true });          // blocked → one restart
  const results = [];
  for (let i = 0; i < 5; i++) results.push(ta.recheck().status);   // clicked again and again
  assert.deepStrictEqual(input.s.calls, ['reset', 'warmUp'], 'restarted once, never again while starting');
  assert.strictEqual(results[results.length - 1], 'ready');
  assert.ok(results.slice(0, -1).every(r => r === 'checking' || r === 'ready'), results);
});

// ---- through the REAL linuxDeviceFix with a fake pkexec process ----

function realFix(input, exitWith) {
  const procs = [];
  const spawn = (cmd, args) => {
    const p = new EventEmitter(); p.pid = 4242; p.kill = () => true; p.cmd = cmd; p.args = args; procs.push(p);
    if (exitWith !== undefined) setImmediate(() => p.emit('exit', exitWith, null));
    return p;
  };
  const fix = createDeviceFix({ input, spawn, exists: allExist, sleep: () => new Promise(r => setImmediate(r)), pollMs: 1, readyTimeoutMs: 20 });
  return { fix, procs };
}

test('real fix: success means the keyboard really came back, not just that pkexec exited 0', async () => {
  const input = fakeInput({ failed: 'permission denied', onWarm: s => { s.ready = true; } });
  const { fix, procs } = realFix(input, 0);
  const ta = createTypingAccess({ input, fix, exists: allExist });
  const r = await ta.run();
  assert.deepStrictEqual([r.ok, r.status], [true, 'fixed']);
  assert.deepStrictEqual(procs.map(p => [p.cmd, p.args]), [[PKEXEC, ['--disable-internal-agent', HELPER]]]);
  assert.strictEqual(ta.status().keyboard, 'ready');
});

test('real fix: pkexec exits 0 but the keyboard is still missing → still-blocked, not fixed', async () => {
  const input = fakeInput({ failed: 'permission denied', onWarm: s => { s.failed = 'permission denied'; } });
  const r = await createTypingAccess({ input, fix: realFix(input, 0).fix, exists: allExist }).run();
  assert.deepStrictEqual([r.ok, r.status], [false, 'still-blocked']);
});

test('real fix: a dismissed password dialog is reported as cancelled, and typing stays blocked', async () => {
  const input = fakeInput({ failed: 'permission denied' });
  const ta = createTypingAccess({ input, fix: realFix(input, 126).fix, exists: allExist });
  const r = await ta.run();
  assert.deepStrictEqual([r.ok, r.status], [false, 'cancelled']);
  assert.strictEqual(ta.status().keyboard, 'blocked');
});

test('real fix: while the password dialog is open the status says running, and a second click joins the same attempt', async () => {
  const input = fakeInput({ failed: 'permission denied', onWarm: s => { s.ready = true; } });
  const { fix, procs } = realFix(input);           // the process does not exit until we say so
  const ta = createTypingAccess({ input, fix, exists: allExist });
  const a = ta.run(), b = ta.run();
  await new Promise(r => setImmediate(r));
  assert.strictEqual(ta.status().fixRunning, true);
  assert.strictEqual(ta.recheck().status, 'busy');
  procs[0].emit('exit', 0, null);
  const [ra, rb] = await Promise.all([a, b]);
  assert.strictEqual(procs.length, 1, 'one pkexec, not two');
  assert.deepStrictEqual([ra.status, rb.status], ['fixed', 'fixed']);
  assert.strictEqual(ta.status().fixRunning, false);
});

// ---- the recording bar: blocked typing → the button to Settings, never a second paste ----

function rig() {
  const order = [];
  const calls = { pasted: [], bar: [], actions: [] };
  let cb = null, stopResolve = null;
  const hf = createHandsfree({
    settings: () => ({ mode: 'raw', finish: 'cleanup', style: 'professional', customAvailable: false }),
    endpoints: () => ({ sttHost: 'h', sttPort: 1 }),
    capture: { canStartSession: () => true, startSession(c) { cb = c; return true; },
      stopSession() { return new Promise(res => { stopResolve = res; }); }, cancelSession() { order.push('cancel'); } },
    transform: () => Promise.resolve(''),
    paste: t => { calls.pasted.push(t); order.push('paste'); return Promise.resolve({ ok: false, reason: 'uinput' }); },
    bar: { show: s => { calls.bar.push(s); return true; }, setState: s => calls.bar.push(s), setLevel() {}, hide() { order.push('hide'); } },
    onMessageAction: id => { order.push('action:' + id); calls.actions.push(id); },
    setTimeout: () => 0, clearTimeout() {},
  });
  const tick = () => new Promise(r => setImmediate(r));
  return { hf, calls, order, cb: () => cb, last: () => calls.bar[calls.bar.length - 1],
    finishStop: async () => { stopResolve(); await tick(); await tick(); } };
}

test('bar: blocked typing says so in plain words with the "Open typing settings" button; the text stays on the clipboard', async () => {
  const r = rig();
  r.hf.toggle(); r.cb().onText('hello'); r.hf.toggle();
  await r.finishStop();
  assert.strictEqual(r.last().message, M.TEXT.pasteNoUinput);
  assert.ok(/clipboard/.test(M.TEXT.pasteNoUinput) && !/uinput|setup guide/.test(M.TEXT.pasteNoUinput));
  assert.ok(M.TEXT.pasteNoUinput.length <= M.LIMITS.MSG_MAX);
  assert.deepStrictEqual(r.last().messageAction, M.ACTIONS.typingAccess);
  assert.strictEqual(M.ACTIONS.typingAccess.label, 'Open typing settings');
});

test('bar: clicking it closes the bar, then opens Settings; the failed paste is NOT tried again', async () => {
  const r = rig();
  r.hf.toggle(); r.cb().onText('hello'); r.hf.toggle();
  await r.finishStop();
  r.hf.onBarAction({ type: 'message-action' });
  await new Promise(res => setImmediate(res));
  assert.deepStrictEqual(r.order.slice(r.order.indexOf('paste')), ['paste', 'hide', 'action:open-typing-access']);
  assert.deepStrictEqual(r.calls.pasted, ['hello'], 'pasted once, never replayed');
  assert.strictEqual(r.hf.isActive(), false);
});

// ---- main.js routing: the action reaches Hardware → Typing through the allowlist ----

function loadMainRouting() {
  const src = fs.readFileSync(path.join(__dirname, '..', 'app', 'main.js'), 'utf8');
  const grab = re => { const m = src.match(re); assert.ok(m, 'not found in main.js: ' + re); return m[0]; };
  const code = [grab(/const OPENABLE_SETTINGS_TABS = [^\n]*\n/), grab(/function openSettingsTab\(tab\) \{[\s\S]*?\n\}/),
    grab(/function onLucidMessageAction\(id\) \{[\s\S]*?\n\}/)].join('\n');
  const log = { opened: 0, sent: [] };
  const wc = { isLoading: () => false, once() {}, send: (ch, v) => log.sent.push([ch, v]) };
  const ctx = { LTM: M, pasteSetup: { open() {} }, configWin: null, console: { log() {} } };
  ctx.openConfigWindow = () => { log.opened++; ctx.configWin = { isDestroyed: () => false, webContents: wc }; };
  vm.createContext(ctx);
  vm.runInContext(code + '\nthis.onLucidMessageAction = onLucidMessageAction; this.openSettingsTab = openSettingsTab;', ctx);
  return { ctx, log };
}

test('main: the typing action opens the editor on Hardware → Typing; plain "hardware" is still not openable', () => {
  const m = loadMainRouting();
  m.ctx.onLucidMessageAction(M.ACTIONS.typingAccess.id);
  assert.strictEqual(m.log.opened, 1);
  assert.deepStrictEqual(m.log.sent, [['openSettingsTab', 'hardware-typing']]);
  assert.strictEqual(m.ctx.openSettingsTab('hardware'), false);
});

test('main: the IPC handlers exist, are editor-only, and the status carries the real keyboard state', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'app', 'main.js'), 'utf8');
  for (const ch of ['linuxTyping:fix', 'linuxTyping:recheck']) {
    const m = src.match(new RegExp("ipcMain\\.handle\\('" + ch + "', \\(e\\) => [\\s\\S]{0,40}isFrom\\(e, configWin\\)"));
    assert.ok(m, ch + ' must check the sender is the editor');
  }
  assert.ok(/typing: linuxTypingAccess \? linuxTypingAccess\.status\(\) : null/.test(src));
  assert.ok(/createMediaKeys\(\{[^\n]*linuxInput: linuxTypingInput/.test(src), 'typing and the status share one keyboard');
});
