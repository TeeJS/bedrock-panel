'use strict';
// Hands-free controller (app/lucidtypeHandsfree.js), driven with fakes: no Electron, no timers.
const test = require('node:test');
const assert = require('node:assert');
const { createHandsfree } = require('../app/lucidtypeHandsfree');
const M = require('../app/lucidtypeModes');

function rig(over) {
  const o = Object.assign({ mode: 'raw', finish: 'cleanup', style: 'professional', customAvailable: false, stt: true }, over);
  const calls = { pasted: [], transforms: [], bar: [], shown: 0, hidden: 0, levels: [], active: [], actions: [] };
  const timers = [];
  let cb = null, stopResolve = null;
  const capture = {
    busy: false,
    canStartSession() { return !this.busy; },
    startSession(c) { if (this.busy) return false; cb = c; return true; },
    stopSession() { return new Promise(res => { stopResolve = res; }); },
    cancelSession() { calls.cancelled = (calls.cancelled || 0) + 1; },
  };
  const aiQ = [];
  let pasteImpl = null;
  const hf = createHandsfree({
    settings: () => ({ mode: o.mode, finish: o.finish, style: o.style, customAvailable: o.customAvailable }),
    endpoints: () => o.stt ? { sttHost: 'h', sttPort: 1 } : {},
    capture,
    transform: req => { calls.transforms.push(req); return new Promise((res, rej) => aiQ.push({ res, rej })); },
    paste: (t, isCurrent) => { calls.pasted.push(t); return pasteImpl ? pasteImpl(t, isCurrent) : Promise.resolve(o.paste || { ok: true }); },
    bar: { show: s => { calls.shown++; calls.bar.push(s); }, setState: s => calls.bar.push(s), setLevel: v => calls.levels.push(v), hide: () => calls.hidden++ },
    look: () => ({ accent: '#0af', dark: true }),
    onActive: on => calls.active.push(on),
    onMessageAction: id => calls.actions.push([id, hf.phase()]),
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: () => {},
  });
  const tick = () => new Promise(r => setImmediate(r));
  return { setPaste: f => { pasteImpl = f; }, hf, calls, timers, capture, aiQ, cb: () => cb, finishStop: async () => { stopResolve(); await tick(); await tick(); }, tick, last: () => calls.bar[calls.bar.length - 1] };
}

test('raw: press, speak, press -> one paste of the text in order, bar closes', async () => {
  const r = rig();
  r.hf.toggle();
  assert.strictEqual(r.calls.shown, 1);
  assert.strictEqual(r.last().choice, 'raw');
  r.cb().onText('hello'); r.cb().onText('world');
  r.cb().onLevel(0.5);
  assert.deepStrictEqual(r.calls.levels, [0.5]);
  r.hf.toggle();
  assert.strictEqual(r.last().phase, 'working');
  await r.finishStop();
  assert.deepStrictEqual(r.calls.pasted, ['hello world']);
  assert.strictEqual(r.calls.transforms.length, 0);
  assert.strictEqual(r.calls.hidden, 1);
  assert.deepStrictEqual(r.calls.active, [true, false]);
});

test('polished cleanup: Working… then the AI result is pasted', async () => {
  const r = rig({ mode: 'polished' });
  r.hf.toggle();
  assert.strictEqual(r.last().choice, 'cleanup');
  r.cb().onText('um hi');
  r.hf.toggle();
  await r.finishStop();
  assert.strictEqual(r.last().phase, 'working');
  assert.deepStrictEqual(r.calls.transforms[0], { kind: 'cleanup', mode: '', text: 'um hi' });
  r.aiQ[0].res('Hi.');
  await r.tick(); await r.tick();
  assert.deepStrictEqual(r.calls.pasted, ['Hi.']);
});

test('polished style opens on the saved style; a click changes it for this recording only', async () => {
  const r = rig({ mode: 'polished', finish: 'style', style: 'concise' });
  r.hf.toggle();
  assert.strictEqual(r.last().choice, 'style'); assert.strictEqual(r.last().style, 'concise');
  r.hf.onBarAction({ type: 'choose', choice: 'raw' });
  r.cb().onText('x');
  r.hf.toggle();
  await r.finishStop();
  assert.strictEqual(r.calls.transforms.length, 0);
  assert.deepStrictEqual(r.calls.pasted, ['x']);
  // next recording opens on the saved choice again
  r.hf.toggle();
  assert.strictEqual(r.last().choice, 'style'); assert.strictEqual(r.last().style, 'concise');
});

