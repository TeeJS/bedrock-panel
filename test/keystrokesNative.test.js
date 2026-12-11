'use strict';
// The REAL native keyCombo / pasteCmdV (native/mac/keystrokes.m), compiled into a test add-on whose OS
// calls are intercepted (test/native/keystrokesHarness.m has the inventory): no event is posted, no real
// layout is read, no permission is asked. Driven through the real macPaste.keyCombo + mediaKeys.parseCombo,
// so the JS/native boundary is exercised too. macOS only, and only once the harness is built:
//   node test/native/build-keystrokes-harness.js
//   node --test test/keystrokesNative.test.js
// Elsewhere (or unbuilt) every test is skipped, never passed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { createMacPaste } = require('../app/macPaste');

const HARNESS = process.env.BEDROCK_KEYSTROKES_HARNESS || path.join(__dirname, 'native', 'out', 'keystrokes-harness.node');
const ready = process.platform === 'darwin' && fs.existsSync(HARNESS);
const skip = ready ? false : 'needs macOS and the built harness (node test/native/build-keystrokes-harness.js)';
// SAFETY ORDER: the built file's imports are inspected BEFORE it is loaded (native/harnessPreflight.js),
// for the default path and a BEDROCK_KEYSTROKES_HARNESS override alike. A refused file is never
// require()d, and every native test below then fails (not skips).
const { loadHarness, preflight, FORBIDDEN } = require('./native/harnessPreflight');
const loaded = ready ? loadHarness(HARNESS) : {};
const unsafe = loaded.refused || null;
const h = loaded.module || null;

// Carbon's kVK_* values (HIToolbox/Events.h), written out independently of the native table they check.
const VK = { A: 0x00, S: 0x01, D: 0x02, Z: 0x06, C: 0x08, V: 0x09, Q: 0x0C, W: 0x0D, T: 0x11, ONE: 0x12, EQUAL: 0x18, MINUS: 0x1B, SLASH: 0x2C,
  RETURN: 0x24, TAB: 0x30, SPACE: 0x31, DELETE: 0x33, ESCAPE: 0x35, COMMAND: 0x37, SHIFT: 0x38, CAPSLOCK: 0x39, OPTION: 0x3A,
  CONTROL: 0x3B, RIGHTSHIFT: 0x3C, RIGHTCONTROL: 0x3E, F17: 0x40, KP_DECIMAL: 0x41, KP_MULTIPLY: 0x43, KP_PLUS: 0x45,
  KP_DIVIDE: 0x4B, KP_MINUS: 0x4E, F18: 0x4F, F19: 0x50, KP0: 0x52, KP1: 0x53, KP5: 0x57, KP9: 0x5C, F20: 0x5A,
  F5: 0x60, F6: 0x61, F7: 0x62, F3: 0x63, F8: 0x64, F9: 0x65, F11: 0x67, F13: 0x69, F16: 0x6A, F14: 0x6B, F10: 0x6D,
  F12: 0x6F, F15: 0x71, HOME: 0x73, PAGEUP: 0x74, FWD_DELETE: 0x75, F4: 0x76, END: 0x77, F2: 0x78, PAGEDOWN: 0x79,
  F1: 0x7A, LEFT: 0x7B, RIGHT: 0x7C, DOWN: 0x7D, UP: 0x7E };
// CGEventFlags masks (CGEventTypes.h).
const F = { shift: 0x20000, control: 0x40000, alt: 0x80000, command: 0x100000 };
const PRIVATE = -1, SESSION_TAP = 1;

function run(config, fn) {
  if (unsafe) throw new Error(unsafe);
  h.__configure(config || 'layout=us');
  h.__reset();
  const result = fn();
  const log = JSON.parse(h.__log());
  const calls = name => log.filter(c => c.call === name);
  return { result, log, calls };
}
const macPaste = () => createMacPaste({ platform: 'darwin', log() {}, load: () => h });
// The contract every successful combo meets: one private source, exactly two events (down then up) of the
// expected key, the same flags on both, both posted at the session tap in order, and everything released.
function assertCombo(r, key, flags) {
  assert.equal(r.result.ok !== undefined ? r.result.ok : r.result === 'ok', true, JSON.stringify(r.result));
  const src = r.calls('CGEventSourceCreate');
  assert.equal(src.length, 1); assert.equal(src[0].state, PRIVATE);
  const ev = r.calls('CGEventCreateKeyboardEvent');
  assert.deepEqual(ev.map(e => [e.key, e.down, e.source]), [[key, true, src[0].id], [key, false, src[0].id]]);
  assert.deepEqual(r.calls('CGEventSetFlags').map(f => [f.id, f.flags]), [[ev[0].id, flags], [ev[1].id, flags]]);
  assert.deepEqual(r.calls('CGEventPost').map(p => [p.tap, p.id]), [[SESSION_TAP, ev[0].id], [SESSION_TAP, ev[1].id]]);
  assertBalanced(r);
}
// Every fake object created was released exactly once, except layout data (a "Get": never released).
function assertBalanced(r) {
  const created = r.log.filter(c => ['CGEventSourceCreate', 'CGEventCreateKeyboardEvent', 'TISCopyCurrentASCIICapableKeyboardInputSource'].includes(c.call) && c.id != null).map(c => c.id);
  const released = r.calls('CFRelease');
  assert.deepEqual(released.map(x => x.id).sort((a, b) => a - b), created.slice().sort((a, b) => a - b), 'every created object released');
  assert.ok(released.every(x => x.again === 0), 'nothing released twice');
  assert.ok(released.every(x => x.kind !== 4), 'layout data (Get rule) never released');
  assertNoTripwire(r);
}
function assertNoTripwire(r) { assert.deepEqual(r.log.filter(c => c.call.startsWith('TRIPWIRE')), []); }
function assertNothingSent(r) {
  assert.deepEqual(r.calls('CGEventSourceCreate'), [], 'no event source');
  assert.deepEqual(r.calls('CGEventCreateKeyboardEvent'), [], 'no keyboard event');
  assert.deepEqual(r.calls('CGEventPost'), [], 'nothing posted');
  assertBalanced(r);
}

