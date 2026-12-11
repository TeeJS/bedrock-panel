'use strict';
// macOS paste tiles and macro key/text steps (room #1639/#1642): checked per action by the keystroke
// add-on's answer (never the old Accessibility check alone), never prompting, fail-closed on an app the
// user didn't choose, "Clipboard only" ignored (it is hands-free's), every blocked action reported, the
// Settings jump throttled, and a macro stopped at its blocked step. Fakes only: no add-on, no keys.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createMacPaste } = require('../app/macPaste');

function rig(o = {}) {
  const calls = { pressed: 0, request: 0, clip: [], selfPaste: 0, setup: [] };
  const addon = o.noAddon ? null : {
    permission: () => { if (o.permThrows) throw new Error('boom'); return o.perm || 'granted'; },
    canPrompt: () => true,
    canControl: b => (o.listed || []).includes(b),
    frontmost: () => o.front || '42\ncom.apple.TextEdit\nTextEdit',
    request: () => { calls.request++; },
    pasteCmdV: () => { calls.pressed++; return o.pressOk !== false; },
  };
  const m = createMacPaste({
    platform: 'darwin', selfPid: 7, log() {}, setTimeout: f => f(),
    load: () => { if (!addon) throw new Error('not built'); return addon; },
    clipboardWrite: async t => { calls.clip.push(t); },
    clipboardOnly: () => true,                 // hands-free chose "Clipboard only": tiles must ignore it
    pasteIntoSelf: () => { calls.selfPaste++; return true; },
    openSetup: how => calls.setup.push(how),
  });
  return { m, calls };
}

test('paste tile, every app allowed: clipboard, then Cmd+V — "Clipboard only" is not applied to tiles', async () => {
  const { m, calls } = rig();
  assert.deepEqual(await m.pasteTile('hello'), { ok: true });
  assert.deepEqual(calls.clip, ['hello']);
  assert.equal(calls.pressed, 1);
});

test('paste tile, macOS 27.3 chosen apps: a chosen app pastes; any other gets NO keystroke and is named', async () => {
  const a = rig({ perm: 'chosen-apps', listed: ['com.apple.TextEdit'] });
  assert.deepEqual(await a.m.pasteTile('x'), { ok: true });
  assert.equal(a.calls.pressed, 1);
  const b = rig({ perm: 'chosen-apps', listed: [] });
  assert.deepEqual(await b.m.pasteTile('x'), { ok: false, reason: 'not-listed', app: 'TextEdit' });
  assert.equal(b.calls.pressed, 0, 'fail closed: nothing pressed');
  assert.deepEqual(b.calls.clip, ['x'], 'the text is still on the clipboard');
});

test('paste tile, not allowed / add-on missing / check failed: nothing pressed, nothing prompted, nothing opened', async () => {
  for (const [o, reason] of [[{ perm: 'not-granted' }, 'accessibility'], [{ noAddon: true }, 'no-addon'], [{ perm: 'error' }, 'check-failed'], [{ permThrows: true }, 'check-failed']]) {
    const { m, calls } = rig(o);
    const r = await m.pasteTile('x');
    assert.equal(r.ok, false); assert.equal(r.reason, reason, JSON.stringify(o));
    assert.equal(calls.pressed, 0); assert.equal(calls.request, 0); assert.deepEqual(calls.setup, []);
  }
});

test('paste tile into one of our own windows: that window pastes, no keystroke', async () => {
  const { m, calls } = rig({ front: '7\ncom.bedrockpanel.app\nBedrock Panel' });
  assert.deepEqual(await m.pasteTile('x'), { ok: true });
  assert.equal(calls.selfPaste, 1); assert.equal(calls.pressed, 0);
});

test('keyAccess: per-action answer for macro keys/text, never prompting', () => {
  assert.deepEqual(rig().m.keyAccess(), { ok: true, app: 'TextEdit' });
  assert.deepEqual(rig({ perm: 'chosen-apps', listed: [] }).m.keyAccess(), { ok: false, reason: 'not-listed', app: 'TextEdit' });
  assert.deepEqual(rig({ perm: 'not-granted' }).m.keyAccess(), { ok: false, reason: 'accessibility' });
  assert.deepEqual(rig({ front: '7\nx\nBedrock Panel' }).m.keyAccess(), { ok: false, reason: 'own-window' });
  const r = rig({ perm: 'not-granted' }); r.m.keyAccess(); r.m.keyAccess();
  assert.equal(r.calls.request, 0);
});