test('Custom without a prompt cannot be picked', () => {
  const r = rig({ mode: 'polished' });
  r.hf.toggle();
  r.hf.onBarAction({ type: 'choose', choice: 'style', style: 'custom' });
  assert.strictEqual(r.last().choice, 'cleanup');
  assert.strictEqual(r.last().customAvailable, false);
});

test('AI failure pastes the raw text, then shows the message for 4 s', async () => {
  const r = rig({ mode: 'polished' });
  r.hf.toggle(); r.cb().onText('raw words'); r.hf.toggle();
  await r.finishStop();
  r.aiQ[0].rej(new Error('timed out'));
  await r.tick(); await r.tick();
  assert.deepStrictEqual(r.calls.pasted, ['raw words']);
  assert.strictEqual(r.last().message, M.cut(M.TEXT.aiFailed('timed out')));
  assert.strictEqual(r.timers[r.timers.length - 1].ms, 4000);
  r.timers[r.timers.length - 1].fn();
  assert.strictEqual(r.calls.hidden, 1);
});

test('X during Working… discards the late AI result; nothing is pasted', async () => {
  const r = rig({ mode: 'polished' });
  r.hf.toggle(); r.cb().onText('a'); r.hf.toggle();
  await r.finishStop();
  r.hf.onBarAction({ type: 'cancel' });
  r.aiQ[0].res('late');
  await r.tick(); await r.tick();
  assert.deepStrictEqual(r.calls.pasted, []);
  assert.strictEqual(r.calls.hidden, 1);
});

test('X while recording cancels the capture and pastes nothing', async () => {
  const r = rig();
  r.hf.toggle(); r.cb().onText('a');
  r.hf.onBarAction({ type: 'cancel' });
  assert.strictEqual(r.calls.cancelled, 1);
  assert.strictEqual(r.hf.isActive(), false);
  r.cb().onText('late');   // stale callback after cancel
  assert.deepStrictEqual(r.calls.pasted, []);
});

test('hotkey presses during Working… and messages are ignored', async () => {
  const r = rig({ mode: 'polished' });
  r.hf.toggle(); r.cb().onText('a'); r.hf.toggle();
  await r.finishStop();
  r.hf.toggle();   // ignored
  assert.strictEqual(r.calls.shown, 1);
  assert.strictEqual(r.hf.phase(), 'working');
});

test('speech server dies mid-recording: message at once, then what got through pastes raw (no AI)', async () => {
  const r = rig({ mode: 'polished' });
  r.hf.toggle(); r.cb().onText('first');
  r.cb().onSttError('connection refused');
  assert.strictEqual(r.last().message, M.TEXT.sttStopped);
  assert.strictEqual(r.hf.phase(), 'recording');
  r.hf.toggle();
  await r.finishStop();
  assert.strictEqual(r.calls.transforms.length, 0);
  assert.deepStrictEqual(r.calls.pasted, ['first']);
  assert.strictEqual(r.last().message, M.TEXT.sttStopped);   // then says part is missing, for 4 s
  assert.strictEqual(r.timers[r.timers.length - 1].ms, 4000);
});

test('nothing transcribed after a failure: message for 3 s, nothing pasted', async () => {
  const r = rig();
  r.hf.toggle(); r.cb().onSttError('down'); r.hf.toggle();
  await r.finishStop();
  assert.deepStrictEqual(r.calls.pasted, []);
  assert.strictEqual(r.timers[r.timers.length - 1].ms, 3000);
});

test('no speech server: message at start, and at stop (held for the button); nothing pasted', async () => {
  const r = rig({ stt: false });
  r.hf.toggle();
  assert.strictEqual(r.last().message, M.TEXT.noStt);
  r.hf.toggle();
  await r.finishStop();
  assert.deepStrictEqual(r.calls.pasted, []);
  // NO_STT_MS (4 s), held to ACTION_MS because it now carries the Open TTS/STT settings button (room #1566).
  assert.strictEqual(r.timers[r.timers.length - 1].ms, Math.max(M.LIMITS.NO_STT_MS, M.LIMITS.ACTION_MS));
});

