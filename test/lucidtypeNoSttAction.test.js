'use strict';
// "No speech server" on the recording bar comes with an "Open TTS/STT settings" button (room #1566).
// Clicking it throws away the recording or any work first (nothing may paste into the window it
// opens), then opens the editor on the TTS/STT tab through the same allowlisted route the page's
// notice uses (main.js openSettingsTab). Fakes only: no Electron, no microphone, no desktop.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createHandsfree } = require('../app/lucidtypeHandsfree');
const M = require('../app/lucidtypeModes');

function rig(over) {
  const o = Object.assign({ stt: false }, over);
  const order = [];
  const calls = { pasted: [], bar: [], actions: [] };
  let cb = null, stopResolve = null;
  const capture = {
    canStartSession: () => true,
    startSession(c) { cb = c; order.push('start'); return true; },
    stopSession() { return new Promise(res => { stopResolve = res; }); },
    cancelSession() { order.push('cancel'); },
  };
  const timers = [];
  const hf = createHandsfree({
    settings: () => ({ mode: 'raw', finish: 'cleanup', style: 'professional', customAvailable: false }),
    endpoints: () => o.stt ? { sttHost: 'h', sttPort: 1 } : {},
    capture,
    transform: () => Promise.resolve(''),
    paste: t => { calls.pasted.push(t); return Promise.resolve({ ok: true }); },
    bar: { show: s => { calls.bar.push(s); return true; }, setState: s => calls.bar.push(s), setLevel() {}, hide() { order.push('hide'); } },
    onMessageAction: id => { order.push('action:' + id); calls.actions.push(id); },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout() {},
  });
  const tick = () => new Promise(r => setImmediate(r));
  return { hf, calls, order, timers, cb: () => cb, last: () => calls.bar[calls.bar.length - 1],
    finishStop: async () => { stopResolve(); await tick(); await tick(); }, tick };
}

test('no speech server at start: the bar message carries the Open TTS/STT settings button', () => {
  const r = rig();
  r.hf.toggle();
  assert.strictEqual(r.last().message, M.TEXT.noStt);
  assert.deepStrictEqual(r.last().messageAction, M.ACTIONS.sttSettings);
  assert.strictEqual(M.ACTIONS.sttSettings.label, 'Open TTS/STT settings');
});

test('clicking it while recording: the capture is cancelled BEFORE Settings opens, and nothing pastes later', async () => {
  const r = rig();
  r.hf.toggle();
  r.cb().onText('late words');
  r.hf.onBarAction({ type: 'message-action' });
  assert.deepStrictEqual(r.order.slice(r.order.indexOf('start') + 1), ['cancel', 'hide', 'action:open-stt-settings']);
  assert.strictEqual(r.hf.isActive(), false);
  r.cb().onText('even later');   // a clip that finishes after the click
  r.hf.toggle();                 // and a new press starts a fresh recording, not a paste
  await r.tick();
  assert.deepStrictEqual(r.calls.pasted, []);
});

test('at stop, the no-speech-server message keeps the button; clicking it closes and opens Settings, no paste', async () => {
  const r = rig();
  r.hf.toggle();
  r.hf.toggle();
  await r.finishStop();
  assert.strictEqual(r.hf.phase(), 'message');
  assert.deepStrictEqual(r.last().messageAction, M.ACTIONS.sttSettings);
  assert.ok(r.timers[r.timers.length - 1].ms >= M.LIMITS.ACTION_MS, 'stays long enough to reach the button');
  r.hf.onBarAction({ type: 'message-action' });
  assert.deepStrictEqual(r.calls.actions, ['open-stt-settings']);
  assert.strictEqual(r.hf.isActive(), false);
  assert.deepStrictEqual(r.calls.pasted, []);
});

test('a click after the message went away does nothing', async () => {
  const r = rig();
  r.hf.toggle();
  r.hf.cancel();
  r.hf.onBarAction({ type: 'message-action' });
  assert.deepStrictEqual(r.calls.actions, []);
});

test('with a speech server there is no settings button', () => {
  const r = rig({ stt: true });
  r.hf.toggle();
  assert.strictEqual(r.last().messageAction, null);
});

// ---- main.js: the action id reaches the allowlisted openSettingsTab, cold or warm ----