// ---- main.js: the routing, the report, the throttled jump, and the macro stop ----
const MAIN = fs.readFileSync(path.join(__dirname, '..', 'app', 'main.js'), 'utf8');
function mainRig(access, o = {}) {
  const start = MAIN.indexOf('const MAC_KEY_NAV_EVERY_MS');
  const end = MAIN.indexOf('// Paste-text tile: write the configured text');
  assert.ok(start > 0 && end > start, 'macOS key block not found');
  const out = { notices: [], nav: [], taps: [], typed: [], pastes: [] };
  const ctx = {
    console: { log() {} }, Date: { now: () => out.now || 0 },
    panelNotice: t => out.notices.push(t), openSettingsTab: t => { out.nav.push(t); return true; }, setupMacPaste() {},
    macPaste: { keyAccess: () => access, pasteTile: async v => { out.pastes.push(v); return access.ok ? { ok: true } : access; } },
    mediaKeys: { tapCombo: v => { out.taps.push(v); return o.sendOk !== false; }, typeString: v => { out.typed.push(v); return o.sendOk !== false; } },
  };
  vm.createContext(ctx);
  vm.runInContext(MAIN.slice(start, end) + '\n;this.api = { macKeyStep, macPasteTile, setDepth: d => { macroDepth = d; } };', ctx);
  return { api: ctx.api, out };
}

test('main: a blocked key is never sent; EVERY blocked press is reported; the Settings jump is at most once a minute', async () => {
  const { api, out } = mainRig({ ok: false, reason: 'not-listed', app: 'Safari' });
  const r1 = await api.macKeyStep('key', 'command+s');
  const r2 = await api.macKeyStep('key', 'command+s');
  assert.deepEqual(out.taps, []);
  assert.equal(r1.blocked, true); assert.equal(r2.blocked, true);
  assert.deepEqual(out.notices, Array(2).fill('Couldn\'t press command+s: “Safari” isn\'t one of the apps you allowed Bedrock Panel to control.'));
  assert.deepEqual(out.nav, ['mac-permissions']);
  out.now = 60000;
  await api.macKeyStep('text', 'hi');
  assert.deepEqual(out.typed, []);
  assert.deepEqual(out.nav, ['mac-permissions', 'mac-permissions']);
});

test('main: allowed steps send their keys; a failed send is reported without a Settings jump', async () => {
  const ok = mainRig({ ok: true });
  assert.equal(JSON.stringify(await ok.api.macKeyStep('key', 'control+c')), '{"ok":true}');
  assert.equal(JSON.stringify(await ok.api.macKeyStep('text', 'abc')), '{"ok":true}');
  assert.deepEqual(ok.out.taps, ['control+c']); assert.deepEqual(ok.out.typed, ['abc']);
  const bad = mainRig({ ok: true }, { sendOk: false });
  const r = await bad.api.macKeyStep('key', 'f5');
  assert.equal(r.blocked, true); assert.deepEqual(bad.out.nav, []);
  assert.deepEqual(bad.out.notices, ['Couldn\'t press f5: the keystroke failed.']);
});

test('main: inside a macro the notice says the macro stopped; a paste tile names the reason', async () => {
  const m = mainRig({ ok: false, reason: 'accessibility' });
  m.api.setDepth(1);
  await m.api.macKeyStep('text', 'x');
  assert.deepEqual(m.out.notices, ['Couldn\'t type the text: macOS hasn\'t allowed Bedrock Panel to press keys in other apps. Macro stopped.']);
  m.api.setDepth(0);
  await m.api.macPasteTile('t');
  assert.equal(m.out.notices[1], 'Couldn\'t paste: macOS hasn\'t allowed Bedrock Panel to press keys in other apps.');
  assert.deepEqual(m.out.pastes, ['t']);
});

// The REAL dispatcher: runAction + runStep + the macOS key block, extracted from main.js and run with
// mocked dependencies (platform darwin), so the routing and the macro stop are exercised, not grepped.
function dispatcher(accessFor, o = {}) {
  const start = MAIN.indexOf('let macroBusy = false;');
  const end = MAIN.indexOf('// macOS paste tiles and macro key/text steps');
  const keyStart = end, keyEnd = MAIN.indexOf('// Paste-text tile: write the configured text');
  assert.ok(start > 0 && end > start && keyEnd > keyStart, 'dispatcher source not found');
  const out = { notices: [], nav: [], taps: [], typed: [], pastes: [], winPaste: [], other: [] };
  const ctx = {
    console: { log() {} }, Date: { now: () => 0 }, process: { platform: o.platform || 'darwin' }, Array, Math, parseInt,
    panelNotice: t => out.notices.push(t), openSettingsTab: t => { out.nav.push(t); return true; }, setupMacPaste() {},
    macPaste: { keyAccess: () => accessFor('key'), pasteTile: async v => { out.pastes.push(v); const g = accessFor('paste'); return g.ok ? { ok: true } : g; } },
    mediaKeys: { tapCombo: v => { out.taps.push(v); return true; }, typeString: v => { out.typed.push(v); return true; } },
    pasteText: v => out.winPaste.push(v), sleep: async () => {}, openExternalUrl: v => out.other.push(v),
    openConfigWindow() {}, gotoGrid() {}, rotateRunning: false,
  };
  vm.createContext(ctx);
  vm.runInContext(MAIN.slice(start, end) + MAIN.slice(keyStart, keyEnd) + '\n;this.api = { runAction, runStep };', ctx);
  return { api: ctx.api, out };
}
const allow = () => ({ ok: true });