test('preflight (runs everywhere, loads nothing): a forbidden import, an nm failure or an empty listing refuses the file', () => {
  let loads = 0;
  const load = () => { loads++; return {}; };
  const clean = ['U _napi_create_function', 'U _CFRelease', 'U _objc_msgSend'].join('\n');
  for (const sym of FORBIDDEN) {
    const r = loadHarness('x.node', { nm: () => clean + '\n                 U ' + sym + '\n', load });
    assert.ok(r.refused && r.refused.includes(sym), sym);
  }
  assert.match(loadHarness('x.node', { nm: () => { throw new Error('nm missing'); }, load }).refused, /could not inspect/);
  assert.match(loadHarness('x.node', { nm: () => '', load }).refused, /no imports/);
  assert.equal(loads, 0, 'nothing was loaded');
  assert.deepEqual(preflight('x.node', () => clean), { ok: true });
  assert.ok(loadHarness('x.node', { nm: () => clean, load }).module);
  assert.equal(loads, 1, 'a clean file is loaded, once');
});

test('harness safety: the built file passed the preflight before loading, and exports only the intended functions', { skip }, () => {
  assert.equal(unsafe, null, unsafe || '');
  assert.deepEqual(Object.keys(h).sort(), ['__configure', '__log', '__reset', 'keyCombo', 'pasteCmdV']);
});

test('combo through the real JS parse: modifiers become flags on BOTH events, never their own key events', { skip }, () => {
  const m = macPaste();
  assertCombo(run('layout=us', () => m.keyCombo('Ctrl+Shift+S')), VK.S, F.control | F.shift);
  assertCombo(run('layout=us', () => m.keyCombo('cmd+opt+esc')), VK.ESCAPE, F.command | F.alt);
  assertCombo(run('layout=us', () => m.keyCombo('command+command+t')), VK.T, F.command);
  assertCombo(run('layout=us', () => m.keyCombo('f5')), VK.F5, 0);
});

test('aliases at the JS/native boundary land on the right native keys', { skip }, () => {
  const m = macPaste();
  const cases = [['ctrl+return', VK.RETURN, F.control], ['esc', VK.ESCAPE, 0], ['del', VK.FWD_DELETE, 0], ['bksp', VK.DELETE, 0],
    ['pgup', VK.PAGEUP, 0], ['pgdn', VK.PAGEDOWN, 0], ['spacebar', VK.SPACE, 0], ['win+tab', VK.TAB, F.command],
    ['super+left', VK.LEFT, F.command], ['option+up', VK.UP, F.alt], ['meta+shift+minus'.replace('minus', '-'), VK.MINUS, F.command | F.shift]];
  for (const [combo, key, flags] of cases) assertCombo(run('layout=us', () => m.keyCombo(combo)), key, flags);
});

test('every supported named key maps to its kVK code', { skip }, () => {
  const named = { backspace: VK.DELETE, delete: VK.FWD_DELETE, enter: VK.RETURN, tab: VK.TAB, escape: VK.ESCAPE, up: VK.UP,
    down: VK.DOWN, right: VK.RIGHT, left: VK.LEFT, home: VK.HOME, end: VK.END, pageup: VK.PAGEUP, pagedown: VK.PAGEDOWN,
    space: VK.SPACE, capslock: VK.CAPSLOCK, f1: VK.F1, f2: VK.F2, f3: VK.F3, f4: VK.F4, f5: VK.F5, f6: VK.F6, f7: VK.F7,
    f8: VK.F8, f9: VK.F9, f10: VK.F10, f11: VK.F11, f12: VK.F12, f13: VK.F13, f14: VK.F14, f15: VK.F15, f16: VK.F16,
    f17: VK.F17, f18: VK.F18, f19: VK.F19, f20: VK.F20, command: VK.COMMAND, alt: VK.OPTION, right_alt: VK.OPTION,
    control: VK.CONTROL, left_control: VK.CONTROL, right_control: VK.RIGHTCONTROL, shift: VK.SHIFT, right_shift: VK.RIGHTSHIFT,
    numpad_0: VK.KP0, numpad_1: VK.KP1, numpad_5: VK.KP5, numpad_9: VK.KP9, 'numpad_+': VK.KP_PLUS, 'numpad_-': VK.KP_MINUS,
    'numpad_*': VK.KP_MULTIPLY, 'numpad_/': VK.KP_DIVIDE, 'numpad_.': VK.KP_DECIMAL };
  for (const [name, key] of Object.entries(named)) assertCombo(run('layout=us', () => h.keyCombo(name, '')), key, 0);
});

