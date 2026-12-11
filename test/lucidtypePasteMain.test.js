'use strict';
// The Mac pasting wiring inside app/main.js: when the setup may open, what "Clipboard only" overrides,
// and where the choice is kept. main.js needs Electron, so the REAL functions are lifted out of it and
// run in a VM, with the real hands-free controller, macPaste and setup window behind them.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { EventEmitter } = require('node:events');
const LTM = require('../app/lucidtypeModes');
const { createHandsfree } = require('../app/lucidtypeHandsfree');
const { createMacPaste } = require('../app/macPaste');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'app', 'main.js'), 'utf8');
function lift(name) {
  const m = new RegExp('^function ' + name + '\\(.*$', 'm').exec(SRC);
  assert.ok(m, name + ' is in main.js');
  if (/\}\s*(\/\/.*)?$/.test(m[0]) && (m[0].match(/\{/g) || []).length === (m[0].match(/\}/g) || []).length) return m[0];
  return SRC.slice(m.index, SRC.indexOf('\n}', m.index) + 2);
}

// An open setup window polls; a failed test must not leave one behind and hang the run.
const opened = [];
test.afterEach(() => { for (const close of opened.splice(0)) close(); });

// native: what the add-on answers (null = it can't be loaded). grids: the saved pages.
function rig({ settings = {}, version = '1.0.2-beta.8', native = { permission: () => 'not-granted' }, grids = [{ id: 'p', kind: 'app', app: 'lucidtype', options: {} }] } = {}) {
  const c = { windows: [], pages: 0, asked: 0, now: 0, oldKeys: 0, keys: 0, clip: [], saves: 0, opened: [] };
  class Win extends EventEmitter {
    constructor() { super(); this.webContents = Object.assign(new EventEmitter(), { send() {}, setWindowOpenHandler() {} }); c.windows.push(this); }
    static getFocusedWindow() { return null; }
    isDestroyed() { return !!this.dead; }
    show() {} close() { this.dead = true; this.emit('closed'); } setMenuBarVisibility() {} loadFile() {}
  }
  const addon = native && Object.assign({ canPrompt: () => false, canControl: () => false, frontmost: () => '42\ncom.apple.mail\nMail', request() { c.asked++; }, pasteCmdV: () => { c.keys++; return true; } }, native);
  const ctx = vm.createContext({
    LTM, console: { log() {} }, path, setTimeout: f => f(), process: { platform: 'darwin' },
    require: id => (id === './macPaste' ? { createMacPaste: o => createMacPaste({ ...o, platform: 'darwin', selfPid: 7, now: () => c.now, setTimeout: f => f(), load: () => { if (!addon) throw new Error('not built'); return addon; } }) } : require(path.join(__dirname, '..', 'app', id))),
    config: { grids, settings }, LUCIDTYPE_DEFAULTS: { ...LTM.DEFAULTS }, saveConfig: () => { c.saves++; return !c.saveFails; }, refreshTray() {},
    BrowserWindow: Win, nativeTheme: {}, app: { getPath: () => '/Applications/Bedrock Panel.app/Contents/MacOS/x', getVersion: () => version }, URL, shell: { openExternal: u => { c.opened.push(u); return Promise.resolve(); } },
    screen: { getCursorScreenPoint: () => ({}), getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1440, height: 800 } }) },
    macPermissions: { openSettings: () => { c.pages++; } },
    clipboardWrite: t => { c.clip.push(t); return Promise.resolve(); },
    mediaKeys: { pasteReadiness: () => ({ ok: true }), pasteShortcut: () => { c.oldKeys++; return true; } },
    lucidDictation: { dictating: false, isDictating() { return this.dictating; } }, lucidHandsfree: null,
  });
  const fns = ['lucidtypeGrid', 'lucidtypeSettings', 'lucidMode', 'mergeLiveLucidOptions', 'setLucidOption', 'pasteAtCursor', 'lucidPasteMethod', 'setLucidPasteMethod', 'keepLivePasteMethod', 'setupMacPaste', 'lucidBusy', 'allowedExternalUrl', 'openExternalUrl', 'offerPasteSetup', 'onLucidMessageAction'];
  vm.runInContext('let macPaste = null, pasteSetup = null, pasteOfferPending = false;\n' + fns.map(lift).join('\n') + '\nsetupMacPaste();', ctx);
  let cb, stopped;
  ctx.lucidHandsfree = createHandsfree({
    settings: () => ({ mode: ctx.lucidMode(), finish: 'cleanup', style: 'professional' }), endpoints: () => ({ sttHost: 'h', sttPort: 1 }),
    capture: { startSession(x) { cb = x; return true; }, stopSession: () => new Promise(r => { stopped = r; }), cancelSession() {} },
    transform: () => Promise.resolve('polished'), paste: (t, isCurrent) => ctx.pasteAtCursor(t, isCurrent),
    onMessageAction: id => ctx.onLucidMessageAction(id),
    bar: { show() {}, setState: s => { c.bar = s; }, setLevel() {}, hide() {} }, setTimeout: f => { c.closeMessage = f; }, clearTimeout() {},
    onActive: on => { if (!on) ctx.offerPasteSetup(); },   // as main.js wires it
  });
  const close = () => c.windows.forEach(w => { if (!w.dead) w.close(); });
  opened.push(close);
  const settle = async () => { for (let i = 0; i < 12; i++) await new Promise(r => setImmediate(r)); };
  return { c, ctx, hf: ctx.lucidHandsfree, say: t => cb.onText(t), stop: async () => { ctx.lucidHandsfree.toggle(); stopped(); await settle(); }, settle,
    close, open: () => c.windows.filter(w => !w.dead).length };
}