function loadMainRouting() {
  const src = fs.readFileSync(path.join(__dirname, '..', 'app', 'main.js'), 'utf8');
  const grab = re => { const m = src.match(re); assert.ok(m, 'not found in main.js: ' + re); return m[0]; };
  const code = [
    grab(/const OPENABLE_SETTINGS_TABS = [^\n]*\n/),
    grab(/function openSettingsTab\(tab\) \{[\s\S]*?\n\}/),
    grab(/function onLucidMessageAction\(id\) \{[\s\S]*?\n\}/),
  ].join('\n');
  const log = { opened: 0, sent: [], pasteSetup: 0, console: [] };
  let loading = false, onLoad = null;
  const wc = {
    isLoading: () => loading,
    once: (ev, fn) => { assert.strictEqual(ev, 'did-finish-load'); onLoad = fn; },
    send: (ch, v) => log.sent.push([ch, v]),
  };
  const ctx = {
    LTM: M, log,
    pasteSetup: { open: () => { log.pasteSetup++; } },
    configWin: null,
    console: { log: m => log.console.push(m) },
  };
  ctx.openConfigWindow = () => { log.opened++; ctx.configWin = { isDestroyed: () => false, webContents: wc }; };
  vm.createContext(ctx);
  vm.runInContext(code + '\nthis.onLucidMessageAction = onLucidMessageAction; this.openSettingsTab = openSettingsTab;', ctx);
  return { ctx, log, setLoading: v => { loading = v; }, finishLoad: () => onLoad && onLoad() };
}

test('main: the bar action opens the editor on TTS/STT (warm: at once)', () => {
  const m = loadMainRouting();
  m.ctx.onLucidMessageAction(M.ACTIONS.sttSettings.id);
  assert.strictEqual(m.log.opened, 1);
  assert.deepStrictEqual(m.log.sent, [['openSettingsTab', 'ttsstt']]);
  assert.strictEqual(m.log.pasteSetup, 0);
});

test('main: cold editor: the tab request waits for the page to load', () => {
  const m = loadMainRouting();
  m.setLoading(true);
  m.ctx.onLucidMessageAction(M.ACTIONS.sttSettings.id);
  assert.deepStrictEqual(m.log.sent, []);
  m.finishLoad();
  assert.deepStrictEqual(m.log.sent, [['openSettingsTab', 'ttsstt']]);
});

test('main: the paste action still goes to the pasting window, not Settings', () => {
  const m = loadMainRouting();
  m.ctx.onLucidMessageAction(M.ACTIONS.pasteSetup.id);
  assert.strictEqual(m.log.pasteSetup, 1);
  assert.strictEqual(m.log.opened, 0);
});

test('main: openSettingsTab refuses a tab that is not allowlisted', () => {
  const m = loadMainRouting();
  assert.strictEqual(m.ctx.openSettingsTab('software'), false);
  assert.strictEqual(m.log.opened, 0);
});

// ---- the bar's own page (lucidtype-bar.js) with a fake DOM and a mocked window.lucidBar ----

function fakeEl(id) {
  const classes = new Set();
  const handlers = {};
  return {
    id, textContent: '', className: '', disabled: false, title: '', innerHTML: '', children: [], style: { setProperty() {} },
    classList: { toggle: (c, on) => { if (on === undefined) on = !classes.has(c); on ? classes.add(c) : classes.delete(c); return on; },
      add: c => classes.add(c), remove: c => classes.delete(c), contains: c => classes.has(c) },
    addEventListener: (ev, fn) => { handlers[ev] = fn; }, click() { if (handlers.click) handlers.click({ preventDefault() {} }); },
    setAttribute() {}, appendChild(c) { this.children.push(c); },
    getBoundingClientRect: () => ({ top: 0, bottom: 44, width: 300 }), scrollWidth: 300,
  };
}

test('bar page: the no-speech-server message shows the button, and a click sends message-action', () => {
  const els = {};
  const sent = [];
  let onModes, onState;
  const document = {
    getElementById: id => els[id] || (els[id] = fakeEl(id)),
    createElement: () => fakeEl(''),
    documentElement: { style: { setProperty() {} } },
    body: fakeEl('body'),
  };
  const ctx = { document, window: { lucidBar: { action: a => sent.push(a), onModes: f => { onModes = f; }, onState: f => { onState = f; }, onLevel() {} } } };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'app', 'lucidtype-bar.js'), 'utf8'), ctx);
  onModes(JSON.parse(JSON.stringify({ TEXT: M.TEXT, STYLES: M.STYLES, BAR: M.BAR })));
  onState({ phase: 'recording', choice: 'raw', style: 'professional', message: M.TEXT.noStt, messageLevel: 'error',
    messageAction: M.ACTIONS.sttSettings, accent: '', dark: true });
  assert.strictEqual(els.msg.textContent, M.TEXT.noStt);
  assert.strictEqual(els.msgBtn.textContent, 'Open TTS/STT settings');
  assert.ok(els.msgBtn.classList.contains('show'));
  els.msgBtn.click();
  assert.strictEqual(JSON.stringify(sent.filter(a => a.type !== 'size')), JSON.stringify([{ type: 'message-action' }]));
});