test('unknown keys and modifiers are refused before ANY event source or event exists', { skip }, () => {
  const m = macPaste();
  for (const combo of ['f23', 'insert', 'printscreen', 'menu', 'numpad_lock', 'audio_play', 'hyper', 'ctrl+é']) {
    const r = run('layout=us', () => m.keyCombo(combo));
    assert.deepEqual(r.result, { ok: false, reason: 'unsupported' }, combo);
    assertNothingSent(r);
  }
  for (const [key, mods, want] of [['a', 'hyper', 'unknown-modifier'], ['a', 'command,,shift,fn', 'unknown-modifier'], ['', '', 'unknown-key'], ['zz', 'command', 'unknown-key']]) {
    const r = run('layout=us', () => h.keyCombo(key, mods));
    assert.equal(r.result, want, key + '|' + mods);
    assertNothingSent(r);
  }
});

test('characters map through the CURRENT layout, looked up per call (US vs AZERTY), and unmapped ones are refused', { skip }, () => {
  const m = macPaste();
  assertCombo(run('layout=us', () => m.keyCombo('cmd+a')), VK.A, F.command);
  assertCombo(run('layout=azerty', () => m.keyCombo('cmd+a')), VK.Q, F.command);
  assertCombo(run('layout=us', () => m.keyCombo('cmd+a')), VK.A, F.command);   // switching back is followed (no cache)
  assertCombo(run('layout=azerty', () => m.keyCombo('cmd+z')), VK.W, F.command);
  assertCombo(run('layout=us', () => m.keyCombo('cmd+/')), VK.SLASH, F.command);
  for (const cfg of ['layout=us;noLayout=1', 'layout=us;noLayoutData=1']) {
    const r = run(cfg, () => m.keyCombo('cmd+a'));
    assert.equal(r.result.reason, 'unsupported', cfg);
    assertNothingSent(r);
  }
});

test('private source cannot be created: fails closed, no keyboard event created or posted (keyCombo and pasteCmdV)', { skip }, () => {
  const r = run('failSource=1', () => macPaste().keyCombo('cmd+s'));
  assert.deepEqual(r.result, { ok: false, reason: 'error' });
  assert.equal(r.calls('CGEventSourceCreate').length, 1);
  assert.deepEqual(r.calls('CGEventCreateKeyboardEvent'), []);
  assert.deepEqual(r.calls('CGEventPost'), []);
  assertBalanced(r);
  const p = run('failSource=1', () => h.pasteCmdV());
  assert.equal(p.result, false);
  assert.deepEqual(p.calls('CGEventCreateKeyboardEvent'), []);
  assert.deepEqual(p.calls('CGEventPost'), []);
  assertBalanced(p);
});

test('a keyboard event that cannot be created: nothing posted, everything else released (down or up failing)', { skip }, () => {
  for (const cfg of ['failDown=1', 'failUp=1']) {
    const r = run(cfg, () => h.keyCombo('s', 'command'));
    assert.equal(r.result, 'failed', cfg);
    assert.deepEqual(r.calls('CGEventPost'), [], cfg);
    assert.deepEqual(r.calls('CGEventSetFlags'), [], cfg);
    assertBalanced(r);
    const p = run(cfg, () => h.pasteCmdV());
    assert.equal(p.result, false, cfg);
    assert.deepEqual(p.calls('CGEventPost'), [], cfg);
    assertBalanced(p);
  }
});

test('pasteCmdV: Cmd+V (kVK_ANSI_V) from a private source, Command flag on both, session tap, all released', { skip }, () => {
  const r = run('layout=us', () => h.pasteCmdV());
  assert.equal(r.result, true);
  const src = r.calls('CGEventSourceCreate'); assert.equal(src[0].state, PRIVATE);
  const ev = r.calls('CGEventCreateKeyboardEvent');
  assert.deepEqual(ev.map(e => [e.key, e.down]), [[VK.V, true], [VK.V, false]]);
  assert.deepEqual(r.calls('CGEventSetFlags').map(f => f.flags), [F.command, F.command]);
  assert.deepEqual(r.calls('CGEventPost').map(p => p.tap), [SESSION_TAP, SESSION_TAP]);
  assert.deepEqual(r.calls('TISCopyCurrentASCIICapableKeyboardInputSource'), [], 'Cmd+V needs no layout');
  assertBalanced(r);
});