test('silence closes the bar quietly with no AI call', async () => {
  const r = rig({ mode: 'polished' });
  r.hf.toggle(); r.hf.toggle();
  await r.finishStop();
  assert.strictEqual(r.calls.transforms.length, 0);
  assert.deepStrictEqual(r.calls.pasted, []);
  assert.strictEqual(r.calls.hidden, 1);
});

test('a paste that cannot be done says why instead of failing silently', async () => {
  const r = rig({ paste: { ok: false, reason: 'accessibility' } });
  r.hf.toggle(); r.cb().onText('hi'); r.hf.toggle();
  await r.finishStop();
  assert.strictEqual(r.last().message, M.cut(M.TEXT.pasteNoAccessibility));
  const r2 = rig({ paste: { ok: false, reason: 'uinput' } });
  r2.hf.toggle(); r2.cb().onText('hi'); r2.hf.toggle();
  await r2.finishStop();
  assert.strictEqual(r2.last().message, M.cut(M.TEXT.pasteNoUinput));
});

test('busy capture (page dictation running) does not open the bar', () => {
  const r = rig();
  r.capture.busy = true;
  r.hf.toggle();
  assert.strictEqual(r.calls.shown, 0);
  assert.strictEqual(r.hf.isActive(), false);
});

test('messages are cut to 90 characters', () => {
  const s = M.cut('x'.repeat(200));
  assert.strictEqual(s.length, M.LIMITS.MSG_MAX);
});

test('X in the paste-timer gap: no paste keystroke, controller idle', async () => {
  // The fake paste behaves like main.js pasteAtCursor: clipboard now, keystroke after a timer,
  // and the keystroke only if isCurrent() still holds when the timer fires.
  let fire = null; const shortcuts = [];
  const r = rig();
  r.hf.toggle();
  r.cb().onText('hello');
  r.hf.toggle();
  r.setPaste((t, isCurrent) => new Promise(res => { fire = () => { if (isCurrent()) { shortcuts.push(t); res({ ok: true }); } else res({ ok: false, reason: 'cancelled' }); }; }));
  await r.finishStop();
  assert.strictEqual(typeof fire, 'function', 'paste is pending in the timer gap');
  r.hf.onBarAction({ type: 'cancel' });
  fire(); await r.tick();
  assert.deepStrictEqual(shortcuts, []);
  assert.strictEqual(r.hf.phase(), 'idle');
});

