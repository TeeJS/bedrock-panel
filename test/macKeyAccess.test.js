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

test('main: runStep sends macOS paste/key/text to the gated path and returns its result', () => {
  const rs = MAIN.slice(MAIN.indexOf('async function runStep('), MAIN.indexOf("case 'delay'"));
  assert.match(rs, /case 'paste_text': if \(process\.platform === 'darwin'\) return macPasteTile\(value\);/);
  assert.match(rs, /case 'key': if \(process\.platform === 'darwin'\) return macKeyStep\('key', value\);/);
  assert.match(rs, /case 'text': if \(process\.platform === 'darwin'\) return macKeyStep\('text', value\);/);
});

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

test('main: a macro stops at its blocked step — later steps never run, nothing replays', async () => {
  const loop = MAIN.match(/(macroDepth\+\+;\n[\s\S]*?finally \{ macroBusy = false; macroDepth--; \})/);
  assert.ok(loop, 'macro loop not found');
  const ran = [];
  const ctx = { console: { log() {} }, macroBusy: true, macroDepth: 0, a: { steps: [{ kind: 'key', value: 'a' }, { kind: 'text', value: 'b' }, { kind: 'key', value: 'c' }] },
    runStep: async s => { ran.push(s.value); return s.value === 'b' ? { ok: false, blocked: true } : { ok: true }; } };
  vm.createContext(ctx);
  await vm.runInContext('(async () => {' + loop[1] + '})()', ctx);
  assert.deepEqual(ran, ['a', 'b']);
  assert.equal(ctx.macroDepth, 0); assert.equal(ctx.macroBusy, false);
});

test('main: the Hardware status carries the add-on answer; mac-permissions is an openable Settings target', () => {
  assert.match(MAIN, /st\.keystrokes = macPaste\.permission\(\); st\.keystrokesCanPrompt = !!macPaste\.canPrompt\(\);/);
  assert.match(MAIN, /const OPENABLE_SETTINGS_TABS = \[[^\]]*'mac-permissions'/);
});