test('dispatcher (darwin): paste tile, key and text steps go through the gated path', async () => {
  const d = dispatcher(allow);
  await d.api.runAction({ type: 'paste_text', label: 'p', value: 'hello' });
  await d.api.runAction({ type: 'key', label: 'k', value: 'command+s' });
  await d.api.runAction({ type: 'text', label: 't', value: 'abc' });
  assert.deepEqual(d.out.pastes, ['hello']); assert.deepEqual(d.out.taps, ['command+s']); assert.deepEqual(d.out.typed, ['abc']);
  assert.deepEqual(d.out.winPaste, [], 'the old unchecked paste is not used on the Mac');
});

test('dispatcher (darwin): a blocked tile sends nothing and says so', async () => {
  const d = dispatcher(() => ({ ok: false, reason: 'not-listed', app: 'Safari' }));
  await d.api.runAction({ type: 'key', label: 'k', value: 'command+s' });
  assert.deepEqual(d.out.taps, []);
  assert.deepEqual(d.out.notices, ['Couldn\'t press command+s: “Safari” isn\'t one of the apps you allowed Bedrock Panel to control.']);
});

test('dispatcher (darwin): a macro stops at its blocked step — later steps never run, nothing replays, and the notice says so', async () => {
  const d = dispatcher(kind => kind === 'key' ? { ok: true } : { ok: false, reason: 'accessibility' });
  await d.api.runAction({ type: 'macro', label: 'm', steps: [
    { kind: 'key', value: 'a' }, { kind: 'url', value: 'https://example.invalid/' }, { kind: 'paste_text', value: 'blocked' }, { kind: 'key', value: 'c' }, { kind: 'text', value: 'd' }] });
  assert.deepEqual(d.out.taps, ['a'], 'the key after the blocked paste never ran');
  assert.deepEqual(d.out.other, ['https://example.invalid/']);
  assert.deepEqual(d.out.pastes, ['blocked']); assert.deepEqual(d.out.typed, []);
  assert.deepEqual(d.out.notices, ['Couldn\'t paste: macOS hasn\'t allowed Bedrock Panel to press keys in other apps. Macro stopped.']);
  // A second press runs again from the start (macroBusy was released) and fails again, visibly.
  await d.api.runAction({ type: 'macro', label: 'm', steps: [{ kind: 'paste_text', value: 'blocked' }, { kind: 'key', value: 'c' }] });
  assert.equal(d.out.notices.length, 2); assert.deepEqual(d.out.taps, ['a']);
});

test('dispatcher (Windows/Linux): unchanged — paste/key/text use the existing paths', async () => {
  const d = dispatcher(() => { throw new Error('gate must not be consulted'); }, { platform: 'win32' });
  await d.api.runAction({ type: 'macro', label: 'm', steps: [{ kind: 'paste_text', value: 'p' }, { kind: 'key', value: 'k' }, { kind: 'text', value: 't' }] });
  assert.deepEqual(d.out.winPaste, ['p']); assert.deepEqual(d.out.taps, ['k']); assert.deepEqual(d.out.typed, ['t']);
});

test('main: no-addon / check-failed / a failed send / own window: notice only, never the permission page', async () => {
  for (const reason of ['no-addon', 'check-failed', 'own-window']) {
    const m = mainRig({ ok: false, reason });
    await m.api.macKeyStep('key', 'x');
    assert.equal(m.out.notices.length, 1, reason); assert.deepEqual(m.out.nav, [], reason);
  }
  const m = mainRig({ ok: false, reason: 'accessibility' });
  await m.api.macKeyStep('key', 'x');
  assert.deepEqual(m.out.nav, ['mac-permissions']);
});

test('main: the Hardware status carries the add-on answer; mac-permissions is an openable Settings target', () => {
  assert.match(MAIN, /st\.keystrokes = macPaste\.permission\(\); st\.keystrokesCanPrompt = !!macPaste\.canPrompt\(\);/);
  assert.match(MAIN, /const OPENABLE_SETTINGS_TABS = \[[^\]]*'mac-permissions'/);
});