test('switching the mode mid-dictation opens nothing until the dictation is over', async () => {
  const r = rig({ grids: [{ kind: 'app', app: 'lucidtype', options: { dictationMode: 'raw' } }], native: { permission: () => r.perm || 'not-granted' } });
  r.hf.toggle();
  r.ctx.setLucidOption('dictationMode', 'polished');
  assert.equal(r.c.windows.length, 0, 'recording: not now');
  r.say('hi');
  r.perm = 'granted';   // this paste works; the permission is gone again by the time it is over
  await r.stop();
  assert.equal(r.c.keys, 1);
  assert.equal(r.c.windows.length, 0, 'nothing is missing any more, so nothing opens');
  r.close();
});

test('...and then it does open, once, unless hands-free was switched off again', async () => {
  for (const [back, want] of [[false, 1], [true, 0]]) {
    const r = rig({ grids: [{ kind: 'app', app: 'lucidtype', options: { dictationMode: 'raw' } }] });
    r.hf.toggle();
    r.ctx.setLucidOption('dictationMode', 'polished');
    if (back) r.ctx.setLucidOption('dictationMode', 'page');
    r.hf.onBarAction({ type: 'cancel' });
    assert.equal(r.open(), want);
    r.close();
    r.ctx.offerPasteSetup();
    assert.equal(r.open(), 0, 'the offer is used up');
  }
});

test('a page dictation holds it back too', () => {
  const r = rig();
  r.ctx.lucidDictation.dictating = true;
  r.ctx.setLucidOption('dictationMode', 'raw');
  assert.equal(r.open(), 0);
  r.ctx.lucidDictation.dictating = false;
  r.ctx.offerPasteSetup();
  assert.equal(r.open(), 1);
  r.close();
});

test('a paste the Mac blocks: it opens, and the bar\'s button reaches it', async () => {
  const r = rig({ grids: [{ kind: 'app', app: 'lucidtype', options: { dictationMode: 'raw' } }] });
  r.hf.toggle(); r.say('hi');
  assert.equal(r.open(), 0);
  await r.stop();
  assert.deepEqual([r.c.clip, r.c.keys, r.c.oldKeys, r.open(), r.c.pages], [['hi'], 0, 0, 1, 1]);
  assert.equal(r.hf.phase(), 'message');
  r.hf.onBarAction({ type: 'message-action' });
  assert.deepEqual([r.open(), r.c.pages, r.hf.phase()], [1, 2, 'idle']);
  r.close();
});

test('before macOS 27.3, through main: macOS\'s box first, nothing again within the minute, then its page', async () => {
  const r = rig({ grids: [{ kind: 'app', app: 'lucidtype', options: { dictationMode: 'raw' } }], native: { permission: () => 'not-granted', canPrompt: () => true } });
  for (const [t, asked, pages] of [[0, 1, 0], [59999, 1, 0], [60000, 1, 1]]) {
    r.c.now = t;
    r.hf.toggle(); r.say('hi');
    await r.stop();
    assert.deepEqual([r.c.asked, r.c.pages, r.c.bar.message, r.open()], [asked, pages, LTM.TEXT.pasteNoAccessibility, 1]);
    if (t < 60000) r.c.closeMessage();
  }
  r.hf.onBarAction({ type: 'message-action' });
  assert.deepEqual([r.c.asked, r.c.pages], [1, 2], 'the bar\'s button: the page, not the box as well');
  r.close();
});

test('an app not on the list: said once, then quiet for a minute', async () => {
  const r = rig({ grids: [{ kind: 'app', app: 'lucidtype', options: { dictationMode: 'raw' } }], native: { permission: () => 'chosen-apps' } });
  for (const [t, phase] of [[0, 'message'], [59999, 'idle'], [60000, 'message']]) {
    r.c.now = t;
    r.hf.toggle(); r.say('hi');
    await r.stop();
    assert.equal(r.hf.phase(), phase, 'at ' + t);
    if (phase === 'message') { assert.equal(r.c.bar.message, LTM.TEXT.pasteNotListed('Mail')); r.c.closeMessage(); }
  }
  assert.deepEqual([r.c.keys, r.open(), r.c.pages], [3, 0, 0]);
});