test('main.js pasteAtCursor + controller: X in the 30 ms gap sends no keystroke', async () => {
  // Runs the REAL pasteAtCursor from main.js (main.js itself needs Electron, so its declaration is
  // loaded into a VM with fake clipboard/keys/timer) behind the real controller.
  const fs = require('node:fs'), vm = require('node:vm'), path = require('node:path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'app', 'main.js'), 'utf8');
  const start = src.indexOf('function pasteAtCursor(');
  const end = src.indexOf('\n}', start);
  assert.ok(start > 0 && end > start, 'pasteAtCursor found in main.js');
  let timerFn = null; const keys = [];
  const ctx = {
    mediaKeys: { pasteReadiness: () => ({ ok: true }), pasteShortcut: () => { keys.push(1); return true; } },
    process: { platform: 'linux' },   // the Mac's own path: lucidtypePasteMain.test.js
    clipboardWrite: () => Promise.resolve(),
    setTimeout: fn => { timerFn = fn; return 1; },
    console,
  };
  vm.createContext(ctx);
  vm.runInContext(src.slice(start, end + 2) + '\nthis.pasteAtCursor = pasteAtCursor;', ctx);
  const r = rig();
  r.setPaste((t, isCurrent) => ctx.pasteAtCursor(t, isCurrent));
  r.hf.toggle();
  r.cb().onText('hello');
  r.hf.toggle();
  await r.finishStop();
  assert.strictEqual(typeof timerFn, 'function', 'keystroke timer is pending');
  r.hf.onBarAction({ type: 'cancel' });
  timerFn(); await r.tick();
  assert.deepStrictEqual(keys, []);
  assert.strictEqual(r.hf.phase(), 'idle');
});

test('our own bar messages fit the bar whole; a long AI reason is shortened, not the sentence', () => {
  for (const k of ['customNeedsPrompt', 'sttStopped', 'noStt', 'clipboardReady', 'pasteNoAddon', 'pasteCheckFailed', 'pasteNoAccessibility', 'pasteNoUinput', 'pasteFailed', 'working']) {
    assert.ok(M.TEXT[k].length <= M.LIMITS.MSG_MAX, k + ' is ' + M.TEXT[k].length + ' characters');
    assert.strictEqual(M.cut(M.TEXT[k]), M.TEXT[k]);
  }
  const long = M.TEXT.aiFailed('x'.repeat(300));
  assert.ok(long.length <= M.LIMITS.MSG_MAX && M.TEXT.aiFailedClipboard('x'.repeat(300)).length <= M.LIMITS.MSG_MAX);
  assert.ok(long.endsWith('so what you said was pasted as is.'));
  assert.strictEqual(M.cut(long), long);
  assert.strictEqual(M.TEXT.aiFailed('timed out'), 'The AI step failed (timed out), so what you said was pasted as is.');
});

test('the Mac\'s paste messages: a button that opens the setup, and no page to go and find', async () => {
  for (const [paste, text, action = M.ACTIONS.pasteSetup] of [[{ ok: false, reason: 'accessibility' }, M.TEXT.pasteNoAccessibility], [{ ok: false, reason: 'not-listed', app: 'Mail' }, M.TEXT.pasteNotListed('Mail')], [{ ok: false, reason: 'no-addon' }, M.TEXT.pasteNoAddon, M.ACTIONS.pasteFix], [{ ok: false, reason: 'check-failed' }, M.TEXT.pasteCheckFailed, M.ACTIONS.pasteFix]]) {
    const r = rig({ paste });
    r.hf.toggle(); r.cb().onText('x'); r.hf.toggle(); await r.finishStop();
    assert.strictEqual(r.last().message, text);
    assert.deepStrictEqual(r.last().messageAction, action);
    assert.strictEqual(r.timers[r.timers.length - 1].ms, M.LIMITS.ACTION_MS, 'long enough to reach for the button');
    r.hf.onBarAction({ type: 'message-action' });
    assert.deepStrictEqual(r.calls.actions, [['paste-setup', 'idle']], 'the bar closes first');
    r.hf.onBarAction({ type: 'message-action' });
    assert.strictEqual(r.calls.actions.length, 1, 'a late click does nothing');
  }
  assert.doesNotMatch(JSON.stringify([M.TEXT, M.TEXT.pasteNotListed('Mail')]), /Privacy & Security/);
  const long = M.TEXT.pasteNotListed('An application with an extremely long name indeed');
  assert.strictEqual(M.cut(long), long);
});

test('clipboard only: the bar says the text is ready, with no button', async () => {
  const r = rig({ paste: { ok: true, clipboardOnly: true } });
  r.hf.toggle(); r.cb().onText('x'); r.hf.toggle(); await r.finishStop();
  assert.strictEqual(r.last().message, M.TEXT.clipboardReady);
  assert.strictEqual(r.last().messageAction, null);
  const p = rig({ mode: 'polished', paste: { ok: true, clipboardOnly: true } });
  p.hf.toggle(); p.cb().onText('x'); p.hf.toggle(); await p.finishStop();
  p.aiQ[0].rej(new Error('down')); await p.tick(); await p.tick();
  assert.strictEqual(p.last().message, M.TEXT.aiFailedClipboard('down'), 'nothing was pasted, so it must not say so');
});

test('a paste that may not have worked, said a moment ago: no second message, but never called a success', async () => {
  const quiet = { ok: false, reason: 'not-listed', app: 'Mail', quiet: true };
  const r = rig({ paste: quiet });
  r.hf.toggle(); r.cb().onText('x'); r.hf.toggle(); await r.finishStop();
  assert.strictEqual(r.hf.phase(), 'idle');
  const p = rig({ mode: 'polished', paste: quiet });
  p.hf.toggle(); p.cb().onText('x'); p.hf.toggle(); await p.finishStop();
  p.aiQ[0].rej(new Error('down')); await p.tick(); await p.tick();
  assert.strictEqual(p.last().message, M.TEXT.aiFailedClipboard('down'), 'not "pasted as is"');
});

test('a click with no button showing does nothing to a recording', () => {
  const r = rig();
  r.hf.toggle();
  r.hf.onBarAction({ type: 'message-action' });
  assert.deepStrictEqual(r.calls.actions, []);
  assert.strictEqual(r.hf.phase(), 'recording');
});
