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
  const calls = { pressed: 0, request: 0, clip: [], selfPaste: 0, setup: [], posted: [] };
  const addon = o.noAddon ? null : {
    permission: () => { if (o.permThrows) throw new Error('boom'); return o.perm || 'granted'; },
    canPrompt: () => true,
    canControl: b => (o.listed || []).includes(b),
    frontmost: () => o.front || '42\ncom.apple.TextEdit\nTextEdit',
    request: () => { calls.request++; },
    pasteCmdV: () => { calls.pressed++; return o.pressOk !== false; },
    // Models the native contract: an unknown key or modifier is refused before any event is posted.
    keyCombo: (key, mods) => {
      const known = /^(.|enter|tab|escape|space|backspace|delete|up|down|left|right|home|end|pageup|pagedown|f([1-9]|1[0-9]|20)|numpad_.)$/.test(key);
      if (!known) return 'unknown-key';
      if (mods.split(',').some(m => m && !['command', 'control', 'alt', 'shift'].includes(m))) return 'unknown-modifier';
      calls.posted.push(key + '|' + mods); return o.comboResult || 'ok';
    },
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

test('keyCombo: aliases and modifiers become the add-on call (modifiers as flags, never their own keys)', () => {
  const { m, calls } = rig();
  assert.deepEqual(m.keyCombo('Ctrl+Shift+S'), { ok: true });
  assert.deepEqual(m.keyCombo('cmd+opt+esc'), { ok: true });
  assert.deepEqual(m.keyCombo('command+command+plus'), { ok: true });
  assert.deepEqual(m.keyCombo('f5'), { ok: true });
  assert.deepEqual(calls.posted, ['s|control,shift', 'escape|command,alt', '+|command', 'f5|']);
});

test('keyCombo: unsupported input sends nothing', () => {
  const { m, calls } = rig();
  for (const c of ['ctrl+', '', '   ', 'f23', 'insert', 'printscreen', 'ctrl+hyper']) {
    assert.equal(m.keyCombo(c).reason, 'unsupported', c);
  }
  assert.deepEqual(calls.posted, []);
  assert.equal(rig({ noAddon: true }).m.keyCombo('a').reason, 'no-addon');
  assert.equal(rig({ comboResult: 'failed' }).m.keyCombo('a').reason, 'error');
});

// ---- main.js: the REAL dispatcher (runAction + runStep + the macOS key block) with mocked dependencies ----
const MAIN = fs.readFileSync(path.join(__dirname, '..', 'app', 'main.js'), 'utf8');
const { parseCombo } = require('../app/mediaKeys');
function dispatcher(accessFor, o = {}) {
  const start = MAIN.indexOf('let macroBusy = false;');
  const end = MAIN.indexOf('// macOS paste tiles and macro key/text steps');
  const keyEnd = MAIN.indexOf('// Paste-text tile: write the configured text');
  assert.ok(start > 0 && end > start && keyEnd > end, 'dispatcher source not found');
  const out = { notices: [], nav: [], combos: [], robot: [], typed: [], pastes: [], winPaste: [], other: [], now: 0 };
  const ctx = {
    console: { log() {} }, Date: { now: () => out.now }, process: { platform: o.platform || 'darwin' }, Array, Math, parseInt,
    require: id => require(path.join(__dirname, '..', 'app', id)), parseCombo,
    panelNotice: t => out.notices.push(t), openSettingsTab: t => { out.nav.push(t); return true; }, setupMacPaste() {},
    macPaste: {
      keyAccess: () => accessFor('key'),
      keyCombo: c => { const r = o.combo ? o.combo(c) : { ok: true }; if (r.ok) out.combos.push(c); return r; },
      pasteTile: async v => { out.pastes.push(v); const g = accessFor('paste'); return g.ok ? { ok: true } : g; },
    },
    mediaKeys: { tapCombo: v => { out.robot.push(v); return o.robotOk !== false; }, typeString: v => { out.typed.push(v); return true; } },
    pasteText: v => out.winPaste.push(v), sleep: async () => {}, openExternalUrl: v => out.other.push(v),
    openConfigWindow() {}, gotoGrid() {}, rotateRunning: false,
  };
  vm.createContext(ctx);
  vm.runInContext(MAIN.slice(start, keyEnd) + '\n;this.api = { runAction, runStep };', ctx);
  return { api: ctx.api, out };
}
const allow = () => ({ ok: true });
const step = (kind, value) => ({ type: kind, label: kind, value });

test('dispatcher (darwin): key combos go to the add-on, never robotjs; text and paste tiles go through the gated paste', async () => {
  const d = dispatcher(allow);
  await d.api.runAction(step('paste_text', 'hello'));
  await d.api.runAction(step('key', 'command+s'));
  await d.api.runAction(step('text', 'abc'));
  assert.deepEqual(d.out.combos, ['command+s']);
  assert.deepEqual(d.out.pastes, ['hello', 'abc']);
  assert.deepEqual(d.out.robot, [], 'robotjs is not used for app keys');
  assert.deepEqual(d.out.typed, [], 'text is not typed key by key');
  assert.deepEqual(d.out.winPaste, [], 'the old unchecked paste is not used');
});

test('dispatcher (darwin): macro text is preserved exactly — supplementary characters, emoji, newlines', async () => {
  const text = 'Grüße 👋🏽 𝄞 中文\n\ttab — “quotes”';
  const d = dispatcher(allow);
  await d.api.runAction({ type: 'macro', label: 'm', steps: [{ kind: 'text', value: text }] });
  assert.equal(d.out.pastes.length, 1);
  assert.equal(d.out.pastes[0], text);
  assert.equal([...d.out.pastes[0]].length, [...text].length);
});

test('dispatcher (darwin): an unsupported key sends nothing and says so', async () => {
  const d = dispatcher(allow, { combo: () => ({ ok: false, reason: 'unsupported' }) });
  await d.api.runAction({ type: 'macro', label: 'm', steps: [{ kind: 'key', value: 'f23' }, { kind: 'key', value: 'a' }] });
  assert.deepEqual(d.out.combos, []); assert.deepEqual(d.out.robot, []);
  assert.deepEqual(d.out.notices, ['Couldn\'t press f23: that key isn\'t one Bedrock Panel can press on the Mac. Macro stopped.']);
  assert.deepEqual(d.out.nav, [], 'nothing to fix in macOS settings');
});

test('dispatcher (darwin): media/light keys stay system events in robotjs, outside the app check', async () => {
  const d = dispatcher(() => { throw new Error('the app check must not run for system keys'); });
  await d.api.runAction(step('key', 'audio_play'));
  await d.api.runAction(step('key', 'audio_vol_up'));
  assert.deepEqual(d.out.robot, ['audio_play', 'audio_vol_up']); assert.deepEqual(d.out.combos, []);
});

test('dispatcher (darwin): a blocked key is never sent; EVERY blocked press is reported; the Settings jump is at most once a minute', async () => {
  const d = dispatcher(() => ({ ok: false, reason: 'not-listed', app: 'Safari' }));
  await d.api.runAction(step('key', 'command+s'));
  await d.api.runAction(step('key', 'command+s'));
  assert.deepEqual(d.out.combos, []);
  assert.deepEqual(d.out.notices, Array(2).fill('Couldn\'t press command+s: “Safari” isn\'t one of the apps you allowed Bedrock Panel to control.'));
  assert.deepEqual(d.out.nav, ['mac-permissions']);
  d.out.now = 60000;
  await d.api.runAction(step('text', 'hi'));
  assert.deepEqual(d.out.nav, ['mac-permissions', 'mac-permissions']);
  assert.equal(d.out.notices[2], 'Couldn\'t type the text: “Safari” isn\'t one of the apps you allowed Bedrock Panel to control.');
});

test('dispatcher (darwin): a macro stops at its blocked step — later steps never run, nothing replays, and each press fails visibly', async () => {
  const d = dispatcher(kind => kind === 'key' ? { ok: true } : { ok: false, reason: 'accessibility' });
  await d.api.runAction({ type: 'macro', label: 'm', steps: [
    { kind: 'key', value: 'a' }, { kind: 'url', value: 'https://example.invalid/' }, { kind: 'paste_text', value: 'blocked' }, { kind: 'key', value: 'c' }, { kind: 'text', value: 'd' }] });
  assert.deepEqual(d.out.combos, ['a']);
  assert.deepEqual(d.out.other, ['https://example.invalid/']);
  assert.deepEqual(d.out.pastes, ['blocked']);
  assert.deepEqual(d.out.notices, ['Couldn\'t paste: macOS hasn\'t allowed Bedrock Panel to press keys in other apps. Macro stopped.']);
  await d.api.runAction({ type: 'macro', label: 'm', steps: [{ kind: 'paste_text', value: 'blocked' }, { kind: 'key', value: 'c' }] });
  assert.equal(d.out.notices.length, 2); assert.deepEqual(d.out.combos, ['a']);
});

test('dispatcher (darwin): no-addon / check-failed / own window / a failed send — notice only, never the permission page', async () => {
  for (const reason of ['no-addon', 'check-failed', 'own-window']) {
    const d = dispatcher(() => ({ ok: false, reason }));
    await d.api.runAction(step('key', 'x'));
    assert.equal(d.out.notices.length, 1, reason); assert.deepEqual(d.out.nav, [], reason);
  }
  const f = dispatcher(allow, { combo: () => ({ ok: false, reason: 'error' }) });
  await f.api.runAction(step('key', 'f5'));
  assert.deepEqual(f.out.notices, ['Couldn\'t press f5: the keystroke failed.']); assert.deepEqual(f.out.nav, []);
  const a = dispatcher(() => ({ ok: false, reason: 'accessibility' }));
  await a.api.runAction(step('key', 'x'));
  assert.deepEqual(a.out.nav, ['mac-permissions']);
});

test('dispatcher (Windows/Linux): unchanged — paste/key/text use the existing paths and never the Mac check', async () => {
  const d = dispatcher(() => { throw new Error('gate must not be consulted'); }, { platform: 'win32' });
  await d.api.runAction({ type: 'macro', label: 'm', steps: [{ kind: 'paste_text', value: 'p' }, { kind: 'key', value: 'k' }, { kind: 'text', value: 't' }] });
  assert.deepEqual(d.out.winPaste, ['p']); assert.deepEqual(d.out.robot, ['k']); assert.deepEqual(d.out.typed, ['t']);
  assert.deepEqual(d.out.combos, []); assert.deepEqual(d.out.pastes, []);
});

test('main: the Hardware status carries the add-on answer; mac-permissions is an openable Settings target', () => {
  assert.match(MAIN, /st\.keystrokes = macPaste\.permission\(\); st\.keystrokesCanPrompt = !!macPaste\.canPrompt\(\);/);
  assert.match(MAIN, /const OPENABLE_SETTINGS_TABS = \[[^\]]*'mac-permissions'/);
});

test('native: keyCombo is built like pasteCmdV — private source, session tap, flags on down AND up, refusal before any event', () => {
  const m = fs.readFileSync(path.join(__dirname, '..', 'native', 'mac', 'keystrokes.m'), 'utf8');
  const fn = m.slice(m.indexOf('static napi_value KeyCombo('), m.indexOf('__attribute__((visibility("default")))'));
  assert.match(fn, /CGEventSourceCreate\(kCGEventSourceStatePrivate\)/);
  assert.match(fn, /CGEventSetFlags\(down, flags\);[\s\S]*CGEventSetFlags\(up, flags\);/);
  assert.equal((fn.match(/CGEventPost\(kCGSessionEventTap,/g) || []).length, 2);
  assert.doesNotMatch(fn, /kCGHIDEventTap/);
  assert.ok(fn.indexOf('return str(env, @"unknown-key")', fn.indexOf('int code = keyFor')) < fn.indexOf('CGEventSourceCreate'), 'refused before an event exists');
  assert.match(m, /{ "keyCombo", KeyCombo }/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'build-mac-helpers.js'), 'utf8'), /name: 'keystrokes', frameworks: \['ApplicationServices', 'Carbon'\]/);
});