test('a mode switch while a message shows waits for it to close', async () => {
  const r = rig({ settings: { handsfreePaste: 'clipboard' }, grids: [{ kind: 'app', app: 'lucidtype', options: { dictationMode: 'raw' } }] });
  r.hf.toggle(); r.say('hi');
  await r.stop();
  r.ctx.setLucidPasteMethod('');
  r.ctx.setLucidOption('dictationMode', 'polished');
  assert.deepEqual([r.hf.phase(), r.open()], ['message', 0]);
  r.c.closeMessage();
  assert.deepEqual([r.hf.phase(), r.open()], ['idle', 1]);
});

test('the add-on can\'t answer: the bar blames us, and its button never sends anyone to System Settings', async () => {
  const r = rig({ native: { permission: () => { throw new Error('boom'); } }, grids: [{ kind: 'app', app: 'lucidtype', options: { dictationMode: 'raw' } }] });
  r.hf.toggle(); r.say('hi');
  await r.stop();
  assert.deepEqual([r.c.bar.message, r.c.bar.messageAction.label, r.c.keys, r.open()], [LTM.TEXT.pasteCheckFailed, 'Fix pasting…', 0, 0]);
  r.hf.onBarAction({ type: 'message-action' });
  assert.deepEqual([r.open(), r.c.pages], [1, 0]);
});

test('no add-on: the old keystroke is never used, and "Clipboard only" is still obeyed', async () => {
  for (const [method, message] of [['', LTM.TEXT.pasteNoAddon], ['clipboard', LTM.TEXT.clipboardReady]]) {
    const r = rig({ native: null, settings: { handsfreePaste: method }, grids: [{ kind: 'app', app: 'lucidtype', options: { dictationMode: 'raw' } }] });
    r.hf.toggle(); r.say('hi');
    await r.stop();
    assert.deepEqual([r.c.clip, r.c.oldKeys, r.c.bar.message], [['hi'], 0, message]);
    r.close();
  }
});

test('the choice is the app\'s, not a page\'s: no page needed, and discarding or replacing pages never touches it', () => {
  const r = rig({ grids: [] });
  assert.equal(r.ctx.lucidPasteMethod(), '');
  assert.equal(r.ctx.setLucidPasteMethod('clipboard'), true);
  assert.deepEqual([r.ctx.lucidPasteMethod(), r.c.saves], ['clipboard', 1], 'saved right away');
  // First LucidType page, then that page replaced by another: nothing lands on either.
  for (const id of ['a', 'b']) {
    const saved = { settings: { handsfreePaste: 'clipboard' }, grids: [{ id, kind: 'app', app: 'lucidtype', options: { dictationMode: 'raw' } }] };
    r.ctx.keepLivePasteMethod(r.ctx.config, saved);
    r.ctx.mergeLiveLucidOptions(r.ctx.config, saved);
    r.ctx.config = saved;
    assert.equal(r.ctx.lucidPasteMethod(), 'clipboard');
    assert.deepEqual(saved.grids[0].options, { dictationMode: 'raw' });
  }
});

test('an editor Save with older settings never undoes the choice', () => {
  for (const [stale, choice] of [[undefined, 'clipboard'], ['clipboard', '']]) {
    const r = rig();
    r.ctx.setLucidPasteMethod(choice);
    const fromEditor = { settings: stale === undefined ? {} : { handsfreePaste: stale }, grids: [] };
    r.ctx.keepLivePasteMethod(r.ctx.config, fromEditor);
    assert.equal(fromEditor.settings.handsfreePaste, choice);
  }
  const untouched = { settings: {}, grids: [] };
  const r = rig();
  r.ctx.keepLivePasteMethod(r.ctx.config, untouched);
  assert.deepEqual(untouched.settings, {}, 'never chosen: nothing is written');
});

test('a choice that can\'t be saved is not kept', () => {
  const r = rig({ settings: { handsfreePaste: 'clipboard' } });
  r.c.saveFails = true;
  assert.equal(r.ctx.setLucidPasteMethod(''), false);
  assert.equal(r.ctx.lucidPasteMethod(), 'clipboard');
});

test('Download opens this version\'s own page, never "latest" (the older stable one for a beta user)', () => {
  for (const [version, page] of [['1.0.2-beta.8', '/tag/v1.0.2-beta.8'], ['1.0.1', '/tag/v1.0.1'], ['not a version', '']]) {
    const r = rig({ native: null, version });
    r.ctx.setLucidOption('dictationMode', 'raw');   // switched on with the add-on missing: the window opens
    r.c.windows[0].webContents.emit('ipc-message', {}, 'paste-setup-button', 'download');
    assert.deepEqual(r.c.opened, ['https://github.com/TeeJS/bedrock-panel/releases' + page]);
    r.close();
  }
});
