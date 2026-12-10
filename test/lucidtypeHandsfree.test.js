'use strict';
// Hands-free controller (app/lucidtypeHandsfree.js), driven with fakes: no Electron, no timers.
const test = require('node:test');
const assert = require('node:assert');
const { createHandsfree } = require('../app/lucidtypeHandsfree');
const M = require('../app/lucidtypeModes');

function rig(over) {
  const o = Object.assign({ mode: 'raw', finish: 'cleanup', style: 'professional', customAvailable: false, stt: true }, over);
  const calls = { pasted: [], transforms: [], bar: [], shown: 0, hidden: 0, levels: [], active: [] };
  const timers = [];
  let cb = null, stopResolve = null;
  const capture = {
    busy: false,
    startSession(c) { if (this.busy) return false; cb = c; return true; },
    stopSession() { return new Promise(res => { stopResolve = res; }); },
    cancelSession() { calls.cancelled = (calls.cancelled || 0) + 1; },
  };
  const aiQ = [];
  const hf = createHandsfree({
    settings: () => ({ mode: o.mode, finish: o.finish, style: o.style, customAvailable: o.customAvailable }),
    endpoints: () => o.stt ? { sttHost: 'h', sttPort: 1 } : {},
    capture,
    transform: req => { calls.transforms.push(req); return new Promise((res, rej) => aiQ.push({ res, rej })); },
    paste: async (t, isCurrent) => { calls.pasted.push(t); calls.isCurrent = isCurrent; return o.paste || { ok: true }; },
    bar: { show: s => { calls.shown++; calls.bar.push(s); }, setState: s => calls.bar.push(s), setLevel: v => calls.levels.push(v), hide: () => calls.hidden++ },
    look: () => ({ accent: '#0af', dark: true }),
    onActive: on => calls.active.push(on),
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: () => {},
  });
  const tick = () => new Promise(r => setImmediate(r));
  return { hf, calls, timers, capture, aiQ, cb: () => cb, finishStop: async () => { stopResolve(); await tick(); await tick(); }, tick, last: () => calls.bar[calls.bar.length - 1] };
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

test('no speech server: message at start, and 4 s at stop; nothing pasted', async () => {
  const r = rig({ stt: false });
  r.hf.toggle();
  assert.strictEqual(r.last().message, M.TEXT.noStt);
  r.hf.toggle();
  await r.finishStop();
  assert.deepStrictEqual(r.calls.pasted, []);
  assert.strictEqual(r.timers[r.timers.length - 1].ms, 4000);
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

test('the paste gets a validity check that X turns false (X in the paste-timer gap pastes nothing)', async () => {
  const r = rig();
  r.hf.toggle();
  r.cb().onText('hello');
  r.hf.toggle();
  await r.finishStop();
  assert.deepStrictEqual(r.calls.pasted, ['hello']);
  assert.strictEqual(typeof r.calls.isCurrent, 'function');
  assert.strictEqual(r.calls.isCurrent(), true);
  r.hf.toggle();   // a new session moves gen on, as X does
  assert.strictEqual(r.calls.isCurrent(), false);
});
